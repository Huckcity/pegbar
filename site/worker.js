// The Pegbar site Worker. It redirects www to the apex and serves dist/ through ASSETS.
// The www-to-apex redirect is here because _redirects cannot match a hostname on Workers.
import { PRODUCT } from './src/config.mjs';

const APEX = PRODUCT.domain;
const WWW = `www.${APEX}`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.hostname.toLowerCase() === WWW) {
      url.protocol = 'https:';
      url.hostname = APEX;
      return Response.redirect(url.toString(), 301);
    }

    const response = await env.ASSETS.fetch(request);
    const out = new Response(response.body, response);
    out.headers.set('X-Content-Type-Options', 'nosniff');
    out.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    out.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    return out;
  },
};
