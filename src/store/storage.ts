import type {
  ChangedFile,
  HubData,
  Project,
  PullRequestInfo,
  Task,
  TaskLogEntry,
  TaskStatus,
  TestResult,
} from '../types'
import { TASK_STATUSES } from '../types'
import { isGitHubRepositoryUrl, normalizeRepositoryUrl } from '../lib/validation'

export const LEGACY_STORAGE_KEY = 'open-agent-hub:v1'
const LEGACY_STORAGE_VERSION = 1

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/
const MAX_TIMESTAMP_LENGTH = 50
const LOG_LEVELS = ['info', 'success', 'warning', 'error'] as const
const TEST_OUTCOMES = ['passed', 'failed', 'skipped'] as const
const FILE_CHANGES = ['added', 'modified', 'deleted'] as const

export interface LegacyLoadResult {
  data: HubData | null
  error: string | null
  hadData: boolean
}

export interface LegacyImportSummary {
  readyProjects: number
  readyTasks: number
  alreadyPresentProjects: number
  alreadyPresentTasks: number
  skippedTasks: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isValidId(value: unknown): value is string {
  return isString(value) && ID_PATTERN.test(value)
}

function isTimestamp(value: unknown): value is string {
  return (
    isString(value) &&
    value.length > 0 &&
    value.length <= MAX_TIMESTAMP_LENGTH &&
    !Number.isNaN(Date.parse(value))
  )
}

function isOptionalString(value: unknown, maxLength: number): value is string | undefined | null {
  return (
    value === undefined ||
    value === null ||
    (isString(value) && value.length <= maxLength)
  )
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isHttpsUrl(value: unknown): value is string {
  if (!isString(value)) return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return isString(value) && (TASK_STATUSES as readonly string[]).includes(value)
}

function isLegacyDemoRecord(value: unknown): boolean {
  return isRecord(value) && Boolean(value.demo)
}

function toLogEntry(value: unknown): TaskLogEntry | null {
  if (!isRecord(value) || !isValidId(value.id) || !isTimestamp(value.at)) return null
  if (!LOG_LEVELS.includes(value.level as (typeof LOG_LEVELS)[number])) return null
  if (!isString(value.message) || !value.message.trim() || value.message.length > 4000) {
    return null
  }
  return {
    id: value.id,
    at: value.at,
    level: value.level as TaskLogEntry['level'],
    message: value.message,
  }
}

function toTestResult(value: unknown): TestResult | null {
  if (!isRecord(value) || !isValidId(value.id) || !isString(value.name)) return null
  if (!value.name.trim() || value.name.length > 300) return null
  if (!TEST_OUTCOMES.includes(value.outcome as (typeof TEST_OUTCOMES)[number])) return null
  if (value.durationMs !== undefined && !isNonNegativeNumber(value.durationMs)) return null
  if (!isOptionalString(value.details, 4000)) return null

  return {
    id: value.id,
    name: value.name,
    outcome: value.outcome as TestResult['outcome'],
    durationMs: value.durationMs as number | undefined,
    details: isString(value.details) ? value.details : undefined,
  }
}

function toChangedFile(value: unknown): ChangedFile | null {
  if (!isRecord(value) || !isString(value.path)) return null
  if (!value.path.trim() || value.path.length > 1000) return null
  if (!FILE_CHANGES.includes(value.change as (typeof FILE_CHANGES)[number])) return null
  if (value.additions !== undefined && !isNonNegativeNumber(value.additions)) return null
  if (value.deletions !== undefined && !isNonNegativeNumber(value.deletions)) return null

  return {
    path: value.path,
    change: value.change as ChangedFile['change'],
    additions: value.additions as number | undefined,
    deletions: value.deletions as number | undefined,
  }
}

function toPullRequest(value: unknown): PullRequestInfo | null | undefined {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value) || !isHttpsUrl(value.url)) return null
  if (
    value.number !== undefined &&
    (typeof value.number !== 'number' || !Number.isInteger(value.number) || value.number <= 0)
  ) {
    return null
  }
  if (!isOptionalString(value.title, 500)) return null
  return {
    url: value.url,
    number: value.number as number | undefined,
    title: isString(value.title) ? value.title : undefined,
  }
}

function toProject(value: unknown): Project | null {
  if (!isRecord(value) || isLegacyDemoRecord(value)) return null
  if (!isValidId(value.id) || !isTimestamp(value.createdAt)) return null
  if (
    !isString(value.name) ||
    !isString(value.repositoryUrl) ||
    !isString(value.defaultBranch)
  ) {
    return null
  }

  const checksCommand = value.checksCommand === undefined ? '' : value.checksCommand
  if (!isString(checksCommand)) return null

  const name = value.name.trim()
  const repositoryUrl = normalizeRepositoryUrl(value.repositoryUrl)
  const defaultBranch = value.defaultBranch.trim()

  if (name.length < 2 || name.length > 80) return null
  if (!isGitHubRepositoryUrl(repositoryUrl)) return null
  if (
    !defaultBranch ||
    defaultBranch.length > 100 ||
    /\s/.test(defaultBranch) ||
    defaultBranch.includes('..') ||
    defaultBranch.startsWith('-') ||
    defaultBranch.endsWith('/')
  ) {
    return null
  }
  if (checksCommand.length > 500) return null

  return {
    id: value.id,
    name,
    repositoryUrl,
    defaultBranch,
    checksCommand,
    createdAt: value.createdAt,
  }
}

function toTask(value: unknown): Task | null {
  if (!isRecord(value) || isLegacyDemoRecord(value)) return null
  if (!isValidId(value.id) || !isValidId(value.projectId)) return null
  if (!isString(value.prompt)) return null
  const prompt = value.prompt.trim()
  if (prompt.length < 10 || prompt.length > 4000) return null
  if (!isTaskStatus(value.status)) return null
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

  const logIds = new Set<string>()
  const logs: TaskLogEntry[] = []
  for (const entry of rawLogs) {
    const log = toLogEntry(entry)
    if (!log || logIds.has(log.id)) return null
    logIds.add(log.id)
    logs.push(log)
  }

  const testIds = new Set<string>()
  const tests: TestResult[] = []
  for (const entry of rawTests) {
    const test = toTestResult(entry)
    if (!test || testIds.has(test.id)) return null
    testIds.add(test.id)
    tests.push(test)
  }

  const filePaths = new Set<string>()
  const changedFiles: ChangedFile[] = []
  for (const entry of rawFiles) {
    const file = toChangedFile(entry)
    if (!file || filePaths.has(file.path)) return null
    filePaths.add(file.path)
    changedFiles.push(file)
  }

  if (value.runUrl !== undefined && value.runUrl !== null && !isHttpsUrl(value.runUrl)) {
    return null
  }
  const pullRequest = toPullRequest(value.pullRequest)
  if (pullRequest === null) return null
  if (!isOptionalString(value.approvalNote, 4000)) return null
  if (!isOptionalString(value.errorMessage, 4000)) return null

  const task: Task = {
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

/**
 * Reads the pre-backend localStorage data for one-time migration.
 * This never writes to localStorage and never returns demo records.
 */
export function loadLegacyHubData(): LegacyLoadResult {
  let raw: string | null
  try {
    raw = window.localStorage.getItem(LEGACY_STORAGE_KEY)
  } catch {
    return {
      data: null,
      error: 'Saved browser data could not be read. The browser may be blocking local storage.',
      hadData: false,
    }
  }
  if (!raw) return { data: null, error: null, hadData: false }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      data: null,
      error:
        'Saved browser data is not valid JSON. It was not changed or imported and remains in localStorage.',
      hadData: true,
    }
  }

  if (!isRecord(parsed) || parsed.version !== LEGACY_STORAGE_VERSION) {
    return {
      data: null,
      error:
        'Saved browser data uses an unknown version. It was not changed or imported and remains in localStorage.',
      hadData: true,
    }
  }
  if (!Array.isArray(parsed.projects) || !Array.isArray(parsed.tasks)) {
    return {
      data: null,
      error:
        'Saved browser data is not in the expected format. It was not changed or imported and remains in localStorage.',
      hadData: true,
    }
  }

  const projects = parsed.projects
    .map(toProject)
    .filter((project): project is Project => project !== null)
  const tasks = parsed.tasks
    .map(toTask)
    .filter((task): task is Task => task !== null)

  return { data: { projects, tasks }, error: null, hadData: true }
}

/**
 * Estimates what a confirmed import would actually add once existing server
 * records and duplicate legacy URLs/IDs are accounted for. The server remains
 * authoritative and repeats the same validation inside a transaction.
 */
export function summarizeLegacyImport(
  data: HubData,
  existingProjects: readonly Project[],
  existingTasks: readonly Task[],
): LegacyImportSummary {
  const existingProjectById = new Map(existingProjects.map((project) => [project.id, project.id]))
  const existingProjectByUrl = new Map(
    existingProjects.map((project) => [project.repositoryUrl.toLowerCase(), project.id]),
  )
  const legacyProjectIdMap = new Map<string, string>()
  const plannedProjectById = new Set<string>()
  const plannedProjectByUrl = new Map<string, string>()
  let readyProjects = 0
  let alreadyPresentProjects = 0

  for (const project of data.projects) {
    const existingById = existingProjectById.get(project.id)
    if (existingById) {
      legacyProjectIdMap.set(project.id, existingById)
      alreadyPresentProjects += 1
      continue
    }
    const urlKey = project.repositoryUrl.toLowerCase()
    const existingByUrl = existingProjectByUrl.get(urlKey)
    if (existingByUrl) {
      legacyProjectIdMap.set(project.id, existingByUrl)
      alreadyPresentProjects += 1
      continue
    }
    const plannedByUrl = plannedProjectByUrl.get(urlKey)
    if (plannedByUrl) {
      legacyProjectIdMap.set(project.id, plannedByUrl)
      alreadyPresentProjects += 1
      continue
    }

    plannedProjectById.add(project.id)
    plannedProjectByUrl.set(urlKey, project.id)
    legacyProjectIdMap.set(project.id, project.id)
    readyProjects += 1
  }

  const existingTaskIds = new Set(existingTasks.map((task) => task.id))
  const plannedTaskIds = new Set<string>()
  let readyTasks = 0
  let alreadyPresentTasks = 0
  let skippedTasks = 0

  for (const task of data.tasks) {
    if (existingTaskIds.has(task.id) || plannedTaskIds.has(task.id)) {
      alreadyPresentTasks += 1
      continue
    }
    const mappedProjectId =
      legacyProjectIdMap.get(task.projectId) ??
      (existingProjectById.has(task.projectId) || plannedProjectById.has(task.projectId)
        ? task.projectId
        : null)
    if (!mappedProjectId) {
      skippedTasks += 1
      continue
    }
    plannedTaskIds.add(task.id)
    readyTasks += 1
  }

  return {
    readyProjects,
    readyTasks,
    alreadyPresentProjects,
    alreadyPresentTasks,
    skippedTasks,
  }
}

/** Clears legacy browser data only after the server confirms a successful import. */
export function clearLegacyHubData(): string | null {
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY)
    return null
  } catch {
    return 'The import succeeded, but the browser blocked clearing the old local copy. It will not be imported twice.'
  }
}
