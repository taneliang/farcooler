// A vitest reporter for scripts/run-tests.mjs (ov-1786): what the JSON report leaves out.
//
// vitest's JSON report lists only the files that reached its state, and never the
// unhandled errors (its `success` counts failed suites and tests alone). When workerd
// dies mid-run ("Error running worker: Network connection lost", unhandled), vitest exits
// 1 with a report that may show one file and no failure at all, the other files never run.
// The gate must not forgive such a run on the strength of a per-test rerun, so this
// writes, beside the JSON report (`--outputFile.json=<path>`, to `<path>.facts.json`; an
// environment variable does not reach a reporter in vitest's process):
//
//   { specs: [every file the run was asked to run], finished: [those that finished],
//     unhandled: [the unhandled errors' messages], reason: 'passed' | 'failed' | 'interrupted',
//     messages: { [file]: { [the JSON report's fullName]: [each error's message] } } }
//
// `messages` is there because the JSON report's failureMessages are each error's stack when it
// has one, and under vitest-pool-workers a test timeout's stack is 'Error: STACK_TRACE_ERROR'
// and frames: 'Test timed out in 30000ms' is only in its message.
import { writeFileSync } from 'node:fs'

export default class RunFactsReporter {
  specs = []
  out = null

  onInit(ctx) {
    const json = ctx.config.outputFile?.json ?? (typeof ctx.config.outputFile === 'string' ? ctx.config.outputFile : null)
    this.out = json ? `${json}.facts.json` : null
  }

  onTestRunStart(specifications) {
    this.specs = [...new Set(specifications.map((s) => s.moduleId))]
  }

  onTestRunEnd(testModules, unhandledErrors, reason) {
    if (!this.out) return
    const finished = [...new Set(testModules.filter((m) => ['passed', 'failed', 'skipped'].includes(m.state())).map((m) => m.moduleId))]
    const unhandled = (unhandledErrors ?? []).map((e) => String(e?.message ?? e))
    const messages = {}
    for (const m of testModules) {
      for (const t of m.children.allTests()) {
        const r = t.result()
        if (r.state !== 'failed') continue
        // The JSON report's fullName: every enclosing suite's name, then the test's, space-joined.
        const names = [t.task.name]
        for (let s = t.task.suite; s; s = s.suite) names.unshift(s.name)
        ;(messages[m.moduleId] ??= {})[names.join(' ')] = (r.errors ?? []).map((e) => String(e?.message ?? ''))
      }
    }
    writeFileSync(this.out, JSON.stringify({ specs: this.specs, finished, unhandled, reason, messages }))
  }
}
