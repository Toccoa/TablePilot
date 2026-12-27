//go:build smoke && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fblocks
#cgo LDFLAGS: -framework WebKit -framework AppKit
#import <WebKit/WebKit.h>
#import <libproc.h>
static long long rssForPID(int pid){
 struct proc_taskinfo info;
 if(pid<=0||proc_pidinfo(pid,PROC_PIDTASKINFO,0,&info,sizeof(info))!=sizeof(info))return -1;
 return info.pti_resident_size / 1024;
}
static WKWebView *testView(NSView *v){
 if([v isKindOfClass:WKWebView.class])return (WKWebView*)v;
 for(NSView *sub in v.subviews){WKWebView *child=testView(sub);if(child)return child;}
 return nil;
}
static void sampleViews(void){
 dispatch_async(dispatch_get_main_queue(), ^{
   int pids[8]={0},count=0;
   for(NSWindow *win in NSApp.windows){
     WKWebView *view=testView(win.contentView);
     // Test build only. Do not attribute unrelated system-wide WebKit processes.
     SEL selector=NSSelectorFromString(@"_webProcessIdentifier");
     if(!view||![view respondsToSelector:selector])continue;
     int (*readPID)(id, SEL)=(int (*)(id,SEL))[view methodForSelector:selector];
     int pid=readPID(view,selector);
     if(pid>0&&count<8)pids[count++]=pid;
   }
   printf("views,%lld,%lld,%d,%d,%lld,%d,%lld\n",(long long)([[NSDate date]timeIntervalSince1970]*1000),rssForPID(getpid()),count,pids[0],rssForPID(pids[0]),pids[1],rssForPID(pids[1]));
   fflush(stdout);
 });
}
*/
import "C"

func (p *Probe) WebMemory() {
	if p.Stage() == "longevity" {
		C.sampleViews()
	}
}
