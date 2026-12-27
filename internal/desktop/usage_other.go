//go:build !darwin && !linux && !windows

package desktop

func usage() (int64, int64, int64) { return -1, -1, -1 }
