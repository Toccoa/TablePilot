//go:build cgo

package desktop

/*
#include <libproc.h>
#include <AvailabilityMacros.h>
#include <sys/resource.h>
#include <mach/mach_time.h>
#include <unistd.h>

typedef struct {
 uint64_t read, write, runnable, pageWait, pCore;
 int detailed;
} tail_usage;

static int tail_self(tail_usage *out, mach_timebase_info_data_t *base) {
 if (mach_timebase_info(base) != KERN_SUCCESS) return -1;
 // Older SDKs advertise V6 but do not declare ri_page_wait_time_mach.
 // The V4 counters below cover the metrics shown in the desktop app.
#if defined(RUSAGE_INFO_V6) && __MAC_OS_X_VERSION_MAX_ALLOWED >= 270200
 struct rusage_info_v6 info = {0};
 if (proc_pid_rusage(getpid(), RUSAGE_INFO_V6, (rusage_info_t *)&info)==0) {
  out->read=info.ri_diskio_bytesread;
  out->write=info.ri_diskio_byteswritten;
  out->runnable=info.ri_runnable_time;
  out->pageWait=info.ri_page_wait_time_mach;
  out->pCore=info.ri_user_ptime+info.ri_system_ptime;
  out->detailed=1;
  return 0;
 }
#endif
 struct rusage_info_v4 fallback = {0};
 if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&fallback)!=0) return -1;
 out->read=fallback.ri_diskio_bytesread;
 out->write=fallback.ri_diskio_byteswritten;
 out->runnable=fallback.ri_runnable_time;
 return 0;
}
*/
import "C"

// Process totals only. Darwin getrusage block counts can stay zero even
// when uncached reads are charged to the process by proc_pid_rusage.
func nativeTail() (read, write, runnableUS, pageWaitUS, pCoreUS int64) {
	var info C.tail_usage
	var base C.mach_timebase_info_data_t
	if C.tail_self(&info, &base) != 0 || base.denom == 0 {
		return -1, -1, -1, -1, -1
	}
	us := func(t C.uint64_t) int64 { return int64(float64(t) * float64(base.numer) / float64(base.denom) / 1000) }
	pageWaitUS, pCoreUS = -1, -1
	if info.detailed != 0 {
		pageWaitUS, pCoreUS = us(info.pageWait), us(info.pCore)
	}
	return int64(info.read), int64(info.write), us(info.runnable), pageWaitUS, pCoreUS
}
