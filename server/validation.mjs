import {
  findOtherProviderForPrefix,
  getModelProvider,
  inferProviderFromKey,
  MODEL_PROVIDERS,
  normalizeModelForProvider,
} from './model-providers.mjs'

const GITHUB_REPOSITORY_PATTERN =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/i

export const TASK_STATUSES = [
  'queued',
  'running',
  'needs_approval',
  'pr_ready',
  'failed',
  'completed',
  'cancelled',
]

export const LOG_LEVELS = ['info', 'success', 'warning', 'error']
export const TEST_OUTCOMES = ['passed', 'failed', 'skipped']
export const FILE_CHANGES = ['added', 'modified', 'deleted']

export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isString(value) {
  return typeof value === 'string'
}

export function isHttpsUrl(value) {
  if (!isString(value)) return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

export function hasOnlyKeys(record, allowedKeys) {
  return Object.keys(record).every((key) => allowedKeys.includes(key))
}

export function normalizeRepositoryUrl(value) {
  return value.trim().replace(/\/+$/, '').replace(/\.git$/i, '')
}

export function isGitHubRepositoryUrl(value) {
  return GITHUB_REPOSITORY_PATTERN.test(normalizeRepositoryUrl(value))
}

export function validateProjectFields(values, existingProjects = [], excludeId = null) {
  const errors = {}
  const name = values.name.trim()
  const repositoryUrl = normalizeRepositoryUrl(values.repositoryUrl)
  const defaultBranch = values.defaultBranch.trim()
  const checksCommand = values.checksCommand.trim()

  if (name.length < 2) {
    errors.name = 'Give the project a name of at least 2 characters.'
  } else if (name.length > 80) {
    errors.name = 'Keep the project name under 80 characters.'
  }

  if (!repositoryUrl) {
    errors.repositoryUrl = 'Add the GitHub repository URL.'
  } else if (!isGitHubRepositoryUrl(repositoryUrl)) {
    errors.repositoryUrl = 'Use a URL like https://github.com/owner/repository.'
  } else if (
    existingProjects.some(
      (project) =>
        project.id !== excludeId &&
        project.repositoryUrl.toLowerCase() === repositoryUrl.toLowerCase(),
    )
  ) {
    errors.repositoryUrl = 'This repository is already registered.'
  }

  if (!defaultBranch) {
    errors.defaultBranch = 'Add the default branch name.'
  } else if (
    defaultBranch.length > 100 ||
    /\s/.test(defaultBranch) ||
    defaultBranch.includes('..') ||
    defaultBranch.startsWith('-') ||
    defaultBranch.endsWith('/')
  ) {
    errors.defaultBranch = 'Use a valid git branch name, for example main.'
  }

  if (checksCommand.length > 500) {
    errors.checksCommand = 'Keep the checks command under 500 characters.'
  }

  return {
    values: { name, repositoryUrl, defaultBranch, checksCommand },
    errors,
  }
}

const PROJECT_KEYS = ['name', 'repositoryUrl', 'defaultBranch', 'checksCommand']

export function validateProjectCreate(body, existingProjects) {
  if (!isRecord(body)) {
    return { errors: { _form: 'Request body must be a JSON object.' } }
  }
  if (!hasOnlyKeys(body, PROJECT_KEYS)) {
    return { errors: { _form: 'Request body contains an unsupported field.' } }
  }

  const typeErrors = {}
  const candidate = {
    name: '',
    repositoryUrl: '',
    defaultBranch: '',
    checksCommand: '',
  }

  if (typeof body.name !== 'string') {
    typeErrors.name = 'Project name must be text.'
  } else {
    candidate.name = body.name
  }

  if (typeof body.repositoryUrl !== 'string') {
    typeErrors.repositoryUrl = 'Add the GitHub repository URL.'
  } else {
    candidate.repositoryUrl = body.repositoryUrl
  }

  if (typeof body.defaultBranch !== 'string') {
    typeErrors.defaultBranch = 'Add the default branch name.'
  } else {
    candidate.defaultBranch = body.defaultBranch
  }

  if (body.checksCommand !== undefined && typeof body.checksCommand !== 'string') {
    typeErrors.checksCommand = 'Checks command must be text.'
  } else if (typeof body.checksCommand === 'string') {
    candidate.checksCommand = body.checksCommand
  }

  const result = validateProjectFields(candidate, existingProjects)
  return { values: result.values, errors: { ...result.errors, ...typeErrors } }
}

export function validateProjectUpdate(body, current, existingProjects) {
  if (!isRecord(body)) {
    return { errors: { _form: 'Request body must be a JSON object.' } }
  }
  if (!hasOnlyKeys(body, PROJECT_KEYS)) {
    return { errors: { _form: 'Request body contains an unsupported field.' } }
  }
  if (Object.keys(body).length === 0) {
    return { errors: { _form: 'No project fields were provided.' } }
  }

  const typeErrors = {}
  const candidate = {
    name: current.name,
    repositoryUrl: current.repositoryUrl,
    defaultBranch: current.defaultBranch,
    checksCommand: current.checksCommand,
  }

  for (const key of PROJECT_KEYS) {
    if (!(key in body)) continue
    if (typeof body[key] !== 'string') {
      typeErrors[key] = `${key === 'repositoryUrl' ? 'Repository URL' : key === 'defaultBranch' ? 'Default branch' : key === 'checksCommand' ? 'Checks command' : 'Project name'} must be text.`
    } else {
      candidate[key] = body[key]
    }
  }

  const result = validateProjectFields(candidate, existingProjects, current.id)
  return { values: result.values, errors: { ...result.errors, ...typeErrors } }
}

export function validateTaskCreate(body, projects) {
  if (!isRecord(body)) {
    return { errors: { _form: 'Request body must be a JSON object.' } }
  }
  if (!hasOnlyKeys(body, ['projectId', 'prompt'])) {
    return { errors: { _form: 'Request body contains an unsupported field.' } }
  }

  const errors = {}
  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''

  if (typeof body.projectId !== 'string' || !projectId) {
    errors.projectId = 'Select one of your registered projects.'
  } else if (!projects.some((project) => project.id === projectId)) {
    errors.projectId = 'That project is not registered. Register it first.'
  }

  if (typeof body.prompt !== 'string') {
    errors.prompt = 'Describe the task in at least 10 characters.'
  } else if (prompt.length < 10) {
    errors.prompt = 'Describe the task in at least 10 characters.'
  } else if (prompt.length > 4000) {
    errors.prompt = 'Keep the task under 4,000 characters.'
  }

  return { values: { projectId, prompt }, errors }
}

export function validateTaskUpdate(body) {
  if (!isRecord(body)) {
    return { errors: { _form: 'Request body must be a JSON object.' } }
  }
  if (!hasOnlyKeys(body, ['status'])) {
    return { errors: { _form: 'Request body contains an unsupported field.' } }
  }
  if (body.status === undefined) {
    return { errors: { _form: 'No task fields were provided.' } }
  }
  if (body.status !== 'cancelled') {
    return {
      errors: {
        status:
          'Only cancelling a task is supported while execution providers are not connected.',
      },
    }
  }
  return { values: { status: 'cancelled' }, errors: {} }
}

export function hasErrors(errors) {
  return Object.values(errors).some(Boolean)
}

export function validateModelKeyBody(body) {
  if (!isRecord(body)) {
    return { errors: { _form: 'Request body must be a JSON object.' } }
  }
  if (!hasOnlyKeys(body, ['provider', 'apiKey', 'model'])) {
    return { errors: { _form: 'Request body contains an unsupported field.' } }
  }
  const errors = {}

  let provider = null
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !body.provider.trim()) {
      errors.provider = 'Choose a provider.'
    } else {
      provider = getModelProvider(body.provider)
      if (!provider) {
        errors.provider = `Unsupported provider. Use one of: ${MODEL_PROVIDERS.map((entry) => entry.id).join(', ')}.`
      }
    }
  } else {
    const inferred =
      inferProviderFromKey(body.apiKey) ?? null
    if (inferred) provider = inferred
    else errors.provider = 'Choose a provider.'
  }

  let model
  if (provider) {
    if (body.model !== undefined && typeof body.model !== 'string') {
      errors.model = 'Enter the model id as a string.'
    } else {
      model = normalizeModelForProvider(provider.id, body.model)
      if (!model) {
        errors.model =
          provider.id === 'gemini'
            ? 'Use a Gemini model id with the google/ prefix, for example google/gemini-3.8-flash.'
            : 'Use an OpenRouter model id starting with openrouter/, for example openrouter/deepseek/deepseek-v4.1-flash.'
      }
    }
  }

  let apiKey
  if (body.apiKey !== undefined) {
    if (typeof body.apiKey !== 'string' || !body.apiKey.trim()) {
      errors.apiKey = 'Paste an agent model API key.'
    } else {
      const trimmed = body.apiKey.trim()
      if (trimmed.length < 8) {
        errors.apiKey = 'The model API key looks too short.'
      } else if (trimmed.length > 4096) {
        errors.apiKey = 'Keep the model API key under 4,096 characters.'
      } else if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
        errors.apiKey =
          'The model API key must be a single line without spaces or control characters.'
      } else if (provider) {
        const other = findOtherProviderForPrefix(trimmed, provider)
        if (other) {
          errors.apiKey = `This key looks like a ${other.label} key. Select ${other.label} as the provider.`
        } else {
          apiKey = trimmed
        }
      }
    }
  }

  if (hasErrors(errors)) return { errors }
  return { values: { provider: provider.id, apiKey, model }, errors: {} }
}

export function isLegacyDemoRecord(value) {
  return isRecord(value) && Boolean(value.demo)
}

function isValidId(value) {
  return isString(value) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(value)
}

function isTimestamp(value) {
  return isString(value) && value.length <= 50 && !Number.isNaN(Date.parse(value))
}

function isOptionalString(value, maxLength) {
  return value === undefined || value === null || (isString(value) && value.length <= maxLength)
}

function validateLegacyLog(value) {
  if (!isRecord(value) || !isValidId(value.id) || !isTimestamp(value.at)) return null
  if (!LOG_LEVELS.includes(value.level)) return null
  if (!isString(value.message) || !value.message.trim() || value.message.length > 4000) {
    return null
  }
  return {
    id: value.id,
    at: value.at,
    level: value.level,
    message: value.message,
  }
}

function validateLegacyTest(value) {
  if (!isRecord(value) || !isValidId(value.id) || !isString(value.name)) return null
  if (!value.name.trim() || value.name.length > 300) return null
  if (!TEST_OUTCOMES.includes(value.outcome)) return null
  if (
    value.durationMs !== undefined &&
    (typeof value.durationMs !== 'number' ||
      !Number.isFinite(value.durationMs) ||
      value.durationMs < 0)
  ) {
    return null
  }
  if (!isOptionalString(value.details, 4000)) return null

  const test = {
    id: value.id,
    name: value.name,
    outcome: value.outcome,
  }
  if (value.durationMs !== undefined) test.durationMs = value.durationMs
  if (typeof value.details === 'string') test.details = value.details
  return test
}

function validateLegacyFile(value) {
  if (!isRecord(value) || !isString(value.path)) return null
  if (!value.path.trim() || value.path.length > 1000) return null
  if (!FILE_CHANGES.includes(value.change)) return null
  for (const key of ['additions', 'deletions']) {
    if (value[key] !== undefined) {
      if (
        typeof value[key] !== 'number' ||
        !Number.isFinite(value[key]) ||
        value[key] < 0
      ) {
        return null
      }
    }
  }

  const file = { path: value.path, change: value.change }
  if (value.additions !== undefined) file.additions = value.additions
  if (value.deletions !== undefined) file.deletions = value.deletions
  return file
}

function validateLegacyPullRequest(value) {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value) || !isHttpsUrl(value.url)) return null
  if (
    value.number !== undefined &&
    (typeof value.number !== 'number' ||
      !Number.isInteger(value.number) ||
      value.number <= 0)
  ) {
    return null
  }
  if (!isOptionalString(value.title, 500)) return null

  const pullRequest = { url: value.url }
  if (value.number !== undefined) pullRequest.number = value.number
  if (typeof value.title === 'string') pullRequest.title = value.title
  return pullRequest
}

/**
 * Validates one legacy task record from browser localStorage.
 * Demo records and records with malformed fields are rejected outright so
 * migration never invents or strips activity.
 */
export function validateLegacyProjectRecord(value) {
  if (!isRecord(value) || isLegacyDemoRecord(value)) return null
  if (!isValidId(value.id) || !isTimestamp(value.createdAt)) return null
  if (
    typeof value.name !== 'string' ||
    typeof value.repositoryUrl !== 'string' ||
    typeof value.defaultBranch !== 'string'
  ) {
    return null
  }
  const checksCommand = value.checksCommand === undefined ? '' : value.checksCommand
  if (typeof checksCommand !== 'string') return null

  const { values, errors } = validateProjectFields(
    {
      name: value.name,
      repositoryUrl: value.repositoryUrl,
      defaultBranch: value.defaultBranch,
      checksCommand,
    },
    [],
  )
  if (hasErrors(errors)) return null

  return { id: value.id, ...values, createdAt: value.createdAt }
}

export function validateLegacyTaskRecord(value) {
  if (!isRecord(value) || isLegacyDemoRecord(value)) return null
  if (!isValidId(value.id) || !isValidId(value.projectId)) return null
  if (typeof value.prompt !== 'string') return null
  const prompt = value.prompt.trim()
  if (prompt.length < 10 || prompt.length > 4000) return null
  if (!TASK_STATUSES.includes(value.status)) return null
  if (!isString(value.branchName) || !value.branchName || value.branchName.length > 200) {
    return null
  }
  if (!isTimestamp(value.createdAt) || !isTimestamp(value.updatedAt)) return null

  const rawLogs = value.logs === undefined ? [] : value.logs
  const rawTests = value.tests === undefined ? [] : value.tests
  const rawFiles = value.changedFiles === undefined ? [] : value.changedFiles
  if (!Array.isArray(rawLogs) || rawLogs.length > 500) return null
  if (!Array.isArray(rawTests) || rawTests.length > 500) return null
  if (!Array.isArray(rawFiles) || rawFiles.length > 1000) return null

  const logs = []
  const logIds = new Set()
  for (const entry of rawLogs) {
    const log = validateLegacyLog(entry)
    if (!log || logIds.has(log.id)) return null
    logIds.add(log.id)
    logs.push(log)
  }
  const tests = []
  const testIds = new Set()
  for (const entry of rawTests) {
    const test = validateLegacyTest(entry)
    if (!test || testIds.has(test.id)) return null
    testIds.add(test.id)
    tests.push(test)
  }
  const changedFiles = []
  const filePaths = new Set()
  for (const entry of rawFiles) {
    const file = validateLegacyFile(entry)
    if (!file || filePaths.has(file.path)) return null
    filePaths.add(file.path)
    changedFiles.push(file)
  }

  if (value.runUrl !== undefined && value.runUrl !== null && !isHttpsUrl(value.runUrl)) {
    return null
  }
  const pullRequest = validateLegacyPullRequest(value.pullRequest)
  if (pullRequest === null) return null
  if (!isOptionalString(value.approvalNote, 4000)) return null
  if (!isOptionalString(value.errorMessage, 4000)) return null

  const task = {
    id: value.id,
    projectId: value.projectId,
    prompt,
    status: value.status,
    branchName: value.branchName,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    logs,
    tests,
    changedFiles,
  }
  if (typeof value.runUrl === 'string') task.runUrl = value.runUrl
  if (pullRequest) task.pullRequest = pullRequest
  if (typeof value.approvalNote === 'string') task.approvalNote = value.approvalNote
  if (typeof value.errorMessage === 'string') task.errorMessage = value.errorMessage
  return task
}
