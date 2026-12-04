#!/usr/bin/env bash
# Build the studio and the product site, then deploy the site Worker, which serves the studio at
# /app/ on the same origin as the product page.
#
#   scripts/deploy-site.sh                   deploy to pegbar.app (the apex and www routes)
#   PEGBAR_DOMAIN= scripts/deploy-site.sh    a preview on workers.dev, with no routes
#
# The Cloudflare token comes from the secrets store and never reaches a file; the account id is
# not a secret but wrangler needs it or the memberships call fails.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

account="${CLOUDFLARE_ACCOUNT_ID:-e94a36090777d8eea8968737e7c9ffe8}"
wrangler_version="${WRANGLER_VERSION:-4.45.0}"

PEGBAR_DOMAIN="${PEGBAR_DOMAIN-pegbar.app}"

echo "== engine =="
CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target-dev}" \
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}" \
  ./scripts/build-wasm.sh release

echo "== studio =="
(cd app && npm run build)

echo "== site =="
if [ -z "${PEGBAR_DOMAIN:-}" ]; then
  # A preview: the pages name the workers.dev address they are served from.
  export PEGBAR_SITE_URL="${PEGBAR_SITE_URL:-https://pegbar-site.adam-p-gibbons.workers.dev}"
fi
(cd site && npm run build)

config="site/wrangler.jsonc"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ -z "${PEGBAR_DOMAIN:-}" ]; then
  # A preview deploys the same Worker and the same assets to workers.dev with no routes, and
  # tells the Worker not to redirect that address to the apex.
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
config.vars = { ...config.vars, PREVIEW: "1" };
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
  echo "== deploying a preview to workers.dev (no routes) =="
else
  echo "== deploying with the custom domain $PEGBAR_DOMAIN =="
fi

secrets run CLOUDFLARE_TOKEN -- \
  env CLOUDFLARE_ACCOUNT_ID="$account" \
  npx --yes "wrangler@$wrangler_version" deploy --config "$config"
