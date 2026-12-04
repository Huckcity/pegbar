// The price table, as data. A release updates this file; the page renders it without copy edits.
//
// "Included today" is what the studio does now, as the code enforces it: the engine's
// entitlements (crates/pegbar-core/src/licence.rs) and the export check in app/src/store.ts. The
// whole studio is free; a free export is at most FREE_LINES pixels high and carries the mark, and
// a Pro key takes the mark off and raises the limit to PRO_LINES. "Planned" is work that is not
// in the studio, named by what it is. A tier with `planned: true` is not on sale and has no
// button.
import { PRODUCT } from './config.mjs';

/** The tallest export each tier writes, in pixels. */
export const FREE_LINES = 720;
export const PRO_LINES = 2160;

export const TODAY = 'Included today';
export const PLANNED = 'Planned';

export const TIERS = [
  {
    n: '01',
    name: 'Free',
    price: PRODUCT.prices.free,
    unit: 'with no account',
    body: 'The whole studio in a browser tab, with no account and no time limit.',
    groups: [
      {
        label: TODAY,
        items: [
          'Every drawing tool: sixteen brushes, the eraser, Fill, the pencil, ink and paint channels, palettes and the brush editor',
          'The light table, the exposure sheet, planes and scenes',
          'Sound tracks, recording from the microphone, cues, lip-sync and captions',
          'A camera with keyed zooms, turns and pans',
          'Video on a reference plane, for rotoscoping',
          'Templates, the brush, palette and paper library, and packs',
          'Every export format: GIF, APNG, animated WebP, PNG sequence, sprite sheet with a JSON atlas, PSD, OpenRaster, WebM and MP4',
          'Imports: PNG, PSD, OpenRaster, a zip of PNG frames and video',
          'Publishing a film to a share link, with a place in the gallery if you want one',
          'Saving and reopening <code>.pegbar</code> project files, with autosave in the browser',
          `Exports up to ${FREE_LINES} pixels high, which is 1280 by 720 on the standard field, with a small “Made with Pegbar” mark`,
        ],
      },
      {
        label: PLANNED,
        items: ['Accounts, with films synced across devices'],
      },
    ],
    action: `<a class="buy buy--ghost" href="${PRODUCT.appPath}">Start drawing</a>`,
  },
  {
    n: '02',
    name: 'Pro',
    price: PRODUCT.prices.pro,
    unit: 'once',
    body: 'One payment for one person. It changes two things: the mark comes off, and exports go up to full size and double size.',
    best: true,
    groups: [
      {
        label: TODAY,
        items: [
          'Everything in Free',
          'No mark on exports or published films',
          `Exports up to ${PRO_LINES} pixels high: Field size, 1920 by 1080, and Double, 3840 by 2160, on the standard field`,
          'A licence key by email after checkout, pasted into the Film tab of the studio',
        ],
      },
      {
        label: PLANNED,
        items: ['The desktop app with an offline licence key', 'Scripting'],
      },
    ],
    action: `<a class="buy" href="${PRODUCT.proLink}">Buy Pro, ${PRODUCT.prices.pro} once</a>`,
  },
  {
    n: '03',
    name: 'Studio',
    price: PRODUCT.prices.studio,
    unit: 'per seat, per month, when it opens',
    body: 'Studio is not on sale yet. It is planned for a small team working on the same film, and none of it is in the studio today.',
    planned: true,
    groups: [
      {
        label: PLANNED,
        items: [
          'Pro for every seat',
          'A shared library',
          'Review links with comments pinned to a frame',
          'Batch rendering',
          `Exports above ${PRO_LINES} pixels high`,
        ],
      },
    ],
    action: '',
  },
  {
    n: '04',
    name: 'Content packs',
    price: PRODUCT.prices.packs,
    unit: 'each, not on sale yet',
    body: 'Brushes, paper stocks and palettes to add to the library. No pack is on sale yet.',
    groups: [
      {
        label: TODAY,
        items: [
          'Two packs in the Library tab, both free: the Pegbar starter pack, and Ink and paper',
          'Your own brushes exported as a pack, and any pack imported from a file',
        ],
      },
      {
        label: PLANNED,
        items: ['Paid packs'],
      },
    ],
    action: '',
  },
];
