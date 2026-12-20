import { GitHubProviderError } from './github-provider.mjs'
import {
  getModelProvider,
  listModelProviders,
  MODEL_CONFIG_SECRET_NAME,
  MODEL_PROVIDERS,
  publicModelProvider,
} from './model-providers.mjs'
import { parseRepositoryUrl } from './execution-runner.mjs'

const PUBLIC_ERROR_MESSAGES = {
  github_secrets_permission_denied:
    'The GitHub App cannot manage Actions secrets. On GitHub, grant the app Secrets read and write permission and approve the installation, then try again.',
  installation_unavailable:
    'The GitHub App installation is no longer available. Reconnect GitHub and try again.',
  invalid_secret_value: 'The model API key is not valid.',
}

function projectBase(project) {
  return {
    projectId: project.id,
    projectName: project.name,
    repositoryUrl: project.repositoryUrl,
  }
}

function projectError(error, logger) {
  const code =
    error instanceof GitHubProviderError ? error.code : 'github_unavailable'
  try {
    logger.error('[open-agent-hub] model key request failed', code)
  } catch {
    // Logging must never expose credentials or crash the request.
  }
  if (error instanceof GitHubProviderError && PUBLIC_ERROR_MESSAGES[code]) {
    return { code, message: PUBLIC_ERROR_MESSAGES[code] }
  }
  return {
    code: 'github_unavailable',
    message: 'GitHub could not complete the request. Try again.',
  }
}

function invalidRepositoryError() {
  return {
    code: 'invalid_repository_url',
    message: 'This project does not have a valid GitHub repository URL.',
  }
}

function publicConfig(config) {
  if (!config) return null
  return {
    provider: config.provider,
    model: config.model,
    updatedAt: config.updatedAt,
  }
}

export async function listModelKeyStatuses({
  githubProvider,
  projects,
  agentConfig = null,
  logger = console,
}) {
  const providerInfo = listModelProviders()
  const results = []
  for (const project of projects) {
    const base = projectBase(project)
    const parsed = parseRepositoryUrl(project.repositoryUrl)
    if (!parsed) {
      results.push({
        ...base,
        providers: providerInfo.map((provider) => ({
          ...provider,
          configured: false,
        })),
        error: invalidRepositoryError(),
      })
      continue
    }
    const providerStatuses = []
    for (const provider of MODEL_PROVIDERS) {
      const publicProvider = publicModelProvider(provider)
      try {
        const status = await githubProvider.getActionsSecret({
          owner: parsed.owner,
          repo: parsed.repo,
          secretName: provider.secretName,
        })
        providerStatuses.push({
          ...publicProvider,
          configured: Boolean(status.configured),
          ...(status.updatedAt ? { updatedAt: status.updatedAt } : {}),
        })
      } catch (error) {
        providerStatuses.push({
          ...publicProvider,
          configured: false,
          error: projectError(error, logger),
        })
      }
    }
    results.push({
      ...base,
      providers: providerStatuses,
    })
  }
  return {
    modelSecretName: MODEL_CONFIG_SECRET_NAME,
    providers: providerInfo,
    current: publicConfig(agentConfig),
    projects: results,
  }
}

export async function saveModelKey({
  githubProvider,
  projects,
  providerId,
  apiKey,
  model,
  logger = console,
}) {
  const provider = getModelProvider(providerId)
  if (!provider) {
    throw new Error('Unsupported model provider.')
  }
  const results = []
  for (const project of projects) {
    const base = projectBase(project)
    const parsed = parseRepositoryUrl(project.repositoryUrl)
    if (!parsed) {
      results.push({
        ...base,
        provider: provider.id,
        model,
        keySaved: false,
        ok: false,
        error: invalidRepositoryError(),
      })
      continue
    }
    let keySaved = false
    try {
      if (apiKey !== undefined) {
        await githubProvider.setActionsSecret({
          owner: parsed.owner,
          repo: parsed.repo,
          secretName: provider.secretName,
          value: apiKey,
        })
        keySaved = true
      } else {
        const status = await githubProvider.getActionsSecret({
          owner: parsed.owner,
          repo: parsed.repo,
          secretName: provider.secretName,
        })
        if (!status?.configured) {
          results.push({
            ...base,
            provider: provider.id,
            model,
            keySaved: false,
            ok: false,
            error: {
              code: 'model_key_missing',
              message: `No ${provider.label} API key is saved for this project yet. Save the API key first.`,
            },
          })
          continue
        }
      }
      await githubProvider.setActionsSecret({
        owner: parsed.owner,
        repo: parsed.repo,
        secretName: MODEL_CONFIG_SECRET_NAME,
        value: model,
      })
      results.push({
        ...base,
        provider: provider.id,
        model,
        keySaved,
        ok: true,
      })
    } catch (error) {
      results.push({
        ...base,
        provider: provider.id,
        model,
        keySaved,
        ok: false,
        error: projectError(error, logger),
      })
    }
  }
  return {
    provider: provider.id,
    label: provider.label,
    secretName: provider.secretName,
    modelSecretName: MODEL_CONFIG_SECRET_NAME,
    model,
    keySavedRequested: apiKey !== undefined,
    results,
  }
}
