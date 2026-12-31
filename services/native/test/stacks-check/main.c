// The app's part, for test/main-stacks.test.mjs: a thread that is busy in a function of its own, then in a library's,
// then waits, and says what MainStacks.m saw of each stretch (ov-2287).
#include <errno.h>
#include <stdio.h>
#include <time.h>

#include "MainStacks.h"

int in_library(int (*over)(void));

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (double)t.tv_sec + (double)t.tv_nsec / 1e9;
}
static double until;
int over(void) { return now() >= until; }

__attribute__((noinline)) void lays_out_text(void) {
  volatile int sum = 0;
  while (!over())
    for (int i = 0; i < 100000; i++) sum += i;
}
__attribute__((noinline)) void draws_a_paragraph(void) {
  in_library(over);
  __asm__ volatile(""); // no tail call: it stays on the stack
}
static void waits(void) {
  struct timespec left = {0, 200000000};
  while (nanosleep(&left, &left) && errno == EINTR) {}
}

int main(void) {
  char line[2000], small[24];
  fc_stacks_start();
  double a = now();
  until = a + 0.2;
  lays_out_text();
  double b = now();
  until = b + 0.2;
  draws_a_paragraph();
  double c = now();
  waits();
  double d = now();
  fc_stacks_stop();
  double spans[][2] = {{a, b}, {b, c}, {c, d}, {d + 1, d + 2}};
  for (int i = 0; i < 4; i++) {
    fc_stacks_say(spans[i][0], spans[i][1], line, sizeof line);
    puts(line);
  }
  fc_stacks_say(a, d, small, sizeof small); // cut, and ended, where the room is
  puts(small);
  // A second move forgets the first.
  fc_stacks_start();
  fc_stacks_stop();
  fc_stacks_say(a, d, line, sizeof line);
  puts(line);
  return 0;
}
