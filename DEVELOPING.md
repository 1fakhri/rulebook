# Developing Rulebook

## Set up
- `npm install` and `cd static/ui && npm install`.

## Check
- Tests: `npx vitest run`.
- Types: `npx tsc -p . --noEmit`, and `cd static/ui && npx tsc -p .`.

## Build and deploy
- Build the UI with `cd static/ui && npm run build`.
- Then run `forge lint` and `forge deploy -e production`.

## Review tooling
- UI states harness: `cd static/ui && npm run dev:harness`. It shows every state from sample fixtures.
- Screenshots under the strict CSP: `scripts/ui/capture.mjs`. Contrast sweep: `scripts/ui/contrast.mjs`.
- Manual smoke steps: `scripts/smoke.md`.
