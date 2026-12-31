import type {
  AgentRoutingSettings,
  ModelKeySaveResponse,
  ModelKeyStatusResponse,
  ModelPoolCredentialSaveResponse,
  ModelPoolDiscoverResponse,
  ModelPoolModelResponse,
  ModelPoolStatusResponse,
  ModelPoolTestResponse,
} from '../types'
import { request } from './http'

export const modelPoolApi = {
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
    return request<ModelPoolCredentialSaveResponse>(
      '/api/github/model-pool/credentials',
      {
        method: 'POST',
        body: input,
      },
    )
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
    return request<{ routing: AgentRoutingSettings }>(
      '/api/github/model-pool/routing',
      {
        method: 'PUT',
        body: input,
      },
    )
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
