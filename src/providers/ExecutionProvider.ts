import type {
  ChangedFile,
  PullRequestInfo,
  Task,
  TaskLogEntry,
  TaskModelRouting,
  TaskStatus,
  TestResult,
} from '../types'

/**
 * A runner is anything that can execute one task against one registered
 * repository and report progress back to the hub.
 *
 * The browser must not hold GitHub credentials. A real implementation belongs
 * behind a small server-side handoff (see README), not in this module.
 */
export interface StartTaskRequest {
  taskId: string
  repositoryUrl: string
  defaultBranch: string
  branchName: string
  prompt: string
  checksCommand: string
}

export interface StartTaskResult {
  runId: string
  runUrl?: string
  task?: Task
}

export interface TaskRunSnapshot {
  status: TaskStatus
  logs: TaskLogEntry[]
  tests: TestResult[]
  changedFiles: ChangedFile[]
  runUrl?: string
  pullRequest?: PullRequestInfo
  approvalNote?: string
  errorMessage?: string
  modelRouting?: TaskModelRouting
}

export interface ExecutionProvider {
  readonly id: string
  readonly label: string
  /** Whether this provider has everything it needs to start a real run. */
  isConfigured(): boolean
  startTask(request: StartTaskRequest): Promise<StartTaskResult>
  getTaskRun(runId: string): Promise<TaskRunSnapshot>
  /** The most recent run for a task, or null if the task has never run. */
  getLatestTaskRun(taskId: string): Promise<TaskRunSnapshot | null>
  cancelTaskRun(runId: string): Promise<void>
}

export class ProviderNotConfiguredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderNotConfiguredError'
  }
}
