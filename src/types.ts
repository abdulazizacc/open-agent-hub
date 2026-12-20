export const TASK_STATUSES = [
  'queued',
  'running',
  'needs_approval',
  'pr_ready',
  'failed',
  'completed',
  'cancelled',
] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

export type LogLevel = 'info' | 'success' | 'warning' | 'error'

export interface TaskLogEntry {
  id: string
  at: string
  level: LogLevel
  message: string
}

export type TestOutcome = 'passed' | 'failed' | 'skipped'

export interface TestResult {
  id: string
  name: string
  outcome: TestOutcome
  durationMs?: number
  details?: string
}

export type FileChange = 'added' | 'modified' | 'deleted'

export interface ChangedFile {
  path: string
  change: FileChange
  additions?: number
  deletions?: number
}

export interface PullRequestInfo {
  url: string
  number?: number
  title?: string
}

export interface Project {
  id: string
  name: string
  repositoryUrl: string
  defaultBranch: string
  checksCommand: string
  createdAt: string
}

export interface Task {
  id: string
  projectId: string
  prompt: string
  status: TaskStatus
  branchName: string
  createdAt: string
  updatedAt: string
  logs: TaskLogEntry[]
  tests: TestResult[]
  changedFiles: ChangedFile[]
  runUrl?: string
  pullRequest?: PullRequestInfo
  approvalNote?: string
  errorMessage?: string
}

export interface HubData {
  projects: Project[]
  tasks: Task[]
}

export interface NewProjectInput {
  name: string
  repositoryUrl: string
  defaultBranch: string
  checksCommand: string
}

export interface NewTaskInput {
  projectId: string
  prompt: string
}

export type GitHubVisibility = 'public' | 'private' | 'internal'

export interface GitHubConnection {
  accountLogin: string
  accountType: string
  connectedAt: string
}

export interface GitHubStatus {
  configured: boolean
  connected: boolean
  connection?: GitHubConnection
}

export interface GitHubRepository {
  id: number
  name: string
  owner: string
  fullName: string
  htmlUrl: string
  visibility: GitHubVisibility
  defaultBranch: string
  registered: boolean
  projectId?: string
}

export interface ModelKeyProjectError {
  code: string
  message: string
}

export interface ModelProviderInfo {
  id: string
  label: string
  secretName: string
  defaultModel: string
  envNames: string[]
  keyHint: string
}

export interface ModelKeyProviderStatus extends ModelProviderInfo {
  configured: boolean
  updatedAt?: string
  error?: ModelKeyProjectError
}

export interface ModelKeyProjectStatus {
  projectId: string
  projectName: string
  repositoryUrl: string
  providers: ModelKeyProviderStatus[]
  error?: ModelKeyProjectError
}

export interface AgentModelConfig {
  provider: string
  model: string
  updatedAt: string
}

export interface ModelKeyStatusResponse {
  modelSecretName: string
  providers: ModelProviderInfo[]
  current: AgentModelConfig | null
  projects: ModelKeyProjectStatus[]
}

export interface ModelKeySaveProjectResult {
  projectId: string
  projectName: string
  repositoryUrl: string
  provider: string
  model: string
  keySaved: boolean
  ok: boolean
  error?: ModelKeyProjectError
}

export interface ModelKeySaveResponse {
  provider: string
  label: string
  secretName: string
  modelSecretName: string
  model: string
  keySavedRequested: boolean
  config: AgentModelConfig | null
  results: ModelKeySaveProjectResult[]
}
