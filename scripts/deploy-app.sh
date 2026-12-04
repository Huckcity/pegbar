#!/usr/bin/env bash
# Deploy the built application to Cloudflare Workers.
#
#   scripts/deploy-app.sh            deploy app/dist
#
# The Cloudflare token comes from the secrets store and never reaches a file; the account id is
# not a secret but wrangler needs it or the memberships call fails.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

if [ ! -f app/dist/index.html ]; then
  echo "app/dist is not built; run ./scripts/build-wasm.sh && (cd app && npm run build)" >&2
  exit 1
fi

account="${CLOUDFLARE_ACCOUNT_ID:-e94a36090777d8eea8968737e7c9ffe8}"
wrangler_version="${WRANGLER_VERSION:-4.45.0}"

secrets run CLOUDFLARE_TOKEN -- \
  env CLOUDFLARE_ACCOUNT_ID="$account" \
  npx --yes "wrangler@$wrangler_version" deploy --config deploy/app.wrangler.jsonc
