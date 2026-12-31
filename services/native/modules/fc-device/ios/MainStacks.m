// See MainStacks.h. Plain C: it is a .m for the pod to take it (FcDevice.podspec). The signal's handler only walks the
// interrupted thread's own stack by its frame pointers, inside the stack's bounds, and reads the clock. Nothing there
// allocates or takes a lock. Names are looked up afterwards.

#ifndef _GNU_SOURCE
#define _GNU_SOURCE // Linux's dladdr, register names and pthread_getattr_np, for the test
#endif
#include <dlfcn.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#if defined(__APPLE__)
#include <sys/ucontext.h>
#else
#include <ucontext.h>
#endif

#include "MainStacks.h"

#define EVERY_NS 2000000 // 2 ms: some 25 samples of a 50 ms frame
#define SAMPLES 4096     // 8 s of them, past any move
#define DEPTH 96
#define PLACES 128
#define SAID 5

typedef struct {
  double at;
  int depth;
  uintptr_t pc[DEPTH];
} Sample;

static Sample *samples;
static volatile sig_atomic_t taking, taken;
static pthread_t target, sampler;
static uintptr_t low, high; // the target's stack

static double now(void) {
  struct timespec t;
#if defined(__APPLE__)
  clock_gettime(CLOCK_UPTIME_RAW, &t); // CACurrentMediaTime's, which stops while the machine sleeps
#else
  clock_gettime(CLOCK_MONOTONIC, &t);
#endif
  return (double)t.tv_sec + (double)t.tv_nsec / 1e9;
}

/// An address of code, without the signature an arm64e phone puts in its top bits.
static uintptr_t plain(uintptr_t address) {
#if defined(__APPLE__) && defined(__aarch64__)
  return address & 0x0000007fffffffffULL;
#else
  return address;
#endif
}

static void take(int signal, siginfo_t *info, void *context) {
  (void)signal;
  (void)info;
  if (!taking || taken >= SAMPLES || !pthread_equal(pthread_self(), target)) return;
  ucontext_t *u = context;
#if defined(__APPLE__) && defined(__aarch64__)
  uintptr_t pc = (uintptr_t)u->uc_mcontext->__ss.__pc, fp = (uintptr_t)u->uc_mcontext->__ss.__fp;
#elif defined(__APPLE__)
  uintptr_t pc = (uintptr_t)u->uc_mcontext->__ss.__rip, fp = (uintptr_t)u->uc_mcontext->__ss.__rbp;
#elif defined(__aarch64__)
  uintptr_t pc = (uintptr_t)u->uc_mcontext.pc, fp = (uintptr_t)u->uc_mcontext.regs[29];
#else
  uintptr_t pc = (uintptr_t)u->uc_mcontext.gregs[REG_RIP], fp = (uintptr_t)u->uc_mcontext.gregs[REG_RBP];
#endif
  Sample *sample = &samples[taken];
  sample->at = now();
  sample->pc[0] = plain(pc);
  int depth = 1;
  // Each frame is the one below's frame pointer and the address to return to, further up the stack each time.
  while (depth < DEPTH && fp >= low && fp + 2 * sizeof(uintptr_t) <= high && fp % sizeof(uintptr_t) == 0) {
    uintptr_t next = ((uintptr_t *)fp)[0], back = plain(((uintptr_t *)fp)[1]);
    if (!back) break;
    sample->pc[depth++] = back - 1; // inside the call, and not after it
    if (next <= fp) break;
    fp = next;
  }
  sample->depth = depth;
  taken = taken + 1;
}

static void *run(void *unused) {
  (void)unused;
  struct timespec wait = {0, EVERY_NS};
  while (taking) {
    pthread_kill(target, SIGUSR2);
    nanosleep(&wait, NULL);
  }
  return NULL;
}

void fc_stacks_start(void) {
  fc_stacks_stop();
  if (!samples && !(samples = calloc(SAMPLES, sizeof(Sample)))) return;
  target = pthread_self();
#if defined(__APPLE__)
  high = (uintptr_t)pthread_get_stackaddr_np(target);
  low = high - pthread_get_stacksize_np(target);
#else
  pthread_attr_t attributes;
  void *base;
  size_t size;
  if (pthread_getattr_np(target, &attributes)) return;
  pthread_attr_getstack(&attributes, &base, &size);
  pthread_attr_destroy(&attributes);
  low = (uintptr_t)base;
  high = low + size;
#endif
  // Stays in place: a signal still on its way after the stop must not end the app, as it would by default.
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_sigaction = take;
  action.sa_flags = SA_SIGINFO | SA_RESTART;
  sigemptyset(&action.sa_mask);
  if (sigaction(SIGUSR2, &action, NULL)) return;
  taken = 0;
  taking = 1;
  if (pthread_create(&sampler, NULL, run, NULL)) taking = 0;
}

void fc_stacks_stop(void) {
  if (!taking) return;
  taking = 0;
  pthread_join(sampler, NULL);
}

/// `function (library)` of an address, and whether it is in the app's own code: under the folder of the binary that
/// holds this file, so a framework the app carries counts too.
static int name(uintptr_t address, char *into, size_t size) {
  Dl_info found, own;
  if (!dladdr((void *)address, &found) || !found.dli_fname) {
    snprintf(into, size, "?");
    return 0;
  }
  const char *slash = strrchr(found.dli_fname, '/'), *library = slash ? slash + 1 : found.dli_fname;
  if (found.dli_sname) snprintf(into, size, "%.90s (%.40s)", found.dli_sname, library);
  else snprintf(into, size, "? (%.40s)", library);
  if (!dladdr((void *)&fc_stacks_say, &own) || !own.dli_fname) return 0;
  const char *end = strrchr(own.dli_fname, '/');
  return end && !strncmp(found.dli_fname, own.dli_fname, (size_t)(end - own.dli_fname + 1));
}

void fc_stacks_say(double from, double to, char *into, size_t size) {
  struct {
    char what[300];
    int count;
  } places[PLACES];
  int used = 0, all = 0;
  if (!size) return;
  for (int i = 0; i < taken; i++) {
    const Sample *sample = &samples[i];
    if (sample->at <= from || sample->at > to) continue;
    all++;
    char top[140], under[140], what[300];
    int own = name(sample->pc[0], top, sizeof top);
    snprintf(what, sizeof what, "%s", top);
    for (int d = 1; !own && d < sample->depth; d++) {
      if ((own = name(sample->pc[d], under, sizeof under))) snprintf(what, sizeof what, "%s in %s", top, under);
    }
    int at = 0;
    while (at < used && strcmp(places[at].what, what)) at++;
    if (at == used) {
      if (used == PLACES) continue;
      memcpy(places[used].what, what, sizeof what);
      places[used++].count = 0;
    }
    places[at].count++;
  }
  size_t length = (size_t)snprintf(into, size, "%d samples", all);
  for (int said = 0; said < SAID && length < size; said++) {
    int most = -1;
    for (int i = 0; i < used; i++) if (places[i].count && (most < 0 || places[i].count > places[most].count)) most = i;
    if (most < 0) break;
    length += (size_t)snprintf(into + length, size - length, "; %d of %s", places[most].count, places[most].what);
    places[most].count = 0;
  }
}
