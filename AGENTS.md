# AGENTS.md

Short rules for agents working in this repo. `README.md` is the source of truth for architecture and full details; read files on demand instead of re-reading docs.

## Project layout

- `src/` — React 19 + TypeScript + Vite SPA (UI).
- `server/` — local Node.js backend (`node:http` + `node:sqlite`, no deps).
- `worker/` — Cloudflare Worker entrypoints (run with D1).
- `migrations/` — D1 SQL migrations.
- `dist/` — built SPA assets (served via Workers Assets).
- Tests: `test/` (Node built-in test runner).

## Commands

- `npm run typecheck` (tsc --noEmit)
- `npm test` (API tests)
- `npm run build` (typecheck + vite build)
- `npm run test:worker` (builds, then worker tests)
- `npm run worker:dry-run` / `npm run worker:deploy`
- `npm run db:migrate:local` / `npm run db:migrate:remote`
- Local dev: `npm run server` (API) + `npm run dev` (Vite).

## Architecture principles (clean architecture)

Keep layers separated; the UI never reaches storage directly:

- HTTP entrypoints (`server/index.mjs`, `worker/index.mjs`) only parse requests and call domain modules.
- Domain logic lives in per-concern modules (auth/security, db, github, execution, model keys) in `server/` and `worker/`; HTTP layer stays thin.
- The SPA (`src/`) talks only to the API via `src/api/client.ts` (HTTP); it does not touch Node SQLite or D1.
- Keep `server/` and `worker/` behavior in sync for shared features (auth, GitHub connect, execution callbacks).
- One owner account, no public sign-up; all shared logic must be testable without network access.

## Rules

- Never commit secrets: `.env`, `.dev.vars`, `data/`, `backups/`, `.wrangler/`.
- Secrets (`HUB_PASSWORD_HASH`, `HUB_GITHUB_CLIENT_SECRET`, `HUB_GITHUB_APP_PRIVATE_KEY`, `HUB_EXECUTION_CALLBACK_SECRET`) go in `.env`, `.dev.vars`, or `npx wrangler secret put`. Never in code, `VITE_*`, or `wrangler.jsonc` vars.
- GitHub App identifiers (`HUB_GITHUB_APP_ID`, `HUB_GITHUB_CLIENT_ID`, `HUB_GITHUB_APP_SLUG`) may be plain vars in `wrangler.jsonc`.
- Auth: one owner password (pbkdf2 hash), session + CSRF + Origin checks; mutations need session + `X-CSRF-Token` + `Origin`.
- Model API keys are never env vars; they are saved from the hub UI and stored as GitHub Actions secrets per project.

## Verify changes

After code changes: `npm run typecheck && npm test`. For worker changes: `npm run build && npm run test:worker`.
