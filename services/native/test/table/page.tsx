/// A conversation with a table in it, in a browser (ov-2268), for table-page.test.mjs: the app's own thread rows, with
/// the message in the owner's picture and every other Markdown part the web draws. `#parts` shows the second of these.
/// react-native-web draws it: it is not a phone.

import { createRoot } from 'react-dom/client'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { RowBody, stylesFor, Words } from '../../src/screens/thread-parts'
import { useTheme } from '../../src/shared/theme'

/// The reply in the picture the owner sent (Dec 30).
const REPLY = `**For the real Mac app, I agree: Sparkle is the better choice, and it's now the plan on ov-2264.** I only suggested TestFlight for the iPad version, because an iPad app can't be installed from a normal download.

| | TestFlight | Sparkle |
|---|---|---|
| **Speed** | Waits for Apple to process each build | You can update as soon as our build is signed and Apple's automatic malware check (notarization) passes |
| **Expiry** | Builds stop working after 90 days | Never expires |
| **Setup** | Already works for the iPhone app | The old Mac app's certificate and update key are still in GitHub |

**One thing to prove first:** the new Mac app is built from the iPhone code using Apple's Mac Catalyst, and I don't think Sparkle supports that directly.`

const PARTS = `## Every part

1. Numbered, with a [link](https://example.com/a)
   - nested, with \`code\`
     1. and deeper
2. Second

- [ ] Not done yet
- [x] Done
- ~~Struck out~~ and *slanted*

> A quote
>
> > and one inside it
> - with a list

---

\`\`\`
cargo test -p farcooler-client
\`\`\``

const WIDE = `| Ticket | Where it is | Who has it | Started | Last heard from | Link |
|---|---|---|---:|---|---|
| ov-2268 | In progress, on its branch | \`claude-sonnet\` | 10:00 | a minute ago | [the branch](https://example.com/b) |`

const row = (id: string, text: string): Entity<'row'> => ({ id, kind: 'prose', text }) as unknown as Entity<'row'>

function Page() {
  const theme = useTheme(), styles = stylesFor(theme)
  const parts = location.hash === '#parts'
  const said = (words: string) => <View style={styles.turnRow}><View style={styles.turn}><Text style={styles.turnText}>{words}</Text></View></View>
  const reply = (id: string, text: string) => <View style={styles.row} testID={id}><RowBody row={row(id, text)} terminal={null} styles={styles} /></View>
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.bgPanel }}>
      <View testID="column" style={{ width: '100%', maxWidth: 600, alignSelf: 'center' }}>
        {parts ? <>
          {reply('parts', PARTS)}
          {reply('wide', WIDE)}
          <View style={styles.row} testID="ticket"><Words text={'A ticket’s own words:\n\n| What | Now |\n|---|---|\n| A table | is **drawn** |'} /></View>
        </> : <>
          {said('Why use TestFlight as opposed to sparkle')}
          {reply('owner', REPLY)}
          {said('Oh okay that’s fine then please carry on')}
        </>}
      </View>
    </ScrollView>
  )
}

document.body.style.margin = '0'
const root = document.body.appendChild(document.createElement('div'))
root.style.cssText = 'display:flex;height:100vh'
createRoot(root).render(<SafeAreaProvider><Page /></SafeAreaProvider>)
