// The Pegbar site Worker. It redirects www, and the workers.dev address the site lived at before
// it had a domain, to the apex, and serves dist/ through ASSETS. The redirects are here because
// _redirects cannot match a hostname on Workers. A preview deploy (scripts/deploy-site.sh with an
// empty PEGBAR_DOMAIN) sets PREVIEW and is served where it is.
import { PRODUCT } from './src/config.mjs';

const APEX = PRODUCT.domain;
const WWW = `www.${APEX}`;

// The studio's policy. `_headers` adds the site-wide policy to every path and cannot remove it
// from one, and a browser enforces every Content-Security-Policy it is given: with both headers
// on /app/ the site-wide policy takes WebAssembly away from the studio and it never starts. The
// Worker replaces the header for the studio's paths, so exactly one policy applies there.
const STUDIO_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; " +
  "connect-src 'self' blob: https://films.pegbar.app; " +
  "worker-src 'self' blob:; font-src 'self'; " +
  "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const host = url.hostname.toLowerCase();
    if (host === WWW || (host.endsWith('.workers.dev') && !env.PREVIEW)) {
      url.protocol = 'https:';
      url.hostname = APEX;
      return Response.redirect(url.toString(), 301);
    }

    const response = await env.ASSETS.fetch(request);
    const out = new Response(response.body, response);
    out.headers.set('X-Content-Type-Options', 'nosniff');
    out.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    out.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (url.pathname.startsWith('/app/')) {
      out.headers.delete('Content-Security-Policy');
      out.headers.set('Content-Security-Policy', STUDIO_CSP);
      // The studio records sound with the microphone, so its own paths allow it; the rest of the
      // site has no use for one and stays shut.
      out.headers.set('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    }
    return out;
  },
};
