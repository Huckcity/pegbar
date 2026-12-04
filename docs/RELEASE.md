# Releasing

The runbook for shipping a milestone. M1 is the first release; the steps are the same for M2 and
M3 with different piece numbers.

## 1. The gate, before anything is built

Every item must hold, or the piece is cut or moved to a later milestone rather than claimed.

- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and
  `cargo test --workspace` are green on `main`.
- Every journey for the milestone's pieces passes: `cd journeys && node run.mjs`. A piece that
  cannot be made is cut from the release, with the reason written into `docs/SHOWCASE.md`.
- `cd journeys && node feel.mjs` holds every budget in `docs/CHARTER.md`.
- `node library/tools/check.mjs --strict` loads every library asset through the engine.
- The parsers are fuzzed (`cargo fuzz run <target> -- -max_total_time=600` for each target under
  `crates/files/fuzz`, and `audio` under `crates/sound/fuzz`), and the hosted pieces have had a
  security review. Seed the audio target from the decoder's own fixtures first, so the fuzzer
  starts from real MP3 and Ogg files and never writes into the fixtures folder:
  `mkdir -p crates/sound/fuzz/corpus/audio && cp crates/sound/tests/fixtures/* crates/sound/fuzz/corpus/audio/`.
- A cold-user pass has been run against the release build, and its findings are fixed or written
  down as known problems.

## 2. Build

```sh
CARGO_TARGET_DIR=target-dev CARGO_BUILD_JOBS=8 ./scripts/build-wasm.sh release
(cd app && npm run build)
(cd site && npm run build)          # copies app/dist into site/dist/app
```

## 3. Deploy

```sh
scripts/deploy-films.sh                           # M3 on: the share links, the player and the gallery
scripts/deploy-site.sh                            # workers.dev, no custom domain
PEGBAR_DOMAIN=pegbar.app scripts/deploy-site.sh   # with the apex and www routes
```

The site Worker serves the product page, the docs and the studio at `/app/`. The licence and
checkout Worker deploys separately; see `publish/README.md` for its command and its secrets. From
M3 the films Worker deploys first: the studio's `connect-src` names its origin, so a studio built
against a films Worker that is not there yet publishes nothing.

## 4. Prove the release

```sh
cd journeys
PEGBAR_URL=https://<the deployed origin>/app/ node run.mjs
PEGBAR_URL=https://<the deployed origin>/app/ node feel.mjs
```

The M3 pieces publish to the deployed films Worker and open the share links they get back, so
this run also proves the Worker end to end. Leave the gallery as the pieces leave it: every piece
unpublishes what it made.

The gallery is then empty, and an empty gallery linked from the product page is worse than none.
Before the release goes out, seed it with the library's sample films (`node journeys/seed-gallery.mjs`), and keep their manage links
in `publish/.sandbox/gallery-seeds.json` (gitignored) so they can be taken down later.

Then, by hand in a browser against the deployed URL:

1. Open the product page's Pro button and see Stripe's live checkout for £9; do not pay.
2. Read the live link, price and webhook back from Stripe (`active`, `livemode: true`, 900 GBP)
   and check `https://licence.pegbar.app/api/health`.
3. Run `journeys/licence-proof.mjs` with the proof key (`publish/tools/mint-proof-key.mjs`) and
   see Pro unlock (no mark on an export).

A change to the payment path itself is proved in the sandbox first, on a preview deploy of the
licence Worker with the sandbox key and prices, never with a live charge.

Screenshots of each step go under `journeys/out/release/`.

## 5. Cut the release

```sh
# changelog: move "Unreleased" to the version and date
# docs/SHOWCASE.md: set each piece's state for this release
gh repo edit Huckcity/pegbar --visibility public        # M1 only; it is private until here
git tag -a v0.1.0 -m "First film"
git push origin v0.1.0
gh release create v0.1.0 --title "First film" --notes-file <(sed -n '/^## v0.1.0/,/^## /p' CHANGELOG.md)
```

## 6. After

- Stop any tunnel or proxy the payment proof needed: `o2ctl services ls`, then
  `o2ctl services stop pegbar-tunnel` and `o2ctl services stop pegbar-proxy`.
- Record the project in memory: one file plus its line in `MEMORY.md`.
- Sync the Estate board (`board.py sync`), and move the milestone issues to their new status.
- Update `docs/STATUS.md` with the release, what the cold-user pass found and the next
  milestone's pieces.
