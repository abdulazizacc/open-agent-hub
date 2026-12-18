import {
  insertProjectRows,
  insertTaskRows,
  listProjects,
  taskExists,
  withTransaction,
} from './db.mjs'
import {
  validateLegacyProjectRecord,
  validateLegacyTaskRecord,
} from './validation.mjs'

function emptyCounts() {
  return { imported: 0, alreadyPresent: 0, invalid: 0 }
}

/**
 * Imports legacy browser records into SQLite inside one transaction.
 * Records are deduplicated by id and by normalized repository URL, so a
 * retried or partially failed import cannot create duplicates.
 */
export function importLegacyData(db, payload) {
  const result = { projects: emptyCounts(), tasks: emptyCounts() }

  withTransaction(db, () => {
    const projectsById = new Map(listProjects(db).map((project) => [project.id, project]))
    const projectIdByUrl = new Map(
      [...projectsById.values()].map((project) => [
        project.repositoryUrl.toLowerCase(),
        project.id,
      ]),
    )
    const legacyProjectIds = new Map()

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

      insertProjectRows(db, project)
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

      if (taskExists(db, task.id)) {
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

      insertTaskRows(db, { ...task, projectId: mappedProjectId })
      result.tasks.imported += 1
    }
  })

  return result
}
