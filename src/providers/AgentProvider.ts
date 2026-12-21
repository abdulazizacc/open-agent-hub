import { executionProvider } from './githubActions'

/**
 * The coding agent that runs inside the execution environment.
 *
 * Agent runs are executed by the OpenCode CLI inside the GitHub Actions
 * workflow, never by this React app, so the browser only reflects whether
 * remote execution is connected and never receives agent credentials.
 */
export interface AgentRunRequest {
  prompt: string
  repositoryUrl: string
  branchName: string
  checksCommand: string
}

export interface AgentRunResult {
  summary: string
  changedFiles: string[]
  testSummary?: string
}

export interface AgentProvider {
  readonly id: string
  readonly label: string
  isConfigured(): boolean
  run(request: AgentRunRequest): Promise<AgentRunResult>
}

export class GitHubActionsAgentProvider implements AgentProvider {
  readonly id = 'opencode-cli'
  readonly label = 'OpenCode CLI on GitHub Actions'

  isConfigured(): boolean {
    return executionProvider.isConfigured()
  }

  async run(_request: AgentRunRequest): Promise<AgentRunResult> {
    throw new Error(
      'Agent runs are executed by the OpenCode CLI inside the GitHub Actions workflow, not in the browser.',
    )
  }
}

export const agentProvider: AgentProvider = new GitHubActionsAgentProvider()
