# ov-2175: Landings' rows are 40 px on the web's wide screens

At 1024 and 1280 px a title that wraps now has lines of 16 px, not 17.55. Two of them and the 4 px over and under them
are 40, so the row stays 40 with nothing cut off. A phone's rows and the app's are as ov-2093 made them, and the walk is unchanged.

**Why the landing check didn't catch it.** It did run this walk for ov-2093, on b39440ca6: its output lists `walk-ticket page`
under "all that apply", and the step passed, because this computer's Noto Sans is narrower than CI's font and no title in the fixture wrapped.
So the file list (`scripts/landing_reach.py`) already covers this change, `glacier.css` and `landings-part.mjs` included, and I changed nothing in it.

With the DejaVu files in `services/web/test/stories/fonts` as the only fonts, the walk fails here as it did in CI: the same five
cases, 43 and 43.09 px. With the change all 30 cases pass in DejaVu and in this computer's own font.

**Left open.** The landing check still can't see a failure that only a wider font shows. Running the page walks with those
DejaVu files, as `stories-check.mjs` does, would close that. It changes every page walk, so it is a ticket of its own.
