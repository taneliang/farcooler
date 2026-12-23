/// Waits for `test` to be true, looking again until it is: a slow computer
/// takes longer and nothing else. It fails, saying `what`, only when the state
/// never comes. A test that nothing happens waits for the work that could have
/// done it to end, and then looks.
export async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms
  while (!test()) {
    if (Date.now() > end) throw new Error(`${what}: not in ${ms} ms`)
    await new Promise(done => setTimeout(done, 1))
  }
}
