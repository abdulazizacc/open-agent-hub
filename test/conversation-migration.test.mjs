import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createClient, startTestServer, TEST_PASSWORD } from './helpers.mjs'

const LEGACY_MIGRATIONS = [
  '0001_initial.sql',
  '0002_github.sql',
  '0003_execution_runs.sql',
  '0004_execution_callback_nonces.sql',
  '0005_agent_config.sql',
  '0006_model_pool.sql',
  '0007_execution_run_plans.sql',
  '0008_model_health.sql',
]

function createLegacyDatabase(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON;')
  for (const file of LEGACY_MIGRATIONS) {
    db.exec(readFileSync(join('migrations', file), 'utf8'))
  }
  db.prepare(
    'INSERT INTO projects (id, name, repository_url, default_branch, checks_command, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    'prj_legacy',
    'Legacy app',
    'https://github.com/example/legacy',
    'main',
    '',
    '2026-01-01T00:00:00.000Z',
  )
  db.prepare(
    `INSERT INTO tasks (id, project_id, prompt, status, branch_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'tsk_legacy',
    'prj_legacy',
    'Legacy task first line\nLegacy task second line',
    'completed',
    'agent/legacy-task-first-line-abc123',
    '2026-01-01T00:00:00.000Z',
    '2026-01-02T00:00:00.000Z',
  )
  db.close()
}

test('existing tasks are migrated into conversations without losing prompts', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'oah-conversation-migration-'))
  const dbPath = join(tempDir, 'legacy.sqlite')
  createLegacyDatabase(dbPath)

  const server = await startTestServer({ dbPath })
  try {
    const client = createClient(server.baseUrl)
    const login = await client.login(TEST_PASSWORD)
    assert.equal(login.status, 200)

    const listResponse = await client.request('/api/conversations')
    assert.equal(listResponse.status, 200, JSON.stringify(listResponse.body))
    assert.equal(listResponse.body.conversations.length, 1)

    const conversation = listResponse.body.conversations[0]
    assert.equal(conversation.projectId, 'prj_legacy')
    assert.equal(conversation.title, 'Legacy task first line')

    const detailResponse = await client.request(`/api/conversations/${conversation.id}`)
    assert.equal(detailResponse.status, 200)
    assert.equal(detailResponse.body.messages.length, 1)
    assert.equal(detailResponse.body.messages[0].role, 'user')
    assert.equal(detailResponse.body.messages[0].content, 'Legacy task first line\nLegacy task second line')
    assert.equal(detailResponse.body.messages[0].taskId, 'tsk_legacy')

    // The task keeps its prompt and is linked to the conversation.
    const taskResponse = await client.request('/api/tasks/tsk_legacy')
    assert.equal(taskResponse.status, 200)
    assert.equal(taskResponse.body.task.prompt, 'Legacy task first line\nLegacy task second line')
    assert.equal(taskResponse.body.task.conversationId, conversation.id)
  } finally {
    await server.close()
  }
})
