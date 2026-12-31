export class HttpError extends Error {
  constructor(status, code, message, fields, headers = {}) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.fields = fields
    this.headers = headers
  }
}

export function methodNotAllowed(allowed) {
  return new HttpError(405, 'method_not_allowed', 'Method not allowed.', undefined, {
    Allow: allowed.join(', '),
  })
}

export function validationFailed(fields, message = 'Check the highlighted fields.') {
  return new HttpError(422, 'validation_failed', message, fields)
}

export function projectNotFound() {
  return new HttpError(404, 'project_not_found', 'Project not found.')
}

export function taskNotFound() {
  return new HttpError(404, 'task_not_found', 'Task not found.')
}

export function conversationNotFound() {
  return new HttpError(404, 'conversation_not_found', 'Conversation not found.')
}

export function notFound(message = 'API endpoint not found.') {
  return new HttpError(404, 'not_found', message)
}

export function githubNotConfigured() {
  return new HttpError(
    503,
    'github_not_configured',
    'GitHub integration is not configured on this server.',
  )
}

export function githubNotConnected(message) {
  return new HttpError(409, 'github_not_connected', message)
}

export function executionNotConfigured(
  message = 'Execution provider is not configured on this server.',
) {
  return new HttpError(503, 'execution_not_configured', message)
}

export function conversationArchived() {
  return new HttpError(
    409,
    'conversation_archived',
    'Unarchive this conversation before adding messages.',
  )
}
