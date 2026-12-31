import {
  applyModelPatch,
  buildCredentialRecord,
  buildModelPoolStatus,
  buildModelRecord,
  mergeAgentRouting,
  planCredentialSlot,
  publicAgentModel,
  publicAgentRouting,
  publicModelCredential,
  runModelConnectionCheck,
  runModelDiscovery,
  saveCredentialSecretToProjects,
  syncModelPoolCatalogAfterCredentialSave,
} from '../../model-pool.mjs'
import { listModelProviders } from '../../model-providers.mjs'
import {
  hasErrors,
  validateAgentModelBody,
  validateAgentRoutingBody,
  validateAgentRoutingBudget,
  validateModelCredentialBody,
  validateModelDiscoverBody,
  validateModelTestBody,
} from '../../validation.mjs'
import { HttpError, validationFailed } from '../errors.mjs'

async function modelPoolAccess(ctx, connectionMessage) {
  const githubProvider = ctx.requireGithubProvider()
  await ctx.requireGitHubConnection(connectionMessage)
  const projects = await ctx.store.listProjects()
  return { githubProvider, projects }
}

async function listModelPool(ctx) {
  const { deps, store } = ctx
  const { githubProvider, projects } = await modelPoolAccess(
    ctx,
    'Connect GitHub before managing the model pool.',
  )
  const status = await buildModelPoolStatus({
    githubProvider,
    runnerRepository: deps.runnerConfig.repository,
    projects,
    credentials: await store.listModelCredentials(),
    models: await store.listAgentModels(),
    routing: await store.getAgentRouting(),
    logger: deps.logger,
  })
  return ctx.json(200, { providers: listModelProviders(), ...status })
}

async function saveCredential(ctx) {
  const { deps, store } = ctx
  const { githubProvider, projects } = await modelPoolAccess(
    ctx,
    'Connect GitHub before managing the model pool.',
  )
  const body = await ctx.readJsonBody(64 * 1024)
  const { values, errors } = validateModelCredentialBody(body)
  if (hasErrors(errors)) throw validationFailed(errors)
  const planned = planCredentialSlot({
    providerId: values.provider,
    requestedSlot: values.slot,
    credentials: await store.listModelCredentials(),
  })
  if (planned.error) {
    throw new HttpError(409, planned.error.code, planned.error.message)
  }
  const record = buildCredentialRecord({
    existing: planned.existing,
    providerId: values.provider,
    slot: planned.slot,
    label: values.label,
    apiKey: values.apiKey,
    now: deps.now,
  })
  const results = await saveCredentialSecretToProjects({
    githubProvider,
    runnerRepository: deps.runnerConfig.repository,
    projects,
    providerId: values.provider,
    slot: planned.slot,
    apiKey: values.apiKey,
    logger: deps.logger,
  })
  const stored = results.length === 0 || results.some((result) => result.ok)
  if (stored) {
    if (planned.existing) await store.updateModelCredential(record)
    else await store.insertModelCredential(record)
  }
  let discoverySummary = { discoveredCount: 0, staleCount: 0, restoredCount: 0 }
  let responseCredential = record
  if (stored) {
    const synced = await syncModelPoolCatalogAfterCredentialSave({
      providerId: values.provider,
      apiKey: values.apiKey,
      credential: record,
      baseUrl: deps.modelBaseUrl,
      fetchImpl: deps.modelFetch,
      now: deps.now,
      listModels: () => store.listAgentModels(),
      insertModel: (model) => store.insertAgentModel(model),
      setModelValidation: (id, result) => store.setAgentModelValidation(id, result),
      setCredentialValidation: (id, result) => store.setModelCredentialValidation(id, result),
    })
    responseCredential = synced.credential
    discoverySummary = synced.summary
  }
  return ctx.json(200, {
    stored,
    credential: stored ? publicModelCredential(responseCredential) : null,
    ...discoverySummary,
    results,
  })
}

async function createModel(ctx) {
  const { deps, store } = ctx
  await modelPoolAccess(ctx, 'Connect GitHub before managing the model pool.')
  const body = await ctx.readJsonBody(64 * 1024)
  const { values, errors } = validateAgentModelBody(body)
  if (hasErrors(errors)) throw validationFailed(errors)
  const built = buildModelRecord({
    input: values,
    credential: await store.getModelCredential(values.credentialId),
    existing: await store.getAgentModelByProviderModel(values.provider, values.modelId),
    now: deps.now,
  })
  if (built.error) {
    if (built.error.code === 'model_exists') {
      throw new HttpError(409, 'model_exists', built.error.message)
    }
    throw validationFailed({
      [built.error.field ?? 'credentialId']: built.error.message,
    })
  }
  await store.insertAgentModel(built.model)
  return ctx.json(201, { model: publicAgentModel(built.model) })
}

async function updateModel(ctx) {
  const { deps, store } = ctx
  await modelPoolAccess(ctx, 'Connect GitHub before managing the model pool.')
  const modelEntryId = ctx.decodeSegment(ctx.params.id)
  if (ctx.req.method === 'PATCH') {
    const body = await ctx.readJsonBody(64 * 1024)
    const { values, errors } = validateAgentModelBody(body, { partial: true })
    if (hasErrors(errors)) throw validationFailed(errors)
    const current = await store.getAgentModel(modelEntryId)
    if (!current) throw new HttpError(404, 'model_not_found', 'Model entry not found.')
    const updated = applyModelPatch({ model: current, patch: values, now: deps.now })
    await store.updateAgentModel(updated)
    return ctx.json(200, { model: publicAgentModel(updated) })
  }
  if (!(await store.deleteAgentModel(modelEntryId))) {
    throw new HttpError(404, 'model_not_found', 'Model entry not found.')
  }
  return ctx.json(200, { ok: true })
}

async function saveRouting(ctx) {
  const { deps, store } = ctx
  await modelPoolAccess(ctx, 'Connect GitHub before managing the model pool.')
  const body = await ctx.readJsonBody(16 * 1024)
  const { values, errors } = validateAgentRoutingBody(body)
  if (hasErrors(errors)) throw validationFailed(errors)
  const merged = mergeAgentRouting(await store.getAgentRouting(), values)
  const budgetErrors = validateAgentRoutingBudget(merged)
  if (budgetErrors) throw validationFailed(budgetErrors)
  const saved = await store.setAgentRouting(merged, new Date(deps.now()).toISOString())
  return ctx.json(200, { routing: publicAgentRouting(saved) })
}

async function testModel(ctx) {
  const { deps, store } = ctx
  await modelPoolAccess(ctx, 'Connect GitHub before managing the model pool.')
  const body = await ctx.readJsonBody(64 * 1024)
  const { values, errors } = validateModelTestBody(body)
  if (hasErrors(errors)) throw validationFailed(errors)
  const probe = await runModelConnectionCheck({
    providerId: values.provider,
    modelId: values.model,
    apiKey: values.apiKey,
    baseUrl: deps.modelBaseUrl,
    fetchImpl: deps.modelFetch,
    now: deps.now,
  })
  const status = probe.ok
    ? 'valid'
    : probe.code === 'invalid_key' ||
        probe.code === 'model_unavailable' ||
        probe.code === 'invalid_model'
      ? 'invalid'
      : 'unknown'
  if (values.credentialId) {
    const credential = await store.getModelCredential(values.credentialId)
    if (credential && credential.provider === values.provider) {
      await store.setModelCredentialValidation(credential.id, {
        status,
        message: probe.message,
        validatedAt: probe.checkedAt,
      })
    }
  }
  if (values.modelEntryId) {
    const model = await store.getAgentModel(values.modelEntryId)
    if (model && model.provider === values.provider && model.modelId === values.model) {
      await store.setAgentModelValidation(model.id, {
        status,
        message: probe.message,
        validatedAt: probe.checkedAt,
      })
    }
  }
  return ctx.json(200, probe)
}

async function discoverModels(ctx) {
  const { deps } = ctx
  await modelPoolAccess(ctx, 'Connect GitHub before managing the model pool.')
  const body = await ctx.readJsonBody(64 * 1024)
  const { values, errors } = validateModelDiscoverBody(body)
  if (hasErrors(errors)) throw validationFailed(errors)
  const discovered = await runModelDiscovery({
    providerId: values.provider,
    apiKey: values.apiKey,
    baseUrl: deps.modelBaseUrl,
    fetchImpl: deps.modelFetch,
    now: deps.now,
  })
  return ctx.json(200, discovered)
}

export const modelPoolRoutes = [
  { method: 'GET', path: '/api/github/model-pool', handler: listModelPool },
  { method: 'POST', path: '/api/github/model-pool/credentials', handler: saveCredential },
  { method: 'POST', path: '/api/github/model-pool/models', handler: createModel },
  { method: 'PATCH', path: '/api/github/model-pool/models/:id', handler: updateModel },
  { method: 'DELETE', path: '/api/github/model-pool/models/:id', handler: updateModel },
  { method: 'PUT', path: '/api/github/model-pool/routing', handler: saveRouting },
  { method: 'POST', path: '/api/github/model-pool/test', handler: testModel },
  { method: 'POST', path: '/api/github/model-pool/discover', handler: discoverModels },
]
