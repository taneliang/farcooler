/// The runner the screens read, and the store over it.

import { useEffect, useLayoutEffect, useMemo } from 'react'

import { FcDevice } from '../../modules/fc-device'
import { remoteParts } from '../account/native'
import type { CoreValue } from '../core/CoreProvider'
import { keepDrafts } from '../drafts/native'
import { nativeGlacier, type Felt } from '../glacier'
import { readAgain, restore, type KeptLists } from '../kept/lists'
import { vault } from '../kept/native'
import { savePicture } from '../picture-file'
import { notices, told } from '../notices/native'
import { fixtureRunner, type Projected } from '../runner'
import { remoteSource } from '../runner/remote'
import { lookWhileFront } from '../runner/link'
import { runnerSource, type RunnerSource } from '../runner/source'
import type { Remote } from './runner-in-use'
import { presence } from './presence'
import { note } from './test-log'

const felt = (what: Felt): void => FcDevice.feel?.(what)

/// `kept`: the lists this launch opens with, for the account's runner (kept.ts).
export function useConnection(core: CoreValue, address: string | null, remote: Remote | null, projected: Projected, kept: KeptLists | null) {
  // A real runner when the app was opened with one's address or the owner picked one, else the stand-in. Main's key starts this over for another.
  const at = remote?.id ?? null
  const source = useMemo((): RunnerSource | null => {
    const after = (run: () => void, ms: number) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }
    const log = note ?? undefined
    if (address) return runnerSource(address, { core, host: core.runner, fetch: (url, init) => fetch(url, init), after, presence, log })
    return remote ? remoteSource(remote.id, remote.ask, { ...remoteParts(remote.phone), core, host: core.runner, after, presence, log, notices, told, renews: remote.renews, before: kept ?? undefined, refused: () => vault.forget(remote.id) }) : null
  }, [address, at, core])
  const glacier = useMemo(() => {
    const made = nativeGlacier(source?.transport ?? fixtureRunner(projected), felt, savePicture)
    if (at !== null && kept) restore(made.store, kept)
    return made
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, projected])
  // An unfinished message is the account's runner's (ov-2209): the stand-in's and a link's are not kept. Before the
  // screens draw, so a box never shows empty first.
  useLayoutEffect(() => at === null ? undefined : keepDrafts(at, glacier.store), [at, glacier])
  useEffect(() => () => { glacier.dispose(); source?.dispose() }, [glacier, source])
  useEffect(() => source ? lookWhileFront(core, () => source.link, presence.away, (run, ms) => { const timer = setInterval(run, ms); return () => clearInterval(timer) }) : undefined, [source, core])
  useEffect(() => {
    if (at !== null && kept && source) return readAgain(topic => glacier.sync.want(topic), key => glacier.store.release(key), kept, source)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glacier, source])
  useEffect(() => {
    if (!source) return
    const told = (): void => glacier.connected(source.status.state === 'live')
    told()
    return source.onStatus(told)
  }, [glacier, source])
  return { at, source, glacier }
}
