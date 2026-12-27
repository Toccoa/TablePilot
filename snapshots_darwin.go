//go:build smoke && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fblocks
#cgo LDFLAGS: -framework WebKit -framework AppKit
#import <WebKit/WebKit.h>
static WKWebView *web(NSView *view){
 if([view isKindOfClass:WKWebView.class])return (WKWebView*)view;
 for(NSView *sub in view.subviews){ WKWebView *found=web(sub);if(found)return found; }
 return nil;
}
static void capture(int index){
 dispatch_async(dispatch_get_main_queue(), ^{
  for(NSWindow *window in NSApp.windows){
    WKWebView *v=web(window.contentView);
    if(!v)continue;
    WKSnapshotConfiguration *config=[WKSnapshotConfiguration new];
    config.snapshotWidth=@(620);
    [v takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError* error){
     if(error||!image)return;
     NSBitmapImageRep *bitmap=[NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
     NSData *png=[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
     [png writeToFile:[NSString stringWithFormat:@"build/window-%d.png",index] atomically:YES];
    }];
    [config release];
    return;
  }
 });
}
*/
import "C"

// Only the content of the local fixture WebView is captured.
func (p *Probe) Snapshot(index int) {
	if (p.Stage() == "explorer" && index == 37) || (p.Stage() == "prism" && index == 38) || (p.Stage() == "spark" && index == 38) || (p.Stage() == "harbor" && index == 35) || (p.Stage() == "storage" && index == 36) || (p.Stage() == "aurora" && index == 33) || (p.Stage() == "machine" && index == 34) {
		C.capture(C.int(index))
		return
	}
	if p.Stage() == "MySQL" && index == 30 || p.Stage() == "PostgreSQL" && index == 31 {
		C.capture(C.int(index))
		return
	}
	if (p.Stage() == "harbor" || p.Stage() == "prism" || p.Stage() == "spark" || p.Stage() == "orbit" || p.Stage() == "storage" || p.Stage() == "atelier" || p.Stage() == "explorer" || p.Stage() == "snippets" || p.Stage() == "panes" || p.Stage() == "objects") && index >= 0 && index < 33 {
		C.capture(C.int(index))
	}
}
