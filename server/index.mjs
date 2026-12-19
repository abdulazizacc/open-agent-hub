import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createHubApp } from './app.mjs'
import { createGitHubProviderFromEnv } from './github-provider.mjs'

function fail(message) {
  console.error(`Could not start Open Agent Hub: ${message}`)
  process.exit(1)
}

if (existsSync('.env')) {
  try {
    process.loadEnvFile('.env')
  } catch (error) {
    fail(`could not read .env (${error instanceof Error ? error.message : 'unknown error'}).`)
  }
}

const passwordHash = process.env.HUB_PASSWORD_HASH
if (!passwordHash) {
  fail(
    'HUB_PASSWORD_HASH is not set. Run npm run hash-password -- "your password" and add the result to .env (see .env.example).',
  )
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}

const port = Number(process.env.PORT ?? '8787')
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  fail('PORT must be an integer between 0 and 65535.')
}

const ttlHours = Number(process.env.HUB_SESSION_TTL_HOURS ?? '168')
if (!Number.isFinite(ttlHours) || ttlHours <= 0 || ttlHours > 24 * 365) {
  fail('HUB_SESSION_TTL_HOURS must be a positive number no greater than 8760.')
}

const host = process.env.HUB_HOST?.trim() || '127.0.0.1'
const dbPath = process.env.HUB_DB_PATH?.trim() || './data/open-agent-hub.sqlite'
const cookieSecure = parseBoolean(
  process.env.HUB_COOKIE_SECURE,
  process.env.NODE_ENV === 'production',
)
const publicOrigin = process.env.HUB_PUBLIC_ORIGIN?.trim() || null
const trustProxy = parseBoolean(process.env.HUB_TRUST_PROXY, false)
const executionCallbackSecret =
  process.env.HUB_EXECUTION_CALLBACK_SECRET?.trim() || null
const staticDir = process.env.HUB_STATIC_DIR?.trim()
  ? resolve(process.env.HUB_STATIC_DIR.trim())
  : resolve('dist')

let app
try {
  app = createHubApp({
    dbPath,
    passwordHash,
    cookieSecure,
    sessionTtlMs: Math.round(ttlHours * 60 * 60 * 1000),
    publicOrigin,
    trustProxy,
    staticDir,
    executionCallbackSecret,
    githubProvider: createGitHubProviderFromEnv(process.env),
  })
} catch (error) {
  fail(error instanceof Error ? error.message : 'invalid configuration.')
}

const server = createServer(app.handler)

server.on('error', (error) => {
  console.error(
    `Could not start Open Agent Hub server: ${error instanceof Error ? error.message : 'unknown error'}`,
  )
  try {
    app.close()
  } catch {
    // Ignore close errors during startup failure.
  }
  process.exit(1)
})

server.listen(port, host, () => {
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host
  console.log(`Open Agent Hub listening on http://${displayHost}:${actualPort}`)
  if (!cookieSecure) {
    console.log(
      'HUB_COOKIE_SECURE is false: use this for local HTTP only. Set HUB_COOKIE_SECURE=true behind HTTPS.',
    )
  }
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1'
  if (!loopback && !cookieSecure) {
    console.warn(
      'Warning: the server is bound beyond localhost without Secure cookies. Put it behind HTTPS and an access-controlled private network.',
    )
  }
})

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  server.close(() => {
    try {
      app.close()
    } catch {
      // Ignore close errors during shutdown.
    }
    process.exit(0)
  })
  setTimeout(() => process.exit(0), 5000).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
