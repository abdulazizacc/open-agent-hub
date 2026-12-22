// Repository and runner configuration policy shared by the Node server and
// the Cloudflare Worker. Keep this module free of environment/runtime access.

export const DEFAULT_RUNNER_REPOSITORY = 'abdulazizacc/open-agent-hub'
export const DEFAULT_RUNNER_REF = 'master'

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const RUNNER_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/

function isValidPart(part, pattern) {
  return (
    typeof part === 'string' &&
    pattern.test(part) &&
    part !== '.' &&
    part !== '..'
  )
}

export function parseRepositoryUrl(value) {
  if (typeof value !== 'string') return null
  if (!value || value.length > 400 || /\s/.test(value)) return null
  const match = value.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/,
  )
  if (!match) return null
  const owner = match[1]
  const repo = match[2]
  if (!isValidPart(owner, OWNER_PATTERN) || !isValidPart(repo, REPO_PATTERN)) {
    return null
  }
  return { owner, repo }
}

export function parseRepositoryCoordinates(value) {
  if (typeof value !== 'string') return null
  if (!value || value.length > 400 || /\s/.test(value)) return null
  const parts = value.split('/')
  if (parts.length !== 2) return null
  const [owner, repo] = parts
  if (!isValidPart(owner, OWNER_PATTERN) || !isValidPart(repo, REPO_PATTERN)) {
    return null
  }
  return { owner, repo, fullName: `${owner}/${repo}` }
}

export function isValidGitBranchName(value) {
  if (typeof value !== 'string') return false
  if (value.length < 1 || value.length > 200) return false
  if (!BRANCH_PATTERN.test(value)) return false
  if (value.endsWith('/') || value.endsWith('.')) return false
  if (value.includes('..') || value.includes('//') || value.includes('@{')) {
    return false
  }
  const segments = value.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return false
    if (segment.startsWith('.') || segment.startsWith('-')) return false
    if (segment.toLowerCase().endsWith('.lock')) return false
  }
  return true
}

export function resolveRunnerConfig(input = {}) {
  const rawRepository =
    input.repository === undefined ||
    input.repository === null ||
    input.repository === ''
      ? DEFAULT_RUNNER_REPOSITORY
      : input.repository
  const rawRef =
    input.ref === undefined || input.ref === null || input.ref === ''
      ? DEFAULT_RUNNER_REF
      : input.ref
  const repository = parseRepositoryCoordinates(rawRepository)
  if (!repository) {
    throw new Error(
      'Runner repository must be a valid GitHub owner/repository name.',
    )
  }
  if (!isValidGitBranchName(rawRef)) {
    throw new Error('Runner ref must be a valid git branch name.')
  }
  return {
    owner: repository.owner,
    repo: repository.repo,
    repository: repository.fullName,
    ref: rawRef,
  }
}

export function isValidRunnerIdentifier(value) {
  return typeof value === 'string' && RUNNER_IDENTIFIER_PATTERN.test(value)
}
