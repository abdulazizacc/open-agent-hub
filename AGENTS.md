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

## Strict Guidelines for Flutter & Android Development

### 1. No Version Hallucinations

- NEVER invent futuristic, hypothetical, or fake version numbers for packages, SDKs, or tools.
- Check actual published versions before specifying constraints in `pubspec.yaml` or `build.gradle`.
- Common Version Anchor Guidelines:
  - **Dart SDK**: Use realistic ranges like `^3.0.0` or `^3.5.0` (Do NOT invent versions like `3.14.x`).
  - **Flutter Packages**: Use real pub.dev versions (e.g., `flutter_riverpod: ^2.5.0`, `go_router: ^14.0.0`, `flutter_lints: ^5.0.0`).
  - **Gradle Wrapper**: Use valid stable Gradle versions (e.g., `8.10.2`, NOT 9.x).
  - **Android Gradle Plugin (AGP)**: Use valid AGP versions (e.g., `8.7.0`, NOT 9.x).
  - **Kotlin Gradle Plugin**: Use valid Kotlin versions (e.g., `2.1.0` or `1.9.24`, NOT 2.4.x).

### 2. Flutter Material & UI Imports

- ALL core Material widgets (`Scaffold`, `MaterialApp`, `Widget`, `BuildContext`, `Text`, `ThemeData`, `Icons`, etc.) MUST be imported using the official Flutter SDK path:
  `import 'package:flutter/material.dart';`
- NEVER import non-existent packages such as `package:material_ui/material_ui.dart` or `package:cupertino_ui/cupertino_ui.dart`.

### 3. Android & Gradle Setup Rules

- In `android/settings.gradle.kts`:
