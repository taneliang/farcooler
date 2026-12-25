/// A question is Material's alert dialog, by Compose. React Native's own is the older AppCompat one, which stands in if
/// this fails to draw.
///
/// Unlike an alert of iOS's it is ours to close, so it stays while it is being tried, and goes with its page's tab. Its
/// words and buttons are its names to TalkBack.

import { AlertDialog, Host, Text, TextButton } from '@expo/ui/jetpack-compose'
import { testID } from '@expo/ui/jetpack-compose/modifiers'
import type { ReactNode } from 'react'
import { StyleSheet } from 'react-native'

import { useTheme } from '../shared/theme'
import { AskAlert, saidIn } from './alert'
import type { Question } from './form'
import { useOnShow } from './on-show'
import { SystemPart } from './system-part'

export function Ask(props: Question): ReactNode {
  return <SystemPart of="AlertDialog" instead={<AskAlert {...props} />}><Dialog {...props} /></SystemPart>
}

function Dialog({ title, dismiss, primary, destructive, disabled, busy, failed, onClose, onSubmit, id, ...said }: Question): ReactNode {
  const t = useTheme()
  if (!useOnShow()) return null
  const rest = saidIn(said)
  return (
    <Host style={styles.none}>
      <AlertDialog onDismissRequest={onClose} modifiers={[testID(id)]}>
        <AlertDialog.Title><Text>{title}</Text></AlertDialog.Title>
        <AlertDialog.Text>
          {/* One text, so that TalkBack reads why it failed first. */}
          <Text>{failed ? <Text color={t.dangerText}>{rest ? `${failed}\n\n` : failed}</Text> : ''}{rest}</Text>
        </AlertDialog.Text>
        {primary !== null && (
          <AlertDialog.ConfirmButton>
            <TextButton onClick={onSubmit} enabled={!disabled && !busy} colors={{ contentColor: destructive ? t.dangerText : t.accentText }} modifiers={[testID(`${id}-primary`)]}><Text>{primary}</Text></TextButton>
          </AlertDialog.ConfirmButton>
        )}
        <AlertDialog.DismissButton>
          <TextButton onClick={onClose} colors={{ contentColor: t.accentText }} modifiers={[testID(`${id}-dismiss`)]}><Text>{dismiss}</Text></TextButton>
        </AlertDialog.DismissButton>
      </AlertDialog>
    </Host>
  )
}

// The dialog is a window of its own: nothing is drawn where it is asked.
const styles = StyleSheet.create({ none: { position: 'absolute', width: 0, height: 0 } })
