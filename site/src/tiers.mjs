// The price table, as data. A release updates this file; the page renders it without copy edits.
// "Included today" is what the M1 release does. Every "Coming in Mx" group is a named milestone,
// not a promise that the feature is in the release now.
import { PRODUCT } from './config.mjs';

export const TIERS = [
  {
    n: '01',
    name: 'Free',
    price: PRODUCT.prices.free,
    unit: 'to start',
    body: 'The browser studio, with no account and no time limit.',
    groups: [
      {
        label: 'Included today',
        items: [
          'Draw on the light table with onion skin',
          'The exposure sheet with holds, new and duplicate sheets',
          'Pencil, eraser and flood fill',
          'Undo and redo',
          'Playback at 12 or 24 frames a second',
          'Save and reopen a .pegbar project file',
          'Unlimited local projects',
          'Export as GIF, PNG sequence and a sprite sheet with a JSON atlas',
          'Export up to 720p with a small Pegbar mark',
        ],
      },
      {
        label: 'Coming in M2',
        items: ['Sound tracks and cues', 'MP4 and WebM with alpha', 'APNG and WebP'],
      },
      {
        label: 'Coming in M3',
        items: ['Accounts, hosted projects and share links', '100 MB hosted storage', 'A camera that moves'],
      },
    ],
    action: `<a class="buy buy--ghost" href="${PRODUCT.appPath}">Start drawing</a>`,
  },
  {
    n: '02',
    name: 'Pro',
    price: PRODUCT.prices.pro,
    unit: 'once',
    body: 'The full studio for one person, without the mark and with larger exports.',
    best: true,
    groups: [
      {
        label: 'Included today',
        items: [
          'Everything in Free, without the Pegbar mark',
          'Export up to 1080p',
          'GIF, PNG sequence and sprite sheets with a JSON atlas',
        ],
      },
      {
        label: 'Coming in M2',
        items: [
          'Sound tracks and cues',
          'MP4, WebM with alpha, APNG and WebP',
          'PSD and OpenRaster in and out',
        ],
      },
      {
        label: 'Coming in M3',
        items: [
          '4K export',
          'A camera that moves',
          'Accounts, hosted projects and share links',
          'Rotoscope and lip-sync',
          'Every brush and paper pack',
        ],
      },
      {
        label: 'Coming in M4',
        items: ['Scripting', 'The desktop app with an offline licence key'],
      },
    ],
    action: `<a class="buy" href="${PRODUCT.proLink}">Buy Pro, ${PRODUCT.prices.pro} once</a>`,
  },
  {
    n: '03',
    name: 'Studio',
    price: PRODUCT.prices.studio,
    unit: 'per seat, per month',
    body: 'For a small team working on the same film.',
    groups: [
      {
        label: 'Included today',
        items: ['The M1 studio, on Free and Pro today'],
      },
      {
        label: 'Coming in M3',
        items: [
          'Studio billing, with Pro for every seat',
          'Accounts and hosted projects',
          'A shared library',
          'Review links with comments pinned to a frame',
          '8K export',
          '100 GB per seat',
        ],
      },
      {
        label: 'Coming in M4',
        items: ['Batch rendering'],
      },
    ],
    action: `<a class="buy buy--ghost" href="mailto:${PRODUCT.support}?subject=Pegbar%20Studio">Ask about Studio</a>`,
  },
  {
    n: '04',
    name: 'Content packs',
    price: PRODUCT.prices.packs,
    unit: 'each',
    body: 'Brushes and paper for the studio.',
    groups: [
      {
        label: 'Included today',
        items: ['The starter brushes and paper in the studio'],
      },
      {
        label: 'Coming in M3',
        items: ['Brush packs and paper stocks for sale'],
      },
    ],
    action: '',
  },
];
