import {
  ProviderNotConfiguredError,
  type ExecutionProvider,
  type StartTaskRequest,
  type StartTaskResult,
  type TaskRunSnapshot,
} from './ExecutionProvider'

const NOT_CONFIGURED_MESSAGE =
  'GitHub Actions execution is not connected. A secure server-side GitHub handoff must be configured before tasks can run.'

/**
 * Placeholder for the first remote execution provider.
 *
 * This intentionally does not call the GitHub API from the browser. Starting a
 * workflow needs a server-side GitHub App installation token, and the workflow
 * file must live in each registered target repository. Until that exists this
 * provider reports itself as unconfigured and refuses to start runs.
 */
export class GitHubActionsExecutionProvider implements ExecutionProvider {
  readonly id = 'github-actions'
  readonly label = 'GitHub Actions'

  isConfigured(): boolean {
    return false
  }

  async startTask(_request: StartTaskRequest): Promise<StartTaskResult> {
    throw new ProviderNotConfiguredError(NOT_CONFIGURED_MESSAGE)
  }

  async getTaskRun(_runId: string): Promise<TaskRunSnapshot> {
    throw new ProviderNotConfiguredError(NOT_CONFIGURED_MESSAGE)
  }

  async cancelTaskRun(_runId: string): Promise<void> {
    throw new ProviderNotConfiguredError(NOT_CONFIGURED_MESSAGE)
  }
}

/** Swap this single binding when a real provider is implemented. */
export const executionProvider: ExecutionProvider = new GitHubActionsExecutionProvider()
