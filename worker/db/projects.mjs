import { toProject } from '../../server/db/shared.mjs'

export async function listProjects(db) {
  const { results } = await db
    .prepare('SELECT * FROM projects ORDER BY created_at DESC, rowid DESC')
    .all()
  return (results ?? []).map(toProject)
}

export async function getProject(db, id) {
  const row = await db.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first()
  return row ? toProject(row) : null
}

export function projectInsertStatement(db, project) {
  return db
    .prepare(
      `INSERT INTO projects (id, name, repository_url, default_branch, checks_command, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      project.id,
      project.name,
      project.repositoryUrl,
      project.defaultBranch,
      project.checksCommand,
      project.createdAt,
    )
}

export async function insertProject(db, project) {
  await projectInsertStatement(db, project).run()
}

export async function updateProject(db, project) {
  await db
    .prepare(
      `UPDATE projects
       SET name = ?, repository_url = ?, default_branch = ?, checks_command = ?
       WHERE id = ?`,
    )
    .bind(
      project.name,
      project.repositoryUrl,
      project.defaultBranch,
      project.checksCommand,
      project.id,
    )
    .run()
}

export async function deleteProject(db, id) {
  await db.prepare('DELETE FROM projects WHERE id = ?').bind(id).run()
}

export async function projectHasTasks(db, projectId) {
  const row = await db
    .prepare('SELECT 1 AS found FROM tasks WHERE project_id = ? LIMIT 1')
    .bind(projectId)
    .first()
  return Boolean(row)
}
