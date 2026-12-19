/// The sentence for a Stop the runner didn't take, on a ticket's Activity and a
/// terminal's page. Ported from AgentKit, so the browser says what the Mac did.
export function stopFailure(word: string, runner: string): string {
  if (word === 'runner_too_old') return `${runner} needs a newer Far Cooler to stop a turn from here. Update it, then try again.`
  if (word === 'refused') return 'The agent didn’t stop. It may be showing a dialog only the terminal can answer.'
  return `Stop didn’t reach ${runner}. Try again.`
}
