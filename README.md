# Open Agent Hub

A private, single-user web app for running coding tasks on your own GitHub repositories. It is
phone-first and works comfortably in desktop browsers.

Open Agent Hub dispatches a GitHub Actions workflow that runs the OpenCode CLI agent, executes the
project's checks, pushes an isolated branch, opens a pull request, and reports real status, logs,
tests, changed files, and PR data back to the hub. The hub's model pool manages up to three
write-only API keys per provider (OpenCode, OpenRouter, Google Gemini, and NVIDIA NIM), model entries with capability tags
and priority, and bounded retry/fallback routing; every model requires a saved provider API key,
with no keyless path. OpenCode is only the CLI runner, not the model provider.

## Stack

- React 19 + TypeScript + Vite 6, hand-written CSS with ChatGPT-inspired light/dark/system themes
- Local backend: Node.js 24 built-in `node:http` + `node:sqlite` (no server dependencies)
- Production backend: Cloudflare Worker (`worker/`) + D1 + Workers Assets
- Auth: one owner password (`pbkdf2-sha256$...`), hashed sessions, CSRF/Origin checks, rate limits
- GitHub: GitHub App installation + OAuth with PKCE; repository allowlist; Actions dispatch and callbacks

## Requirements

- Node.js **24+** and npm
- Cloudflare account with D1 for deployment (**Workers Paid** recommended; PBKDF2 password hashing
  can exceed the Free plan CPU limit)

## Run locally

```bash
npm install
cp .env.example .env                  # PowerShell: Copy-Item .env.example .env
npm run hash-password -- "use-a-long-unique-password"
# Paste the printed pbkdf2-sha256$... line into .env as HUB_PASSWORD_HASH
```

Development (two terminals):

```bash
npm run server    # API on http://127.0.0.1:8787
npm run dev       # Vite UI on http://localhost:5173, proxies /api
```

Production-style local run:

```bash
npm run build
npm start         # serves API + built UI at http://127.0.0.1:8787
```

Useful scripts:

```bash
npm run typecheck        npm test                npm run test:worker
npm run build            npm run worker:dry-run   npm run worker:deploy
npm run worker:dev       npm run db:migrate:local  npm run db:migrate:remote
npm run backup -- backups/open-agent-hub.sqlite
```

## Deploy on Cloudflare Workers + D1

```bash
npx wrangler login
npx wrangler d1 create open-agent-hub
# Paste the returned database_id into wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put HUB_PASSWORD_HASH      # paste single pbkdf2-sha256$... line
npx wrangler secret put HUB_GROQ_API_KEY       # optional: composer Enhance prompt + dictation
npm run worker:deploy
```

Set the public Worker vars in `wrangler.jsonc` (and optional `HUB_SESSION_TTL_HOURS`):

```jsonc
"vars": {
  "HUB_PUBLIC_ORIGIN": "https://hub.example.com",
  "HUB_GITHUB_APP_ID": "123456",
  "HUB_GITHUB_CLIENT_ID": "Iv1.0123456789abcdef",
  "HUB_GITHUB_APP_SLUG": "your-app-slug"
}
```

Local Worker preview: copy `.dev.vars.example` to `.dev.vars`, add `HUB_PASSWORD_HASH`, then run
`npm run build`, `npm run db:migrate:local`, `npm run worker:dev`.

## Composer assistance (optional Groq integration)

The task composer and the conversation follow-up composer include two optional helpers backed by
Groq. Both run only after you click their buttons and never create, start, or submit a task by
themselves. The Groq key for these helpers is `HUB_GROQ_API_KEY`. Store it as a Worker secret (`npx wrangler secret put
HUB_GROQ_API_KEY`), or in `.env` for the local Node server / `.dev.vars` for local Worker preview.
It is read server-side only and is never exposed in `VITE_*`, browser responses, or logs.

- **Enhance prompt** asks Groq to rewrite your draft into a clearer, more actionable prompt
  for an AI coding agent, fixing grammar, clarity, structure, and ambiguity. It makes implicit
  goals, constraints, and acceptance criteria explicit only when they follow from the request;
  it preserves every specific detail (file paths, commands, error messages, versions, names)
  and does not invent new scope, features, requirements, technologies, or unrelated details.
  Short requests stay concise; multi-part requests may use brief structure such as Goal,
  Requirements, Constraints, and Verification when it helps. Input and output are capped at
  4,000 characters and tokens are capped with `max_completion_tokens` (default 1,600). The
  result is shown in an editable **Suggested prompt** box; your original draft stays in the
  composer until you choose **Use suggestion**, and **Discard** leaves it untouched.
- **Microphone dictation** records up to 60 seconds in the browser using `MediaRecorder`, converts
  the clip to base64, and sends it to a dedicated size-limited route (2 MB audio / 3 MB request
  cap). The server forwards it once to Groq transcription (`whisper-large-v3-turbo` by default) and
  returns only the transcript. The text is appended to the draft with spacing and stays editable.
  Recordings are not stored or logged, and the blob is discarded after transcription. The UI
  handles unsupported browsers, denied or missing microphones, unsupported audio formats, short or
  oversized clips, and Groq/network failures; the draft is never modified on failure.

Both routes require the owner session plus `X-CSRF-Token` and `Origin` checks, enforce 20 requests
per minute per client, use request timeouts, and map Groq `429` responses with `Retry-After` and
configuration/key errors into clear messages. Optional model overrides: `HUB_GROQ_TEXT_MODEL`
(default `openai/gpt-oss-20b`) and `HUB_GROQ_TRANSCRIBE_MODEL` (default `whisper-large-v3-turbo`).
`HUB_GROQ_API_BASE_URL` exists for automated tests only and should stay unset in production.

Check the deployment with `GET /api/health` (`200 {"status":"ok"}`), sign-in/logout, CSRF/Origin
rejections, and the SPA deep links. Back up D1 outside Git:

```bash
npx wrangler d1 export open-agent-hub --remote --output backups/open-agent-hub.sql
```

## Connect GitHub (optional)

Create a GitHub App (Settings → Developer settings → GitHub Apps):

- Homepage: your hub origin (e.g. `https://hub.example.com`)
- Callback URL and Setup URL: `https://<hub-origin>/github/callback`
- Webhook: inactive
- Repository permissions: **Metadata: Read-only**, **Actions: Read and write**, **Secrets: Read and write**

Store the App's public identifiers as Worker vars (`HUB_GITHUB_APP_ID`, `HUB_GITHUB_CLIENT_ID`,
`HUB_GITHUB_APP_SLUG`) and the secrets with Wrangler:

```bash
npx wrangler secret put HUB_GITHUB_CLIENT_SECRET
npx wrangler secret put HUB_GITHUB_APP_PRIVATE_KEY
```

Then apply migrations and redeploy (`npm run db:migrate:remote && npm run worker:deploy`). The hub
never stores GitHub tokens, client secrets, or private keys. The authenticated
central-runner token endpoint returns only a short-lived repository-scoped token.

## GitHub Actions execution

Project conversations keep several coding requests in one thread. Each user message creates a
separate task and execution run; the chat starts queued runs and refreshes their results. The
runner receives the current request plus up to 12 recent messages within its 4,000-character
prompt limit. A follow-up to an open pull request checks out the existing remote branch and
updates that PR. A failed run with pushed changes also resumes from its branch. A failed run
without a pushed branch starts a new branch, as does a request after its PR is closed or merged. Only one
request can be queued or running in a conversation at a time.

The `conversations` and `conversation_messages` tables store threads and ordered messages.
Tasks and runs retain their own logs, checks, changed files, and PR links. Existing tasks are
backfilled into one-message conversations. Authenticated conversation routes are
`GET/POST /api/conversations`, `GET/PATCH /api/conversations/:id`,
`POST /api/conversations/:id/archive`, `DELETE /api/conversations/:id`, and
`GET/POST /api/conversations/:id/messages`. Removing a conversation deletes its messages and
detaches its tasks and runs while keeping them in the project; conversations with an active
request must be cancelled first.
Mutations require the same CSRF token and Origin checks as other hub routes.

1. Generate a long random secret and store it on the hub as `HUB_EXECUTION_CALLBACK_SECRET`
   (`npx wrangler secret put HUB_EXECUTION_CALLBACK_SECRET` or `.env`/`.dev.vars` locally).
2. Apply migrations (`0003_execution_runs.sql` through `0008_model_health.sql`). `0006` preserves any
   existing `agent_config` row and does not read or migrate old GitHub Actions secret values.
3. Keep `.github/workflows/open-agent-hub.yml` on the hub repository's default branch.
   Target repositories do not need a workflow. Existing copies can be removed manually after
   confirming central runs work; the hub does not delete them.
4. Configure the hub repository Actions secrets and variable:
   - `OPEN_AGENT_HUB_CALLBACK_SECRET`: same value as `HUB_EXECUTION_CALLBACK_SECRET`.
   - `OPEN_AGENT_HUB_RUNNER_SECRET`: same value as `HUB_EXECUTION_RUNNER_SECRET`.
   - `OPEN_AGENT_HUB_URL` (variable): hub HTTPS origin without trailing slash.
   - If Cloudflare Access protects that origin, create an Access service token and a Service Auth
     policy for this Worker. Store its client ID and secret as `CF_ACCESS_CLIENT_ID` and
     `CF_ACCESS_CLIENT_SECRET` in the hub repository Actions secrets. The workflow sends both
     headers to Access; the hub still verifies its own runner and callback secrets.
5. In the hub's **API keys** page, manage the model pool:
   - Save up to three provider keys per provider (OpenCode, OpenRouter, Google Gemini, or NVIDIA NIM).
     Slot 1 writes `OPEN_AGENT_HUB_OPENCODE_API_KEY` /
     `OPEN_AGENT_HUB_OPENROUTER_API_KEY` / `OPEN_AGENT_HUB_GEMINI_API_KEY` /
     `OPEN_AGENT_HUB_NVIDIA_API_KEY`; slots 2 and 3 write the same
     names with `_2` / `_3` suffixes. Saving an existing slot rotates that slot's key. Raw keys are
     written to the hub repository's GitHub Actions secrets, never returned to the browser, and
     only metadata plus a masked key hint are stored in D1.
     No model IDs are hardcoded in the hub. Saving a key fetches that provider's live catalog and
     imports live models automatically for every provider (up to 40 per save). For providers whose
     catalogs publish pricing (OpenCode, OpenRouter), only free models are imported (ids ending in
     `:free` or `-free`, or zero prompt/completion pricing). Google Gemini and NVIDIA NIM are
     treated as free-tier providers: their catalogs do not publish pricing, so all of their live
     catalog models are imported without a pricing check. Existing model settings, including
     disabled models, priority, and tags, are preserved. Models for that provider that are missing
     from the live catalog are marked unavailable and skipped by routing instead of being retried;
     they are restored automatically if they reappear in a later catalog fetch. Catalog names
     provide conservative capability hints; otherwise models remain general. Healthy general
     models at the same priority are spread across different task prompts.
   - Add multiple model entries per provider with a display name, enabled flag, priority (lower runs
     first among equally matching models), and capability tags (`general`, `coding`, `planning`, `fast`, `simple`, `review`,
     `docs`). Use **Fetch live models** with a pasted key to load models from the provider's current
     catalog and pick a returned id, or enter a provider model id by hand. Catalogs change over
     time, so refresh discovery or use **Test connection** to verify a model id. Enabled models with
     a valid saved credential participate in routing; models marked invalid by validation or
     catalog reconciliation are skipped.
   - Adjust the per-model timeout (30–3600 seconds) and whether to fall back across enabled models
     that do not match the task's capability tags. Every eligible model is planned within the
     8,400-second watchdog budget; unused time carries forward to later models.
   - Use **Test connection** with a pasted key to validate a provider key/model without revealing
     the key; configuration errors (invalid key, unavailable model) are reported separately from
     temporary provider failures (rate limits, timeouts, service errors).
   Task dispatch sends task and run identifiers plus the registered repository name. The workflow
   fetches the model plan and task details from the hub before checkout, then
   tries each eligible model within the timeout and inactivity limit, falling back on rate limits,
   transient provider errors, timeouts, unavailable models, missing keys, and opaque provider
   errors. A rejected credential skips only models using that credential; invalid task input stops
   fallback immediately. After each retryable failure the workflow
   asks the hub's `runner/next-attempt` endpoint which model to try next; the hub records the
   outcome in per-model health memory (cooldowns and counters), re-ranks the run's stored candidate
   snapshot, and returns only a non-secret model/provider/slot reference. If the hub cannot be
   reached, the workflow falls back to the remaining precomputed plan. Models in an active cooldown
   are demoted in later runs but stay eligible as a last resort. Model switching happens only between
   complete attempts: each attempt is a separate `opencode run --model ...` process, never a model
   change inside one in-flight request, and the workspace is reset to the base commit before each
   retry so partial edits from a failed model do not carry over. Attempt output is forwarded to the
   Actions log with provider keys redacted and is bounded to avoid log flooding; a redacted failure
   excerpt is reported in the attempt detail and run error. Selected model and attempt outcomes are
   reported back to the hub as `modelRouting` in the callback.
   After project checks pass, an independent model reviews the change. If it finds an issue, the
   runner gives the feedback to the agent for one repair attempt, reruns the configured checks, and
   reviews the revised change again. A failed repair or second review stops the run.
6. Open a queued task (it starts automatically) or call `POST /api/tasks/:id/runs`. Dispatch sends
   only minimal inputs; callbacks are authenticated with the shared secret and replay-protected
   nonces. If a callback is missed, the hub reconciles status from the real GitHub Actions run.
   Existing legacy model configuration stays usable as a fallback attempt until pool models exist;
   the legacy `/api/github/model-key` routes remain available for backward compatibility.

The workflow requires the GitHub App's **Actions** and **Secrets** read/write permissions on the
hub repository, and **Contents** and **Pull requests** write permissions on target repositories; approve
installation updates after changing them. No Variables permission is needed because the hub uses
the existing Secrets permission for provider keys.

## Security notes

- HTTPS is required in production; put Cloudflare Access (or another access proxy) in front of the
  Worker if the deployment should not be reachable by URL alone.
- Passwords, password hashes, session tokens, cookies, provider API keys, `HUB_GROQ_API_KEY`, and
  callback secrets never appear in owner-facing responses, logs, workflow inputs, or stored
  database rows. Composer recordings are forwarded once to Groq and are never stored or logged.
  The runner token endpoint returns a short-lived scoped GitHub token only to the authenticated
  central workflow. The hub stores
  only credential metadata and masked key hints in D1; raw provider keys are written write-only to
  GitHub Actions secrets.
- `.env`, `.dev.vars`, `data/`, `backups/`, and `.wrangler/` are ignored by Git.
- The agent reads target repository content while a provider key is available to its process.
  Treat registered repositories and task prompts as trusted for agent execution; a malicious
  repository can try to induce the agent to reveal its key. Project checks run in a later step
  without provider keys, runner credentials, or GitHub tokens in their environment.
- One owner account, no public sign-up, teams, or password recovery. One GitHub connection; no
  webhooks or background sync. Rotating the password replaces `HUB_PASSWORD_HASH`.
- Back up SQLite/D1 exports and `.env` separately in a secret manager.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `HUB_PASSWORD_HASH` | Required. `pbkdf2-sha256$...` hash from `npm run hash-password`. |
| `HUB_SESSION_TTL_HOURS` | Session lifetime in hours (default `168`). |
| `HUB_PUBLIC_ORIGIN` | Exact public HTTPS origin (recommended). |
| `HUB_HOST`, `PORT`, `HUB_DB_PATH`, `HUB_STATIC_DIR` | Local Node server bind address, port, SQLite path, static dir. |
| `HUB_COOKIE_SECURE`, `HUB_TRUST_PROXY` | Local Node cookie/proxy settings. |
| `HUB_GITHUB_APP_ID`, `HUB_GITHUB_CLIENT_ID`, `HUB_GITHUB_APP_SLUG` | Public GitHub App identifiers. |
| `HUB_GITHUB_CLIENT_SECRET`, `HUB_GITHUB_APP_PRIVATE_KEY` | **Secrets.** GitHub App credentials; server-side only. |
| `HUB_EXECUTION_CALLBACK_SECRET` | **Secret.** Authenticates GitHub Actions callbacks. |
| `HUB_EXECUTION_RUNNER_SECRET` | **Secret.** Authenticates central runner context and token requests. |
| `HUB_RUNNER_REPOSITORY`, `HUB_RUNNER_REF` | Central workflow repository and branch. |
| `HUB_GROQ_API_KEY` | **Secret, optional.** Server-side Groq key for composer "Enhance prompt" and microphone dictation; separate from model-pool keys. |
| `HUB_GROQ_TEXT_MODEL`, `HUB_GROQ_TRANSCRIBE_MODEL` | Optional Groq model overrides (defaults `openai/gpt-oss-20b`, `whisper-large-v3-turbo`). |
| `HUB_GROQ_API_BASE_URL` | Test-only override for the Groq API base URL; leave unset in production. |
| `VITE_APP_NAME` | Public browser UI title. Never put secrets in `VITE_*`. |

Model API keys are not Worker/Node env vars: they are saved from the hub UI and stored only as the
provider-specific GitHub Actions secrets (`OPEN_AGENT_HUB_OPENCODE_API_KEY`,
`OPEN_AGENT_HUB_OPENROUTER_API_KEY`, `OPEN_AGENT_HUB_GEMINI_API_KEY`, plus `_2`/`_3` for additional
credential slots) in the hub repository. In the workflow, the OpenCode provider key is passed to the
OpenCode CLI as `OPENCODE_API_KEY`, OpenRouter as `OPENROUTER_API_KEY`, and Gemini as
`GEMINI_API_KEY` (plus its Google aliases).
D1 stores the provider credential slots, model entries, routing settings, per-model health memory,
and execution run routing metadata; the workflow fetches the ordered, non-secret model plan from the
hub and asks for dynamic next attempts without needing manual edits or legacy
`OPEN_AGENT_HUB_MODEL_CONFIG` secret.

## API overview

| Endpoint | Notes |
| --- | --- |
| `GET /api/health` | Public liveness check. |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/session` | Session auth; mutations require session + `X-CSRF-Token` + `Origin`. |
| `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id` | Registered project allowlist. |
| `GET/POST /api/tasks`, `GET/PATCH/DELETE /api/tasks/:id` | Tasks; cancel active tasks and delete tasks. |
| `POST /api/tasks/:id/runs`, `GET /api/tasks/:id/run`, `GET /api/execution/runs/:id` | Start a run and read real run state. |
| `POST /api/execution/callback`, `GET /api/execution/config` | Workflow callback and provider config. |
| `POST /api/execution/runner/context`, `POST /api/execution/runner/next-attempt`, `POST /api/execution/runner/token` | Authenticated central workflow context, dynamic next-attempt routing, and scoped target token. |
| `GET /api/github/status`, `POST /api/github/connect/{start,install,complete}` | GitHub App connection flow. |
| `GET /api/github/repositories`, `POST /api/github/projects`, `POST /api/github/disconnect` | Repository selection and project creation. |
| `GET/POST /api/github/model-key` | Legacy provider key statuses, active model selection, and per-provider key save (kept for compatibility). |
| `GET /api/github/model-pool` | Model pool status: providers, credentials, models, routing settings, and per-project secret status. |
| `POST /api/github/model-pool/credentials` | Save or rotate a write-only provider key in credential slots 1–3. |
| `POST/PATCH/DELETE /api/github/model-pool/models[/:id]` | Add, update, enable/disable, or delete model entries. |
| `PUT /api/github/model-pool/routing` | Save bounded retry, timeout, and cross-tag fallback settings. |
| `POST /api/github/model-pool/test` | Test a provider key/model connection with configuration vs temporary failure classification. |
| `POST /api/groq/improve` | Authenticated prompt enhancement (`{ text }`) that returns an editable `{ suggestion }` without changing drafts or creating tasks. |
| `POST /api/groq/transcribe` | Authenticated short-clip dictation (`{ audio, mimeType }`, base64, 2 MB decoded cap); returns `{ transcript }` without storing audio. |
| `POST /api/migration/import` | Confirmed import of legacy browser `localStorage` data. |

## Verification

```bash
npm run typecheck
npm test
npm run test:worker
npm run build
npm run worker:dry-run
```
