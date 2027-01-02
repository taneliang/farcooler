# ov-2343: one head, with titles, search and the chat's buttons on one edge

**Not seen on a device yet.** This was written on Linux, with no Swift compiler: the Swift has not been compiled or run,
and there are no "after" pictures. Two runs of native.yml give both, and measure the edges:

- **Duo:** `shell_shots` on. `FrameTests.swift` measures the Board's title, search field and first row in every pose,
  and fails over a point apart.
- **Mac:** `mac` on. `mac-shoot.mjs` measures the Board at 900, 1280 and 1920, and an opened ticket's title against the line
  under it. It fails over a point apart, on a large title, and on a search field whose height changes with the width.

Before: [the edges](../ov-2283/shots/04-edges.jpg), [the chat's head](../ov-2283/shots/02-chat-head.jpg),
[the Mac's bars](../ov-2283/shots/06-mac-bars.jpg).

## What changed

- **The chat's head** asks for iOS's `hard` scroll edge effect (`ScrollEdge.swift`). The likely cause of the gap: Apple's
  soft effect takes the shape of the labels, glass and controls in the bar, and React Native's words are none of those, so
  there was nothing between the two buttons. The conversation still runs behind it. The message box keeps the soft one.
- **Edges** (`TitleEdge.swift`): after the bar has laid out, the title and the search field are read where they landed, and
  their margins moved by the difference.
- **Mac:** no large titles, and titles lead at every width.

## Look at in the runs

- Whether nothing is read between the two buttons, light and dark. No walk judges this: it is for the eye, on the pictures.
  If rows still show, the hard effect isn't taking the bar's frame on that system.
- Whether the search field moves at all. UIKit may not honor a search bar's margins; the walks say so if it doesn't.
- The Mac walk takes pictures in one look only. Dark is for a Mac at hand.
- iPhone and iPad: `ios-shoot.mjs`'s other sizes are for a Mac at hand, and run the same measure.
