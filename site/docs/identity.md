# Pegbar site identity

```identity
accent: #9f2f22
ink:    #1d1a16
type:   "Familjen Grotesk + Courier Prime"
motif:  "peg-registered sheets, exposure-sheet rules, red pencil marks"
voice:  "plain studio talk; the equipment does the explaining"
```

## Why this is Pegbar's world

Pegbar's buyer is an animator, and an animator's desk is paper, a peg bar, a light table and a
pencil. The page borrows those artifacts rather than the clean-SaaS surface: warm paper stock, a
graphite ink, a red pencil for marks and a light-table green for the drawings. The type pairing
does the same work. Familjen Grotesk has the compact confidence of a title card; Courier Prime is
the typewriter face of an exposure sheet and a call sheet.

The page is not a dark creative suite. It is a well-lit room with a sheet of paper on the desk.

## The signature detail

The hero is a peg-registered sheet with six drawings of a bouncing ball pinned across it, with
the onion-skin ghosts in red pencil and the hold written under each frame number. It is drawn as
inline SVG, so it stays sharp at every width and the page ships without a photograph of a product
that is still being made.

The same rule runs through the page: every price row is numbered in an exposure-sheet gutter, the
keyboard table is ruled like a timing sheet, and the section dividers carry a row of peg holes.
One motif, repeated as structure rather than decoration.

## Palette and type

| Token | Value | Use |
|---|---|---|
| paper | `#f4efe4` | the page |
| paper-2 | `#fbf8f0` | a sheet on the page |
| paper-3 | `#e8dfcc` | the stack behind a sheet |
| ink | `#1d1a16` | body and headings |
| muted | `#5d564a` | captions and secondary copy |
| accent | `#9f2f22` | red pencil: marks, links, the Pro row |
| table | `#cfe2d6` | light-table glass behind a drawing |

Contrast: ink on paper 15.1:1, muted on paper 6.3:1, paper-2 on accent 7.2:1. No information is
carried by colour alone; the Pro row is labelled and its button is a real link.

## Voice

Do:

- "A film is a stack of paper."
- "A hold is the same number down the column."
- "The whole film is twenty-four frames, one second."
- "Pixels come across as PNG. Timing comes across when you rebuild it on the exposure sheet."
- "There is one session cookie and no analytics cookies."

Don't:

- "Supercharge your animation workflow." (not this trade's words)
- "No subscriptions. Just art." (set-up-and-twist)
- "The future of animation is here." (a claim with nothing behind it)
- "Cancel any time. No contracts. No surprises." (three fragments saying one thing)
- "Coming soon", "on the roadmap" or a milestone code such as "Coming in M2" (say "Planned" and name the feature)

## Verification

- 1280 px and 380 px screenshots of all fifteen pages in `site/docs/`: the home page, getting started, the manual, switching, the eight pages under “What you can make”, terms, privacy and the 404 page.
- `npm run build` writes the static site, and the price is on the first screen and in the price table.
- The price table lists what the studio does now under “Included today” and names each unbuilt feature under “Planned”; a tier that is not on sale has no button. The hero and footer describe the browser studio.
- The studio pictures in `static/made/` are retaken from the built studio with `node tools/shots.mjs --app <url of app/dist>`.
- The built studio is mounted at `/app/` when `../app/dist` exists; the site CSP and the app CSP are separate rules in `_headers`.
- `~/.agents/skills/tools/copy-lint.sh --file` clean on every rendered page.
- No paragraph has a measure cap; the container is the only width limit.
