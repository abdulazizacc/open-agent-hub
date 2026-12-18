import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hashPasswordPbkdf2 } from '../server/password-hash.mjs'
import {
  TEST_PASSWORD,
  TEST_PASSWORD_HASH,
  VALID_PROJECT,
  VALID_TASK,
  createClient,
  startTestServer,
} from './helpers.mjs'

async function createProject(client, overrides = {}) {
  const response = await client.request('/api/projects', {
    method: 'POST',
    body: { ...VALID_PROJECT, ...overrides },
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.project
}

async function createTask(client, projectId, prompt = VALID_TASK.prompt) {
  const response = await client.request('/api/tasks', {
    method: 'POST',
    body: { projectId, prompt },
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.task
}

async function signedInClient(server, password = TEST_PASSWORD) {
  const client = createClient(server.baseUrl)
  const response = await client.login(password)
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return client
}

test('requires authentication for private API and issues secure cookie sessions', async () => {
  const server = await startTestServer()
  try {
    const client = createClient(server.baseUrl)

    const initialSession = await client.request('/api/auth/session')
    assert.equal(initialSession.status, 200)
    assert.deepEqual(initialSession.body, { authenticated: false })
    assert.equal(initialSession.headers.get('cache-control'), 'no-store')

    const guardedRequests = [
      ['GET', '/api/projects'],
      ['POST', '/api/projects', VALID_PROJECT],
      ['GET', '/api/tasks'],
      ['POST', '/api/tasks', VALID_TASK],
      ['GET', '/api/projects/prj_any'],
      ['GET', '/api/tasks/tsk_any'],
      ['POST', '/api/migration/import', { version: 1, projects: [], tasks: [] }],
      ['POST', '/api/auth/logout'],
    ]
    for (const [method, path, body] of guardedRequests) {
      const response = await client.request(path, { method, body })
      assert.equal(response.status, 401, `${method} ${path}`)
      assert.equal(response.body.error.code, 'authentication_required')
    }

    const wrongPassword = await client.login('not-the-password')
    assert.equal(wrongPassword.status, 401)
    assert.equal(wrongPassword.body.error.code, 'invalid_credentials')
    assert.equal(client.cookie, '')
    assert.equal(wrongPassword.body.csrfToken, undefined)

    const login = await client.login()
    assert.equal(login.status, 200)
    assert.equal(login.body.authenticated, true)
    assert.equal(typeof login.body.csrfToken, 'string')
    assert.equal(login.body.token, undefined)
    assert.equal(login.body.password, undefined)
    assert.ok(!login.text.includes(TEST_PASSWORD))
    assert.ok(!login.text.includes(TEST_PASSWORD_HASH))
    assert.ok(!login.text.includes('scrypt$'))

    assert.equal(login.setCookies.length, 1)
    const setCookie = login.setCookies[0]
    assert.match(setCookie, /^oah_session=/)
    assert.match(setCookie, /; HttpOnly/)
    assert.match(setCookie, /; SameSite=Strict/)
    assert.match(setCookie, /; Path=\//)
    assert.ok(!setCookie.includes('; Secure'), 'Secure is off for local HTTP test configuration')
    assert.ok(!setCookie.includes(TEST_PASSWORD))

    const session = await client.request('/api/auth/session')
    assert.equal(session.status, 200)
    assert.equal(session.body.authenticated, true)
    assert.equal(session.body.csrfToken, login.body.csrfToken)
    assert.equal(session.body.token, undefined)

    const missingCsrf = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      csrf: false,
    })
    assert.equal(missingCsrf.status, 403)
    assert.equal(missingCsrf.body.error.code, 'csrf_failed')

    const wrongCsrf = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      csrf: false,
      headers: { 'X-CSRF-Token': 'wrong-token' },
    })
    assert.equal(wrongCsrf.status, 403)
    assert.equal(wrongCsrf.body.error.code, 'csrf_failed')

    const wrongOrigin = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      origin: 'https://attacker.example',
    })
    assert.equal(wrongOrigin.status, 403)
    assert.equal(wrongOrigin.body.error.code, 'origin_rejected')

    const missingOrigin = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      origin: null,
    })
    assert.equal(missingOrigin.status, 403)
    assert.equal(missingOrigin.body.error.code, 'origin_rejected')

    const created = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
    })
    assert.equal(created.status, 201)

    const oldCookie = client.cookie
    const logout = await client.request('/api/auth/logout', { method: 'POST' })
    assert.equal(logout.status, 200)
    assert.equal(logout.body.ok, true)
    assert.match(logout.setCookies[0], /Max-Age=0/)
    assert.equal(client.cookie, '')

    const staleSession = await fetch(`${server.baseUrl}/api/projects`, {
      headers: { Cookie: oldCookie },
    })
    assert.equal(staleSession.status, 401)
    const staleSessionBody = await staleSession.json()
    assert.equal(staleSessionBody.error.code, 'authentication_required')

    const afterLogout = await client.request('/api/projects')
    assert.equal(afterLogout.status, 401)
  } finally {
    await server.close()
  }
})

test('marks cookies Secure when configured and expires stored sessions', async () => {
  const server = await startTestServer({
    cookieSecure: true,
    sessionTtlMs: 60_000,
  })
  try {
    const client = await signedInClient(server)
    const session = await client.request('/api/auth/session')
    const loginCookie = client.cookie
    assert.ok(loginCookie)
    assert.ok(session.body.authenticated)

    // Expire the session directly in SQLite to verify server-side enforcement.
    server.app.db
      .prepare('UPDATE sessions SET expires_at = ?')
      .run(Date.now() - 1000)

    const afterExpiry = await client.request('/api/projects')
    assert.equal(afterExpiry.status, 401)
    const sessionAfterExpiry = await client.request('/api/auth/session')
    assert.equal(sessionAfterExpiry.status, 200)
    assert.deepEqual(sessionAfterExpiry.body, { authenticated: false })

    const freshLogin = await client.login()
    assert.equal(freshLogin.status, 200)
    assert.match(freshLogin.setCookies[0], /; Secure/)
  } finally {
    await server.close()
  }
})

test('validates project and task input on the server', async () => {
  const server = await startTestServer()
  try {
    const client = await signedInClient(server)

    const invalidProject = await client.request('/api/projects', {
      method: 'POST',
      body: {
        name: 'x',
        repositoryUrl: 'http://github.com/example/repo',
        defaultBranch: 'bad branch',
        checksCommand: 'x'.repeat(501),
      },
    })
    assert.equal(invalidProject.status, 422)
    assert.equal(invalidProject.body.error.code, 'validation_failed')
    assert.ok(invalidProject.body.error.fields.name)
    assert.ok(invalidProject.body.error.fields.repositoryUrl)
    assert.ok(invalidProject.body.error.fields.defaultBranch)
    assert.ok(invalidProject.body.error.fields.checksCommand)

    const nonStringProject = await client.request('/api/projects', {
      method: 'POST',
      body: { ...VALID_PROJECT, name: 42, checksCommand: ['npm test'] },
    })
    assert.equal(nonStringProject.status, 422)
    assert.ok(nonStringProject.body.error.fields.name)
    assert.ok(nonStringProject.body.error.fields.checksCommand)

    const unexpectedProjectField = await client.request('/api/projects', {
      method: 'POST',
      body: { ...VALID_PROJECT, demo: true },
    })
    assert.equal(unexpectedProjectField.status, 422)
    assert.ok(unexpectedProjectField.body.error.fields._form)

    const project = await createProject(client, {
      repositoryUrl: 'https://github.com/Example/Notes-App.git/',
    })
    assert.equal(project.repositoryUrl, 'https://github.com/Example/Notes-App')

    const duplicate = await client.request('/api/projects', {
      method: 'POST',
      body: {
        ...VALID_PROJECT,
        repositoryUrl: 'https://github.com/example/notes-app/',
      },
    })
    assert.equal(duplicate.status, 422)
    assert.match(duplicate.body.error.fields.repositoryUrl, /already registered/i)

    const missingContentType = await client.request('/api/projects', {
      method: 'POST',
      rawBody: JSON.stringify(VALID_PROJECT),
      headers: { 'Content-Type': 'text/plain' },
    })
    assert.equal(missingContentType.status, 415)

    const malformedJson = await client.request('/api/projects', {
      method: 'POST',
      rawBody: '{"name":',
      headers: { 'Content-Type': 'application/json' },
    })
    assert.equal(malformedJson.status, 400)
    assert.equal(malformedJson.body.error.code, 'invalid_json')

    const unknownProject = await client.request('/api/tasks', {
      method: 'POST',
      body: { projectId: 'prj_not_registered', prompt: VALID_TASK.prompt },
    })
    assert.equal(unknownProject.status, 422)
    assert.match(unknownProject.body.error.fields.projectId, /not registered/i)

    const shortPrompt = await client.request('/api/tasks', {
      method: 'POST',
      body: { projectId: project.id, prompt: 'too short' },
    })
    assert.equal(shortPrompt.status, 422)
    assert.ok(shortPrompt.body.error.fields.prompt)

    const longPrompt = await client.request('/api/tasks', {
      method: 'POST',
      body: { projectId: project.id, prompt: 'x'.repeat(4001) },
    })
    assert.equal(longPrompt.status, 422)
    assert.ok(longPrompt.body.error.fields.prompt)

    const extraTaskField = await client.request('/api/tasks', {
      method: 'POST',
      body: {
        projectId: project.id,
        prompt: VALID_TASK.prompt,
        status: 'completed',
      },
    })
    assert.equal(extraTaskField.status, 422)
    assert.ok(extraTaskField.body.error.fields._form)

    const task = await createTask(client, project.id, `  ${VALID_TASK.prompt}  `)
    assert.equal(task.projectId, project.id)
    assert.equal(task.prompt, VALID_TASK.prompt)
    assert.equal(task.status, 'queued')
    assert.equal(task.logs.length, 1)
    assert.match(task.logs[0].message, /Task queued for Notes app/)
    assert.deepEqual(task.tests, [])
    assert.deepEqual(task.changedFiles, [])
    assert.equal(task.runUrl, undefined)
    assert.equal(task.pullRequest, undefined)
  } finally {
    await server.close()
  }
})

test('enforces the registered-project allowlist and supports project/task CRUD', async () => {
  const server = await startTestServer()
  try {
    const client = await signedInClient(server)

    const projectA = await createProject(client, {
      name: 'Alpha',
      repositoryUrl: 'https://github.com/example/alpha',
    })
    const projectB = await createProject(client, {
      name: 'Beta',
      repositoryUrl: 'https://github.com/example/beta',
    })

    const rejectedTask = await client.request('/api/tasks', {
      method: 'POST',
      body: {
        projectId: 'prj_unregistered',
        prompt: 'Change something in an unregistered project.',
      },
    })
    assert.equal(rejectedTask.status, 422)
    assert.ok(rejectedTask.body.error.fields.projectId)

    const task = await createTask(client, projectA.id)
    const secondTask = await createTask(
      client,
      projectA.id,
      'Refactor the export flow and add regression tests.',
    )

    const projectUpdate = await client.request(`/api/projects/${projectB.id}`, {
      method: 'PATCH',
      body: {
        name: 'Beta renamed',
        defaultBranch: 'develop',
        checksCommand: 'npm run test && npm run lint',
      },
    })
    assert.equal(projectUpdate.status, 200)
    assert.equal(projectUpdate.body.project.name, 'Beta renamed')
    assert.equal(projectUpdate.body.project.defaultBranch, 'develop')
    assert.equal(projectUpdate.body.project.checksCommand, 'npm run test && npm run lint')
    assert.equal(projectUpdate.body.project.repositoryUrl, projectB.repositoryUrl)

    const duplicateProjectUpdate = await client.request(
      `/api/projects/${projectB.id}`,
      {
        method: 'PATCH',
        body: { repositoryUrl: projectA.repositoryUrl },
      },
    )
    assert.equal(duplicateProjectUpdate.status, 422)
    assert.match(
      duplicateProjectUpdate.body.error.fields.repositoryUrl,
      /already registered/i,
    )

    const emptyProjectUpdate = await client.request(`/api/projects/${projectB.id}`, {
      method: 'PATCH',
      body: {},
    })
    assert.equal(emptyProjectUpdate.status, 422)

    const listTasks = await client.request('/api/tasks')
    assert.equal(listTasks.status, 200)
    assert.equal(listTasks.body.tasks.length, 2)
    assert.deepEqual(
      new Set(listTasks.body.tasks.map((item) => item.id)),
      new Set([task.id, secondTask.id]),
    )

    const getTask = await client.request(`/api/tasks/${task.id}`)
    assert.equal(getTask.status, 200)
    assert.equal(getTask.body.task.id, task.id)

    const tryMarkRunning = await client.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'running' },
    })
    assert.equal(tryMarkRunning.status, 422)
    assert.ok(tryMarkRunning.body.error.fields.status)

    const tryReassignProject = await client.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { projectId: projectB.id },
    })
    assert.equal(tryReassignProject.status, 422)
    assert.ok(tryReassignProject.body.error.fields._form)

    const cancel = await client.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancel.status, 200)
    assert.equal(cancel.body.task.status, 'cancelled')
    assert.equal(cancel.body.task.logs.length, 2)
    assert.equal(cancel.body.task.logs[1].level, 'warning')
    assert.equal(cancel.body.task.logs[1].message, 'Task cancelled from the hub.')

    const cancelAgain = await client.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancelAgain.status, 409)
    assert.equal(cancelAgain.body.error.code, 'invalid_state')

    const deleteQueued = await client.request(`/api/tasks/${secondTask.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteQueued.status, 409)
    assert.equal(deleteQueued.body.error.code, 'invalid_state')

    const deleteProjectInUse = await client.request(`/api/projects/${projectA.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteProjectInUse.status, 409)
    assert.equal(deleteProjectInUse.body.error.code, 'project_in_use')

    const deleteCancelled = await client.request(`/api/tasks/${task.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteCancelled.status, 200)
    assert.equal(deleteCancelled.body.ok, true)
    const deletedTaskGet = await client.request(`/api/tasks/${task.id}`)
    assert.equal(deletedTaskGet.status, 404)

    const cancelSecond = await client.request(`/api/tasks/${secondTask.id}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancelSecond.status, 200)
    const deleteSecond = await client.request(`/api/tasks/${secondTask.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteSecond.status, 200)

    const deleteProject = await client.request(`/api/projects/${projectA.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteProject.status, 200)
    const missingProject = await client.request(`/api/projects/${projectA.id}`)
    assert.equal(missingProject.status, 404)

    const projects = await client.request('/api/projects')
    assert.equal(projects.body.projects.length, 1)
    assert.equal(projects.body.projects[0].id, projectB.id)
  } finally {
    await server.close()
  }
})

test('imports legacy data safely, skips invalid and demo records, and deduplicates retries', async () => {
  const server = await startTestServer()
  try {
    const client = await signedInClient(server)
    const existingProject = await createProject(client, {
      name: 'Existing server project',
      repositoryUrl: 'https://github.com/acme/existing',
    })

    const richTask = {
      id: 'tsk_legacy_rich',
      projectId: 'prj_legacy_alpha',
      prompt: 'Add offline draft autosave with conflict handling.',
      status: 'pr_ready',
      branchName: 'agent/add-offline-draft-autosave-abc123',
      createdAt: '2026-01-02T10:00:00.000Z',
      updatedAt: '2026-01-02T10:05:00.000Z',
      logs: [
        {
          id: 'log_legacy_1',
          at: '2026-01-02T10:00:00.000Z',
          level: 'info',
          message: 'Task queued for Alpha.',
        },
      ],
      tests: [
        {
          id: 'test_legacy_1',
          name: 'autosave suite',
          outcome: 'passed',
          durationMs: 1234,
          details: 'All checks passed',
        },
      ],
      changedFiles: [
        { path: 'src/editor.ts', change: 'modified', additions: 12, deletions: 3 },
      ],
      runUrl: 'https://github.com/acme/alpha/actions/runs/1',
      pullRequest: {
        url: 'https://github.com/acme/alpha/pull/7',
        number: 7,
        title: 'Add offline autosave',
      },
      approvalNote: 'Reviewed in browser before import.',
    }

    const payload = {
      version: 1,
      projects: [
        {
          id: 'prj_legacy_alpha',
          name: 'Alpha',
          repositoryUrl: 'https://github.com/acme/alpha.git/',
          defaultBranch: 'main',
          checksCommand: 'npm test',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
        {
          id: 'prj_bad_name',
          name: 'x',
          repositoryUrl: 'https://github.com/acme/bad',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
        {
          id: 'prj_demo',
          name: 'Demo project',
          repositoryUrl: 'https://github.com/acme/demo',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
          demo: true,
        },
        {
          id: 'prj_legacy_existing',
          name: 'Local copy of existing project',
          repositoryUrl: 'https://github.com/ACME/existing/',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
        {
          id: 'prj_legacy_alpha_dup',
          name: 'Alpha duplicate URL',
          repositoryUrl: 'https://github.com/acme/alpha/',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
      ],
      tasks: [
        richTask,
        {
          id: 'tsk_legacy_existing_link',
          projectId: 'prj_legacy_existing',
          prompt: 'Link this task to the project already stored on the server.',
          status: 'queued',
          branchName: 'agent/link-existing-xyz789',
          createdAt: '2026-01-03T08:00:00.000Z',
          updatedAt: '2026-01-03T08:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
        {
          id: 'tsk_legacy_dup_project_link',
          projectId: 'prj_legacy_alpha_dup',
          prompt: 'Reference the duplicate legacy project record by URL mapping.',
          status: 'queued',
          branchName: 'agent/dup-project-link-111111',
          createdAt: '2026-01-03T09:00:00.000Z',
          updatedAt: '2026-01-03T09:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
        {
          id: 'tsk_legacy_orphan',
          projectId: 'prj_missing',
          prompt: 'This task references a project that was never valid.',
          status: 'queued',
          branchName: 'agent/orphan-000000',
          createdAt: '2026-01-03T10:00:00.000Z',
          updatedAt: '2026-01-03T10:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
        {
          id: 'tsk_legacy_demo',
          projectId: 'prj_legacy_alpha',
          prompt: 'Demo task that must never be imported into the real database.',
          status: 'queued',
          branchName: 'agent/demo-000000',
          createdAt: '2026-01-03T11:00:00.000Z',
          updatedAt: '2026-01-03T11:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
          demo: true,
        },
        {
          id: 'tsk_legacy_invalid_prompt',
          projectId: 'prj_legacy_alpha',
          prompt: 'short',
          status: 'queued',
          branchName: 'agent/invalid-000000',
          createdAt: '2026-01-03T12:00:00.000Z',
          updatedAt: '2026-01-03T12:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
      ],
    }

    const invalidEnvelope = await client.request('/api/migration/import', {
      method: 'POST',
      body: { version: 2, projects: [], tasks: [] },
    })
    assert.equal(invalidEnvelope.status, 400)
    assert.equal(invalidEnvelope.body.error.code, 'invalid_migration_payload')

    const first = await client.request('/api/migration/import', {
      method: 'POST',
      body: payload,
    })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.deepEqual(first.body, {
      projects: { imported: 1, alreadyPresent: 2, invalid: 2 },
      tasks: { imported: 3, alreadyPresent: 0, invalid: 3 },
    })

    const projectsAfterFirst = await client.request('/api/projects')
    assert.equal(projectsAfterFirst.body.projects.length, 2)
    const alpha = projectsAfterFirst.body.projects.find(
      (project) => project.id === 'prj_legacy_alpha',
    )
    assert.ok(alpha)
    assert.equal(alpha.repositoryUrl, 'https://github.com/acme/alpha')
    assert.equal(alpha.createdAt, '2026-01-01T09:00:00.000Z')

    const tasksAfterFirst = await client.request('/api/tasks')
    assert.equal(tasksAfterFirst.body.tasks.length, 3)
    const taskIds = new Set(tasksAfterFirst.body.tasks.map((task) => task.id))
    assert.ok(taskIds.has('tsk_legacy_rich'))
    assert.ok(taskIds.has('tsk_legacy_existing_link'))
    assert.ok(taskIds.has('tsk_legacy_dup_project_link'))
    assert.ok(!taskIds.has('tsk_legacy_orphan'))
    assert.ok(!taskIds.has('tsk_legacy_demo'))
    assert.ok(!taskIds.has('tsk_legacy_invalid_prompt'))

    const importedRich = tasksAfterFirst.body.tasks.find(
      (task) => task.id === 'tsk_legacy_rich',
    )
    assert.deepEqual(importedRich, richTask)

    const existingLink = tasksAfterFirst.body.tasks.find(
      (task) => task.id === 'tsk_legacy_existing_link',
    )
    assert.equal(existingLink.projectId, existingProject.id)
    assert.deepEqual(existingLink.logs, [])

    const dupLink = tasksAfterFirst.body.tasks.find(
      (task) => task.id === 'tsk_legacy_dup_project_link',
    )
    assert.equal(dupLink.projectId, 'prj_legacy_alpha')

    const retry = await client.request('/api/migration/import', {
      method: 'POST',
      body: payload,
    })
    assert.equal(retry.status, 200)
    assert.deepEqual(retry.body, {
      projects: { imported: 0, alreadyPresent: 3, invalid: 2 },
      tasks: { imported: 0, alreadyPresent: 3, invalid: 3 },
    })

    const projectsAfterRetry = await client.request('/api/projects')
    const tasksAfterRetry = await client.request('/api/tasks')
    assert.equal(projectsAfterRetry.body.projects.length, 2)
    assert.equal(tasksAfterRetry.body.tasks.length, 3)
  } finally {
    await server.close()
  }
})

test('rate limits login attempts and task creation', async () => {
  const loginServer = await startTestServer({
    loginRateLimit: { windowMs: 60_000, max: 2 },
  })
  try {
    const client = createClient(loginServer.baseUrl)
    const first = await client.login('wrong-1')
    assert.equal(first.status, 401)
    const second = await client.login('wrong-2')
    assert.equal(second.status, 401)
    const blocked = await client.login(TEST_PASSWORD)
    assert.equal(blocked.status, 429)
    assert.equal(blocked.body.error.code, 'rate_limited')
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1)
    assert.equal(client.cookie, '')
  } finally {
    await loginServer.close()
  }

  const taskServer = await startTestServer({
    taskRateLimit: { windowMs: 60_000, max: 2 },
  })
  try {
    const client = await signedInClient(taskServer)
    const project = await createProject(client)
    await createTask(client, project.id, 'First allowed task for the rate limit window.')
    await createTask(client, project.id, 'Second allowed task for the rate limit window.')

    const blocked = await client.request('/api/tasks', {
      method: 'POST',
      body: {
        projectId: project.id,
        prompt: 'Third task should be rejected by the rate limiter.',
      },
    })
    assert.equal(blocked.status, 429)
    assert.equal(blocked.body.error.code, 'rate_limited')
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1)

    const tasks = await client.request('/api/tasks')
    assert.equal(tasks.body.tasks.length, 2)
  } finally {
    await taskServer.close()
  }
})

test('persists projects, tasks, and sessions in SQLite across server restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oah-persist-'))
  const dbPath = join(dir, 'hub.sqlite')
  let first
  let second
  try {
    first = await startTestServer({ dbPath })
    const client = await signedInClient(first)
    const project = await createProject(client)
    const task = await createTask(client, project.id)
    const savedCookie = client.cookie
    const savedCsrf = client.csrfToken
    await first.close()
    first = null

    second = await startTestServer({ dbPath })
    const restartedClient = createClient(second.baseUrl)
    restartedClient.cookie = savedCookie
    restartedClient.csrfToken = savedCsrf

    const projects = await restartedClient.request('/api/projects')
    assert.equal(projects.status, 200)
    assert.equal(projects.body.projects.length, 1)
    assert.equal(projects.body.projects[0].id, project.id)

    const tasks = await restartedClient.request('/api/tasks')
    assert.equal(tasks.status, 200)
    assert.equal(tasks.body.tasks.length, 1)
    assert.equal(tasks.body.tasks[0].id, task.id)
    assert.equal(tasks.body.tasks[0].projectId, project.id)

    assert.equal(restartedClient.cookie, savedCookie)
    const cancel = await restartedClient.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancel.status, 200)
    assert.equal(cancel.body.task.status, 'cancelled')
    assert.equal(cancel.body.task.logs.length, 2)
  } finally {
    if (first) await first.close()
    if (second) await second.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('serves the SPA with security headers and blocks path traversal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oah-static-'))
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Hub test</title>')
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log("hub")')

  const server = await startTestServer({ staticDir: dir })
  try {
    const root = await fetch(`${server.baseUrl}/`)
    assert.equal(root.status, 200)
    assert.match(root.headers.get('content-type'), /text\/html/)
    assert.equal(root.headers.get('x-frame-options'), 'DENY')
    assert.match(root.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.match(await root.text(), /Hub test/)

    const deepLink = await fetch(`${server.baseUrl}/tasks/tsk_example`)
    assert.equal(deepLink.status, 200)
    assert.match(await deepLink.text(), /Hub test/)

    const asset = await fetch(`${server.baseUrl}/assets/app.js`)
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('content-type'), /javascript/)
    assert.match(asset.headers.get('cache-control'), /immutable/)

    const missingAsset = await fetch(`${server.baseUrl}/assets/missing.js`)
    assert.equal(missingAsset.status, 404)

    const traversal = await fetch(`${server.baseUrl}/%2e%2e/package.json`)
    assert.ok([400, 403, 404].includes(traversal.status))
    assert.ok(!(await traversal.text()).includes('"open-agent-hub"'))

    const unknownApi = await fetch(`${server.baseUrl}/api/nope`)
    assert.equal(unknownApi.status, 401)
  } finally {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Node server accepts the portable PBKDF2 password hash used by Workers', async () => {
  const passwordHash = await hashPasswordPbkdf2(TEST_PASSWORD)
  assert.match(passwordHash, /^pbkdf2-sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/)

  const server = await startTestServer({ passwordHash })
  try {
    const client = createClient(server.baseUrl)
    const wrong = await client.login('wrong portable password')
    assert.equal(wrong.status, 401)
    assert.equal(wrong.body.error.code, 'invalid_credentials')

    const login = await client.login(TEST_PASSWORD)
    assert.equal(login.status, 200)
    assert.equal(login.body.authenticated, true)
    assert.ok(!login.text.includes('pbkdf2-sha256$'))
    assert.ok(!login.text.includes(TEST_PASSWORD))
  } finally {
    await server.close()
  }
})
