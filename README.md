# Background Machine

A website that turns a script into a living video backdrop.

Paste a script. A pixel colony grows one step per word, seeded from the script
itself — same script, same organism, every time. Different script, never the
same twice. Mark a word with *asterisks* and the colony erupts when it lands.

Pick 9:16 for a reel, go fullscreen, record the screen. That recording is the
video bed. Space plays, `r` restarts, `f` goes fullscreen.

The simulation and the picture run on separate clocks. One deterministic step per
word drives the colony; a `requestAnimationFrame` loop eases every cell in and out
on its own timeline and deals the cells of a single step across that word's
duration. So the recording catches motion rather than a slideshow. The grid is a
fixed number of cells wide, not a fixed pixel size, so going fullscreen scales the
same organism up instead of restarting it.

Colours come from the script by default — the seed picks one of eight two-tone
palettes. The strip of eight chips overrides that in one click, and the **Ground**
and **Squares** pickers take any colour at all; either way the colony keeps
growing through the change rather than starting over. **Auto** hands the choice
back to the script.
**Grain** sets how many cells span the frame, from 22 chunky blocks to 96 fine
ones; a word puts down proportionally more cells at finer grain, so the picture
fills at the same pace either way.

No build step, no framework, no dependencies. Open `index.html`.

Inspired by the generated pixel art on Groq's blog, which gives every post its
own pattern. This adds the missing dimension: time.
