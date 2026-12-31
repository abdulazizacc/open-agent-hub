import { toProject } from './shared.mjs'

export function listProjects(db) {
  return db
    .prepare('SELECT * FROM projects ORDER BY created_at DESC, rowid DESC')
    .all()
    .map(toProject)
}

export function getProject(db, id) {
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  return row ? toProject(row) : null
}

export function insertProjectRows(db, project) {
  db.prepare(
    `INSERT INTO projects (id, name, repository_url, default_branch, checks_command, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    project.id,
    project.name,
    project.repositoryUrl,
    project.defaultBranch,
    project.checksCommand,
    project.createdAt,
  )
}

export function updateProjectRows(db, project) {
  db.prepare(
    `UPDATE projects
     SET name = ?, repository_url = ?, default_branch = ?, checks_command = ?
     WHERE id = ?`,
  ).run(
    project.name,
    project.repositoryUrl,
    project.defaultBranch,
    project.checksCommand,
    project.id,
  )
}

export function deleteProjectRows(db, id) {
  db.prepare('DELETE FROM projects WHERE id = ?').run(id)
}

export function projectHasTasks(db, projectId) {
  return Boolean(
    db.prepare('SELECT 1 AS found FROM tasks WHERE project_id = ? LIMIT 1').get(projectId),
  )
}
