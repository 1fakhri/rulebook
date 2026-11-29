# Rulebook

Atlassian Forge app (Codegeist 2026): turns Confluence policy pages into reviewable rules enforced in Jira.

## Develop
- `npm install` and `cd static/ui && npm install`
- `npm test` (vitest), `npm run typecheck`
- Build UI: `cd static/ui && npm run build`; then `forge lint` and `forge deploy -e production`.

See `scripts/smoke.md` for manual smoke steps.
