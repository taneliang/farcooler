// Folds, opens and turns iPhone Duo's Simulator (ov-2230). Neither simctl nor XCTest can in Xcode 27.1, so this sends what
// Xcode's Device Hub sends: a vendor-defined HID event, whose dictionary iOS reads as the hinge's angle or how the device
// is held. It runs inside the Simulator, by `simctl spawn`; scripts/ios-shoot.mjs calls it.
//
//   duo-pose fold <from degrees> <to degrees>     0 is closed, 180 flat
//   duo-pose hold portrait|landscape-left|landscape-right|pud
//
// Private interfaces, so a later Xcode may end this: the pictures it is for are then said to be missing, and the rest
// are taken. The event was worked out by github.com/artemnovichkov/hinge and github.com/skarol/duoctl (MIT).

#include <CoreFoundation/CoreFoundation.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct __IOHIDEvent *IOHIDEventRef;
typedef struct __IOHIDEventSystemClient *IOHIDEventSystemClientRef;
extern IOHIDEventSystemClientRef IOHIDEventSystemClientCreateWithType(CFAllocatorRef, int, CFDictionaryRef);
extern void IOHIDEventSystemClientDispatchEvent(IOHIDEventSystemClientRef, IOHIDEventRef);
extern IOHIDEventRef IOHIDEventCreateVendorDefinedEvent(CFAllocatorRef, uint64_t time, uint32_t page, uint32_t usage,
                                                        uint32_t version, const uint8_t *data, CFIndex length, uint32_t options);
extern CFDataRef IOCFSerialize(CFTypeRef, CFOptionFlags);

static void post(IOHIDEventSystemClientRef client, CFStringRef source, CFStringRef type, CFTypeRef value) {
  // Its name differs between versions of the Simulator. The value is absolute, so both may take it.
  const CFStringRef providers[] = {CFSTR("com.apple.Virtualization.VirtualMachines"), CFSTR("com.apple.Virtualization")};
  for (int i = 0; i < 2; i++) {
    const void *keys[] = {CFSTR("provider"), CFSTR("source"), CFSTR("type"), CFSTR("value")};
    const void *values[] = {providers[i], source, type, value};
    CFDictionaryRef said = CFDictionaryCreate(NULL, keys, values, 4, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFDataRef data = IOCFSerialize(said, 1); // binary
    IOHIDEventRef event = IOHIDEventCreateVendorDefinedEvent(NULL, mach_absolute_time(), 0xFF61, 0x5B, 0,
                                                             CFDataGetBytePtr(data), CFDataGetLength(data), 0);
    IOHIDEventSystemClientDispatchEvent(client, event);
    CFRelease(event);
    CFRelease(data);
    CFRelease(said);
  }
}

int main(int argc, char **argv) {
  const int fold = argc == 4 && !strcmp(argv[1], "fold"), hold = argc == 3 && !strcmp(argv[1], "hold");
  if (!fold && !hold) {
    fprintf(stderr, "usage: duo-pose fold <from> <to> | hold <orientation>\n");
    return 64;
  }
  IOHIDEventSystemClientRef client = IOHIDEventSystemClientCreateWithType(NULL, 4, NULL); // a simple client
  if (!client) {
    fprintf(stderr, "duo-pose: no HID event system client\n");
    return 1;
  }
  if (hold) {
    CFStringRef way = CFStringCreateWithCString(NULL, argv[2], kCFStringEncodingUTF8);
    post(client, CFSTR("orientation-picker-control"), CFSTR("enum"), way);
    CFRelease(way);
  } else {
    // In small steps: iOS 27.1 stops changing displays after a hinge that jumps from one end to the other.
    const double from = atof(argv[2]), to = atof(argv[3]);
    for (int step = 1; step <= 30; step++) {
      const double angle = from + (to - from) * step / 30;
      CFNumberRef degrees = CFNumberCreate(NULL, kCFNumberDoubleType, &angle);
      post(client, CFSTR("hinge-slider-control"), CFSTR("range"), degrees);
      CFRelease(degrees);
      usleep(16000);
    }
  }
  usleep(200000); // events go out on their own time, and leaving at once can lose the last
  CFRelease(client);
  return 0;
}
