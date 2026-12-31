import { hasOnlyKeys, isRecord } from '../../validation.mjs'
import { HttpError } from '../errors.mjs'

async function importLegacy(ctx) {
  const body = await ctx.readJsonBody()
  if (
    !isRecord(body) ||
    !hasOnlyKeys(body, ['version', 'projects', 'tasks']) ||
    body.version !== 1 ||
    !Array.isArray(body.projects) ||
    !Array.isArray(body.tasks)
  ) {
    throw new HttpError(
      400,
      'invalid_migration_payload',
      'Migration data must contain version 1 projects and tasks arrays.',
    )
  }
  if (body.projects.length > 2000 || body.tasks.length > 5000) {
    throw new HttpError(413, 'payload_too_large', 'Migration data is too large.')
  }
  return ctx.json(200, await ctx.store.importLegacyData(body))
}

export const migrationRoutes = [
  { method: 'POST', path: '/api/migration/import', handler: importLegacy },
]
