/// The orchestrator pane's words, copied once from the core's (crates/client
/// glacier_thread.rs `words()`, as `glacierWords` gives them) for every harness
/// that draws the pane; of `refused`, the ones about files.

import type { ThreadWords } from '../../src/client/glacier/app'

export const THREAD_WORDS: ThreadWords = {
  attach: 'Attach files',
  attachFrom: { camera: 'Camera', files: 'Files', photos: 'Photos' },
  attached: 'Files to send',
  composer: 'Message the orchestrator',
  retry: 'Retry',
  drop: 'Drop files to attach',
  files: {
    actual: 'Actual size',
    close: 'Close',
    download: 'Download',
    failed: 'Couldn’t load this file. It may have moved or changed since it was sent.',
    fit: 'Fit to window',
    load: 'Load image ({size})',
    loading: 'Loading…',
    open: 'Open {name} at full size',
    retry: 'Try again',
    tooLarge: 'Too large to download here',
  },
  firstRun: {
    asks: [
      'Plan this week from the open tickets',
      'Write a ticket from an idea',
      'What landed on main this week?',
    ],
    intro: 'I\'m the orchestrator for this workspace. I plan tickets, start an agent on each, and land their work on main when the gate passes.',
    prompt: 'Ask me anything, or start with one of these.',
  },
  noOrchestrator: 'The orchestrator starts with this workspace\'s first ticket.',
  notSent: 'Not sent. The words are still in the box.',
  older: 'Earlier messages',
  quiet: { one: '{what}, {time}', many: '{n} {what}, {time}', mixed: 'updates' },
  openLanding: 'Open on Landings',
  openOnNeeds: 'Open on Needs you',
  refused: {
    file: 'One of the files didn’t reach the runner, so nothing was sent.',
    unreadable: 'That file couldn’t be read, so it wasn’t attached.',
    runner_too_old: 'This runner needs a newer Far Cooler to take that. Update it, then try again.',
    image_too_large: 'That image is too large to send. Use a smaller one.',
    images_too_large: 'These images are too large to send together. Send fewer or smaller ones.',
    images: 'A message takes at most 10 images.',
    file_too_large: 'That file is too large to send. Files up to 16 MB work.',
    files_too_large: 'These files are too large to send together. Send fewer or smaller ones.',
    files: 'A message takes at most 10 files.',
    'images:command': 'A slash command can’t carry images. Send it without them.',
    'files:command': 'A slash command can’t carry files. Send it without them.',
  },
  remove: 'Remove {name}',
  reply: 'Reply…',
  send: 'Send',
  stop: 'Stop',
  thread: 'Conversation with the orchestrator',
}
