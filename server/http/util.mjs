import { HttpError } from './errors.mjs'

export function createId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`
}

export function slugifyPrompt(prompt, maxLength = 32) {
  const firstLine = prompt.split('\n')[0] ?? ''
  const slug = firstLine
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '')
  return slug || 'task'
}

export function makeBranchName(prompt, suffix) {
  return `agent/${slugifyPrompt(prompt)}-${suffix}`
}

export function isCancellableStatus(status) {
  return status === 'queued' || status === 'running' || status === 'needs_approval'
}

export function decodeSegment(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new HttpError(400, 'invalid_path', 'The request path is invalid.')
  }
}

export function publicGitHubConnection(connection) {
  return {
    accountLogin: connection.accountLogin,
    accountType: connection.accountType,
    connectedAt: connection.connectedAt,
  }
}

export async function buildConversationMessages(store, conversationId) {
  const messages = await store.listConversationMessages(conversationId)
  return Promise.all(
    messages.map(async (message) => {
      const task = message.taskId ? await store.getTask(message.taskId) : null
      let run = message.executionRunId
        ? await store.getExecutionRun(message.executionRunId)
        : null
      if (!run && task) {
        const runs = await store.listExecutionRuns(task.id)
        run = runs.length > 0 ? runs[runs.length - 1] : null
      }
      return { ...message, task, run }
    }),
  )
}
