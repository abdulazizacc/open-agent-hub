import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHubApp } from '../server/app.mjs'
import { hashPassword } from '../server/security.mjs'

export const TEST_PASSWORD = 'correct horse battery staple'
export const TEST_PASSWORD_HASH = hashPassword(TEST_PASSWORD)

export async function startTestServer({ dbPath, ...overrides } = {}) {
  const ownsTempDir = !dbPath
  const tempDir = ownsTempDir ? mkdtempSync(join(tmpdir(), 'oah-test-')) : null
  const resolvedDbPath = dbPath ?? join(tempDir, 'test.sqlite')

  const app = createHubApp({
    dbPath: resolvedDbPath,
    passwordHash: TEST_PASSWORD_HASH,
    staticDir: null,
    logger: { error() {} },
    ...overrides,
  })

  const server = createServer(app.handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    baseUrl,
    app,
    server,
    dbPath: resolvedDbPath,
    async close() {
      await new Promise((resolve) => server.close(resolve))
      app.close()
      if (ownsTempDir) rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

export function createClient(baseUrl) {
  let cookie = ''
  let csrfToken = ''

  async function request(
    path,
    {
      method = 'GET',
      body,
      rawBody,
      headers = {},
      csrf = true,
      origin = baseUrl,
    } = {},
  ) {
    const finalHeaders = { ...(origin ? { Origin: origin } : {}), ...headers }
    if (cookie) finalHeaders.Cookie = cookie
    if (method !== 'GET' && csrf && csrfToken) {
      finalHeaders['X-CSRF-Token'] = csrfToken
    }

    let payload
    if (rawBody !== undefined) {
      payload = rawBody
    } else if (body !== undefined) {
      const hasContentType = Object.keys(finalHeaders).some(
        (key) => key.toLowerCase() === 'content-type',
      )
      if (!hasContentType) finalHeaders['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
    }

    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: finalHeaders,
      body: payload,
      redirect: 'manual',
    })

    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : []
    for (const setCookie of setCookies) {
      if (setCookie.startsWith('oah_session=')) {
        const pair = setCookie.split(';')[0]
        cookie = pair === 'oah_session=' ? '' : pair
      }
    }

    const text = await response.text()
    let parsed = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
    }
    return {
      status: response.status,
      headers: response.headers,
      setCookies,
      body: parsed,
      text,
    }
  }

  async function login(password = TEST_PASSWORD) {
    const response = await request('/api/auth/login', {
      method: 'POST',
      body: { password },
      csrf: false,
    })
    if (response.status === 200 && response.body?.csrfToken) {
      csrfToken = response.body.csrfToken
    }
    return response
  }

  return {
    request,
    login,
    get cookie() {
      return cookie
    },
    set cookie(value) {
      cookie = value
    },
    get csrfToken() {
      return csrfToken
    },
    set csrfToken(value) {
      csrfToken = value
    },
  }
}

export const VALID_PROJECT = {
  name: 'Notes app',
  repositoryUrl: 'https://github.com/example/notes-app',
  defaultBranch: 'main',
  checksCommand: 'npm test',
}

export const VALID_TASK = {
  projectId: 'prj_placeholder',
  prompt: 'Add keyboard shortcuts to the note editor and cover them with tests.',
}
