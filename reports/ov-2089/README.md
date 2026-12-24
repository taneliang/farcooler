# ov-2089: colors, type, corners and spacing from each system

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". The values follow
[ov-2088's table](../ov-2088/README.md).

**In short**

- **Needs you, the Board, the ticket page and Landings changed together**, light and dark, with the orchestrator and the app's smaller screens.
- **The neutrals are the system's.** The app takes only our accent, amber, green, diffs and spacing from `tokens.css`.
- **The header has no color of ours.** Lists scroll under iOS's, which is Liquid Glass on iOS 26. Before that it has the material of iOS's own bars.
- **System text size, bold text and increased contrast are followed** on iPhone and Android.
- **The web looks as it did.** It keeps `tokens.css`.

**None of this has run on a phone, a Simulator or an emulator.** This computer has none. [What only a device can show](#what-only-a-device-can-show) lists what
that leaves open.

![Five screens in iOS's look, light over dark](ios.png)

![The same five in Material's look, light over dark](android.png)

These are drawn in Chrome from the published colors, by `scripts/shell-shots.mjs`. The colors and the layout are right. The typeface, the header and the tab bar are not a phone's.

## What each part is

| Part | iPhone and iPad | Android |
|---|---|---|
| Page, card, sheet | Grouped backgrounds; secondary background for a sheet | `surface`, `surfaceContainer`, `surfaceContainerHigh` |
| Fields, tab tracks, second buttons | `tertiarySystemFill` | `surfaceContainerHighest` |
| Words | `label`, `secondaryLabel` | `onSurface`, `onSurfaceVariant` |
| Asks, done, failed | The system's orange, green and red | Our amber and green, Material's `error` |
| What is read | Body, 17 on 22 | Body Large, 16 on 24 |
| Buttons, cards, sheets | Round ends, 26, 34 (12, 10, 14 before iOS 26) | Round ends, 12, 28 |
| Least touch size | 44 | 48 |
| Page margin | 16 | 16, and 24 on a tablet |

On Android 12 and later the palette comes from the person's wallpaper. Before that it is Material's baseline.

## Our accent's contrast

`test/system-look.test.mjs` holds the accent to every ground it can be on. Each number is the lowest over all of them.

| | Accent words | A filled button against its ground | A button's own words |
|---|---|---|---|
| Must be | 4.5 | 3 | 4.5 |
| iOS, light | 4.52 | 3.94 | 5.49 |
| iOS, dark | 5.15 | 4.18 | 6.04 |
| Android, light | 4.86 | 4.23 | 5.49 |
| Android, dark | 5.84 | 4.74 | 6.04 |

- **With more contrast asked for**, the accent becomes its stronger step. Its words are then at least 7:1 on a page, a card or a sheet.
- **Android's numbers hold for any wallpaper.** Material fixes how light each ground is, whatever its hue.
- **iOS's come from published values**, not from a phone. No published list was found for its fills with Increase Contrast on, so the test uses the standard ones there.
- **iOS's own quiet words and red are below 4.5:1 on some grounds.** They are Apple's colors, used as Apple uses them. Increase Contrast strengthens them.

## How the settings are followed

- **Text size.** Each size on iOS is one of its text styles, so it grows by that style's own curve. Android scales every size. Board rows grow with the text.
- **Bold text.** React Native draws both systems' own fonts, which follow it. On Android the app's screen restarts to do so.
- **Increased contrast.** iOS switches every color by itself. On Android the app reads high contrast text directly. The contrast slider has no direct reading, so the app
  tells it from the palette: the quiet words stand further from the page than the standard setting ever puts them.

## Choices the ticket left open

- **State colors are the system's on iOS and ours on Android.** ov-2088's table says so, and Material has no amber or green.
- **The large iOS title is left to ov-2091**, which takes the headers.
- **Screens with their own fixed top stay below the header on iOS:** the Board and the ticket page. Needs you, Landings and Account scroll under it.
- **Needs you's notes stay below the header on iOS, above the list.** They say that an answer was refused, or that a question was answered elsewhere. While one
  shows, the list starts under it and no longer passes under the header. They don't scroll with the list, so a person part way down still sees them.
- **The offer to renew a key (ov-2115) stays below the header on iOS too**, above the screen. With one of Needs you's notes under it, the header's height is left once.
- **The line that says the runner isn't connected (ov-2111) stays below the header on iOS**, above the list, by the same rule. Its Connect is the app's
  own second button, a filled gray shape in place of an outline, so it has each system's corners. The window's one accent button is still the question's.
- **The sheet of choices and the files waiting beside a message (ov-2112) take the same values**: each system's text sizes, corners, touch size and margin.
- **A landing opened from elsewhere is placed by the app's own sums.** React Native's own jump doesn't know iOS's header lies over the list, and left
  a landing near the top behind it. The list now goes back to rest for one of those, and a landing behind the header counts as out of view.
- **On an Android tablet, the 24 margin is on both sides.** Landings' times and a ticket's title, Terminal and Changes end where the rest does.
  `shell-shots.mjs --look android` draws tablets with it and measures it.
- **An icon takes the size and weight of our text beside it**, by ov-2090's rule. A ticket's ⋯ is in the system's header, so the system places it on iOS.
- **A ticket's Terminal and Changes keep the web's colors.** They are the web client's own pages inside the app, so their background differs slightly from the page around them.
- **On a wide page, a landing's reason is cut only when it and the title don't both fit.** Then the title keeps the room of its own words, up to about half the row.

## What only a device can show

1. The header's glass on iOS 26, with a list passing under it, and that each list starts just below it. iPhone Duo and iPad too. On Needs you, also with a note showing:
   the note is just below the header, its button can be pressed, and the list starts right under it. When the note comes or goes, no row is left hidden or gap left open. The same with the offer to renew a key, alone and over a note, and with the line that
   says the runner isn't connected, on Needs you and Landings.
2. The header on iOS 18 or earlier: rows passing under it are blurred and the title stays readable, light and dark. The material shows at the top of a list too.
3. Landings, opened from the orchestrator's line for a landing, on iOS: one of the first rows is below the header, and one far down is in view.
4. The keyboard on the ticket page: the message box should sit right on it. A test holds the arithmetic, with the header's height counted on both systems; a phone shows the real heights and the motion.
5. iOS's real colors with Increase Contrast, the fills above all.
6. A wallpaper's palette on Android 12 and later, and that it changes when the wallpaper does and the app is opened again.
7. Android's contrast slider at medium and high: the accent should darken in light mode and lighten in dark.
8. Bold Text turned on while the app is open on iOS. React Native keeps fonts it has made, so words may change only after the app is restarted.
9. The largest accessibility text sizes on all four screens. On iOS an icon grows by one factor and its words by their own style's curve, so the two may differ a little there.
10. The Board's scrolling speed. Each piece of text on iOS is now one component more.
11. Landings on an iPad or Android tablet: a waiting row's reason is whole beside its title, and the title is drawn once.
