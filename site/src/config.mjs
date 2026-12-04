// Product facts for the site. Prices and tier contents are the charter's table; the legal facts
// are the settled ALGD LTD terms in skill://algd-ltd. Change the domain here (and in
// wrangler.jsonc) when the operator registers it.
export const PRODUCT = {
  name: 'Pegbar',
  domain: 'pegbar.app',
  url: 'https://pegbar.app',
  support: 'support@pegbar.app',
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

export const LEGAL_SELLER =
  'ALGD LTD, company number NI744090, 121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom';
export const LEGAL_ADDRESS =
  'ALGD LTD, 121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom';
