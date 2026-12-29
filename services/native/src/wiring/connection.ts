/// The runner the screens read, and the store over it.

import { useEffect, useMemo } from 'react'

import { FcDevice } from '../../modules/fc-device'
import { remoteParts } from '../account/native'
import type { CoreValue } from '../core/CoreProvider'
import { nativeGlacier, type Felt } from '../glacier'
import { savePicture } from '../picture-file'
import { notices, told } from '../notices/native'
import { fixtureRunner, type Projected } from '../runner'
import { remoteSource } from '../runner/remote'
import { runnerSource, type RunnerSource } from '../runner/source'
import type { Remote } from './runner-in-use'
import { presence } from './presence'
import { note } from './test-log'

const felt = (what: Felt): void => FcDevice.feel?.(what)

export function useConnection(core: CoreValue, address: string | null, remote: Remote | null, projected: Projected) {
  // A real runner when the app was opened with one's address or the owner picked one, else the stand-in. Main's key starts this over for another.
  const at = remote?.id ?? null
  const source = useMemo((): RunnerSource | null => {
    const after = (run: () => void, ms: number) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }
    const log = note ?? undefined
    if (address) return runnerSource(address, { core, host: core.runner, fetch: (url, init) => fetch(url, init), after, presence, log })
    return remote ? remoteSource(remote.id, remote.ask, { ...remoteParts(remote.phone), core, host: core.runner, after, presence, log, notices, told, renews: remote.renews }) : null
  }, [address, at, core])
  const glacier = useMemo(() => nativeGlacier(source?.transport ?? fixtureRunner(projected), felt, savePicture), [source, projected])
  useEffect(() => () => { glacier.dispose(); source?.dispose() }, [glacier, source])
  useEffect(() => {
    if (!source) return
    const told = (): void => glacier.connected(source.status.state === 'live')
    told()
    return source.onStatus(told)
  }, [glacier, source])
  return { at, source, glacier }
}
