# Pegbar's identity

```identity
track: pegbar
accent: grease-pencil red (#e2643f)
surfaces: dark animation desk (#171410), raised panel (#211d17), sheet paper (#f2ecdd)
type: Iowan Old Style / Palatino book serif for the studio's voice; IBM Plex Mono / ui-monospace for frame numbers, keys and the sheet
signature: a metal peg bar with three punched holes above the light table, and an exposure sheet rendered as actual cream paper with ruled columns and red grease-pencil cue letters
voice: the words animators use at the desk — sheet, hold, slip, exposure, light table, rostrum — in plain, complete sentences
```

## Why this and not the default studio

Pegbar is not a layer tree with a dark theme. It is a stack of paper on a light table, and the
interface should feel like the desk before it feels like software. The room is warm near-black;
the paper and the exposure sheet are the only bright objects, so the eye goes to the drawing.
The accent is the red of a grease pencil: a mark, a note in the margin, a cue on the sheet — never
a gradient or a decorative glow.

The type is two faces. The serif gives the studio a voice that belongs to a drawing table rather
than a dashboard. The mono is the sheet's own hand: frame numbers, drawing numbers, keyboard caps,
times. No web fonts are loaded; both stacks are local, so the page needs nothing beyond `self`
under the product site's content security policy.

## The signature detail

Two things, used together, make a Pegbar screen recognisable:

1. **The peg bar.** Three cream holes cut into a dark metal strip sit directly above the paper.
   The wordmark carries the same three holes. Registration is the product's premise, so it is the
   first thing on the page.
2. **The exposure sheet as paper.** The panel on the right is cream, ruled in green, with frame
   numbers in mono, drawing numbers written once and held down the column with `‖`, and dialogue
   and sound cues in red grease-pencil letters (`D`, `S`, `M`, `N`). The current frame is marked
   with a `▶`, not only with a colour.

No other page in the estate has a ruled paper panel or a peg bar. That is the point.

## Voice

The voice is the vocabulary of the trade, written by someone who has timed a scene: **sheet**,
**hold**, **slip**, **exposure**, **light table**, **camera key**, **rostrum**. It avoids the
generic creative-app words: "canvas", "layers", "workspace", "assets", "workflow".

Do / don't pairs, taken from strings in the interface:

| Do | Don't |
|---|---|
| "One sheet is on the table." | "Welcome to your creative workspace!" |
| "Press N for the next sheet and draw the next pose." | "Add a new layer to keep building." |
| "Hold this drawing for 2 more frames." | "Extend the clip duration." |
| "Plane added; draw the background on it." | "Layer created successfully." |
| "Blank sheet. Put the pencil down and draw the first line." | "No content yet." |
| "The autosave could not be written. Use Save to keep a copy." | "Error: IDB transaction failed." |
| "The last session could not be opened (…), so the studio started a new film." | "Corrupt data." |
| "Saved 41203 bytes. Open the file to come back to it." | "Export successful!" |

Headlines are plain statements and labels, not two-beat punchlines. The studio's line is
"Draw on paper. Time it on the sheet." The exposure sheet is labelled in the singular because it
is one sheet, not a timeline. Errors say what happened, what survived and what to do next.

## What the pass preserved

The journey test ids, the engine boundary and the promises: the free tier still says exactly what
it allows, the licence panel says when this build has no public key, and Save still writes a real
`.pegbar` file. The identity is a surface and a vocabulary; it changed no behaviour.

## Later sessions

Read this file before changing the palette, the type or the copy. The accent is one red; the
surfaces are one desk and one paper; the sheet is the only ruled panel. If a new panel needs to
look important, give it a heading in mono and a rule, not a second accent.
