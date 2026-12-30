/// The component's side of the two link calls that keep a topic as the runner has it (runner/link.ts's `bridgedLink`),
/// each on its session's `runnerLink`. Apart from dom/GlacierCore so the Node tests run it as it is.

import type { PushLink, RunnerEvent } from '@farcooler/glacier-core/protocol/push'
import type { Topic } from '@farcooler/glacier-core/protocol/messages'

export function linkReads(linkOf: (id: number) => PushLink) {
  return {
    async linkRead(arg: string) {
      const { link, topic } = JSON.parse(arg) as { link: number; topic: Topic }
      return await linkOf(link).read(topic)
    },
    async linkMoves(arg: string) {
      const { link, topic, event } = JSON.parse(arg) as { link: number; topic: Topic; event: RunnerEvent }
      return linkOf(link).moves?.(topic, event) ?? false
    },
  }
}
