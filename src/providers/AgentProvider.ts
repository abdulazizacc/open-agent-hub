/**
 * The coding agent that runs inside the execution environment.
 *
 * No agent provider is selected or implemented in this MVP. Adding one must
 * not expose its credentials to the browser: the agent is invoked by the
 * remote runner, not by this React app.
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

export class UnconfiguredAgentProvider implements AgentProvider {
  readonly id = 'unconfigured'
  readonly label = 'No agent configured'

  isConfigured(): boolean {
    return false
  }

  async run(_request: AgentRunRequest): Promise<AgentRunResult> {
    throw new Error(
      'No agent provider is configured. Choose a provider inside the remote runner before tasks can run.',
    )
  }
}

export const agentProvider: AgentProvider = new UnconfiguredAgentProvider()
