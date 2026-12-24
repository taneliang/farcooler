# ov-2112: attach a photo or a file to a message, in the app

The orchestrator's message box and a ticket's have a **+**. It offers *Choose photos* and *Choose files*, the system's own pickers. What is
chosen waits above the box, by name, each with a ✕. It needs a new TestFlight build: the pickers are native code.

| Choose | Waiting | Refused |
|---|---|---|
| ![](shots/390-attach-03-attach-files.png) | ![](shots/390-attach-08-the-files-by-name.png) | ![](shots/390-attach-31-why-it-was-refused.png) |

On iPhone Duo: [folded](shots/folded-attach-13-why-it-was-refused.png), [open](shots/open-attach-12-why-it-was-refused.png).

## What was proved, on Linux

`app-walk.mjs`'s `attach` flow, at 390 px and at iPhone Duo folded and open: the app's own code through react-native-web, over WebRTC and SSH to
a real runner, with the real `claude` against a stand-in model. At each size, at both boxes:

- a photo and two files were chosen, each shown by name, and one was taken out;
- a 16 MB + 1 byte file was refused with "That file is too large to send. Files up to 16 MB work.", and the text and the other files stayed;
- Send: the model's request had the picture, and the text file (1.7 MB, and 2 MB at the ticket) was on the runner byte for byte.

The wait for the refusal (3 to 10 s) is mostly the test handing the browser 16 MB. The app refuses by size, without reading.

`services/native/test/uploads.test.mjs` tests the bridge: every byte in order, two messages at once, an upload that stops half way, and the limits.

## Only a phone can show

1. The photo picker and the file picker open after the sheet closes, over each box, and closing one changes nothing.
2. A screenshot arrives as a PNG, and a camera photo as a JPEG the agent can read.
3. A photo that is only in iCloud, with no network, says "That file couldn't be read, so it wasn't attached."
4. A 16 MB file is sent over the phone's own network, and the app stays usable while it goes.
5. Apple accepts the upload with the three usage texts in `app.json`.

## Left as it was

- The web's ticket box still takes no files; the ticket is the app's. Its orchestrator and terminal boxes do.
- With no agent on a ticket the box adds a note, which can't hold files, so it has no +. Files still waiting as an agent stops hold the note back, and say so.
- No camera choice, and what waits is shown by name, not as a picture.
