/// The sentence for a Stop the runner didn't take, on a ticket's Activity and a
/// terminal's page. Ported from AgentKit, so the browser says what the Mac did.
export function stopFailure(word: string, runner: string): string {
  if (word === 'runner_too_old') return `${runner} needs a newer Far Cooler to stop a turn from here. Update it, then try again.`
  if (UNREACHED.includes(word)) return `Stop didn’t reach ${runner}. Try again.`
  return 'The agent didn’t stop. It may be showing a dialog only the terminal can answer.'
}

/// The link's own words for a request that got no answer. Any other word is
/// the runner's refusal.
const UNREACHED: readonly string[] = Object.freeze(['closed', 'no_answer', 'timed_out', 'protocol', 'not_connected', 'unsupported'])
