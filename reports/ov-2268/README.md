# ov-2268: a Markdown table is drawn as a table

The app had its own small Markdown reader (`services/native/src/prose.ts`) with
no tables. It now reads through the web's parser (markdown-it, `markdown.ts`), so
one set of reading rules serves both.

## Pictures

The message in the owner's picture, folded (382 pt, the Duo's window less its
side column) and open (669 pt). These are react-native-web in Chrome
(`services/native/scripts/table-shots.mjs`), with iOS's colors. They are not from
a phone or a Simulator: fonts and line breaks will differ a little.

| | Light | Dark |
|---|---|---|
| Folded | ![](owner-folded-light.png) | ![](owner-folded-dark.png) |
| Open | ![](owner-open-light.png) | ![](owner-open-dark.png) |

Every other part: `parts-{folded,open}-{light,dark}.png`.

## Every Markdown part the web draws

| Part | Before, in the app | Now |
|---|---|---|
| Table | raw | rows and columns; scrolls sideways if too wide |
| Numbered and bulleted lists | drawn, numbers as typed | numbered from the list's start |
| Nested lists | flattened | indented |
| Task lists | raw `[ ]` (the web too) | a circle or a tick, said as Not done / Done (web: ☐ ☑) |
| Quotes | one level, bar on a `Text` (iOS doesn't draw it) | a bar each level, with lists and code inside |
| Horizontal rules | raw `---` | a line |
| Code blocks | drawn; indented (4 spaces) ones raw | both drawn |
| Strikethrough | raw `~~` | struck out |
| Headings | all one size | first two levels larger |
| Links, `<https://…>`, reference links | only `[words](address)` | all |
| Bold, italic, code, combined | not combined | combined |
| Line breaks in a paragraph | joined with a space | kept, as on the web |
| HTML | as written | as written |
| Images | only files the agent sent | unchanged; inside a table cell, the alt text, with the picture after the reply |

Ticket text: the Brief (intent, acceptance, constraints and the rest) and notes
are Markdown in the app. On the web, the intent and notes are too; its lists of
lines and criteria stay plain text. A quiet note stays plain on both.
A criterion's mark says Done or Open in the app, and its words are read as drawn.

## While a table arrives

A table is one from its first pipe: its second line is filled in until it comes,
so the header can gain columns but never turns back into words.

## Not checked

- VoiceOver, TalkBack and selection on a device or emulator. In Chrome each body
  cell's label is `Column: value`, the header cells are headings, and the text can
  be selected. A link in a cell stays reachable despite the cell's label by
  React Native's source: iOS adds an element for each link in a paragraph, and
  Android a virtual view for each, apart from the label.
- How it runs on a phone. `hermesc` compiles the Android bundle with the parser
  in it; it hasn't been run there.
- Selection is by cell (and by paragraph), not across a whole table.
