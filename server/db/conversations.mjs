import { withTransaction } from './schema.mjs'
import {
  TERMINAL_RUN_STATUSES,
  buildConversationUpdate,
  buildRunSummary,
  conversationTitleFromPrompt,
  createId,
  toConversation,
  toConversationMessage,
} from './shared.mjs'
import { getTask } from './tasks.mjs'

export function listConversations(db, { projectId = null } = {}) {
  let sql = 'SELECT * FROM conversations'
  const params = []
  if (projectId !== null && projectId !== undefined) {
    sql += ' WHERE project_id = ?'
    params.push(projectId)
  }
  sql += ' ORDER BY created_at DESC, rowid DESC'
  return db.prepare(sql).all(...params).map(toConversation)
}

export function getConversation(db, id) {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id)
  return row ? toConversation(row) : null
}

export function insertConversation(db, conversation) {
  db.prepare(
    `INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    conversation.id,
    conversation.projectId,
    conversation.title,
    conversation.archived ? 1 : 0,
    conversation.createdAt,
    conversation.updatedAt,
  )
}

export function updateConversationRows(db, id, patch) {
  const update = buildConversationUpdate(patch)
  if (!update) return
  db.prepare(`UPDATE conversations SET ${update.sets.join(', ')} WHERE id = ?`).run(
    ...update.params,
    id,
  )
}

export function conversationHasActiveTask(db, conversationId) {
  return Boolean(
    db
      .prepare(
        "SELECT 1 AS found FROM tasks WHERE conversation_id = ? AND status IN ('queued', 'running', 'needs_approval') LIMIT 1",
      )
      .get(conversationId),
  )
}

export function deleteConversationRows(db, id) {
  withTransaction(db, () => {
    db.prepare(
      'UPDATE tasks SET conversation_id = NULL, conversation_removed = 1 WHERE conversation_id = ?',
    ).run(id)
    db.prepare('UPDATE execution_runs SET conversation_id = NULL WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
  })
}

export function listConversationMessages(db, conversationId) {
  return db
    .prepare(
      'SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY position ASC',
    )
    .all(conversationId)
    .map(toConversationMessage)
}

export function insertConversationMessage(db, message) {
  db.prepare(
    `INSERT INTO conversation_messages (
       id, conversation_id, position, role, content, task_id, execution_run_id, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    message.id,
    message.conversationId,
    message.position,
    message.role,
    message.content,
    message.taskId ?? null,
    message.executionRunId ?? null,
    message.createdAt,
  )
}

export function setConversationMessageRun(db, messageId, runId) {
  db.prepare('UPDATE conversation_messages SET execution_run_id = ? WHERE id = ?').run(
    runId,
    messageId,
  )
}

export function setTaskConversation(db, taskId, conversationId) {
  db.prepare('UPDATE tasks SET conversation_id = ? WHERE id = ?').run(conversationId, taskId)
}

export function setExecutionRunConversation(db, runId, conversationId) {
  db.prepare('UPDATE execution_runs SET conversation_id = ? WHERE id = ?').run(
    conversationId,
    runId,
  )
}

export function noteTaskRun(db, taskId, runId) {
  const taskRow = db.prepare('SELECT conversation_id FROM tasks WHERE id = ?').get(taskId)
  if (!taskRow || !taskRow.conversation_id) return
  db.prepare(
    'UPDATE conversation_messages SET execution_run_id = ? WHERE task_id = ? AND execution_run_id IS NULL AND role = ?',
  ).run(runId, taskId, 'user')
  const run = db.prepare('SELECT * FROM execution_runs WHERE id = ?').get(runId)
  if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) return
  const exists = db
    .prepare(
      'SELECT 1 AS found FROM conversation_messages WHERE execution_run_id = ? AND role = ? LIMIT 1',
    )
    .get(runId, 'agent')
  if (exists) return
  const conversationId = taskRow.conversation_id
  const positionRow = db
    .prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
    )
    .get(conversationId)
  const task = getTask(db, taskId)
  insertConversationMessage(db, {
    id: createId('msg'),
    conversationId,
    position: positionRow.next_position,
    role: 'agent',
    content: buildRunSummary(run, task),
    taskId,
    executionRunId: runId,
    createdAt: run.updatedAt ?? new Date().toISOString(),
  })
}

export function migrateConversations(db) {
  const tasks = db
    .prepare(
      'SELECT * FROM tasks WHERE conversation_id IS NULL AND conversation_removed = 0 ORDER BY created_at ASC, rowid ASC',
    )
    .all()
  for (const task of tasks) {
    if (task.conversation_id) continue
    withTransaction(db, () => {
      const now = task.created_at
      const conversation = {
        id: createId('conv'),
        projectId: task.project_id,
        title: conversationTitleFromPrompt(task.prompt),
        archived: false,
        createdAt: now,
        updatedAt: now,
      }
      insertConversation(db, conversation)
      setTaskConversation(db, task.id, conversation.id)
      const runs = db
        .prepare('SELECT * FROM execution_runs WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
        .all(task.id)
      for (const run of runs) {
        setExecutionRunConversation(db, run.id, conversation.id)
      }
      insertConversationMessage(db, {
        id: createId('msg'),
        conversationId: conversation.id,
        position: 0,
        role: 'user',
        content: task.prompt,
        taskId: task.id,
        executionRunId: runs.length > 0 ? runs[runs.length - 1].id : null,
        createdAt: task.created_at,
      })
    })
  }
}
