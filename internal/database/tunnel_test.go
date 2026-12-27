package database

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"fmt"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"
)

func TestLocalTunnel(t *testing.T) {
	testTunnel(t, "", 5432)
	if os.Getenv("TABLEPILOT_ISOLATED_WRITE_TEST") == "1" {
		t.Run("MySQL", func(t *testing.T) { testTunnel(t, MySQL, 58462) })
		t.Run("PostgreSQL", func(t *testing.T) { testTunnel(t, Postgres, 58463) })
	}
}
func testTunnel(t *testing.T, kind string, dbPort int) {
	if runtime.GOOS == "windows" {
		t.Skip("unix agent")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	ring := agent.NewKeyring()
	if err = ring.Add(agent.AddedKey{PrivateKey: key}); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(home, "a")
	if len(socket) > 100 {
		d, e := os.MkdirTemp("/tmp", "tp")
		if e != nil {
			t.Fatal(e)
		}
		defer os.RemoveAll(d)
		socket = filepath.Join(d, "a")
	}
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	t.Setenv("SSH_AUTH_SOCK", socket)
	server, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	host, port, _ := net.SplitHostPort(server.Addr().String())
	n, _ := strconv.Atoi(port)
	p := Profile{Host: "database.internal.invalid", Port: dbPort, SSH: &JumpHost{Host: host, Port: n, User: "fixture"}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err = p.tunnel(ctx, "", ""); err != errHostKey {
		t.Fatal(err)
	}
	if err = os.Mkdir(filepath.Join(home, ".ssh"), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(home, ".ssh", "known_hosts"), []byte(knownhosts.Line([]string{server.Addr().String()}, signer.PublicKey())+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	go func() {
		a, e := listener.Accept()
		if e == nil {
			defer a.Close()
			_ = agent.ServeAgent(ring, a)
		}
	}()
	done := make(chan error, 1)
	go func() {
		raw, e := server.Accept()
		if e != nil {
			done <- e
			return
		}
		defer raw.Close()
		cfg := &ssh.ServerConfig{PublicKeyCallback: func(c ssh.ConnMetadata, k ssh.PublicKey) (*ssh.Permissions, error) {
			if c.User() != "fixture" || string(k.Marshal()) != string(signer.PublicKey().Marshal()) {
				return nil, fmt.Errorf("wrong key")
			}
			return nil, nil
		}}
		cfg.AddHostKey(signer)
		_, chans, req, e := ssh.NewServerConn(raw, cfg)
		if e != nil {
			done <- e
			return
		}
		go ssh.DiscardRequests(req)
		ch := <-chans
		var target struct {
			Host       string
			Port       uint32
			Origin     string
			OriginPort uint32
		}
		if ch == nil || ch.ChannelType() != "direct-tcpip" || ssh.Unmarshal(ch.ExtraData(), &target) != nil || target.Host != p.Host || target.Port != uint32(dbPort) {
			done <- fmt.Errorf("wrong destination")
			return
		}
		stream, requests, e := ch.Accept()
		if e != nil {
			done <- e
			return
		}
		go ssh.DiscardRequests(requests)
		if kind != "" {
			backend, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(dbPort)), 2*time.Second)
			if err != nil {
				done <- err
				return
			}
			defer backend.Close()
			go func() { _, _ = io.Copy(stream, backend); stream.Close() }()
			_, e = io.Copy(backend, stream)
		} else {
			_, e = io.Copy(stream, stream)
		}
		done <- e
	}()
	if kind != "" {
		p.Kind = kind
		p.Name = "tunnel"
		p.User = "tablepilot"
		p.DB = "tablepilot"
		p.Timeout = 8
		if kind == Postgres {
			p.DB = "postgres"
		}
		src, err := Open(ctx, p, os.Getenv("TABLEPILOT_QA_PASSWORD"))
		if err != nil {
			t.Fatal(err)
		}
		if src.Version == "" {
			t.Fatal("missing server version")
		}
		src.Close()
		select {
		case <-done:
		case <-ctx.Done():
			t.Fatal("tunnel leaked")
		}
		return
	}
	c, err := p.tunnel(ctx, "tcp", "127.0.0.1:1")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(2 * time.Second))
	buf := make([]byte, 4)
	if _, err = c.Write([]byte("ping")); err != nil {
		t.Fatal(err)
	}
	if _, err = io.ReadFull(c, buf); err != nil || string(buf) != "ping" {
		t.Fatal(buf, err)
	}
	c.Close()
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("tunnel leaked")
	}
}
