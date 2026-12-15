# Contributing

ForgeLite is a production implementation of the design in [docs/prototype.md](docs/prototype.md), built on Forgejo. Read the [production specification](docs/FORGELITE_PRODUCTION_SPEC.md) before changing architecture.

## Setup

Requires Node.js 24+.

```bash
npm install
npm run typecheck
npm run build
```

Run the demo UI with `npm run dev:web`. Live mode requires Forgejo and the BFF; see the local development runbook.

## Rules

- Keep Forgejo unmodified in the managed deployment; missing APIs belong in the BFF or an upstreamable patch.
- Never use or store OAuth access/refresh tokens. Identity comes from a verified `id_token`; Forgejo API calls use the private reverse-proxy identity header.
- Never forward arbitrary inbound browser headers to Forgejo.
- Preserve the existing design system and keyboard behaviour in demo mode.
- Do not commit secrets, `.env` files, local Forgejo data or generated artifacts.
- Add tests for security-sensitive changes; keep `npm run typecheck` and `npm run build` green.

## Pull requests

Keep changes scoped and explain the user-visible or security impact. For API changes, update `packages/shared` and the relevant spec/runbook. Do not mix unrelated formatting churn with functional changes.
