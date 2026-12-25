import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  claimExecutionCallbackNonce,
  getExecutionRun,
  getGitHubConnection,
  getProject,
  getTask,
  insertExecutionRunRows,
  listExecutionRuns,
  noteTaskRun,
  openDatabase,
  saveGitHubConnection,
  setTaskResultRows,
  updateExecutionRunRows,
} from '../server/db.mjs'
import { TEST_PASSWORD, VALID_PROJECT, createClient, startTestServer } from './helpers.mjs'

const CALLBACK_SECRET = 'test-execution-callback-secret'

function makeStore(db) {
  return {
    async getTask(id) {
      return getTask(db, id)
    },
    async getProject(id) {
      return getProject(db, id)
    },
    async getGitHubConnection() {
      return getGitHubConnection(db)
    },
    async insertExecutionRun(run) {
      insertExecutionRunRows(db, run)
    },
    async getExecutionRun(id) {
      return getExecutionRun(db, id)
    },
    async listExecutionRuns(taskId) {
      return listExecutionRuns(db, taskId)
    },
    async updateExecutionRun(id, patch) {
      updateExecutionRunRows(db, id, patch)
    },
    async claimExecutionCallbackNonce(nonce) {
      return claimExecutionCallbackNonce(db, nonce)
    },
    async setTaskResult(taskId, data) {
      setTaskResultRows(db, taskId, data)
    },
    async noteTaskRun(taskId, runId) {
      noteTaskRun(db, taskId, runId)
    },
  }
}

function makeFakeGithub(pullRequestState = 'open') {
  return {
    async getPullRequestState() {
      return pullRequestState
    },
    async findWorkflow() {
      return { id: '42', name: 'Open Agent Hub task runner', path: 'open-agent-hub.yml' }
    },
    async dispatchWorkflow() {
      return { id: 'wr_1', htmlUrl: 'https://github.com/example/notes-app/actions/runs/1' }
    },
  }
}

async function createProject(client) {
  const response = await client.request('/api/projects', {
    method: 'POST',
    body: VALID_PROJECT,
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.project
}

async function createConversation(client, projectId, title) {
  const response = await client.request('/api/conversations', {
    method: 'POST',
    body: { projectId, ...(title ? { title } : {}) },
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.conversation
}

async function submitMessage(client, conversationId, content) {
  return client.request(`/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: { content },
  })
}

test('conversation endpoints require authentication and CSRF-protected mutations', async () => {
  const server = await startTestServer()
  try {
    const unauth = createClient(server.baseUrl)
    const unauthResponse = await unauth.request('/api/conversations')
    assert.equal(unauthResponse.status, 401)
    assert.equal(unauthResponse.body.error.code, 'authentication_required')

    const client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)

    const createWithoutCsrf = await client.request('/api/conversations', {
      method: 'POST',
      body: { projectId: 'prj_missing' },
      csrf: false,
    })
    assert.equal(createWithoutCsrf.status, 403)
    assert.equal(createWithoutCsrf.body.error.code, 'csrf_failed')

    const originResponse = await client.request('/api/conversations', {
      method: 'POST',
      body: { projectId: 'prj_missing' },
      origin: 'https://evil.example',
    })
    assert.equal(originResponse.status, 403)
    assert.equal(originResponse.body.error.code, 'origin_rejected')

    const deleteWithoutCsrf = await client.request('/api/conversations/conv_missing', {
      method: 'DELETE',
      csrf: false,
    })
    assert.equal(deleteWithoutCsrf.status, 403)
    assert.equal(deleteWithoutCsrf.body.error.code, 'csrf_failed')
  } finally {
    await server.close()
  }
})

test('conversations can be created, listed, filtered by project, read, renamed, and archived', async () => {
  const server = await startTestServer()
  try {
    const client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const project = await createProject(client)
    const otherProjectResponse = await client.request('/api/projects', {
      method: 'POST',
      body: { ...VALID_PROJECT, repositoryUrl: 'https://github.com/example/other' },
    })
    assert.equal(otherProjectResponse.status, 201)
    const otherProject = otherProjectResponse.body.project

    const conversation = await createConversation(client, project.id, 'Fix the login bug')
    assert.equal(conversation.projectId, project.id)
    assert.equal(conversation.title, 'Fix the login bug')
    assert.equal(conversation.archived, false)

    const listResponse = await client.request('/api/conversations')
    assert.equal(listResponse.status, 200)
    assert.equal(listResponse.body.conversations.length, 1)

    const filteredResponse = await client.request(
      `/api/conversations?projectId=${encodeURIComponent(otherProject.id)}`,
    )
    assert.equal(filteredResponse.status, 200)
    assert.deepEqual(filteredResponse.body.conversations, [])

    const missingProjectResponse = await client.request(
      `/api/conversations?projectId=${encodeURIComponent('prj_missing')}`,
    )
    assert.equal(missingProjectResponse.status, 404)
    assert.equal(missingProjectResponse.body.error.code, 'project_not_found')

    const getResponse = await client.request(`/api/conversations/${conversation.id}`)
    assert.equal(getResponse.status, 200)
    assert.equal(getResponse.body.conversation.id, conversation.id)
    assert.deepEqual(getResponse.body.messages, [])

    const renameResponse = await client.request(`/api/conversations/${conversation.id}`, {
      method: 'PATCH',
      body: { title: 'Fix the login bug (updated)' },
    })
    assert.equal(renameResponse.status, 200)
    assert.equal(renameResponse.body.conversation.title, 'Fix the login bug (updated)')

    const badRename = await client.request(`/api/conversations/${conversation.id}`, {
      method: 'PATCH',
      body: { title: 42 },
    })
    assert.equal(badRename.status, 422)

    const archiveResponse = await client.request(
      `/api/conversations/${conversation.id}/archive`,
      { method: 'POST' },
    )
    assert.equal(archiveResponse.status, 200)
    assert.equal(archiveResponse.body.conversation.archived, true)

    const archivedMessage = await submitMessage(client, conversation.id, 'Another request')
    assert.equal(archivedMessage.status, 409)
    assert.equal(archivedMessage.body.error.code, 'conversation_archived')

    const unarchiveResponse = await client.request(
      `/api/conversations/${conversation.id}/archive`,
      { method: 'POST' },
    )
    assert.equal(unarchiveResponse.status, 200)
    assert.equal(unarchiveResponse.body.conversation.archived, false)

    const missing = await client.request('/api/conversations/conv_missing')
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error.code, 'conversation_not_found')
  } finally {
    await server.close()
  }
})

test('conversations can be removed; active requests block removal and tasks stay detached', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'oah-conversations-'))
  const dbPath = join(tempDir, 'test.sqlite')
  let server = await startTestServer({ dbPath })
  try {
    let client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const project = await createProject(client)
    const conversation = await createConversation(client, project.id, 'Remove me')
    const messageResponse = await submitMessage(client, conversation.id, 'Add a toggle.')
    assert.equal(messageResponse.status, 201, JSON.stringify(messageResponse.body))
    const taskId = messageResponse.body.task.id

    const blocked = await client.request(`/api/conversations/${conversation.id}`, {
      method: 'DELETE',
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.error.code, 'conversation_run_in_progress')

    const cancel = await client.request(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body))

    const removed = await client.request(`/api/conversations/${conversation.id}`, {
      method: 'DELETE',
    })
    assert.equal(removed.status, 200, JSON.stringify(removed.body))
    assert.equal(removed.body.ok, true)

    const missing = await client.request(`/api/conversations/${conversation.id}`)
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error.code, 'conversation_not_found')

    const missingMessages = await client.request(
      `/api/conversations/${conversation.id}/messages`,
    )
    assert.equal(missingMessages.status, 404)

    const list = await client.request('/api/conversations')
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.conversations, [])

    const preservedTask = await client.request(`/api/tasks/${taskId}`)
    assert.equal(preservedTask.status, 200)
    assert.equal(preservedTask.body.task.prompt, 'Add a toggle.')
    assert.equal(preservedTask.body.task.conversationId, null)

    const missingDelete = await client.request('/api/conversations/conv_missing', {
      method: 'DELETE',
    })
    assert.equal(missingDelete.status, 404)
    assert.equal(missingDelete.body.error.code, 'conversation_not_found')

    // Restart: a detached task must not be backfilled into a new conversation.
    await server.close()
    server = await startTestServer({ dbPath })
    client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const listAfterRestart = await client.request('/api/conversations')
    assert.equal(listAfterRestart.status, 200, JSON.stringify(listAfterRestart.body))
    assert.deepEqual(listAfterRestart.body.conversations, [])
    const taskAfterRestart = await client.request(`/api/tasks/${taskId}`)
    assert.equal(taskAfterRestart.status, 200)
    assert.equal(taskAfterRestart.body.task.conversationId, null)
  } finally {
    await server.close()
  }
})

test('submitting a message creates a task and a user message; duplicate submissions are rejected', async () => {
  const server = await startTestServer()
  try {
    const client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const project = await createProject(client)
    const conversation = await createConversation(client, project.id)

    const messageResponse = await submitMessage(client, conversation.id, 'Add a dark mode toggle.')
    assert.equal(messageResponse.status, 201, JSON.stringify(messageResponse.body))
    assert.equal(messageResponse.body.message.role, 'user')
    assert.equal(messageResponse.body.message.taskId, messageResponse.body.task.id)
    assert.equal(messageResponse.body.task.status, 'queued')
    assert.equal(messageResponse.body.task.conversationId, conversation.id)

    const duplicateResponse = await submitMessage(client, conversation.id, 'Second request')
    assert.equal(duplicateResponse.status, 409)
    assert.equal(duplicateResponse.body.error.code, 'conversation_run_in_progress')

    const detailResponse = await client.request(`/api/conversations/${conversation.id}`)
    assert.equal(detailResponse.status, 200)
    assert.equal(detailResponse.body.messages.length, 1)
    assert.equal(detailResponse.body.messages[0].content, 'Add a dark mode toggle.')
    assert.ok(detailResponse.body.messages[0].task)
    assert.equal(detailResponse.body.messages[0].task.id, messageResponse.body.task.id)

    // Validation: empty and non-string content are rejected.
    const emptyResponse = await submitMessage(client, conversation.id, '')
    assert.equal(emptyResponse.status, 422)
    const invalidResponse = await client.request(`/api/conversations/${conversation.id}/messages`, {
      method: 'POST',
      body: { content: 5 },
    })
    assert.equal(invalidResponse.status, 422)
  } finally {
    await server.close()
  }
})

test('sending a chat message without Run task stores a conversational reply without creating a task', async () => {
  const server = await startTestServer()
  try {
    const client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const project = await createProject(client)
    const conversation = await createConversation(client, project.id)
    const response = await client.request(`/api/conversations/${conversation.id}/messages`, {
      method: 'POST', body: { content: 'Can you explain the repository structure?', runTask: false },
    })
    assert.equal(response.status, 201, JSON.stringify(response.body))
    assert.equal(response.body.task, undefined)
    const detail = await client.request(`/api/conversations/${conversation.id}`)
    assert.equal(detail.body.messages.length, 2)
    assert.equal(detail.body.messages[0].role, 'user')
    assert.equal(detail.body.messages[1].role, 'agent')
  } finally {
    await server.close()
  }
})

test('concurrent message submissions are serialized; only one active request per conversation', async () => {
  const server = await startTestServer()
  try {
    const client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const project = await createProject(client)
    const conversation = await createConversation(client, project.id)

    const [first, second] = await Promise.all([
      submitMessage(client, conversation.id, 'First request'),
      submitMessage(client, conversation.id, 'Second request'),
    ])
    assert.equal(first.status, 201, JSON.stringify(first.body))
    assert.equal(second.status, 409)
    assert.equal(second.body.error.code, 'conversation_run_in_progress')

    const listResponse = await client.request(`/api/conversations/${conversation.id}`)
    assert.equal(listResponse.body.messages.length, 1)
  } finally {
    await server.close()
  }
})

test('follow-ups reuse an open PR or a pushed failed branch', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'oah-conversations-'))
  const dbPath = join(tempDir, 'test.sqlite')
  const db = openDatabase(dbPath)
  saveGitHubConnection(db, {
    installationId: '1',
    accountLogin: 'example',
    accountType: 'User',
    connectedAt: '2026-01-01T00:00:00.000Z',
  })
  const server = await startTestServer({
    dbPath,
    executionStore: makeStore(db),
    executionCallbackSecret: CALLBACK_SECRET,
    executionRunnerSecret: 'test-execution-runner-secret',
    githubActions: makeFakeGithub(),
  })
  try {
    const client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const project = await createProject(client)
    const conversation = await createConversation(client, project.id)

    // First request: submit a message, start its run, then complete it with a PR.
    const firstMessage = await submitMessage(client, conversation.id, 'Add a dark mode toggle.')
    assert.equal(firstMessage.status, 201, JSON.stringify(firstMessage.body))
    const firstTaskId = firstMessage.body.task.id
    const startResponse = await client.request(`/api/tasks/${firstTaskId}/runs`, {
      method: 'POST',
    })
    assert.equal(startResponse.status, 200, JSON.stringify(startResponse.body))
    const runId = startResponse.body.run.id

    const callbackResponse = await client.request('/api/execution/callback', {
      method: 'POST',
      body: {
        taskId: firstTaskId,
        runId,
        status: 'completed',
        nonce: 'nonce-conv-1',
        pullRequest: {
          url: 'https://github.com/example/notes-app/pull/7',
          number: 7,
          title: 'Add a dark mode toggle',
        },
      },
      csrf: false,
      headers: { 'x-execution-callback-secret': CALLBACK_SECRET },
    })
    assert.equal(callbackResponse.status, 200, JSON.stringify(callbackResponse.body))

    // The run link is visible on the user message, plus an agent response for the finished run.
    const detailResponse = await client.request(`/api/conversations/${conversation.id}`)
    assert.equal(detailResponse.status, 200)
    assert.equal(detailResponse.body.messages.length, 2)
    assert.equal(detailResponse.body.messages[0].role, 'user')
    assert.equal(detailResponse.body.messages[0].executionRunId, runId)
    assert.ok(detailResponse.body.messages[0].run)
    assert.equal(detailResponse.body.messages[0].run.status, 'completed')
    assert.equal(detailResponse.body.messages[1].role, 'agent')
    assert.equal(detailResponse.body.messages[1].executionRunId, runId)

    // Follow-up continues on the conversation branch (the branch with the open PR).
    const secondMessage = await submitMessage(client, conversation.id, 'Also add a light mode toggle.')
    assert.equal(secondMessage.status, 201, JSON.stringify(secondMessage.body))
    assert.equal(secondMessage.body.task.branchName, firstMessage.body.task.branchName)

    // A failed run with pushed changes must keep its branch for the next request.
    const failConversation = await createConversation(client, project.id, 'Fix the flaky test')
    const failMessage = await submitMessage(client, failConversation.id, 'Make the flaky test deterministic.')
    assert.equal(failMessage.status, 201, JSON.stringify(failMessage.body))
    const failTaskId = failMessage.body.task.id
    const failStart = await client.request(`/api/tasks/${failTaskId}/runs`, {
      method: 'POST',
    })
    assert.equal(failStart.status, 200, JSON.stringify(failStart.body))
    const failRunId = failStart.body.run.id
    const failCallback = await client.request('/api/execution/callback', {
      method: 'POST',
      body: {
        taskId: failTaskId,
        runId: failRunId,
        status: 'failed',
        nonce: 'nonce-conv-2',
        error: 'The workflow failed.',
        logs: [{
          id: 'log-pushed-branch',
          at: '2026-01-01T00:01:00.000Z',
          level: 'info',
          message: `Pushed branch ${failMessage.body.task.branchName}.`,
        }],
      },
      csrf: false,
      headers: { 'x-execution-callback-secret': CALLBACK_SECRET },
    })
    assert.equal(failCallback.status, 200, JSON.stringify(failCallback.body))

    const failDetail = await client.request(`/api/conversations/${failConversation.id}`)
    assert.equal(failDetail.status, 200)
    assert.equal(failDetail.body.messages[0].run.status, 'failed')
    // Agent response message for the finished run.
    assert.equal(failDetail.body.messages.filter((m) => m.role === 'agent').length, 1)

    const failFollowUp = await submitMessage(client, failConversation.id, 'Retry the flaky test.')
    assert.equal(failFollowUp.status, 201, JSON.stringify(failFollowUp.body))
    assert.equal(
      failFollowUp.body.task.branchName,
      failMessage.body.task.branchName,
      'A pushed failed run must resume from its branch.',
    )

    const noPushConversation = await createConversation(client, project.id, 'Retry without saved changes')
    const noPushTask = await submitMessage(client, noPushConversation.id, 'Try a change that cannot be saved.')
    db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(noPushTask.body.task.id)
    const noPushFollowUp = await submitMessage(client, noPushConversation.id, 'Try the change again.')
    assert.notEqual(noPushFollowUp.body.task.branchName, noPushTask.body.task.branchName)
  } finally {
    await server.close()
  }
})

test('a closed pull request starts a fresh conversation branch', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'oah-closed-pr-')), 'test.sqlite')
  const db = openDatabase(dbPath)
  const server = await startTestServer({ dbPath, githubActions: makeFakeGithub('closed') })
  try {
    const client = createClient(server.baseUrl)
    await client.login(TEST_PASSWORD)
    const project = await createProject(client)
    const conversation = await createConversation(client, project.id)
    const first = await submitMessage(client, conversation.id, 'First change')
    assert.equal(first.status, 201)
    db.prepare("UPDATE tasks SET status = 'completed', pull_request_url = ?, pull_request_number = 7 WHERE id = ?")
      .run('https://github.com/example/notes-app/pull/7', first.body.task.id)
    const second = await submitMessage(client, conversation.id, 'Another change')
    assert.equal(second.status, 201, JSON.stringify(second.body))
    assert.notEqual(second.body.task.branchName, first.body.task.branchName)
  } finally {
    await server.close()
    db.close()
  }
})
