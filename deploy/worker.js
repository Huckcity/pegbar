/**
 * The Worker that serves the application.
 *
 * Static assets come from the build; every other path falls through to the application, so a
 * shared link opens the studio rather than a 404.
 */

export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
};
