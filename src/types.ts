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
  modelRouting?: TaskModelRouting
  catalogPreflight?: CatalogPreflightSnapshot
}

export interface CatalogPreflightResult {
  provider: string
  slot: number
  status: string
  complete: boolean
  modelIds: string[]
}

export interface CatalogPreflightSnapshot {
  results: CatalogPreflightResult[]
  createdAt: string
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
  modelPrefixes: string[]
  envNames: string[]
  keyHint: string
  maxCredentials?: number
  supportsPublicCatalog?: boolean
  assumesFreeTier?: boolean
}

export interface DiscoveredModelEntry {
  modelId: string
  label: string
  isFree: boolean
}

export interface ModelPoolDiscoverResponse {
  ok: boolean
  code: string
  message: string
  provider?: string
  models: DiscoveredModelEntry[]
  fetchedAt: string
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

export type ModelValidationStatus = 'unknown' | 'valid' | 'invalid'

export interface ModelCredentialInfo {
  id: string
  provider: string
  label: string
  slot: number
  secretName: string
  keyHint: string
  validationStatus: ModelValidationStatus
  validationMessage?: string
  validatedAt?: string
  createdAt: string
  updatedAt: string
}

export interface AgentModelEntry {
  id: string
  provider: string
  modelId: string
  displayName: string
  credentialId: string
  enabled: boolean
  priority: number
  tags: string[]
  validationStatus: ModelValidationStatus
  validationMessage?: string
  validatedAt?: string
  createdAt: string
  updatedAt: string
}

export interface AgentRoutingSettings {
  maxAttempts: number | null
  fallbackAcrossTags: boolean
  attemptTimeoutSeconds: number
  updatedAt?: string
}

export interface ModelPoolProjectCredentialStatus {
  credentialId: string
  provider: string
  secretName: string
  configured: boolean
  updatedAt?: string
  error?: ModelKeyProjectError
}

export interface ModelPoolProjectStatus {
  projectId: string
  projectName: string
  repositoryUrl: string
  credentials: ModelPoolProjectCredentialStatus[]
  error?: ModelKeyProjectError
}

export interface ModelHealthRecord {
  provider: string
  modelId: string
  slot: number
  successes: number
  failures: number
  consecutiveFailures: number
  lastOutcome: string | null
  lastReason: string | null
  lastFailureAt: string | null
  cooldownUntil: string | null
  updatedAt: string | null
}

export interface ModelPoolStatusResponse {
  providers: ModelProviderInfo[]
  credentials: ModelCredentialInfo[]
  models: AgentModelEntry[]
  routing: AgentRoutingSettings
  health?: ModelHealthRecord[]
  projects: ModelPoolProjectStatus[]
}

export interface ModelPoolSaveResultItem {
  projectId: string
  projectName: string
  repositoryUrl: string
  provider: string
  secretName: string
  keySaved: boolean
  ok: boolean
  error?: ModelKeyProjectError
}

export interface ModelPoolCredentialSaveResponse {
  stored: boolean
  credential: ModelCredentialInfo | null
  discoveredCount?: number
  staleCount?: number
  restoredCount?: number
  results: ModelPoolSaveResultItem[]
}

export interface ModelPoolModelResponse {
  model: AgentModelEntry
}

export interface ModelPoolTestResponse {
  ok: boolean
  code: string
  temporary: boolean
  message: string
  checkedAt: string
  provider?: string
  model?: string
}

export interface TaskRoutingAttempt {
  modelId: string
  provider: string
  outcome: 'succeeded' | 'failed' | 'skipped' | 'planned'
  reason?: string
  detail?: string
}

export interface TaskModelRouting {
  selectedModel: string | null
  attempts: TaskRoutingAttempt[]
}

export interface Conversation {
  id: string
  projectId: string
  title: string
  archived: boolean
  createdAt: string
  updatedAt: string
}

export interface ExecutionRunSummary {
  id: string
  taskId: string
  conversationId?: string | null
  status: string
  branchName: string
  createdAt: string
  updatedAt: string
  runUrl?: string | null
  pullRequest?: PullRequestInfo
  modelRouting?: TaskModelRouting
}

export interface ConversationMessage {
  id: string
  conversationId: string
  position: number
  role: 'user' | 'agent'
  content: string
  taskId?: string | null
  executionRunId?: string | null
  createdAt: string
  task?: Task | null
  run?: ExecutionRunSummary | null
}
