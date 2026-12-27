package database

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

type JumpHost struct {
	Host string `json:"host"`
	Port int    `json:"port"`
	User string `json:"user"`
}

func (j JumpHost) validate() error {
	if j.Host == "" || strings.ContainsAny(j.Host, "/\\\x00 ,\r\n\t") || j.Port < 1 || j.Port > 65535 || strings.TrimSpace(j.User) == "" {
		return errors.New("请检查 SSH 主机、端口和用户名")
	}
	return nil
}

var errTunnel = errors.New("SSH 连接失败，请检查跳板机、SSH Agent 和转发权限")
var errHostKey = errors.New("SSH 主机密钥未受信任或已变更，请核实 ~/.ssh/known_hosts")
var errAgent = errors.New("无法访问 SSH Agent，请先加载身份密钥并检查 SSH_AUTH_SOCK")

// Each physical DB connection owns its SSH transport. No listening port,
// local resolution of the database name, or direct fallback.
func (p Profile) tunnel(ctx context.Context, _, _ string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	deadline, _ := ctx.Deadline()
	j := p.SSH
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, errHostKey
	}
	check, err := knownhosts.New(filepath.Join(home, ".ssh", "known_hosts"))
	if err != nil {
		return nil, errHostKey
	}
	dial := net.Dialer{}
	a, err := dial.DialContext(ctx, "unix", os.Getenv("SSH_AUTH_SOCK"))
	if err != nil {
		return nil, errAgent
	}
	defer a.Close()
	a.SetDeadline(deadline)
	signers, err := agent.NewClient(a).Signers()
	if err != nil || len(signers) == 0 {
		return nil, errAgent
	}
	addr := net.JoinHostPort(j.Host, strconv.Itoa(j.Port))
	raw, err := dial.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, errTunnel
	}
	raw.SetDeadline(deadline)
	mismatch := false
	cfg := &ssh.ClientConfig{User: j.User, Auth: []ssh.AuthMethod{ssh.PublicKeys(signers...)}, HostKeyCallback: func(h string, remote net.Addr, k ssh.PublicKey) error {
		e := check(h, remote, k)
		mismatch = e != nil
		return e
	}}
	conn, ch, req, err := ssh.NewClientConn(raw, addr, cfg)
	if err != nil {
		raw.Close()
		if mismatch {
			return nil, errHostKey
		}
		return nil, errTunnel
	}
	client := ssh.NewClient(conn, ch, req)
	remote, err := client.DialContext(ctx, "tcp", net.JoinHostPort(p.Host, strconv.Itoa(p.Port)))
	if err != nil {
		client.Close()
		return nil, errTunnel
	}
	raw.SetDeadline(time.Time{})
	// SSH channels lack SetDeadline. net.Pipe lets both drivers interrupt
	// handshakes and cancel reads without leaking a forwarding socket.
	local, proxy := net.Pipe()
	pump := func(dst, src net.Conn) {
		_, _ = io.Copy(dst, src)
		proxy.Close()
		client.Close()
	}
	go pump(proxy, remote)
	go pump(remote, proxy)
	return local, nil
}
