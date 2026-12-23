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
- Before committing or pushing, remove local generated output and state from every project in the repository, including mobile projects. This covers web/build output (`dist/`, `build/`, `coverage/`, `playwright-report/`, `test-results/`), Flutter/Dart output (`.dart_tool/`, `.flutter-plugins*`), Android/Gradle output (`.gradle/`, module `build/` directories, APK/AAB files), iOS/Xcode output (`DerivedData/`, `Pods/`, `.symlinks/`, generated archives), and local tool state such as `.wrangler/`, plus backups. Keep generated output ignored and stage only intended source/configuration files. Never force-add generated output or secrets.
- Use clear, meaningful commit and pull request titles that describe the actual change. Prefer concise conventional commit prefixes (such as `fix:`, `feat:`, `docs:`, or `chore:`) when they fit; avoid vague titles like `updates`, `changes`, or `fix stuff`.
- Pull request titles must name the user-visible or technical outcome. Keep commit subjects focused on the change in that commit, and do not claim work that was not done.
- Secrets (`HUB_PASSWORD_HASH`, `HUB_GITHUB_CLIENT_SECRET`, `HUB_GITHUB_APP_PRIVATE_KEY`, `HUB_EXECUTION_CALLBACK_SECRET`) go in `.env`, `.dev.vars`, or `npx wrangler secret put`. Never in code, `VITE_*`, or `wrangler.jsonc` vars.
- GitHub App identifiers (`HUB_GITHUB_APP_ID`, `HUB_GITHUB_CLIENT_ID`, `HUB_GITHUB_APP_SLUG`) may be plain vars in `wrangler.jsonc`.
- Auth: one owner password (pbkdf2 hash), session + CSRF + Origin checks; mutations need session + `X-CSRF-Token` + `Origin`.
- Model API keys are never env vars; they are saved from the hub UI and stored as GitHub Actions secrets per project.

## Verify changes

- Before marking a task complete, compile or build the actual deliverable the agent is working on (for example, the changed app, package, or mobile target), and fix any compilation/build errors. Do not treat an unrelated or generic repository check as proof that the deliverable builds. Use the project's configured command and tool versions.
- After code changes: `npm run typecheck && npm test`. For worker changes: `npm run build && npm run test:worker`.

## Strict Guidelines for Flutter & Android Development

### 1. No Version Hallucinations

- NEVER invent futuristic, hypothetical, or fake version numbers for packages, SDKs, or tools.
- Before adding or changing a Flutter, Dart, Gradle, Android Gradle Plugin (AGP), Kotlin, or package version, check that the exact version is actually published and compatible with the project's other tool versions.
- Treat SDK constraints as compatibility bounds, not as instructions to upgrade. Never raise a project's minimum SDK just to use a newer version.
- For Dart, use the Dart version available in the target environment when known. Ensure the constraint includes that version and keep the minimum at the project's existing value unless a code or dependency requirement justifies changing it. A caret constraint such as `^3.10.4` allows compatible later 3.x versions; it does not pin the SDK to 3.10.4.
- Do not copy example versions as defaults. In particular, do not use an unverified Dart version such as `3.14.4`; verify release existence from an authoritative source before writing it.
- For Flutter packages, use versions published on pub.dev and check their declared Dart/Flutter SDK requirements.
- For Android tooling, verify mutually compatible stable versions of the Gradle Wrapper, AGP, Kotlin Gradle Plugin, and required JDK. Do not assume a version is valid from an example or memory.
- Preserve existing project versions and constraints unless the user asks for an upgrade or a documented compatibility requirement calls for a change.

### 2. Flutter Material & UI Imports

- ALL core Material widgets (`Scaffold`, `MaterialApp`, `Widget`, `BuildContext`, `Text`, `ThemeData`, `Icons`, etc.) MUST be imported using the official Flutter SDK path:
  `import 'package:flutter/material.dart';`
- NEVER import non-existent packages such as `package:material_ui/material_ui.dart` or `package:cupertino_ui/cupertino_ui.dart`.
