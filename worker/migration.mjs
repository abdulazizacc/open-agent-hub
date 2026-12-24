import {
  buildTaskInsertStatements,
  listProjects,
  listTaskIds,
  projectInsertStatement,
} from './db.mjs'
import {
  validateLegacyProjectRecord,
  validateLegacyTaskRecord,
} from '../server/validation.mjs'

function emptyCounts() {
  return { imported: 0, alreadyPresent: 0, invalid: 0 }
}

/**
 * Imports legacy browser records into D1 in one atomic batch.
 * Records are deduplicated by id and by normalized repository URL, so a
 * retried or partially failed import cannot create duplicates.
 */
export async function importLegacyData(db, payload) {
  const result = { projects: emptyCounts(), tasks: emptyCounts() }

  const existingProjects = await listProjects(db)
  const existingTaskIds = await listTaskIds(db)
  const projectsById = new Map(existingProjects.map((project) => [project.id, project]))
  const projectIdByUrl = new Map(
    existingProjects.map((project) => [project.repositoryUrl.toLowerCase(), project.id]),
  )
  const legacyProjectIds = new Map()
  const statements = []
  const seenTaskIds = new Set(existingTaskIds)

  for (const rawProject of payload.projects) {
    const project = validateLegacyProjectRecord(rawProject)
    if (!project) {
      result.projects.invalid += 1
      continue
    }

    const existingById = projectsById.get(project.id)
    if (existingById) {
      legacyProjectIds.set(project.id, existingById.id)
      result.projects.alreadyPresent += 1
      continue
    }

    const existingIdByUrl = projectIdByUrl.get(project.repositoryUrl.toLowerCase())
    if (existingIdByUrl) {
      legacyProjectIds.set(project.id, existingIdByUrl)
      result.projects.alreadyPresent += 1
      continue
    }

    statements.push(projectInsertStatement(db, project))
    projectsById.set(project.id, project)
    projectIdByUrl.set(project.repositoryUrl.toLowerCase(), project.id)
    legacyProjectIds.set(project.id, project.id)
    result.projects.imported += 1
  }

  for (const rawTask of payload.tasks) {
    const task = validateLegacyTaskRecord(rawTask)
    if (!task) {
      result.tasks.invalid += 1
      continue
    }

    if (seenTaskIds.has(task.id)) {
      result.tasks.alreadyPresent += 1
      continue
    }

    const mappedProjectId =
      legacyProjectIds.get(task.projectId) ??
      (projectsById.has(task.projectId) ? task.projectId : null)
    if (!mappedProjectId) {
      result.tasks.invalid += 1
      continue
    }

    const conversationId = `conv_legacy_${task.id}`
    statements.push(db.prepare(
      'INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)',
    ).bind(conversationId, mappedProjectId, task.prompt.trim().slice(0, 120), task.createdAt, task.updatedAt))
    statements.push(...buildTaskInsertStatements(db, {
      ...task, projectId: mappedProjectId, conversationId,
    }))
    statements.push(db.prepare(
      `INSERT INTO conversation_messages
       (id, conversation_id, position, role, content, task_id, execution_run_id, created_at)
       VALUES (?, ?, 0, 'user', ?, ?, NULL, ?)`,
    ).bind(`msg_legacy_${task.id}`, conversationId, task.prompt, task.id, task.createdAt))
    seenTaskIds.add(task.id)
    result.tasks.imported += 1
  }

  if (statements.length > 0) {
    // D1 runs batch statements in order inside one SQLite transaction.
    await db.batch(statements)
  }

  return result
}
