import {
  applyExecutionCallback,
  claimNextModelAttempt,
  getRunnerContext,
  getRunnerTargetToken,
  recordRunnerCatalogPreflight,
  startTaskRun,
  syncTaskRun,
} from '../../execution-runner.mjs'
import { HttpError, executionNotConfigured, taskNotFound } from '../errors.mjs'

function runnerRequestConfig(deps) {
  return {
    runnerRepository: deps.runnerConfig.repository,
    runnerRef: deps.runnerConfig.ref,
  }
}

async function executionCallback(ctx) {
  const { deps } = ctx
  if (!deps.executionStore) throw executionNotConfigured()
  if (!deps.executionCallbackSecret) {
    throw executionNotConfigured('Execution callback secret is not configured on this server.')
  }
  const providedSecret = ctx.req.header('x-execution-callback-secret')
  if (
    typeof providedSecret !== 'string' ||
    !deps.crypto.safeEqualText(providedSecret, deps.executionCallbackSecret)
  ) {
    throw new HttpError(401, 'invalid_execution_secret', 'Invalid execution callback secret.')
  }
  const body = await ctx.readJsonBody(64 * 1024)
  let result
  try {
    result = await applyExecutionCallback(deps.executionStore, body)
  } catch (error) {
    throw ctx.runnerErrorToHttpError(error)
  }
  return ctx.json(200, { task: result.task })
}

async function executionRunner(ctx) {
  const { deps } = ctx
  if (!deps.executionStore || !deps.githubActions || !deps.executionRunnerSecret) {
    throw executionNotConfigured('Execution runner is not configured on this server.')
  }
  const providedSecret = ctx.req.header('x-execution-runner-secret')
  if (
    typeof providedSecret !== 'string' ||
    !deps.crypto.safeEqualText(providedSecret, deps.executionRunnerSecret)
  ) {
    throw new HttpError(
      401,
      'invalid_execution_runner_secret',
      'Invalid execution runner secret.',
    )
  }
  const body = await ctx.readJsonBody(64 * 1024)
  try {
    const { pathname } = ctx.req
    if (pathname === '/api/execution/runner/context') {
      return ctx.json(200, await getRunnerContext(deps.executionStore, body, deps.runnerConfig))
    }
    if (pathname === '/api/execution/runner/next-attempt') {
      return ctx.json(200, await claimNextModelAttempt(deps.executionStore, body))
    }
    if (pathname === '/api/execution/runner/catalog-preflight') {
      return ctx.json(200, await recordRunnerCatalogPreflight(deps.executionStore, body))
    }
    return ctx.json(
      200,
      await getRunnerTargetToken(deps.executionStore, deps.githubActions, body, deps.runnerConfig),
    )
  } catch (error) {
    throw ctx.runnerErrorToHttpError(error)
  }
}

async function executionConfig(ctx) {
  ctx.requireExecutionStore()
  const { deps } = ctx
  const configured = Boolean(
    deps.githubActions && deps.executionCallbackSecret && deps.executionRunnerSecret,
  )
  return ctx.json(200, { configured })
}

async function executionRun(ctx) {
  const store = ctx.requireExecutionStore()
  const runId = ctx.decodeSegment(ctx.params.id)
  let run = null
  try {
    run = await store.getExecutionRun(runId)
  } catch (error) {
    throw ctx.runnerErrorToHttpError(error)
  }
  if (!run) throw new HttpError(404, 'run_not_found', 'Execution run not found.')
  const task = await store.getTask(run.taskId)
  if (!task) throw taskNotFound()
  return ctx.json(200, { task, run })
}

async function startTaskRunRoute(ctx) {
  const { deps, store } = ctx
  ctx.requireExecutionStore()
  if (!deps.executionCallbackSecret) {
    throw executionNotConfigured('Execution callback secret is not configured on this server.')
  }
  if (!deps.executionRunnerSecret) {
    throw executionNotConfigured('Execution runner secret is not configured on this server.')
  }
  if (!deps.githubActions) throw executionNotConfigured()
  const taskId = ctx.decodeSegment(ctx.params.id)
  const task = await store.getTask(taskId)
  if (!task) throw taskNotFound()
  let result
  try {
    result = await startTaskRun(
      deps.executionStore,
      deps.githubActions,
      taskId,
      runnerRequestConfig(deps),
    )
  } catch (error) {
    throw ctx.runnerErrorToHttpError(error)
  }
  return ctx.json(200, { run: result.run, task: result.task })
}

async function syncTaskRunRoute(ctx) {
  const { deps } = ctx
  ctx.requireExecutionStore()
  const taskId = ctx.decodeSegment(ctx.params.id)
  let result
  try {
    result = await syncTaskRun(
      deps.executionStore,
      deps.githubActions,
      taskId,
      runnerRequestConfig(deps),
    )
  } catch (error) {
    throw ctx.runnerErrorToHttpError(error)
  }
  if (!result) throw taskNotFound()
  return ctx.json(200, { task: result.task, run: result.run })
}

export const executionRoutes = [
  { method: 'POST', path: '/api/execution/callback', handler: executionCallback, public: true },
  ...[
    '/api/execution/runner/context',
    '/api/execution/runner/token',
    '/api/execution/runner/next-attempt',
    '/api/execution/runner/catalog-preflight',
  ].map((path) => ({ method: 'POST', path, handler: executionRunner, public: true })),
  { method: 'GET', path: '/api/execution/config', handler: executionConfig },
  { method: 'GET', path: '/api/execution/runs/:id', handler: executionRun },
  { method: 'POST', path: '/api/tasks/:id/runs', handler: startTaskRunRoute },
  { method: 'GET', path: '/api/tasks/:id/run', handler: syncTaskRunRoute },
]
