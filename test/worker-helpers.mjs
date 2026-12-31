import { spawn, spawnSync } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { hashPasswordPbkdf2 } from '../server/password-hash.mjs'

const PROJECT = dirname(dirname(fileURLToPath(import.meta.url)))
const WRANGLER = join(PROJECT, 'node_modules', 'wrangler', 'bin', 'wrangler.js')

export const WORKER_TEST_PASSWORD = 'worker correct horse battery staple'

function wranglerEnv() {
  return {
    ...process.env,
    CI: '1',
    WRANGLER_SEND_METRICS: 'false',
    NO_UPDATE_NOTIFIER: '1',
    npm_config_update_notifier: 'false',
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((error) => {
        if (error) reject(error)
        else resolve(port)
      })
    })
  })
}

function waitForExit(child, timeoutMs = 15_000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

export function applyWorkerMigrations(stateDir) {
  const result = spawnSync(
    process.execPath,
    [
      WRANGLER,
      'd1',
      'migrations',
      'apply',
      'open-agent-hub',
      '--local',
      '--persist-to',
      stateDir,
    ],
    {
      cwd: PROJECT,
      env: wranglerEnv(),
      encoding: 'utf8',
      timeout: 120_000,
    },
  )
  if (result.status !== 0) {
    throw new Error(
      `D1 local migration failed (exit ${result.status}).\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    )
  }
}

let migratedTemplateDir = null
const passwordHashCache = new Map()

function getMigratedTemplateDir() {
  if (!migratedTemplateDir) {
    const dir = mkdtempSync(join(tmpdir(), 'oah-worker-template-'))
    applyWorkerMigrations(dir)
    migratedTemplateDir = dir
    process.once('exit', () => {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Ignore cleanup errors on exit.
      }
    })
  }
  return migratedTemplateDir
}

async function getCachedPasswordHash(password) {
  if (!passwordHashCache.has(password)) {
    passwordHashCache.set(password, await hashPasswordPbkdf2(password))
  }
  return passwordHashCache.get(password)
}

export async function startWorkerServer({
  persistTo,
  migrate = true,
  password = WORKER_TEST_PASSWORD,
  vars = {},
} = {}) {
  const ownsState = !persistTo
  const stateDir = persistTo ?? mkdtempSync(join(tmpdir(), 'oah-worker-state-'))
  if (migrate) {
    if (ownsState) {
      cpSync(getMigratedTemplateDir(), stateDir, { recursive: true })
    } else {
      applyWorkerMigrations(stateDir)
    }
  }

  const passwordHash = await getCachedPasswordHash(password)
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  // wrangler.jsonc may pin HUB_PUBLIC_ORIGIN to the deployed origin; local
  // tests must accept the ephemeral 127.0.0.1 origin unless explicitly overridden.
  const resolvedVars = { HUB_PUBLIC_ORIGIN: baseUrl, ...vars }
  const logs = []
  const child = spawn(
    process.execPath,
    [
      WRANGLER,
      'dev',
      '--local',
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--persist-to',
      stateDir,
      '--log-level',
      'warn',
      '--show-interactive-dev-session=false',
      '--var',
      `HUB_PASSWORD_HASH:${passwordHash}`,
      ...Object.entries(resolvedVars).flatMap(([key, value]) => [
        '--var',
        `${key}:${String(value)}`,
      ]),
    ],
    {
      cwd: PROJECT,
      env: wranglerEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()))
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()))

  const deadline = Date.now() + 60_000
  let ready = false
  let exited = false
  child.once('exit', () => {
    exited = true
  })
  while (Date.now() < deadline && !exited) {
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      if (response.ok) {
        ready = true
        break
      }
    } catch {
      // Workerd is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  if (!ready) {
    await killChild(child)
    if (ownsState) await removeState(stateDir)
    throw new Error(`Worker dev server did not start.\n${logs.join('').slice(-6000)}`)
  }

  return {
    baseUrl,
    stateDir,
    password,
    logs,
    async close() {
      await killChild(child)
      if (ownsState) await removeState(stateDir)
    },
  }
}

export async function startMockModelCatalogServer({ catalog = { data: [] }, status = 200 } = {}) {
  const requests = []
  const server = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({
      url: req.url ?? '/',
      method: req.method ?? 'GET',
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    })
    const payload = typeof catalog === 'function' ? catalog(req) : catalog
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(payload))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`
  return {
    baseUrl,
    requests,
    async close() {
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

async function killChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill('SIGTERM')
  }
  await waitForExit(child)
  // Give taskkill'd descendants a moment to release Miniflare's SQLite files
  // before the state-directory retry loop below starts.
  await delay(200)
}

export async function removeState(stateDir) {
  const deadline = Date.now() + 15_000
  let lastError
  while (Date.now() < deadline) {
    try {
      rmSync(stateDir, { recursive: true, force: true })
      return
    } catch (error) {
      lastError = error
      const retryable =
        error &&
        typeof error === 'object' &&
        ['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES'].includes(error.code)
      if (!retryable) throw error
      await delay(250)
    }
  }
  throw lastError
}
