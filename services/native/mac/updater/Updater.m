// The Mac app's updater (ov-2264): Sparkle, in a small bundle of the Mac's own code that the app loads as it opens
// (modules/fc-device/ios/MacUpdates.swift). Sparkle is built for the Mac and not for Catalyst, so the app can't link it.
// This is the way Sparkle's documentation gives: https://sparkle-project.org/documentation/programmatic-setup/
//
// What it does is in the app's Info.plist (scripts/mac-app.mjs `updates`): it looks once a day, and installs nothing the
// person hasn't agreed to. scripts/mac-updater.sh builds it.
#import <AppKit/AppKit.h>
#import <Sparkle/Sparkle.h>

@interface FarCoolerUpdater : NSObject
@end

@implementation FarCoolerUpdater {
  SPUStandardUpdaterController *_controller;
}
- (void)start {
  _controller = [[SPUStandardUpdaterController alloc] initWithStartingUpdater:YES updaterDelegate:nil userDriverDelegate:nil];
}
- (void)check {
  [_controller checkForUpdates:nil];
}
@end
