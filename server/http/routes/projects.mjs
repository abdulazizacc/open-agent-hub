import {
  hasErrors,
  validateProjectCreate,
  validateProjectUpdate,
} from '../../validation.mjs'
import { HttpError, projectNotFound, validationFailed } from '../errors.mjs'
import { createId } from '../util.mjs'

async function listOrCreateProjects(ctx) {
  const { deps, store } = ctx
  if (ctx.req.method === 'GET') {
    return ctx.json(200, { projects: await store.listProjects() })
  }
  const body = await ctx.readJsonBody(64 * 1024)
  const projects = await store.listProjects()
  const { values, errors } = validateProjectCreate(body, projects)
  if (hasErrors(errors)) throw validationFailed(errors)
  const project = {
    id: createId('prj'),
    name: values.name,
    repositoryUrl: values.repositoryUrl,
    defaultBranch: values.defaultBranch,
    checksCommand: values.checksCommand,
    createdAt: new Date(deps.now()).toISOString(),
  }
  await store.insertProject(project)
  return ctx.json(201, { project })
}

async function projectItem(ctx) {
  const { deps, store } = ctx
  const projectId = ctx.decodeSegment(ctx.params.id)
  if (ctx.req.method === 'GET') {
    const project = await store.getProject(projectId)
    if (!project) throw projectNotFound()
    return ctx.json(200, { project })
  }
  if (ctx.req.method === 'PATCH') {
    const current = await store.getProject(projectId)
    if (!current) throw projectNotFound()
    const body = await ctx.readJsonBody(64 * 1024)
    const { values, errors } = validateProjectUpdate(
      body,
      current,
      await store.listProjects(),
    )
    if (hasErrors(errors)) throw validationFailed(errors)
    await store.updateProject({ ...current, ...values })
    return ctx.json(200, { project: await store.getProject(projectId) })
  }
  const project = await store.getProject(projectId)
  if (!project) throw projectNotFound()
  if (await store.projectHasTasks(projectId)) {
    throw new HttpError(
      409,
      'project_in_use',
      'This project still has tasks. Delete its finished tasks before removing it.',
    )
  }
  await store.deleteProject(projectId)
  return ctx.json(200, { ok: true })
}

export const projectRoutes = [
  { method: 'GET', path: '/api/projects', handler: listOrCreateProjects },
  { method: 'POST', path: '/api/projects', handler: listOrCreateProjects },
  { method: 'GET', path: '/api/projects/:id', handler: projectItem },
  { method: 'PATCH', path: '/api/projects/:id', handler: projectItem },
  { method: 'DELETE', path: '/api/projects/:id', handler: projectItem },
]
