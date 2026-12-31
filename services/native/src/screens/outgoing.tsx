/// A message of the person's that the thread has no row of yet (ov-2236): a bubble from the moment it leaves the box, with
/// what became of it under it, as Messages and Google Messages have it. Sending, then Delivered once the runner has it, and
/// the thread's own row takes its place. One that failed stays, and a tap sends it again; one that may have arrived asks
/// first, so nothing is sent twice unasked. Edit takes a failed one back into the box, and one that may have arrived has
/// Remove too, as nothing but the person can tell that it did (glacier-core's sync/arrivals.ts).
///
/// One that a draft in the agent's own box kept out (ov-2235) has the ways past it: send that first, or put it aside. Each
/// asks once, in a sheet with that draft's words, as they can be longer than an alert holds.

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'

import { waysPast, type Asked, type Posting, type Way } from '@farcooler/glacier-core/select/compose'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { failedAmong, outgoingOf, waitsIn } from '@farcooler/glacier-core/select/outgoing'
import { overAsks, type ThreadWords } from '@farcooler/glacier-core/select/thread'
import { WAITING } from '../account/words'
import { ASK_AGAIN, ASK_REMOVE, DELIVERED, EDIT, REMOVE, saysOutgoing, SENDING } from '../drafts/words'
import { Icon } from '../icons/Icon'
import { Selectable } from '../shared/selectable'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { MAYBE_SENT } from '../shared/words'
import { Ask } from './ask'
import { Form } from './form'
import type { KeptListHandle } from './kept-list'
import { KitButton } from './kit-button'
import { Sheet } from './sheet'

type Again = Pick<Posting<unknown>, 'draftKey' | 'again' | 'takeBack' | 'remove' | 'past'>

export function OutgoingBubble({ id, posting, refused, over, bubble, said }: {
  id: string; posting: Again
  /// The core's sentence for each word a message is refused with.
  refused?: Readonly<Record<string, string>>
  over?: ThreadWords['over']
  /// The look of a person's words in this thread.
  bubble: StyleProp<ViewStyle>; said: StyleProp<TextStyle>
}): ReactNode {
  const s = stylesFor(useTheme())
  const { draftKey, again, takeBack, remove, past } = posting
  const [asks, setAsks] = useState<'again' | 'remove' | Asked | null>(null)
  const [looking, setLooking] = useState<Way | null>(null)
  const message = useSelector(useMemo(() => outgoingOf(draftKey, id), [draftKey, id]))
  // They go one at a time, so while one waits for the connection so do those behind it (ov-2239).
  const waits = useSelector(useMemo(() => waitsIn(draftKey), [draftKey]))
  if (!message) return null
  const { text, files = [], dropped = [], state } = message
  const names = [...files.map(({ name }) => name), ...dropped]
  const drawn = (
    <>
      {!!text && <View style={bubble}>{state === 'failed' ? <Text style={said}>{text}</Text> : <Selectable style={said}>{text}</Selectable>}</View>}
      {names.map((name, i) => <View key={i} style={s.file}><Icon of="paperclip" like={s.fileText} /><Text style={[s.fileText, s.shrinks]} numberOfLines={1} ellipsizeMode="middle">{name}</Text></View>)}
    </>
  )
  if (state !== 'failed') return <View style={s.row} testID="outgoing">{drawn}<State said={state === 'sent' ? DELIVERED : waits ? WAITING : SENDING} /></View>
  const says = saysOutgoing(message, refused)
  const ways = past && over && !dropped.length ? waysPast(message.why) : []
  // The ways past need their reason, also on one that may have arrived the first time.
  const why = ways.length ? refused?.[message.why!] ?? says.why : says.why
  // Its files went with the app, so it goes back to the box, which says which to attach again.
  // What became of it is its last line, with Edit: over a keyboard a conversation can be two lines tall, and rests at its foot.
  const retry = dropped.length ? () => takeBack(id) : again && (() => { if (message.unsure) setAsks('again'); else again(id) })
  const pick = async (how: Way): Promise<void> => {
    setLooking(how)
    const found = await past!.look(id, how).finally(() => setLooking(null))
    if (found === 'clear') retry?.()
    else if (found) setAsks(found)
  }
  const asked = asks && typeof asks === 'object' && over ? overAsks(asks, over) : null
  return (
    <View style={s.row} testID="outgoing">
      <Pressable onPress={retry ?? undefined} disabled={!retry} accessibilityRole="button" accessibilityLabel={[text, ...names, says.state, why].filter(Boolean).join('. ')} accessibilityHint={says.hint}
        style={({ pressed }) => [s.failed, pressed && s.pressed]} testID="outgoing-again">
        <View style={s.beside}>
          <View style={s.held}>{drawn}</View>
          <Icon of="circle-alert" like={s.mark} />
        </View>
        {why && <Text style={s.why}>{why}</Text>}
      </Pressable>
      {!!ways.length && (
        <View style={s.ways}>
          {ways.map(how => <KitButton key={how} variant="secondary" label={over![how]} busy={looking === how} disabled={!!looking} onPress={() => void pick(how)} />)}
        </View>
      )}
      <View style={s.foot}>
        {!dropped.length && <Pressable onPress={() => takeBack(id)} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [s.edit, pressed && s.pressed]}><Text style={s.editText}>{EDIT}</Text></Pressable>}
        {message.unsure && <Pressable onPress={() => setAsks('remove')} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [s.edit, pressed && s.pressed]}><Text style={s.editText}>{REMOVE}</Text></Pressable>}
        <Text style={s.failedText} accessibilityRole="alert" onPress={retry ?? undefined}>{says.state}. <Text style={s.hint}>{says.hint}</Text></Text>
      </View>
      {asked && typeof asks === 'object' && (
        <Sheet open onClose={() => setAsks(null)}>
          <Form id="outgoing-over" title={asked.ask} about={asks!.words ?? undefined} text={message.unsure ? MAYBE_SENT : undefined} primary={asked.yes} dismiss={over!.cancel}
            onClose={() => setAsks(null)} onSubmit={() => { setAsks(null); past?.go(id, asks!) }} />
        </Sheet>
      )}
      {asks === 'again' && <Ask id="outgoing-ask" title={ASK_AGAIN.title} text={MAYBE_SENT} primary={ASK_AGAIN.yes} dismiss={ASK_AGAIN.no} onClose={() => setAsks(null)} onSubmit={() => { setAsks(null); again?.(id) }} />}
      {asks === 'remove' && <Ask id="outgoing-remove" title={ASK_REMOVE.title} text={ASK_REMOVE.text} primary={ASK_REMOVE.yes} dismiss={ASK_REMOVE.no} destructive onClose={() => setAsks(null)} onSubmit={() => { setAsks(null); remove(id) }} />}
    </View>
  )
}

/// What became of a message, under it.
export function State({ said }: { said: string }): ReactNode {
  return <Text style={stylesFor(useTheme()).state} accessibilityLiveRegion="polite" testID="outgoing-state">{said}</Text>
}

/// A list goes to its newest line as the person sends something, wherever they were reading, and to one that fails as it does.
export function useNewest(list: RefObject<KeptListHandle | null>, newestFirst: readonly string[]): void {
  const last = newestFirst.find(line => line.startsWith('out:'))
  const was = useRef(last)
  useEffect(() => {
    // One that goes leaves an older one last: only a new one is newer than all that were there.
    if (last && last !== was.current && !seen.has(last)) list.current?.goTo(0)
    if (last) seen.add(last)
    was.current = last
  }, [list, last])
  const failed = useSelector(useMemo(() => failedAmong(newestFirst), [newestFirst]))
  const had = useRef(failed)
  useEffect(() => {
    const before = had.current.split('\n'), line = failed.split('\n').find(each => each && !before.includes(each))
    had.current = failed
    if (line) list.current?.show(line)
  }, [list, failed])
}
const seen = new Set<string>()

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  row: { paddingHorizontal: t.edge, paddingVertical: space['2'], alignItems: 'flex-end', gap: space['1'] },
  failed: { alignSelf: 'stretch', alignItems: 'flex-end', gap: space['1'] },
  pressed: { opacity: 0.6 },
  beside: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: space['2'] },
  held: { flex: 1, alignItems: 'flex-end', gap: space['1'] },
  mark: { fontSize: 20, color: t.dangerText },
  state: { ...t.type.small, color: t.textMuted, alignSelf: 'flex-end' },
  /// A whole touch tall, with some of it over what is above and below.
  foot: { alignSelf: 'stretch', minHeight: t.touch, marginVertical: -space['2'], flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space['3'] },
  ways: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space['2'] },
  failedText: { ...t.type.small, color: t.dangerText, textAlign: 'right', flexShrink: 1 },
  hint: { color: t.textMuted },
  why: { ...t.type.small, color: t.textMuted, textAlign: 'right' },
  edit: { minHeight: t.touch, justifyContent: 'center' },
  editText: { ...t.type.detail, color: t.accentText },
  file: { flexDirection: 'row', alignItems: 'center', gap: space['2'], maxWidth: '100%', paddingHorizontal: space['3'], paddingVertical: space['2'], borderRadius: t.radius.code, backgroundColor: t.bgCard },
  fileText: { ...t.type.detail, color: t.text },
  shrinks: { flexShrink: 1 },
})
