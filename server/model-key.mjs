import { GitHubProviderError } from './github-provider.mjs'
import { GITHUB_MODEL_KEY_SECRET_NAME } from './github-secrets.mjs'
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

export async function listModelKeyStatuses({ githubProvider, projects, logger = console }) {
  const results = []
  for (const project of projects) {
    const base = projectBase(project)
    const parsed = parseRepositoryUrl(project.repositoryUrl)
    if (!parsed) {
      results.push({
        ...base,
        configured: false,
        error: {
          code: 'invalid_repository_url',
          message: 'This project does not have a valid GitHub repository URL.',
        },
      })
      continue
    }
    try {
      const status = await githubProvider.getActionsSecret({
        owner: parsed.owner,
        repo: parsed.repo,
        secretName: GITHUB_MODEL_KEY_SECRET_NAME,
      })
      results.push({
        ...base,
        configured: Boolean(status.configured),
        ...(status.updatedAt ? { updatedAt: status.updatedAt } : {}),
      })
    } catch (error) {
      results.push({
        ...base,
        configured: false,
        error: projectError(error, logger),
      })
    }
  }
  return {
    secretName: GITHUB_MODEL_KEY_SECRET_NAME,
    projects: results,
  }
}

export async function saveModelKey({ githubProvider, projects, apiKey, logger = console }) {
  const results = []
  for (const project of projects) {
    const base = projectBase(project)
    const parsed = parseRepositoryUrl(project.repositoryUrl)
    if (!parsed) {
      results.push({
        ...base,
        ok: false,
        error: {
          code: 'invalid_repository_url',
          message: 'This project does not have a valid GitHub repository URL.',
        },
      })
      continue
    }
    try {
      await githubProvider.setActionsSecret({
        owner: parsed.owner,
        repo: parsed.repo,
        secretName: GITHUB_MODEL_KEY_SECRET_NAME,
        value: apiKey,
      })
      results.push({ ...base, ok: true })
    } catch (error) {
      results.push({
        ...base,
        ok: false,
        error: projectError(error, logger),
      })
    }
  }
  return {
    secretName: GITHUB_MODEL_KEY_SECRET_NAME,
    results,
  }
}
