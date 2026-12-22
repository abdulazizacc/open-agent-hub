import { useSyncExternalStore } from 'react'
import {
  ProviderNotConfiguredError,
  type ExecutionProvider,
  type StartTaskRequest,
  type StartTaskResult,
  type TaskRunSnapshot,
} from './ExecutionProvider'
import type { Task, TaskModelRouting } from '../types'
import { getApiCsrfToken } from '../api/client'

const NOT_CONFIGURED_MESSAGE =
  'GitHub Actions execution is not connected. A secure server-side GitHub handoff must be configured before tasks can run.'

let configured = false
const configurationListeners = new Set<() => void>()

function publishConfigured(next: boolean): void {
  if (configured === next) return
  configured = next
  for (const listener of configurationListeners) listener()
}

export function subscribeGitHubActionsConfiguration(listener: () => void): () => void {
  configurationListeners.add(listener)
  return () => {
    configurationListeners.delete(listener)
  }
}

export function resetGitHubActionsConfiguration(): void {
  publishConfigured(false)
}

/**
 * Refresh the configuration flag from the hub. The browser never sees GitHub
 * credentials; it only learns whether the server-side handoff (GitHub App
 * connection plus the execution callback secret) is ready.
 */
export async function refreshGitHubActionsConfiguration(): Promise<void> {
  try {
    const response = await fetch('/api/execution/config', {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) {
      publishConfigured(false)
      return
    }
    const data = (await response.json()) as { configured?: unknown }
    publishConfigured(data.configured === true)
  } catch {
    // The provider stays unconfigured if the hub cannot be reached.
    publishConfigured(false)
  }
}

export function useGitHubActionsConfigured(): boolean {
  return useSyncExternalStore(
    subscribeGitHubActionsConfiguration,
    () => configured,
    () => false,
  )
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string } }
    return body?.error?.message ?? 'The hub rejected the request.'
  } catch {
    return 'The hub rejected the request.'
  }
}

function requestHeaders(): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const csrfToken = getApiCsrfToken()
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken
  return headers
}

interface RunResponse {
  task: Task
  run: { runUrl?: string | null; modelRouting?: TaskModelRouting } | null
}

function snapshotFrom(task: Task, run: RunResponse['run']): TaskRunSnapshot {
  return {
    status: task.status,
    logs: task.logs ?? [],
    tests: task.tests ?? [],
    changedFiles: task.changedFiles ?? [],
    runUrl: task.runUrl ?? run?.runUrl ?? undefined,
    pullRequest: task.pullRequest,
    approvalNote: task.approvalNote,
    errorMessage: task.errorMessage,
    modelRouting: run?.modelRouting ?? task.modelRouting,
  }
}

async function fetchRunJson(runId: string): Promise<RunResponse> {
  const response = await fetch(`/api/execution/runs/${encodeURIComponent(runId)}`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(await readErrorMessage(response))
  }
  return (await response.json()) as RunResponse
}

/**
 * Client-side handle for the GitHub Actions execution provider. All GitHub
 * API access stays server-side; the browser only starts runs and reads run
 * snapshots through authenticated hub endpoints.
 */
export class GitHubActionsExecutionProvider implements ExecutionProvider {
  readonly id = 'github-actions'
  readonly label = 'GitHub Actions'

  isConfigured(): boolean {
    return configured
  }

  async startTask(request: StartTaskRequest): Promise<StartTaskResult> {
    if (!configured) {
      throw new ProviderNotConfiguredError(NOT_CONFIGURED_MESSAGE)
    }
    const response = await fetch(
      `/api/tasks/${encodeURIComponent(request.taskId)}/runs`,
      { method: 'POST', headers: requestHeaders(), credentials: 'include' },
    )
    if (!response.ok) {
      throw new Error(await readErrorMessage(response))
    }
    const data = (await response.json()) as {
      run: { id: string; runUrl?: string | null }
      task: Task
    }
    return { runId: data.run.id, runUrl: data.run.runUrl ?? undefined, task: data.task }
  }

  async getTaskRun(runId: string): Promise<TaskRunSnapshot> {
    if (!configured) {
      throw new ProviderNotConfiguredError(NOT_CONFIGURED_MESSAGE)
    }
    const { task, run } = await fetchRunJson(runId)
    return snapshotFrom(task, run)
  }

  async getLatestTaskRun(taskId: string): Promise<TaskRunSnapshot | null> {
    if (!configured) {
      throw new ProviderNotConfiguredError(NOT_CONFIGURED_MESSAGE)
    }
    const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/run`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(await readErrorMessage(response))
    }
    const { task, run } = (await response.json()) as RunResponse
    return snapshotFrom(task, run)
  }

  async cancelTaskRun(runId: string): Promise<void> {
    if (!configured) {
      throw new ProviderNotConfiguredError(NOT_CONFIGURED_MESSAGE)
    }
    const { task } = await fetchRunJson(runId)
    const response = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
      method: 'PATCH',
      headers: { ...requestHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' }),
      credentials: 'include',
    })
    if (!response.ok) {
      throw new Error(await readErrorMessage(response))
    }
  }
}

/** Swap this single binding when a real provider is implemented. */
export const executionProvider: ExecutionProvider = new GitHubActionsExecutionProvider()
