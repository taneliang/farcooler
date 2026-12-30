# ov-2242: where the app differs from its navigation model

The model is [docs/app-navigation.md](../../docs/app-navigation.md), and its code
`services/glacier-core/src/select/navigation.ts`. No screen changed in this ticket.
These are the differences on Dec 30, 2026, read from the code and not seen on a
device. Files are under `services/native/src/` unless they say otherwise.

## Workspaces and the chat

| Today | The model | Where |
| --- | --- | --- |
| There is no Workspaces screen. A menu on the Board and the pane changes the workspace | Workspaces is the first level: a list of chats | `screens/Spaces.tsx`, `wiring/pane.tsx`, `wiring/screens/board.tsx` |
| The orchestrator is a tab, a docked pane on wide windows, or the second column while nothing is open | It is the Chat level, or over the work from the strip. Never a tab or column in Work | `wiring/tab-names.ts`, `wiring/tabs.tsx`, `wiring/shell.tsx`, `wiring/columns.tsx`, `shared/Frame.tsx`, `services/glacier-core/src/select/layout.ts` (`dock`, `paneMode`) |
| The app opens on Needs you, and so does a newly picked runner | It opens on the last workspace's chat | `wiring/tabs.tsx` (`initialRouteName`), `wiring/linking.ts` (`connected`) |
| The chat has no full screen | A button or swipe, and the choice is kept | `wiring/shell.tsx` |
| A phone that remembers no workspace opens the runner's first | Workspaces shows | `runner/link.ts` (`take`) |
| One runner at a time. Another starts the app over | Workspaces has every runner's, once the app can read several | `wiring/runner-in-use.ts`, `App.tsx` (`Main`'s key) |
| "Main · farcooler", from the core's `workspace_labels` | "farcooler", with a second line only where two are alike. The runner's answer has the label but not the repository's name, which `workspace-names.ts` needs | `runner/link.ts` (`Space`), `crates/web/src/wire.rs` (`workspaces`), `crates/client/src/work_view.rs` |

## Work

| Today | The model | Where |
| --- | --- | --- |
| Needs you lists every workspace's questions, and its badge counts them all | One workspace's. Workspaces has the other counts | `shared/Needs.tsx`, `services/glacier-core/src/select/needs.ts` (`needLines`) and `agents.ts` (`needCount`), `wiring/tabs.tsx` |
| Needs you, Landings and Home don't say whose they are. Only the Board does | Each list does | `wiring/screens/needs.tsx`, `landings.tsx`, `home.tsx` |
| The tabs' pages aren't a workspace's: after a switch, a ticket of the last one stays open beside the new one's Board | Each workspace has its own place and items | `wiring/place.ts`, `wiring/columns.tsx`, `wiring/tabs.tsx` |
| The Board's tab and search go on into the next workspace, and the chat is made anew at its newest line | Each workspace keeps its own | `wiring/screens/board.tsx`, `wiring/pane.tsx` (`conversationOf`'s key) |
| Each tab is a stack, and any tab can hold a ticket, with Back to what was under it | One open item for each list. A link goes to the thing's own list, and Back goes up | `wiring/stack.ts`, `App.tsx` (`tabPages`), `wiring/place.ts` (`openTicket`), `links.ts` (`addressPaths`) |
| A question has a page of its own, with a link to its ticket | A ticket's question opens the ticket, with the question at the top | `wiring/screens/needs.tsx` (`needScreen`), `wiring/opening.ts` (`openNeed`), `screens/TicketScreen.tsx` |
| On a phone a question or a landing opens inside its list | It opens its page | `shared/Needs.tsx`, `shared/Landings.tsx` (`beside`) |
| A landing of one ticket has its own page | It opens the ticket, at its landing | `wiring/screens/landings.tsx`, `wiring/opening.ts` (`onOpenLanding`), `shared/Ticket.tsx` |
| With two columns and nothing waiting, Needs you lists agents and landings, which open beside it | It is empty, with "Nothing opened" beside it | `screens/Meanwhile.tsx`, `wiring/screens/needs.tsx` |
| There is no strip, and no Ask | Both are on every Work screen | none yet |
| Android's Back on a list goes to Needs you, and leaves the app from there | It goes to the chat, then Workspaces, and leaves from there | `wiring/place.ts` (`leaves`), `wiring/tabs.tsx` (`backBehavior`) |

## Questions, links and notifications

| Today | The model | Where |
| --- | --- | --- |
| The chat draws every question of its workspace, with its answers | A ticket's is one line that opens it. Only the orchestrator's own is asked there. A question doesn't say yet that it is the orchestrator's | `services/glacier-core/src/select/thread.ts`, `screens/thread-parts.tsx` (`Question`), `wiring/question.ts`, `services/glacier-core/src/protocol/wire-types.ts` (`Need`) |
| The app's links name no workspace | Each names one | `links.ts` (`linkPaths`), `wiring/linking.ts` |
| A notification for a question opens Needs you on it. A landing or a red main opens the Board | The question's ticket in its workspace. A landing opens Landings, at that landing | `notices/shown.ts` (`goes`), `wiring/notices.ts` |
| Questions from several workspaces open the one list | They have no one list, so each notification should be about one workspace. Until then: Workspaces | `notices/shown.ts` (`workspaceOf`) |
| A notification for a workspace the runner doesn't name leaves the app where it is | Workspaces shows | `runner/link.ts` (`show`) |

## For the ticket that moves the app over

- The model holds places and ids. The caller tells it what waits (`needsNow`), which
  workspaces there are (`workspacesNow`) and what has gone (`gone`), from the store.
- A read of what waits takes time. Note `opens` as it begins and give it to `needsNow`,
  so a question opened meanwhile from its notification isn't taken as gone.
- While a runner hasn't named its workspaces, wait before calling `follow`: a
  workspace the model doesn't know is taken as gone.
- The sketch's **+**, which starts a workspace, is no part of this model.
- `docs/workspaces.md` calls Needs you one list over every workspace. That stays true
  of the web and the command line, and stops being true of the app.
