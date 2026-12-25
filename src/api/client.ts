import type {
  AgentRoutingSettings,
  Conversation,
  ConversationMessage,
  GitHubConnection,
  GitHubRepository,
  GitHubStatus,
  HubData,
  ModelKeySaveResponse,
  ModelKeyStatusResponse,
  ModelPoolCredentialSaveResponse,
  ModelPoolDiscoverResponse,
  ModelPoolModelResponse,
  ModelPoolStatusResponse,
  ModelPoolTestResponse,
  NewProjectInput,
  NewTaskInput,
  Project,
  Task,
} from '../types'

export interface MigrationCounts {
  imported: number
  alreadyPresent: number
  invalid: number
}

export interface MigrationResult {
  projects: MigrationCounts
  tasks: MigrationCounts
}

export interface SessionResponse {
  authenticated: boolean
  csrfToken?: string
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly fields?: Record<string, string>

  constructor(
    status: number,
    code: string,
    message: string,
    fields?: Record<string, string>,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

interface RequestOptions {
  method?: Method
  body?: unknown
  skipUnauthorizedHandler?: boolean
}

let csrfToken: string | null = null
let unauthorizedHandler: (() => void) | null = null

export function setApiCsrfToken(token: string | null) {
  csrfToken = token
}

export function getApiCsrfToken(): string | null {
  return csrfToken
}

export function setApiUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler
}

function parseFields(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const fields: Record<string, string> = {}
  for (const [key, fieldValue] of Object.entries(value)) {
    if (typeof fieldValue === 'string' && fieldValue) fields[key] = fieldValue
  }
  return Object.keys(fields).length > 0 ? fields : undefined
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (method !== 'GET' && csrfToken) {
    headers['X-CSRF-Token'] = csrfToken
  }

  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }

  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers,
      body,
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(
      0,
      'network_error',
      'Could not reach the hub server. Check your connection and try again.',
    )
  }

  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (!response.ok) {
    const envelope =
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        ? (payload as { error?: unknown })
        : null
    const error =
      typeof envelope?.error === 'object' &&
      envelope.error !== null &&
      !Array.isArray(envelope.error)
        ? (envelope.error as { code?: unknown; message?: unknown; fields?: unknown })
        : null
    const code = typeof error?.code === 'string' ? error.code : 'request_failed'
    const message =
      typeof error?.message === 'string'
        ? error.message
        : `The request failed (HTTP ${response.status}).`
    const apiError = new ApiError(
      response.status,
      code,
      message,
      parseFields(error?.fields),
    )
    if (response.status === 401 && !options.skipUnauthorizedHandler) {
      unauthorizedHandler?.()
    }
    throw apiError
  }

  return payload as T
}

export async function fetchSession(): Promise<SessionResponse> {
  const session = await request<SessionResponse>('/api/auth/session', {
    skipUnauthorizedHandler: true,
  })
  if (session.authenticated && typeof session.csrfToken === 'string') {
    setApiCsrfToken(session.csrfToken)
    return session
  }
  setApiCsrfToken(null)
  return { authenticated: false }
}

export async function login(password: string): Promise<void> {
  const session = await request<SessionResponse>('/api/auth/login', {
    method: 'POST',
    body: { password },
    skipUnauthorizedHandler: true,
  })
  if (!session.authenticated || typeof session.csrfToken !== 'string') {
    setApiCsrfToken(null)
    throw new ApiError(
      502,
      'invalid_session_response',
      'The server returned an invalid session response.',
    )
  }
  setApiCsrfToken(session.csrfToken)
}

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
    skipUnauthorizedHandler: true,
  })
  setApiCsrfToken(null)
}

export const api = {
  async listProjects(): Promise<Project[]> {
    const response = await request<{ projects: Project[] }>('/api/projects')
    return response.projects
  },
  async createProject(input: NewProjectInput): Promise<Project> {
    const response = await request<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: input,
    })
    return response.project
  },
  async updateProject(
    projectId: string,
    input: Partial<NewProjectInput>,
  ): Promise<Project> {
    const response = await request<{ project: Project }>(
      `/api/projects/${encodeURIComponent(projectId)}`,
      { method: 'PATCH', body: input },
    )
    return response.project
  },
  async deleteProject(projectId: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    })
  },
  async listTasks(): Promise<Task[]> {
    const response = await request<{ tasks: Task[] }>('/api/tasks')
    return response.tasks
  },
  async createTask(input: NewTaskInput): Promise<Task> {
    const response = await request<{ task: Task }>('/api/tasks', {
      method: 'POST',
      body: input,
    })
    return response.task
  },
  async updateTask(taskId: string, patch: { status: 'cancelled' }): Promise<Task> {
    const response = await request<{ task: Task }>(
      `/api/tasks/${encodeURIComponent(taskId)}`,
      { method: 'PATCH', body: patch },
    )
    return response.task
  },
  async deleteTask(taskId: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
    })
  },
  async improveRequest(text: string): Promise<{ suggestion: string }> {
    return request<{ suggestion: string }>('/api/groq/improve', {
      method: 'POST',
      body: { text },
    })
  },
  async transcribeAudio(input: {
    audio: string
    mimeType: string
  }): Promise<{ transcript: string }> {
    return request<{ transcript: string }>('/api/groq/transcribe', {
      method: 'POST',
      body: input,
    })
  },
  async listConversations(projectId?: string): Promise<Conversation[]> {
    const path = projectId ? `/api/conversations?projectId=${encodeURIComponent(projectId)}` : '/api/conversations'
    const response = await request<{ conversations: Conversation[] }>(path)
    return response.conversations
  },
  async createConversation(input: { projectId: string; title?: string }): Promise<Conversation> {
    const response = await request<{ conversation: Conversation }>('/api/conversations', {
      method: 'POST',
      body: input,
    })
    return response.conversation
  },
  async getConversation(id: string): Promise<{
    conversation: Conversation
    messages: ConversationMessage[]
  }> {
    const response = await request<{
      conversation: Conversation
      messages: ConversationMessage[]
    }>(`/api/conversations/${encodeURIComponent(id)}`)
    return response
  },
  async updateConversation(id: string, patch: { title?: string }): Promise<{
    conversation: Conversation
  }> {
    const response = await request<{ conversation: Conversation }>(
      `/api/conversations/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: patch },
    )
    return response
  },
  async archiveConversation(id: string): Promise<{ conversation: Conversation }> {
    const response = await request<{ conversation: Conversation }>(
      `/api/conversations/${encodeURIComponent(id)}/archive`,
      { method: 'POST' },
    )
    return response
  },
  async deleteConversation(id: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
  async submitConversationMessage(
    id: string,
    content: string,
    runTask = true,
  ): Promise<{ conversation: Conversation; message: ConversationMessage; agentMessage?: ConversationMessage; task?: Task }> {
    const response = await request<{
      conversation: Conversation
      message: ConversationMessage
      task?: Task
    }>(`/api/conversations/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      body: { content, runTask },
    })
    return response
  },
  async startConversationTask(taskId: string): Promise<void> {
    await request(`/api/tasks/${encodeURIComponent(taskId)}/runs`, { method: 'POST' })
  },
  async syncConversationTask(taskId: string): Promise<void> {
    await request(`/api/tasks/${encodeURIComponent(taskId)}/run`)
  },
  async listConversationMessages(id: string): Promise<{ messages: ConversationMessage[] }> {
    const response = await request<{ messages: ConversationMessage[] }>(
      `/api/conversations/${encodeURIComponent(id)}/messages`,
    )
    return response
  },
  async importLegacyData(data: HubData): Promise<MigrationResult> {
    return request<MigrationResult>('/api/migration/import', {
      method: 'POST',
      body: { version: 1, projects: data.projects, tasks: data.tasks },
    })
  },
  async getGitHubStatus(): Promise<GitHubStatus> {
    return request<GitHubStatus>('/api/github/status')
  },
  async startGitHubConnect(): Promise<{
    installUrl?: string
    authorizeUrl?: string
  }> {
    return request<{ installUrl?: string; authorizeUrl?: string }>(
      '/api/github/connect/start',
      {
        method: 'POST',
      },
    )
  },
  async completeGitHubInstall(input: {
    installationId: string
    state: string
  }): Promise<{ authorizeUrl: string }> {
    return request<{ authorizeUrl: string }>('/api/github/connect/install', {
      method: 'POST',
      body: input,
    })
  },
  async completeGitHubConnect(input: {
    code: string
    state: string
  }): Promise<{ connection: GitHubConnection }> {
    return request<{ connection: GitHubConnection }>('/api/github/connect/complete', {
      method: 'POST',
      body: input,
    })
  },
  async listGitHubRepositories(): Promise<GitHubRepository[]> {
    const response = await request<{ repositories: GitHubRepository[] }>(
      '/api/github/repositories',
    )
    return response.repositories
  },
  async addGitHubProjects(repositoryIds: number[]): Promise<Project[]> {
    const response = await request<{ projects: Project[] }>('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds },
    })
    return response.projects
  },
  async disconnectGitHub(): Promise<void> {
    await request<{ ok: boolean; connected: boolean }>('/api/github/disconnect', {
      method: 'POST',
    })
  },
  async getModelKeyStatus(): Promise<ModelKeyStatusResponse> {
    return request<ModelKeyStatusResponse>('/api/github/model-key')
  },
  async saveModelKey(input: {
    provider: string
    model: string
    apiKey?: string
  }): Promise<ModelKeySaveResponse> {
    return request<ModelKeySaveResponse>('/api/github/model-key', {
      method: 'POST',
      body: input,
    })
  },
  async getModelPoolStatus(): Promise<ModelPoolStatusResponse> {
    return request<ModelPoolStatusResponse>('/api/github/model-pool')
  },
  async saveModelCredential(input: {
    provider: string
    slot?: number
    label?: string
    apiKey: string
  }): Promise<ModelPoolCredentialSaveResponse> {
    return request<ModelPoolCredentialSaveResponse>('/api/github/model-pool/credentials', {
      method: 'POST',
      body: input,
    })
  },
  async saveAgentModel(input: {
    provider: string
    modelId: string
    displayName?: string
    credentialId: string
    enabled?: boolean
    priority?: number
    tags?: string[]
  }): Promise<ModelPoolModelResponse> {
    return request<ModelPoolModelResponse>('/api/github/model-pool/models', {
      method: 'POST',
      body: input,
    })
  },
  async updateAgentModel(
    id: string,
    patch: {
      displayName?: string
      enabled?: boolean
      priority?: number
      tags?: string[]
    },
  ): Promise<ModelPoolModelResponse> {
    return request<ModelPoolModelResponse>(
      `/api/github/model-pool/models/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: patch,
      },
    )
  },
  async deleteAgentModel(id: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(
      `/api/github/model-pool/models/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
  },
  async saveAgentRouting(input: {
    maxAttempts?: number
    fallbackAcrossTags?: boolean
    attemptTimeoutSeconds?: number
  }): Promise<{ routing: AgentRoutingSettings }> {
    return request<{ routing: AgentRoutingSettings }>('/api/github/model-pool/routing', {
      method: 'PUT',
      body: input,
    })
  },
  async testModelConnection(input: {
    provider: string
    model: string
    apiKey: string
    credentialId?: string
    modelEntryId?: string
  }): Promise<ModelPoolTestResponse> {
    return request<ModelPoolTestResponse>('/api/github/model-pool/test', {
      method: 'POST',
      body: input,
    })
  },
  async discoverProviderModels(input: {
    provider: string
    apiKey?: string
  }): Promise<ModelPoolDiscoverResponse> {
    return request<ModelPoolDiscoverResponse>('/api/github/model-pool/discover', {
      method: 'POST',
      body: input,
    })
  },
}
