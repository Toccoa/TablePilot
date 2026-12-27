//go:build tailprobe && cgo

package desktop

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// A foreground sibling load cannot inflate the tested process's CPU or I/O
// counters. Stop on stdin EOF (including parent exit) or a hard local deadline.
func TestTailStressor(t *testing.T) {
	mode := os.Getenv("TP_STRESSOR")
	if mode != "cpu" && mode != "disk" && mode != "both" {
		t.Skip("helper only")
	}
	cpuN, ioN := 0, 0
	if mode != "disk" {
		cpuN = min(runtime.NumCPU(), 16)
	}
	if mode != "cpu" {
		ioN = 3
	}
	limit := 6 * time.Second
	if mode == "cpu" && os.Getenv("TP_PRESSURE_CASE") == "focused" {
		limit = 12 * time.Second
	}
	fixed := mode == "cpu" && os.Getenv("TP_PRESSURE_CASE") == "fixed"
	if fixed {
		limit = 19 * time.Second
	}
	gated := fixed && os.Getenv("TP_PRESSURE_ALIGN") == "1"
	if gated {
		fmt.Println("READY")
		var trigger [1]byte
		if _, err := io.ReadFull(os.Stdin, trigger[:]); err != nil {
			t.Fatal(err)
		}
	}
	ctx, stop := context.WithTimeout(context.Background(), limit)
	defer stop()
	go func() { var b [1]byte; os.Stdin.Read(b[:]); stop() }()
	var wg sync.WaitGroup
	var reads, blocks atomic.Int64
	start := time.Now()
	u, _, _ := usage()
	begin := tailSample()
	for i := 0; i < cpuN; i++ {
		wg.Go(func() {
			var block [32768]byte
			for i := 0; ctx.Err() == nil && (!fixed || i < 500000); i++ {
				sum := sha256.Sum256(block[:])
				copy(block[:], sum[:])
				blocks.Add(1)
			}
		})
	}
	if ioN > 0 {
		f := os.NewFile(3, "load")
		defer f.Close()
		for i := 0; i < ioN; i++ {
			wg.Go(func() {
				buf := make([]byte, 128<<10)
				for ctx.Err() == nil {
					k := reads.Add(1) - 1
					if k >= 131072 {
						return
					} // at most 16 GiB, reads only
					if _, err := f.ReadAt(buf, ((k*293)%512)*int64(len(buf))); err != nil {
						t.Error(err)
						stop()
						return
					}
				}
			})
		}
	}
	if !gated {
		time.Sleep(120 * time.Millisecond)
		fmt.Println("READY")
	}
	wg.Wait()
	if fixed && blocks.Load() != int64(cpuN)*500000 {
		t.Fatalf("fixed CPU load incomplete: %d", blocks.Load())
	}
	end := tailSample()
	z, _, _ := usage()
	fmt.Printf("load=%s cores=%d readers=%d wallUS=%d cpuUS=%d diskRead=%d blocks=%d reads=%d startedAt=%d endedAt=%d\n", mode, cpuN, ioN, time.Since(start).Microseconds(), delta(z, u), delta(end.read, begin.read), blocks.Load(), min(reads.Load(), 131072), start.UnixMilli(), time.Now().UnixMilli())
}

func setTestBackground(t *testing.T, on bool) {
	t.Helper()
	value := 0
	if on {
		value = unix.PRIO_DARWIN_BG
	}
	if err := unix.Setpriority(unix.PRIO_DARWIN_PROCESS, os.Getpid(), value); err != nil {
		t.Fatal("temporary test priority", err)
	}
}
func TestTailPolicy(t *testing.T) {
	if os.Getenv("TP_PRESSURE") != "1" {
		t.Skip("probe only")
	}
	setTestBackground(t, true)
	setTestBackground(t, false)
}

func pressureStart(t *testing.T, mode string, f *os.File) func() {
	t.Helper()
	if mode == "none" {
		return func() {}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 16*time.Second)
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestTailStressor$", "-test.timeout=15s", "-test.v")
	cmd.Env = append(os.Environ(), "TP_STRESSOR="+mode)
	if f != nil {
		cmd.ExtraFiles = []*os.File{f}
	}
	in, e := cmd.StdinPipe()
	if e != nil {
		cancel()
		t.Fatal(e)
	}
	out, e := cmd.StdoutPipe()
	if e != nil {
		cancel()
		t.Fatal(e)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if e = cmd.Start(); e != nil {
		cancel()
		t.Fatal(e)
	}
	scanner := bufio.NewScanner(out)
	for scanner.Scan() {
		if scanner.Text() == "READY" {
			return func() {
				defer cancel()
				in.Close()
				for scanner.Scan() {
					if strings.HasPrefix(scanner.Text(), "load=") {
						fmt.Println(scanner.Text())
					}
				}
				if e := cmd.Wait(); e != nil {
					t.Fatal(e, stderr.String())
				}
			}
		}
	}
	cancel()
	cmd.Wait()
	t.Fatal("stressor failed to start", stderr.String())
	return nil
}

func pressureSample(t *testing.T, c *resultFile, mode string, bg bool, load *os.File, rep int) {
	t.Helper()
	finish := pressureStart(t, mode, load)
	defer finish()
	if bg && mode == "cpu" && os.Getenv("TP_PRIORITY_DOUBLE") == "1" {
		second := pressureStart(t, mode, load)
		defer second()
	}
	if bg {
		setTestBackground(t, true)
		defer setTestBackground(t, false)
	}
	h := sha256.New()
	out := bufio.NewWriterSize(h, 128<<10)
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
	defer cancel()
	m := beginTail()
	st := exportReadStats{}
	cpu, _, _ := usage()
	start := time.Now()
	last := start
	var maxGap time.Duration
	n, e := c.streamMeasured(ctx, c.view, "CSV", out, 10000000, func(rows int) {
		if rows%25000 == 0 {
			now := time.Now()
			maxGap = max(maxGap, now.Sub(last))
			last = now
		}
	}, &st)
	if e != nil || out.Flush() != nil || n != 10000000 {
		t.Fatal(n, e)
	}
	elapsed := time.Since(start)
	used, _, _ := usage()
	details := m.finish() + st.summary()
	if fmt.Sprintf("%x", h.Sum(nil)) != "479cf346d6d99e6807ed824605bcf45c1fde399128a0908bf8557ba4e129530a" {
		t.Fatal("unexpected digest")
	}
	fmt.Printf("pressure=%s bg=%t rep=%d wallUS=%d cpuUS=%d progressUS=%d %s\n", mode, bg, rep, elapsed.Microseconds(), delta(used, cpu), maxGap.Microseconds(), details)
}

func TestTailPressure(t *testing.T) {
	if os.Getenv("TP_PRESSURE") != "1" {
		t.Skip("opt-in short pressure test")
	}
	c := tailFixture(t)
	f, e := os.Create(filepath.Join(t.TempDir(), "load.bin"))
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if _, e = unix.FcntlInt(f.Fd(), unix.F_NOCACHE, 1); e != nil {
		t.Fatal(e)
	}
	if _, e = f.ReadFrom(io.NewSectionReader(c.f, 0, 64<<20)); e != nil {
		t.Fatal(e)
	}
	if e = f.Sync(); e != nil {
		t.Fatal(e)
	}
	fmt.Println("load-start")
	if os.Getenv("TP_PRESSURE_CASE") == "focused" {
		pressureSample(t, c, "none", false, f, 1)
		pressureSample(t, c, "cpu", true, f, 1)
		pressureSample(t, c, "none", false, f, 2)
		// Recreate the encrypted files using uncached handles, without purging
		// any host caches. Preserve all offsets and authentication metadata.
		direct := func(src *os.File, size int64) *os.File {
			dst, err := os.CreateTemp(t.TempDir(), "uncached-*")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { dst.Close() })
			if _, err = unix.FcntlInt(dst.Fd(), unix.F_NOCACHE, 1); err != nil {
				t.Fatal(err)
			}
			if n, e := io.CopyBuffer(dst, io.NewSectionReader(src, 0, size), make([]byte, 128<<10)); e != nil || n != size {
				t.Fatal(n, e)
			}
			if err := dst.Sync(); err != nil {
				t.Fatal(err)
			}
			return dst
		}
		d, i := direct(c.f, c.size), direct(c.view.file.f, c.view.file.size)
		prevData, prevIndex := c.f, c.view.file.f
		c.f, c.view.file.f = d, i
		defer func() { c.f, c.view.file.f = prevData, prevIndex }()
		fmt.Println("uncached-start")
		pressureSample(t, c, "none", false, f, 1)
		pressureSample(t, c, "disk", false, f, 1)
		pressureSample(t, c, "none", true, f, 1)
		pressureSample(t, c, "disk", true, f, 1)
		return
	}
	for i := 0; i < 2; i++ {
		modes := []string{"none", "cpu", "disk", "both"}
		if i != 0 {
			modes = []string{"both", "disk", "cpu", "none"}
		}
		for _, mode := range modes {
			pressureSample(t, c, mode, i != 0, f, i+1)
			pressureSample(t, c, mode, i == 0, f, i+1)
		}
	}
}
