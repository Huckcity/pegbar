#!/usr/bin/env bash
# Build the studio and the product site, then deploy the site Worker, which serves the studio at
# /app/ on the same origin as the product page.
#
#   scripts/deploy-site.sh                            deploy to workers.dev, no custom domain
#   PEGBAR_DOMAIN=pegbar.app scripts/deploy-site.sh   deploy with the apex and www routes
#
# The Cloudflare token comes from the secrets store and never reaches a file; the account id is
# not a secret but wrangler needs it or the memberships call fails.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

account="${CLOUDFLARE_ACCOUNT_ID:-e94a36090777d8eea8968737e7c9ffe8}"
wrangler_version="${WRANGLER_VERSION:-4.45.0}"

echo "== engine =="
CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target-dev}" \
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}" \
  ./scripts/build-wasm.sh release

echo "== studio =="
(cd app && npm run build)

echo "== site =="
if [ -z "${PEGBAR_DOMAIN:-}" ]; then
  # No domain yet: the pages name the workers.dev address they are served from, and the ALGD
  # mailbox, so a canonical link, a share card and a support link all lead somewhere real.
  export PEGBAR_SITE_URL="${PEGBAR_SITE_URL:-https://pegbar-site.adam-p-gibbons.workers.dev}"
  export PEGBAR_SUPPORT="${PEGBAR_SUPPORT:-adam@algd.store}"
fi
(cd site && npm run build)

config="site/wrangler.jsonc"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ -z "${PEGBAR_DOMAIN:-}" ]; then
  # The apex and www routes need a registered domain, which is an approval the operator owes.
  # Without one, deploy the same Worker and the same assets to workers.dev.
  node - "$root/site/wrangler.jsonc" "$root" "$tmp/wrangler.json" <<'JS'
const fs = require("node:fs");
const [, , from, root, to] = process.argv;
const text = fs
  .readFileSync(from, "utf8")
  .replace(/^\s*\/\/.*$/gm, "")
  .replace(/,(\s*[}\]])/g, "$1");
let config;
try {
  config = JSON.parse(text);
} catch (error) {
  console.error(`deploy-site: could not read ${from}: ${error.message}`);
  process.exit(1);
}
delete config.routes;
delete config.$schema;
config.workers_dev = true;
config.main = `${root}/site/worker.js`;
config.assets = { ...config.assets, directory: `${root}/site/dist` };
fs.writeFileSync(to, JSON.stringify(config, null, 2));
const written = JSON.parse(fs.readFileSync(to, "utf8"));
if (written.routes !== undefined) {
  console.error("deploy-site: the generated config still has routes");
  process.exit(1);
}
JS
  config="$tmp/wrangler.json"
  echo "== deploying to workers.dev (no custom domain) =="
else
  echo "== deploying with the custom domain $PEGBAR_DOMAIN =="
fi

secrets run CLOUDFLARE_TOKEN -- \
  env CLOUDFLARE_ACCOUNT_ID="$account" \
  npx --yes "wrangler@$wrangler_version" deploy --config "$config"
