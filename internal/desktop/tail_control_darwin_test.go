//go:build tailprobe && cgo

package desktop

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"golang.org/x/sys/unix"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

type delayedSource struct{ *bytes.Reader }

func (d delayedSource) ReadAt(p []byte, off int64) (int, error) {
	time.Sleep(350 * time.Millisecond)
	return d.Reader.ReadAt(p, off)
}

// Only the disposable test child can be paused. A context deadline kills it
// even if the probe fails before sending the matching continue signal.
func TestTailControls(t *testing.T) {
	if os.Getenv("TP_TAIL_CHILD") == "1" {
		probe := beginTail()
		fmt.Println("ready")
		time.Sleep(160 * time.Millisecond)
		fmt.Println("pause", probe.finish())
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestTailControls$", "-test.v")
	cmd.Env = append(os.Environ(), "TP_TAIL_CHILD=1")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	s := bufio.NewScanner(out)
	found, paused := false, false
	for s.Scan() {
		if s.Text() == "ready" {
			found = true
			if err := cmd.Process.Signal(syscall.SIGSTOP); err != nil {
				t.Fatal(err)
			}
			time.Sleep(350 * time.Millisecond)
			if err := cmd.Process.Signal(syscall.SIGCONT); err != nil {
				t.Fatal(err)
			}
		}
		var gap int64
		if _, err := fmt.Sscanf(s.Text(), "pause heartUS=%d", &gap); err == nil {
			t.Log(s.Text())
			paused = gap >= 300000
		}
	}
	if err := cmd.Wait(); err != nil || !found || !paused {
		t.Fatal("pause control", found, paused, err)
	}
	m := beginTail()
	st := exportReadStats{}
	r := exportReader{stats: &st}
	if err := r.fetch(delayedSource{bytes.NewReader([]byte{42})}, make([]byte, 1), 0); err != nil {
		t.Fatal(err)
	}
	t.Log("blocked", m.finish()+st.summary())
	if st.worst < 300*time.Millisecond {
		t.Fatal("did not observe delayed read")
	}
	m = beginTail()
	cpu, _, _ := usage()
	beg := time.Now()
	var seed [32]byte
	for time.Since(beg) < 350*time.Millisecond {
		seed = sha256.Sum256(seed[:])
	}
	after, _, _ := usage()
	t.Log("compute", delta(after, cpu), m.finish())
	f, e := os.Create(filepath.Join(t.TempDir(), "direct.bin"))
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if _, e := unix.FcntlInt(f.Fd(), unix.F_NOCACHE, 1); e != nil {
		t.Fatal(e)
	}
	b := make([]byte, 128<<10)
	for i := range b {
		b[i] = seed[i%len(seed)]
	}
	for i := 0; i < 128; i++ {
		if _, e := f.Write(b); e != nil {
			t.Fatal(e)
		}
	}
	if e := f.Sync(); e != nil {
		t.Fatal(e)
	}
	for _, size := range []int{4096, 128 << 10} {
		st = exportReadStats{}
		m = beginTail()
		_, blocks, _ := usage()
		start := time.Now()
		for off := 0; off < 16<<20; off += size {
			if err := r.fetch(f, b[:size], int64(off)); err != nil {
				t.Fatal(err)
			}
			if b[0] != seed[0] {
				t.Fatal("data")
			}
		}
		_, end, _ := usage()
		t.Logf("nocache size=%d wallUS=%d inBlocks=%d %s%s", size, time.Since(start).Microseconds(), delta(end, blocks), m.finish(), st.summary())
	}
}
