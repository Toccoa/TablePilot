//go:build darwin || linux

package desktop

import "syscall"

func usage() (int64, int64, int64) {
	var r syscall.Rusage
	if syscall.Getrusage(syscall.RUSAGE_SELF, &r) != nil {
		return -1, -1, -1
	}
	return (r.Utime.Nano() + r.Stime.Nano()) / 1000, int64(r.Inblock), int64(r.Oublock)
}
