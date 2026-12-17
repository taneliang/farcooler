/// review-check.mjs's page: the review on a ticket's Changes tab
/// (ticket-review.ts, ov-1757), over a scripted runner's real answers. The
/// tab is the URL's, as the ticket page keeps it.

import { mountTicketReview } from '../../src/client/ticket-review'
import { WorkflowSessionPort } from '../../src/client/workflow-session'

const call = async (args: unknown): Promise<string> => {
  const response = await fetch('/board-rpc', { method: 'POST', body: JSON.stringify(args) })
  if (response.ok) return await response.text()
  const error = await response.json()
  throw Object.assign(new Error(error.error), error)
}
const runner = {
  web_review: (workspace: string, task: string, request: string) => call({ method: 'review', workspace, task, request: JSON.parse(request) }),
  workflow_call: (method: string, args: string) => call({ method, args: JSON.parse(args) }),
}
const params = () => new URL(location.href).searchParams
let shown: { dispose(): void } | null = null

function show(): void {
  shown?.dispose()
  const { workspace, ticket, tab } = Object.fromEntries(params())
  shown = mountTicketReview(document.getElementById('changes')!, {
    workspace, ticket, files: tab === 'files', links: { files: 'Files', changes: 'Changes', loading: 'Loading…' },
    toTab(to) {
      const url = new URL(location.href)
      url.searchParams.set('tab', to)
      history.pushState({ depth: 1 }, '', url)
      show()
    },
  }, {
    current: () => runner,
    workflow: new WorkflowSessionPort(() => ({ account: 'fixture', host: 'canary', session: runner as never }), localStorage),
    openWorkflow: () => {},
    approvalResult: raw => JSON.parse(raw).receipt.result.Ok !== undefined ? 'Approval accepted' : 'Approval refused',
    failure: error => error.what === 'review_stale' ? 'The candidate or diff changed. Refresh before continuing.' : error.message,
    storageKey: 'fixture-review:',
  })
}
show()
