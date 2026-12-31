import {
  TERMINAL_RUN_STATUSES,
  buildConversationUpdate,
  buildRunSummary,
  createId,
  toConversation,
  toConversationMessage,
} from '../../server/db/shared.mjs'
import { getTask } from './tasks.mjs'

export async function listConversations(db, { projectId = null } = {}) {
  let sql = 'SELECT * FROM conversations'
  const params = []
  if (projectId) {
    sql += ' WHERE project_id = ?'
    params.push(projectId)
  }
  sql += ' ORDER BY created_at DESC, rowid DESC'
  const { results } = await db.prepare(sql).bind(...params).all()
  return (results ?? []).map(toConversation)
}

export async function getConversation(db, id) {
  const row = await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first()
  return row ? toConversation(row) : null
}

export async function insertConversation(db, conversation) {
  await db
    .prepare(
      'INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      conversation.id,
      conversation.projectId,
      conversation.title,
      conversation.archived ? 1 : 0,
      conversation.createdAt,
      conversation.updatedAt,
    )
    .run()
}

export async function updateConversation(db, id, patch) {
  const update = buildConversationUpdate(patch)
  if (!update) return
  await db
    .prepare(`UPDATE conversations SET ${update.sets.join(', ')} WHERE id = ?`)
    .bind(...update.params, id)
    .run()
}

export async function conversationHasActiveTask(db, conversationId) {
  const row = await db
    .prepare(
      "SELECT 1 AS found FROM tasks WHERE conversation_id = ? AND status IN ('queued', 'running', 'needs_approval') LIMIT 1",
    )
    .bind(conversationId)
    .first()
  return Boolean(row)
}

export async function deleteConversation(db, id) {
  await db.batch([
    db
      .prepare(
        'UPDATE tasks SET conversation_id = NULL, conversation_removed = 1 WHERE conversation_id = ?',
      )
      .bind(id),
    db.prepare('UPDATE execution_runs SET conversation_id = NULL WHERE conversation_id = ?').bind(id),
    db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?').bind(id),
    db.prepare('DELETE FROM conversations WHERE id = ?').bind(id),
  ])
}

export async function listConversationMessages(db, conversationId) {
  const { results } = await db
    .prepare(
      'SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY position ASC',
    )
    .bind(conversationId)
    .all()
  return (results ?? []).map(toConversationMessage)
}

export async function insertConversationMessage(db, message) {
  await db
    .prepare(
      `INSERT INTO conversation_messages (
         id, conversation_id, position, role, content, task_id, execution_run_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      message.id,
      message.conversationId,
      message.position,
      message.role,
      message.content,
      message.taskId ?? null,
      message.executionRunId ?? null,
      message.createdAt,
    )
    .run()
}

export async function setConversationMessageRun(db, messageId, runId) {
  await db
    .prepare('UPDATE conversation_messages SET execution_run_id = ? WHERE id = ?')
    .bind(runId, messageId)
    .run()
}

export async function setTaskConversation(db, taskId, conversationId) {
  await db
    .prepare('UPDATE tasks SET conversation_id = ? WHERE id = ?')
    .bind(conversationId, taskId)
    .run()
}

export async function setExecutionRunConversation(db, runId, conversationId) {
  await db
    .prepare('UPDATE execution_runs SET conversation_id = ? WHERE id = ?')
    .bind(conversationId, runId)
    .run()
}

export async function noteTaskRun(db, taskId, runId) {
  const taskRow = await db
    .prepare('SELECT conversation_id FROM tasks WHERE id = ?')
    .bind(taskId)
    .first()
  if (!taskRow || !taskRow.conversation_id) return
  await db
    .prepare(
      'UPDATE conversation_messages SET execution_run_id = ? WHERE task_id = ? AND execution_run_id IS NULL AND role = ?',
    )
    .bind(runId, taskId, 'user')
    .run()
  const run = await db.prepare('SELECT * FROM execution_runs WHERE id = ?').bind(runId).first()
  if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) return
  const exists = await db
    .prepare(
      'SELECT 1 AS found FROM conversation_messages WHERE execution_run_id = ? AND role = ? LIMIT 1',
    )
    .bind(runId, 'agent')
    .first()
  if (exists) return
  const positionRow = await db
    .prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
    )
    .bind(taskRow.conversation_id)
    .first()
  const task = await getTask(db, taskId)
  await insertConversationMessage(db, {
    id: createId('msg'),
    conversationId: taskRow.conversation_id,
    position: positionRow.next_position,
    role: 'agent',
    content: buildRunSummary(run, task),
    taskId,
    executionRunId: runId,
    createdAt: run.updatedAt ?? new Date().toISOString(),
  })
}
