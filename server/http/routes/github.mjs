import {
  createGitHubPkcePair,
  createGitHubStateToken,
  githubRepositoryToProjectCandidate,
} from '../../github-provider.mjs'
import { listModelKeyStatuses, saveModelKey } from '../../model-key.mjs'
import {
  hasErrors,
  hasOnlyKeys,
  isRecord,
  validateModelKeyBody,
  validateProjectFields,
} from '../../validation.mjs'
import { HttpError, validationFailed } from '../errors.mjs'
import { createId, publicGitHubConnection } from '../util.mjs'

const GITHUB_STATE_TTL_MS = 10 * 60 * 1000
const MAX_GITHUB_REPO_SELECTION = 50
const GITHUB_INSTALLATION_ID_PATTERN = /^\d{1,30}$/

async function githubStatus(ctx) {
  const { deps } = ctx
  if (!deps.githubProvider) {
    return ctx.json(200, { configured: false, connected: false })
  }
  const connection = await ctx.store.getGitHubConnection()
  if (!connection) {
    return ctx.json(200, { configured: true, connected: false })
  }
  return ctx.json(200, {
    configured: true,
    connected: true,
    connection: publicGitHubConnection(connection),
  })
}

async function githubConnectStart(ctx) {
  const { deps, store, session } = ctx
  const githubProvider = ctx.requireGithubProvider()
  const currentNow = deps.now()
  await store.deleteExpiredGitHubOAuthStates(currentNow)
  const redirectUri = ctx.githubCallbackUrl()
  let activeInstallation = null
  try {
    const installations = await githubProvider.listInstallations()
    const active = installations.filter((installation) => installation.suspendedAt == null)
    if (active.length === 1) activeInstallation = active[0]
  } catch {
    // Fall back to the install flow when GitHub cannot list installations.
    activeInstallation = null
  }

  if (activeInstallation) {
    const pkce = await createGitHubPkcePair()
    const oauthState = createGitHubStateToken()
    await store.insertGitHubOAuthState({
      stateHash: await deps.crypto.hashToken(oauthState),
      sessionTokenHash: session.tokenHash,
      purpose: 'oauth',
      installationId: activeInstallation.installationId,
      codeVerifier: pkce.verifier,
      redirectUri,
      createdAt: currentNow,
      expiresAt: currentNow + GITHUB_STATE_TTL_MS,
    })
    try {
      const authorizeUrl = githubProvider.buildAuthorizeUrl({
        state: oauthState,
        codeChallenge: pkce.challenge,
        redirectUri,
      })
      return ctx.json(200, { authorizeUrl })
    } catch (error) {
      ctx.throwGitHubError(error)
    }
  }

  const state = createGitHubStateToken()
  await store.insertGitHubOAuthState({
    stateHash: await deps.crypto.hashToken(state),
    sessionTokenHash: session.tokenHash,
    purpose: 'install',
    installationId: null,
    codeVerifier: null,
    redirectUri,
    createdAt: currentNow,
    expiresAt: currentNow + GITHUB_STATE_TTL_MS,
  })
  try {
    const installUrl = githubProvider.buildInstallUrl({ state })
    return ctx.json(200, { installUrl })
  } catch (error) {
    ctx.throwGitHubError(error)
  }
}

async function githubConnectInstall(ctx) {
  const { deps, store, session } = ctx
  const githubProvider = ctx.requireGithubProvider()
  const body = await ctx.readJsonBody(16 * 1024)
  if (
    !isRecord(body) ||
    !hasOnlyKeys(body, ['installationId', 'state']) ||
    typeof body.installationId !== 'string' ||
    !GITHUB_INSTALLATION_ID_PATTERN.test(body.installationId) ||
    typeof body.state !== 'string' ||
    !body.state ||
    body.state.length > 256
  ) {
    throw new HttpError(
      422,
      'validation_failed',
      'The GitHub connection request is invalid.',
      { installationId: 'The GitHub installation response is invalid.' },
    )
  }
  const currentNow = deps.now()
  const stored = await store.takeGitHubOAuthState(
    await deps.crypto.hashToken(body.state),
    currentNow,
  )
  const redirectUri = ctx.githubCallbackUrl()
  if (
    !stored ||
    stored.purpose !== 'install' ||
    !deps.crypto.safeEqualText(stored.sessionTokenHash, session.tokenHash) ||
    !deps.crypto.safeEqualText(stored.redirectUri, redirectUri)
  ) {
    throw new HttpError(
      400,
      'invalid_oauth_state',
      'The GitHub connection request is invalid or expired. Start again from Projects.',
    )
  }
  const pkce = await createGitHubPkcePair()
  const oauthState = createGitHubStateToken()
  await store.insertGitHubOAuthState({
    stateHash: await deps.crypto.hashToken(oauthState),
    sessionTokenHash: session.tokenHash,
    purpose: 'oauth',
    installationId: body.installationId,
    codeVerifier: pkce.verifier,
    redirectUri,
    createdAt: currentNow,
    expiresAt: currentNow + GITHUB_STATE_TTL_MS,
  })
  try {
    const authorizeUrl = githubProvider.buildAuthorizeUrl({
      state: oauthState,
      codeChallenge: pkce.challenge,
      redirectUri,
    })
    return ctx.json(200, { authorizeUrl })
  } catch (error) {
    ctx.throwGitHubError(error)
  }
}

async function githubConnectComplete(ctx) {
  const { deps, store, session } = ctx
  const githubProvider = ctx.requireGithubProvider()
  const body = await ctx.readJsonBody(16 * 1024)
  if (
    !isRecord(body) ||
    !hasOnlyKeys(body, ['code', 'state']) ||
    typeof body.code !== 'string' ||
    !body.code ||
    body.code.length > 512 ||
    typeof body.state !== 'string' ||
    !body.state ||
    body.state.length > 256
  ) {
    throw new HttpError(
      422,
      'validation_failed',
      'The GitHub authorization response is invalid.',
      { code: 'The GitHub authorization response is invalid.' },
    )
  }
  const currentNow = deps.now()
  const stored = await store.takeGitHubOAuthState(
    await deps.crypto.hashToken(body.state),
    currentNow,
  )
  const redirectUri = ctx.githubCallbackUrl()
  if (
    !stored ||
    stored.purpose !== 'oauth' ||
    !stored.installationId ||
    !stored.codeVerifier ||
    !deps.crypto.safeEqualText(stored.sessionTokenHash, session.tokenHash) ||
    !deps.crypto.safeEqualText(stored.redirectUri, redirectUri)
  ) {
    throw new HttpError(
      400,
      'invalid_oauth_state',
      'The GitHub connection request is invalid or expired. Start again from Projects.',
    )
  }
  let installation
  try {
    installation = await githubProvider.verifyInstallation({
      code: body.code,
      codeVerifier: stored.codeVerifier,
      redirectUri: stored.redirectUri,
      installationId: stored.installationId,
    })
  } catch (error) {
    ctx.throwGitHubError(error)
  }
  const connection = {
    installationId: installation.installationId,
    accountLogin: installation.accountLogin,
    accountType: installation.accountType,
    connectedAt: new Date(deps.now()).toISOString(),
  }
  await store.saveGitHubConnection(connection)
  await store.deleteAllGitHubOAuthStates()
  return ctx.json(200, { connection: publicGitHubConnection(connection) })
}

async function githubRepositories(ctx) {
  const { deps, store } = ctx
  const githubProvider = ctx.requireGithubProvider()
  const connection = await ctx.requireGitHubConnection(
    'Connect GitHub before loading repositories.',
  )
  let repositories
  try {
    repositories = await githubProvider.listRepositories({
      installationId: connection.installationId,
    })
  } catch (error) {
    ctx.throwGitHubError(error)
  }
  const registeredByUrl = new Map(
    (await store.listProjects()).map((project) => [
      project.repositoryUrl.toLowerCase(),
      project.id,
    ]),
  )
  const enriched = repositories.map((repository) => {
    const projectId = registeredByUrl.get(repository.htmlUrl.toLowerCase())
    return projectId
      ? { ...repository, registered: true, projectId }
      : { ...repository, registered: false }
  })
  return ctx.json(200, { repositories: enriched })
}

async function githubProjects(ctx) {
  const { deps, store } = ctx
  const githubProvider = ctx.requireGithubProvider()
  const connection = await ctx.requireGitHubConnection(
    'Connect GitHub before adding repositories.',
  )
  const body = await ctx.readJsonBody(16 * 1024)
  const rejectSelection = (message) => {
    throw new HttpError(422, 'validation_failed', message, { repositoryIds: message })
  }
  if (
    !isRecord(body) ||
    !hasOnlyKeys(body, ['repositoryIds']) ||
    !Array.isArray(body.repositoryIds)
  ) {
    rejectSelection('Choose one or more GitHub repositories.')
  }
  if (body.repositoryIds.length === 0) {
    rejectSelection('Choose at least one GitHub repository.')
  }
  if (body.repositoryIds.length > MAX_GITHUB_REPO_SELECTION) {
    rejectSelection('Choose no more than 50 repositories at a time.')
  }
  const repositoryIds = []
  const seenIds = new Set()
  for (const id of body.repositoryIds) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
      rejectSelection('Choose valid GitHub repositories.')
    }
    if (seenIds.has(id)) {
      rejectSelection('Choose each repository only once.')
    }
    seenIds.add(id)
    repositoryIds.push(id)
  }
  let repositories
  try {
    repositories = await githubProvider.listRepositories({
      installationId: connection.installationId,
    })
  } catch (error) {
    ctx.throwGitHubError(error)
  }
  const byId = new Map(repositories.map((repository) => [repository.id, repository]))
  const selected = []
  for (const id of repositoryIds) {
    const repository = byId.get(id)
    if (!repository) {
      throw new HttpError(
        422,
        'github_repository_unavailable',
        'One or more selected repositories are not available to the connected GitHub App installation.',
      )
    }
    selected.push(repository)
  }
  const existingProjects = await store.listProjects()
  const existingUrls = new Set(
    existingProjects.map((project) => project.repositoryUrl.toLowerCase()),
  )
  for (const repository of selected) {
    const candidate = githubRepositoryToProjectCandidate(repository)
    if (existingUrls.has(candidate.repositoryUrl.toLowerCase())) {
      throw new HttpError(
        409,
        'project_already_registered',
        'One or more selected repositories are already registered.',
      )
    }
  }
  const prepared = []
  const seenProjects = [...existingProjects]
  const timestamp = new Date(deps.now()).toISOString()
  for (const repository of selected) {
    const candidate = githubRepositoryToProjectCandidate(repository)
    const { values, errors } = validateProjectFields(candidate, seenProjects)
    if (hasErrors(errors)) {
      throw new HttpError(
        422,
        'validation_failed',
        'A selected repository has metadata that cannot be registered as a project.',
        errors,
      )
    }
    const project = {
      id: createId('prj'),
      name: values.name,
      repositoryUrl: values.repositoryUrl,
      defaultBranch: values.defaultBranch,
      checksCommand: values.checksCommand,
      createdAt: timestamp,
    }
    prepared.push(project)
    seenProjects.push(project)
  }
  try {
    await store.insertProjects(prepared)
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new HttpError(
        409,
        'project_already_registered',
        'One or more selected repositories are already registered.',
      )
    }
    throw error
  }
  return ctx.json(201, { projects: prepared })
}

async function githubDisconnect(ctx) {
  await ctx.store.deleteGitHubConnection()
  await ctx.store.deleteAllGitHubOAuthStates()
  return ctx.json(200, { ok: true, connected: false })
}

async function githubModelKey(ctx) {
  const { deps, store } = ctx
  const githubProvider = ctx.requireGithubProvider()
  await ctx.requireGitHubConnection(
    'Connect GitHub before managing the agent model key.',
  )
  if (ctx.req.method === 'GET') {
    const status = await listModelKeyStatuses({
      githubProvider,
      runnerRepository: deps.runnerConfig.repository,
      projects: await store.listProjects(),
      agentConfig: await store.getAgentConfig(),
      logger: deps.logger,
    })
    return ctx.json(200, status)
  }
  const body = await ctx.readJsonBody(64 * 1024)
  const { values, errors } = validateModelKeyBody(body)
  if (hasErrors(errors)) {
    throw validationFailed(errors)
  }
  const saved = await saveModelKey({
    githubProvider,
    runnerRepository: deps.runnerConfig.repository,
    projects: await store.listProjects(),
    providerId: values.provider,
    apiKey: values.apiKey,
    model: values.model,
    logger: deps.logger,
  })
  let config = await store.getAgentConfig()
  if (saved.results.some((result) => result.ok)) {
    config = {
      provider: saved.provider,
      model: saved.model,
      updatedAt: new Date(deps.now()).toISOString(),
    }
    await store.setAgentConfig(config)
  }
  return ctx.json(200, { ...saved, config })
}

export const githubRoutes = [
  { method: 'GET', path: '/api/github/status', handler: githubStatus },
  { method: 'POST', path: '/api/github/connect/start', handler: githubConnectStart },
  { method: 'POST', path: '/api/github/connect/install', handler: githubConnectInstall },
  { method: 'POST', path: '/api/github/connect/complete', handler: githubConnectComplete },
  { method: 'GET', path: '/api/github/repositories', handler: githubRepositories },
  { method: 'POST', path: '/api/github/projects', handler: githubProjects },
  { method: 'POST', path: '/api/github/disconnect', handler: githubDisconnect },
  { method: 'GET', path: '/api/github/model-key', handler: githubModelKey },
  { method: 'POST', path: '/api/github/model-key', handler: githubModelKey },
]
