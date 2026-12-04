// Builds the static site into dist/. No dependencies: node tools/build.mjs.
// The Worker serves dist/ through ASSETS; the asset layer applies _headers.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT } from '../src/config.mjs';
import { page } from '../src/layout.mjs';
import { home, homeLd, start, manual, switching, terms, privacy, notFound } from '../src/pages.mjs';
import { JOBS } from '../src/jobs.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const webPageLd = (path, title, description) => ({
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  name: title,
  url: `${PRODUCT.url}${path}`,
  description,
  isPartOf: { '@type': 'WebSite', '@id': `${PRODUCT.url}/#site` },
});

const meta = {
  '/start/': {
    title: `Getting started | ${PRODUCT.name}`,
    description: 'Draw a first frame, add a sheet, time it on the exposure sheet, play it and export a GIF from the Pegbar studio.',
  },
  '/manual/': {
    title: `Manual | ${PRODUCT.name}`,
    description:
      'Every control in the Pegbar studio: the Draw, Film, Sound and Library tabs, the exposure sheet, the camera, the Export menu, publishing and the keyboard.',
  },
  '/switch/': {
    title: `An Adobe Animate alternative for hand-drawn animation | ${PRODUCT.name}`,
    description:
      'Moving from Adobe Animate or Toon Boom Harmony to Pegbar: what each costs, what maps across, what does not, and how to bring your drawings in as a PNG sequence.',
  },
  '/terms/': {
    title: `Terms | ${PRODUCT.name}`,
    description: 'Terms of use and sale for Pegbar.',
  },
  '/privacy/': {
    title: `Privacy | ${PRODUCT.name}`,
    description: 'How Pegbar handles your files, purchases, cookies and data.',
  },
};

export function build({ out = join(ROOT, 'dist'), appDist = join(ROOT, '..', 'app', 'dist') } = {}) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  cpSync(join(ROOT, 'static'), out, { recursive: true });
  cpSync(join(ROOT, 'src/styles.css'), join(out, 'styles.css'));
  const write = (path, text) => {
    const file = join(out, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  write(
    'index.html',
    page({
      path: '/',
      title: `Pegbar: a hand-drawn animation studio for the browser`,
      description:
        'Draw animation frame by frame on sheets, flip it on a light table, time it on an exposure sheet and export a film. Free in the browser; Pro is £79 once.',
      body: home(),
      jsonld: [homeLd()],
    }),
  );

  write(
    'start/index.html',
    page({
      path: '/start/',
      ...meta['/start/'],
      body: start(),
      jsonld: [webPageLd('/start/', meta['/start/'].title, meta['/start/'].description)],
    }),
  );
  write(
    'manual/index.html',
    page({
      path: '/manual/',
      ...meta['/manual/'],
      body: manual(),
      jsonld: [webPageLd('/manual/', meta['/manual/'].title, meta['/manual/'].description)],
    }),
  );
  write(
    'switch/index.html',
    page({
      path: '/switch/',
      ...meta['/switch/'],
      body: switching(),
      jsonld: [webPageLd('/switch/', meta['/switch/'].title, meta['/switch/'].description)],
    }),
  );
  // One page for each job people search for. The picture is the page's own illustration, so a
  // search result or a share card can show what was made.
  for (const job of JOBS) {
    write(
      `${job.path.slice(1)}index.html`,
      page({
        path: job.path,
        title: job.title,
        description: job.description,
        body: job.body(),
        jsonld: [
          {
            ...webPageLd(job.path, job.title, job.description),
            primaryImageOfPage: { '@type': 'ImageObject', url: `${PRODUCT.url}${job.image}` },
          },
        ],
      }),
    );
  }
  write(
    'terms/index.html',
    page({
      path: '/terms/',
      ...meta['/terms/'],
      body: terms(),
      jsonld: [webPageLd('/terms/', meta['/terms/'].title, meta['/terms/'].description)],
    }),
  );
  write(
    'privacy/index.html',
    page({
      path: '/privacy/',
      ...meta['/privacy/'],
      body: privacy(),
      jsonld: [webPageLd('/privacy/', meta['/privacy/'].title, meta['/privacy/'].description)],
    }),
  );
  write(
    '404.html',
    page({
      path: '/404/',
      title: `Page not found | ${PRODUCT.name}`,
      description: 'That page is not here.',
      body: notFound(),
      noindex: true,
    }),
  );

  const urls = ['/', '/start/', '/manual/', '/switch/', ...JOBS.map((job) => job.path), '/terms/', '/privacy/'];
  write(
    'sitemap.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `<url><loc>${PRODUCT.url}${u}</loc></url>`)
      .join('\n')}\n</urlset>\n`,
  );
  write(
    'robots.txt',
    `User-agent: *\nAllow: /\nDisallow: /app/\nSitemap: ${PRODUCT.url}/sitemap.xml\n`,
  );

  // The studio is another directory's build. Mount it under the site prefix when it is there;
  // an absent build is normal before the studio workstream lands, so it must not fail the site.
  let app = false;
  if (existsSync(appDist)) {
    cpSync(appDist, join(out, 'app'), { recursive: true });
    app = true;
  }

  return { out, app, appDist };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { out, app, appDist } = build();
  console.log(`built ${out}`);
  console.log(app ? `mounted the studio from ${appDist} at /app/` : `no studio build at ${appDist}; /app/ is not mounted`);
}
