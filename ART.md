# Art assets

**Status: delivered and wired in.** All 12 assets below were rendered, processed
by `npm run art -- "<source folder>" --sheet` and now live in `public/sprites/`.
The pixel font is `public/fonts/pixel.woff2` (Press Start 2P, pulled from npm).

Keep this file for regenerating or replacing any single asset: re-render from
its prompt, drop the new JPEG in the source folder under the same filename, and
re-run `npm run art`. The filename→asset map is at the top of `scripts/art.mjs`.

Sources may be JPEG on green screen with a frame and grid overlay — the script
handles all three. Two things it cannot fix, so get them right in the prompt:
the subject must not touch the image border, and it must not be the same
saturated green as the screen.

**Repeat this direction sentence in every prompt** (the image model has no memory
of the other assets — this is the same rule the studio's own toolbook teaches):

> Kairosoft Game Dev Story style, 16-bit pixel art, crisp hard pixels, no
> anti-aliasing, no gradients, limited 24-colour palette of warm tans and
> desaturated blues, thin dark navy outline (#241f33), flat lighting, top-down
> 3/4 office view, transparent background.

Everything must be **exact pixel dimensions** — the stage is a fixed 512×384
grid and nothing scales independently.

---

## 1. Staff sprite sheet — `public/sprites/staff.png` · 192×64

Six 32×32 characters, seated at a desk **seen from behind**, in one row; a second
row of the same six with arms raised one pixel (the typing frame).

> [direction] A row of six office workers seated at desks seen from directly
> behind, only the back of the head, shoulders and both arms visible, each 32×32
> pixels, transparent background, one character per cell, no desk drawn. Left to
> right: dark-haired producer in a navy shirt, brown-haired designer in a pink
> shirt, red-haired artist in a green shirt, black-haired modeller in an orange
> shirt, purple-haired sound engineer in a charcoal shirt, black-haired
> programmer in a cream shirt.

## 2. Portrait faces — `public/sprites/faces.png` · 96×16

The same six characters, 16×16 each, **front-facing head and shoulders**, for the
dialogue-box portrait and the four release-day critics.

> [direction] Six 16×16 front-facing chibi portrait heads in a single row,
> shoulders visible, large simple eyes, transparent background, same six
> characters and colours as the staff sheet.

## 3. Desk + monitor — `public/sprites/desk.png` · 76×40

> [direction] A single office desk seen from a top-down 3/4 angle, 76×18 pixels
> of desk in warm oak with a darker front edge, and above it a 28×20 pixel
> CRT monitor seen from behind showing only its grey plastic back and cable.
> Transparent background, nothing else in frame.

## 4. Floor tile — `public/sprites/floor.png` · 32×32, seamless

> [direction] A seamless tiling 32×32 office carpet tile, warm tan chequerboard
> of two close shades, subtle woven speckle, no outline, tiles perfectly on all
> four edges.

## 5. Wall strip — `public/sprites/wall.png` · 384×70

> [direction] An office back wall strip 384×70 pixels, pale blue-grey painted
> wall with a darker skirting board along the bottom 6 pixels, flat, no
> furniture, no windows.

## 6. Furniture — one file each, transparent background

| file | size | prompt subject |
|---|---|---|
| `window.png` | 62×40 | office window, blue sky above a green hedge, white frame with one central mullion |
| `plant.png` | 22×30 | potted office plant, terracotta pot, three broad green leaves |
| `sofa.png` | 46×24 | two-seat office sofa, blue-grey fabric, seen from top-down 3/4 |
| `shelf.png` | 54×44 | wooden bookshelf with three shelves of coloured game boxes |
| `clock.png` | 18×18 | round white wall clock with dark hands |

## 7. UI panel frame — `public/sprites/panel.png` · 48×48 (9-slice)

> [direction] A 48×48 nine-slice UI panel frame, cream parchment fill, 2px dark
> navy outer border, 1px white inner highlight on the top and left edges and a
> tan shadow on the bottom and right, corners 8×8 pixels, centre area flat cream.

## 8. Title screen — `public/sprites/title.png` · 512×384

> [direction] A night city skyline behind an office tower, deep blue to purple
> vertical gradient sky in banded pixel dithering, dark building silhouettes with
> scattered lit yellow windows, an empty area in the upper third for a logo and
> an empty area in the lower third for a menu. Exactly 512×384 pixels.

## 9. Point bubbles — `public/sprites/points.png` · 80×16

Four 20×16 rounded badges, the Kairosoft signature. Colour order matters:

> [direction] Four small rounded rectangular badges in a row, each 20×16 pixels,
> 2px dark navy outline, flat fill, no text: blue #4a7fd4, green #4fb04f, pink
> #e87ab0, orange #e8963c.

## 10. Font — `public/fonts/pixel.woff2`  ✅ done

**Press Start 2P**, SIL Open Font License. Installed from npm rather than
downloaded: `@fontsource/press-start-2p`, then
`files/press-start-2p-latin-400-normal.woff2` copied to `public/fonts/pixel.woff2`.

## Animation frames (next batch)

What moves right now is done in CSS with no extra art: an idle breathing sway,
a fast typing bob while a desk works, a frustrated shake when a desk is
blocked, `z` drifting up from idle desks, confetti + everyone jumping on
release day, and an intern who patrols the back of the office forever doing
nothing. That is the ceiling for pretending — real frames are what make it
funny.

**Same direction sentence as above, plus:** every sheet is a single horizontal
row, one frame per cell, transparent background, characters seen **from behind
and seated** (matching `staff.png`) unless the row says otherwise.

### A. Staff pose sheet — `public/sprites/staff-poses.png` · 32×32 cells

Six characters × the poses below is too many to render at once, so do **one row
per pose, all six characters left to right**, same order as `staff.png`
(navy producer, pink designer, green artist, orange modeller, grey/purple
sound engineer, cream coder). One file per pose row:

| file | 
|---|
| `pose-type-a.png`, `pose-type-b.png` — hands on keyboard, then hands raised 2px, elbows out |
| `pose-cheer.png` — both arms straight up, head tilted back |
| `pose-slump.png` — head down on the desk, arms dangling |
| `pose-panic.png` — both hands clutching the sides of the head |
| `pose-coffee.png` — one arm raised holding a mug to the (unseen) mouth |

> [direction] A row of six office workers seated at desks seen from directly
> behind, 32×32 pixels each, transparent background, no desk drawn, **both arms
> raised straight up in celebration**, same six characters and shirt colours as
> the staff sheet.  ← swap the bold clause per pose

### B. Walk cycle — `public/sprites/walk.png` · 4 frames, 32×32

For the intern, who currently slides along like a chess piece.

> [direction] A four-frame side-view walk cycle of one office worker in a green
> shirt with red hair, 32×32 pixels per frame in a single row, facing right,
> contact / passing / contact / passing poses, transparent background.

### C. Status icons — `public/sprites/icons.png` · 8 frames, 16×16

Float above a worker's head; these carry most of the comedy.

> [direction] Eight 16×16 pixel-art status icons in a row, transparent
> background, thick dark navy outline, flat fills: a yellow lightbulb, a blue
> sweat drop, a red exclamation mark, a white question mark, a grey skull, a
> pink heart, a green up-arrow, a small brown coffee cup with steam.

### D. Effects — `public/sprites/fx.png` · 6 frames, 16×16

> [direction] A six-frame pixel-art sparkle burst animation, 16×16 per frame in
> one row, starting as a single bright point and expanding into a four-pointed
> star then fading to scattered dots, warm gold, transparent background.

### E. Set pieces — one-offs, for the funny beats

| file | size | prompt subject |
|---|---|---|
| `cat.png` | 4×(24×16) | a fat orange tabby walking left to right, four-frame cycle, side view |
| `printer-fire.png` | 2×(28×28) | an office printer with flames licking out of the paper tray, two flicker frames |
| `pizza.png` | 24×16 | an open pizza box with three slices missing, top-down 3/4 |
| `whiteboard-doodle.png` | 70×42 | a whiteboard covered in a chaotic burndown chart going straight up |

Wire-in points, once the files exist: pose sheets swap `background-image` on
`.chr` per state (the `.working` / `.stuck` / `.party` classes already exist),
`icons.png` mounts where `.zzz` currently sits, `fx.png` replaces the `.pt`
point-bubble burst, and the cat/pizza/printer are timed props for the room.

## Still outstanding

Only #8, the **title screen background** (`public/sprites/title.png`, 512×384),
was never rendered — the title screen currently uses a CSS gradient skyline,
which looks fine but is the one place real art would still help.

---

## Sound

Separate pipeline, ElevenLabs, `npm run sfx` (`--force` to redo). Six UI
effects plus a 45s loopable theme, written to `public/audio/`. Prompts live in
`scripts/sfx.mjs` — they describe the *sound*, never the event that caused it,
which is the same rule the studio's own toolbook teaches its staff.
