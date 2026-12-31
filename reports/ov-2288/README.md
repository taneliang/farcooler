# What the Mac's second pictures showed (ov-2288)

The pictures are from CI run 52918220370, on ov-2280's branch (dbc41259a). **Nothing below has been seen on a Mac**,
and no Swift was compiled. The next `mac` run of native.yml is the proof.

| Fault | Cause | Change |
| --- | --- | --- |
| Allow and Deny past the card | React Native's layout (Yoga) works out a percentage `flexBasis` once and keeps it. The answers stayed as wide as at launch: about 655 points at 900 and at 1280. | Answers are given a `width`. |
| "Needs you" over the rows at 900 | The sticky head was drawn down by the header's height. The exact path isn't proven from here. | No head sticks on a Mac. |
| No name over an opened item; the window named for the ticket | In the Mac's idiom the system takes a column's bar into the window's toolbar, and its title becomes the window's, which draws none. | Each bar keeps iPadOS's style (`preferredBehavioralStyle = .pad`). |
| `{"n":0}` at the top left | The slide check took every link for its own. | It reads only `slide` links. |
| The job red | The window named for the ticket (the row above) failed Needs you's three widths. | As above, and only the refusals an unsigned app must get pass. |

The first row was checked against the Yoga that React Native 0.88.2 ships, built on Linux: a 100% basis laid out at 656
stays 656 when the parent becomes 296, and a 100% width becomes 296.

## What the next run must show

- The pictures of Needs you: the buttons inside the card, and the ticket's name in a bar over its column.
- Each list's own bar is now in its column, with its title, so the header looks as on an iPad. Check the traffic
  lights and the sidebar against it.
- The Board at 900: the heading above its rows. Its heads now scroll away with their rows.
