//go:build !darwin || !cgo

package desktop

func nativeTail() (int64, int64, int64, int64, int64) {
	return -1, -1, -1, -1, -1
}
