import { getGitHubConnection } from './auth.mjs'
import { listConversationMessages, noteTaskRun } from './conversations.mjs'
import {
  getAgentConfig,
  getAgentRouting,
  getModelHealth,
  listAgentModels,
  listModelCredentials,
  listModelHealth,
  saveModelHealth,
} from './model-pool.mjs'
import { getProject } from './projects.mjs'
import {
  parseJsonSafe,
  toExecutionRun,
  toExecutionRunPreflight,
  toExecutionRunRouting,
} from './shared.mjs'
import { getTask, setTaskResultRows } from './tasks.mjs'

export function setExecutionRunRouting(db, runId, routing, updatedAt = new Date().toISOString()) {
  const attempts = Array.isArray(routing?.attempts) ? routing.attempts : []
  db.prepare(
    `INSERT INTO execution_run_routing (run_id, model_id, display_name, attempts_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       model_id = excluded.model_id,
       display_name = excluded.display_name,
       attempts_json = excluded.attempts_json,
       updated_at = excluded.updated_at`,
  ).run(
    runId,
    routing?.selectedModel ?? null,
    typeof routing?.displayName === 'string' ? routing.displayName : null,
    JSON.stringify(attempts),
    updatedAt,
  )
}

export function getExecutionRunRouting(db, runId) {
  const row = db
    .prepare('SELECT model_id, attempts_json, updated_at FROM execution_run_routing WHERE run_id = ?')
    .get(runId)
  return toExecutionRunRouting(row)
}

export function setExecutionRunPlan(db, runId, plan, createdAt = new Date().toISOString()) {
  db.prepare(
    `INSERT INTO execution_run_plans (run_id, plan_json, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       plan_json = excluded.plan_json,
       created_at = excluded.created_at`,
  ).run(runId, JSON.stringify(plan), createdAt)
}

export function getExecutionRunPlan(db, runId) {
  const row = db
    .prepare('SELECT plan_json FROM execution_run_plans WHERE run_id = ?')
    .get(runId)
  return row ? parseJsonSafe(row.plan_json, null) : null
}

export function setExecutionRunPreflight(db, runId, results, createdAt = new Date().toISOString()) {
  db.prepare(
    'INSERT INTO execution_run_preflight (run_id, results_json, created_at) VALUES (?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET results_json = excluded.results_json, created_at = excluded.created_at',
  ).run(runId, JSON.stringify(results), createdAt)
}

export function getExecutionRunPreflight(db, runId) {
  const row = db
    .prepare('SELECT results_json, created_at FROM execution_run_preflight WHERE run_id = ?')
    .get(runId)
  return toExecutionRunPreflight(row)
}

function attachExecutionRunRouting(db, run) {
  if (!run) return run
  const routing = getExecutionRunRouting(db, run.id)
  if (routing) {
    run.modelRouting = {
      selectedModel: routing.selectedModel,
      attempts: routing.attempts,
    }
  }
  return run
}

export function insertExecutionRunRows(db, run) {
  db.prepare(
    `INSERT INTO execution_runs (
       id, task_id, repository_url, branch_name, status, workflow_id, workflow_name,
       created_at, updated_at, run_url, pull_request_url, pull_request_number,
       pull_request_title, conversation_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    run.id,
    run.taskId,
    run.repositoryUrl,
    run.branchName,
    run.status,
    run.workflowId ?? null,
    run.workflowName ?? null,
    run.createdAt,
    run.updatedAt,
    run.runUrl ?? null,
    run.pullRequest?.url ?? null,
    run.pullRequest?.number ?? null,
    run.pullRequest?.title ?? null,
    run.conversationId ?? null,
  )
}

export function getExecutionRun(db, id) {
  const row = db.prepare('SELECT * FROM execution_runs WHERE id = ?').get(id)
  return row ? attachExecutionRunRouting(db, toExecutionRun(row)) : null
}

export function listExecutionRuns(db, taskId) {
  return db
    .prepare('SELECT * FROM execution_runs WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(taskId)
    .map((row) => attachExecutionRunRouting(db, toExecutionRun(row)))
}

export function updateExecutionRunRows(db, id, patch) {
  db.prepare(
    `UPDATE execution_runs
     SET status = ?, updated_at = ?, run_url = ?, pull_request_url = ?,
         pull_request_number = ?, pull_request_title = ?
     WHERE id = ?`,
  ).run(
    patch.status,
    patch.updatedAt,
    patch.runUrl ?? null,
    patch.pullRequest?.url ?? null,
    patch.pullRequest?.number ?? null,
    patch.pullRequest?.title ?? null,
    id,
  )
}

export function claimExecutionCallbackNonce(db, nonce) {
  const result = db
    .prepare('INSERT OR IGNORE INTO execution_callback_nonces (nonce, created_at) VALUES (?, ?)')
    .run(nonce, new Date().toISOString())
  return result.changes > 0
}

export function createExecutionStore(db) {
  return {
    async listConversationMessages(conversationId) {
      return listConversationMessages(db, conversationId)
    },
    async getAgentConfig() {
      return getAgentConfig(db)
    },
    async getAgentRouting() {
      return getAgentRouting(db)
    },
    async listAgentModels() {
      return listAgentModels(db)
    },
    async listModelCredentials() {
      return listModelCredentials(db)
    },
    async listModelHealth() {
      return listModelHealth(db)
    },
    async getModelHealth(identity) {
      return getModelHealth(db, identity)
    },
    async saveModelHealth(record) {
      return saveModelHealth(db, record)
    },
    async setExecutionRunRouting(runId, routing) {
      setExecutionRunRouting(db, runId, routing)
    },
    async setExecutionRunPlan(runId, plan, createdAt) {
      setExecutionRunPlan(db, runId, plan, createdAt)
    },
    async getExecutionRunPlan(runId) {
      return getExecutionRunPlan(db, runId)
    },
    async setExecutionRunPreflight(runId, results) {
      setExecutionRunPreflight(db, runId, results)
    },
    async getExecutionRunPreflight(runId) {
      return getExecutionRunPreflight(db, runId)
    },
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
