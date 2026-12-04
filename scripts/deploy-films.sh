#!/usr/bin/env bash
# Deploy Pegbar's films Worker: apply the D1 schema, deploy the Worker, then print the
# origin and the version id the deploy produced.
#
#   scripts/deploy-films.sh
#
# The D1 database and the R2 bucket are provisioned once and their ids are committed in
# publish/films/wrangler.jsonc; this script does not create them. The Cloudflare token
# comes from the secrets store and never reaches a file; the account id is not a secret
# but wrangler needs it or the memberships call fails.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

account="${CLOUDFLARE_ACCOUNT_ID:-e94a36090777d8eea8968737e7c9ffe8}"
wrangler_version="${WRANGLER_VERSION:-4.45.0}"
config="$root/publish/films/wrangler.jsonc"
origin="${PEGBAR_FILMS_ORIGIN:-https://pegbar-films.adam-p-gibbons.workers.dev}"

wrangler() {
  secrets run CLOUDFLARE_TOKEN -- \
    env CLOUDFLARE_ACCOUNT_ID="$account" \
    npx --yes "wrangler@$wrangler_version" "$@"
}

echo "== schema =="
# schema.sql is idempotent (CREATE ... IF NOT EXISTS), so a deploy can apply it every time.
wrangler d1 execute pegbar-films --remote --yes --config "$config" \
  --file "$root/publish/films/schema.sql"

echo "== deploy =="
output="$(mktemp)"
trap 'rm -f "$output"' EXIT
wrangler deploy --config "$config" | tee "$output"

version="$(grep -oE 'Version ID:[[:space:]]*[0-9a-f-]+' "$output" | tail -n 1 | sed -E 's/.*:[[:space:]]*//' || true)"
deployed_origin="$(grep -oE 'https://[a-z0-9.-]+\.workers\.dev' "$output" | tail -n 1 || true)"
if [ -n "$deployed_origin" ]; then
  origin="$deployed_origin"
fi

if [ -z "$version" ]; then
  echo "deploy-films: wrangler did not print a version id" >&2
  exit 1
fi

echo
echo "origin:  $origin"
echo "version: $version"
