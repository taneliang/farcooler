let present: ((request: string) => string) | undefined

// The app installs wasm's existing view-model bridge; tests install the same Rust entry point.
export function useNeedsYouPresenter(bridge: (request: string) => string): void { present = bridge }

/// What an answer says when the runner didn't take it, in the core's words (crates/client answer_refusal.rs).
/// `agent` is who the answer was for (`claude`). Empty only where the core isn't loaded, and nothing is answered then.
export function answerRefusal(failure: { word: string; code?: string; what?: string }, runner: string, agent: string): string {
  const said = present?.(JSON.stringify({ schema: 1, answer_refusal: { ...failure, runner, agent } }))
  return said ? String((JSON.parse(said) as { answer_refusal?: string }).answer_refusal ?? '') : ''
}
