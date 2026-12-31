import {
  hasErrors,
  validateTaskCreate,
  validateTaskUpdate,
} from '../../validation.mjs'
import { HttpError, taskNotFound, validationFailed } from '../errors.mjs'
import { createId, isCancellableStatus, makeBranchName } from '../util.mjs'

async function listOrCreateTasks(ctx) {
  const { deps, store } = ctx
  if (ctx.req.method === 'GET') {
    return ctx.json(200, { tasks: await store.listTasks() })
  }
  await deps.rateLimit.consume('task-create', ctx.req)
  const body = await ctx.readJsonBody(64 * 1024)
  const projects = await store.listProjects()
  const { values, errors } = validateTaskCreate(body, projects)
  if (hasErrors(errors)) throw validationFailed(errors)
  const project = projects.find((item) => item.id === values.projectId)
  if (!project) {
    throw validationFailed({ projectId: 'That project is not registered. Register it first.' })
  }
  const timestamp = new Date(deps.now()).toISOString()
  const branchSuffix = createId('run').slice(-6)
  const task = {
    id: createId('tsk'),
    projectId: project.id,
    prompt: values.prompt,
    status: 'queued',
    branchName: makeBranchName(values.prompt, branchSuffix),
    createdAt: timestamp,
    updatedAt: timestamp,
    logs: [
      {
        id: createId('log'),
        at: timestamp,
        level: 'info',
        message: `Task queued for ${project.name}. Waiting for an execution provider to start it.`,
      },
    ],
    tests: [],
    changedFiles: [],
  }
  await store.insertTask(task)
  return ctx.json(201, { task })
}

async function taskItem(ctx) {
  const { deps, store } = ctx
  const taskId = ctx.decodeSegment(ctx.params.id)
  if (ctx.req.method === 'GET') {
    const task = await store.getTask(taskId)
    if (!task) throw taskNotFound()
    return ctx.json(200, { task })
  }
  if (ctx.req.method === 'PATCH') {
    const current = await store.getTask(taskId)
    if (!current) throw taskNotFound()
    const body = await ctx.readJsonBody(64 * 1024)
    const { errors } = validateTaskUpdate(body)
    if (hasErrors(errors)) throw validationFailed(errors)
    if (!isCancellableStatus(current.status)) {
      throw new HttpError(
        409,
        'invalid_state',
        'Only queued, running, or tasks awaiting approval can be cancelled.',
      )
    }
    const timestamp = new Date(deps.now()).toISOString()
    await store.cancelTask(taskId, timestamp, {
      id: createId('log'),
      at: timestamp,
      level: 'warning',
      message: 'Task cancelled from the hub.',
    })
    return ctx.json(200, { task: await store.getTask(taskId) })
  }
  const task = await store.getTask(taskId)
  if (!task) throw taskNotFound()
  await store.deleteTask(taskId)
  return ctx.json(200, { ok: true })
}

export const taskRoutes = [
  { method: 'GET', path: '/api/tasks', handler: listOrCreateTasks },
  { method: 'POST', path: '/api/tasks', handler: listOrCreateTasks },
  { method: 'GET', path: '/api/tasks/:id', handler: taskItem },
  { method: 'PATCH', path: '/api/tasks/:id', handler: taskItem },
  { method: 'DELETE', path: '/api/tasks/:id', handler: taskItem },
]
