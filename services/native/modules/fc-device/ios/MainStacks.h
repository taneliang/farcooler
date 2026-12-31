// What the main thread was busy with in a move's longest frames (ov-2287), for a test build's walk (Frames.swift). A
// frame that is late says only that the thread didn't come to it. So meanwhile the thread's stack is taken every few
// milliseconds, by a signal another thread sends it, and each sample says when it was. MainStacks.m has it, in C, so
// that it is tried with no Mac (test/main-stacks.test.mjs).

#ifndef FC_MAIN_STACKS_H
#define FC_MAIN_STACKS_H

#include <stddef.h>

/// Begins taking the stack of the thread that calls, which is the main one. What an earlier run took is forgotten.
void fc_stacks_start(void);
/// Ends it. What was taken is kept until the next start.
void fc_stacks_stop(void);
/// Of the samples taken after `from` and up to `to`, in seconds on the clock that CACurrentMediaTime reads, writes one
/// line into `into`: how many, and where they were, most first. A place is the function on top with its library, then
/// the nearest function under it that is the app's own, its frameworks' and so React Native's among them. Call only once
/// stopped.
void fc_stacks_say(double from, double to, char *into, size_t size);

#endif
