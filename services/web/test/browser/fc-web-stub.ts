// What the capture harnesses need of the wasm core, when the page can't load
// it: the runner screens' words (crates/client `enroll_view`), for the ones drawn.
export function enrollWords(say: string): string {
  const what = JSON.parse(say)
  switch (what.say) {
    case 'last_heard':
      return 'Last heard from 3 hours ago'
    case 'set_up':
      return 'Set Up'
    default:
      return what.say
  }
}
