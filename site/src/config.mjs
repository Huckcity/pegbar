// Product facts for the site. Prices and tier contents are the charter's table; the legal facts
// are the settled ALGD LTD terms in skill://algd-ltd. Change the domain here (and in
// wrangler.jsonc) when the operator registers it.
//
// The pages name their own address (canonical, Open Graph, sitemap, structured data) and a
// support mailbox. Until the domain is registered neither exists at pegbar.app, so a deploy to
// workers.dev sets PEGBAR_SITE_URL and PEGBAR_SUPPORT (scripts/deploy-site.sh does) and the pages
// point at the address they are served from and at a mailbox that is read.
const env = globalThis.process?.env ?? {};
export const PRODUCT = {
  name: 'Pegbar',
  domain: 'pegbar.app',
  url: (env.PEGBAR_SITE_URL || 'https://pegbar.app').replace(/\/+$/, ''),
  support: env.PEGBAR_SUPPORT || 'support@pegbar.app',
  appPath: '/app/',
  // The gallery of films made in Pegbar, on the films Worker. It moves to the product domain
  // when the operator registers one.
  gallery: 'https://pegbar-films.adam-p-gibbons.workers.dev/gallery',
  // The sandbox payment link from the publish workstream. It is Stripe-hosted, so the buy button
  // works with nothing running on our side. Replace it with the live link when Adam approves
  // live Stripe objects.
  proLink: 'https://buy.stripe.com/test_5kQ3cx2TL5V2apc42k9Zm1z',
  analyticsToken: '06995c55049c44a690db2415803dc9a5',
  errEndpoint: 'https://lookout.adam-p-gibbons.workers.dev/err',
  effective: '2026-09-28',
  prices: {
    free: '£0',
    pro: '£79',
    studio: '£12',
    packs: '£9 to £19',
  },
};

export const PAGES = [
  { path: '/', title: 'Pegbar, a hand-drawn animation studio for the browser', nav: null },
  { path: '/start/', title: 'Getting started', nav: 'Getting started' },
  { path: '/manual/', title: 'Manual', nav: 'Manual' },
  { path: '/switch/', title: 'Moving from Harmony or Animate', nav: 'Switching' },
];

// The pages for the jobs people search for: one page per job, each at its own path. The footer
// and the home page list them from here; the copy for each is in jobs.mjs.
export const MAKES = [
  { path: '/sprite-sheet-maker/', nav: 'Sprite sheets', text: 'Draw a cycle and export one PNG with a JSON atlas.' },
  { path: '/gif-animation-maker/', nav: 'GIF animation', text: 'Draw a loop and export it as a GIF, with a clear background if you want one.' },
  { path: '/frame-by-frame-animation/', nav: 'Frame-by-frame animation', text: 'Sheets, a light table and an exposure sheet for hand-drawn work.' },
  { path: '/rotoscoping/', nav: 'Rotoscoping', text: 'Put a video on a reference plane and trace over it frame by frame.' },
  { path: '/storyboard-animatic/', nav: 'Storyboards and animatics', text: 'Draw the panels, hold each for its length and play the board with sound.' },
  { path: '/stick-figure-animation/', nav: 'Stick figure animation', text: 'Draw each pose against the last and watch it walk.' },
  { path: '/animation-software-for-beginners/', nav: 'Animation for beginners', text: 'A first film in a browser tab, starting with a bouncing ball.' },
  { path: '/animation-software-chromebook-linux/', nav: 'Chromebook and Linux', text: 'The studio runs in Chrome, with nothing to install.' },
];

// The library templates the studio opens from /app/?template=<id>.
export const TEMPLATES = [
  'bouncing-ball',
  'walk-cycle',
  'title-card',
  'logo-sting',
  'birthday-card',
  'comic-four-panel',
  'explainer-two-minute',
];

export const LEGAL_SELLER =
  'ALGD LTD, company number NI744090, 121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom';
export const LEGAL_ADDRESS =
  'ALGD LTD, 121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom';
