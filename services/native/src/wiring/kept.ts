/// The last lists, around a launch (ov-2207): read before the first screen
/// draws, and written down as the runner tells them (kept/lists.ts).

import { useEffect, useState } from 'react'
import { AppState, Platform } from 'react-native'

import { phoneNow } from '../account/native'
import type { nativeGlacier } from '../glacier'
import { keeper, readKept, type KeptLists } from '../kept/lists'
import { vault } from '../kept/native'
import type { RunnerSource } from '../runner/source'

/// Only an iPhone keeps lists. There the vault's key is given out only while the phone is unlocked;
/// expo-secure-store has no such setting on Android, where nothing is kept until the key can be held that way.
const KEEPS = Platform.OS === 'ios'

/// A read that hasn't answered by now holds the app up no longer.
const READ_MS = 700

async function read(runner: string): Promise<KeptLists | null> {
  const phone = phoneNow()
  // Only for a runner the account's pins still name.
  if (!phone?.runner(runner)) return null
  const text = await vault.read(phone.account.id, runner)
  return text === null ? null : readKept(text)
}

/// What was kept of `runner`'s lists: undefined while it is read, null when there is none. No runner has none.
/// `key` is the app's start-over key (runner-in-use.ts): each start reads the disk again, so nothing held from an
/// earlier one is drawn after a Sign Out or a delete.
export function useKept(runner: string | null, key: string): KeptLists | null | undefined {
  const [kept, setKept] = useState<{ key: string; lists: KeptLists | null } | null>(null)
  useEffect(() => {
    if (runner === null || !KEEPS) return
    let over = false
    const done = (lists: KeptLists | null): void => {
      if (over) return
      over = true
      setKept({ key, lists })
    }
    const late = setTimeout(() => done(null), READ_MS)
    read(runner).then(done, () => done(null))
    return () => {
      over = true
      clearTimeout(late)
      setKept(null)
    }
  }, [runner, key])
  if (runner === null || !KEEPS) return null
  return kept?.key === key ? kept.lists : undefined
}

/// Writes `runner`'s lists down while it is read, and as the app leaves the screen.
export function useKeeper(runner: string | null, source: RunnerSource | null, glacier: ReturnType<typeof nativeGlacier>, had: KeptLists | null): void {
  useEffect(() => {
    const phone = KEEPS ? phoneNow() : null
    if (runner === null || !source || !phone) return
    const account = phone.account.id
    // One file, the runner's on show: one removed while another is shown leaves none behind.
    vault.keepOnly([runner])
    const keeping = keeper({
      store: glacier.store, source, had,
      // Signed out since, or the runner's pin gone: nothing is written for it.
      write: text => { if (phoneNow()?.account.id === account && phoneNow()!.runner(runner)) void vault.write(account, runner, text) },
      forget: () => vault.forget(runner),
      now: () => Date.now(),
      after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    })
    const sub = AppState.addEventListener('change', state => { if (state !== 'active') keeping.flush() })
    return () => {
      sub.remove()
      keeping.stop()
    }
  }, [runner, source, glacier, had])
}
