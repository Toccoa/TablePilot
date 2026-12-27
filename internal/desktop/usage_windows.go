package desktop

import "golang.org/x/sys/windows"

func usage() (int64, int64, int64) {
	var c, e, k, u windows.Filetime
	if windows.GetProcessTimes(windows.CurrentProcess(), &c, &e, &k, &u) != nil {
		return -1, -1, -1
	}
	ticks := func(f windows.Filetime) int64 { return int64(f.HighDateTime)<<32 + int64(f.LowDateTime) }
	return (ticks(k) + ticks(u)) / 10, -1, -1
}
