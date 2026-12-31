import type { Conversation, ConversationMessage, Task } from '../types'
import { request } from './http'

export const conversationsApi = {
  async listConversations(projectId?: string): Promise<Conversation[]> {
    const path = projectId
      ? `/api/conversations?projectId=${encodeURIComponent(projectId)}`
      : '/api/conversations'
    const response = await request<{ conversations: Conversation[] }>(path)
    return response.conversations
  },
  async createConversation(input: {
    projectId: string
    title?: string
  }): Promise<Conversation> {
    const response = await request<{ conversation: Conversation }>(
      '/api/conversations',
      {
        method: 'POST',
        body: input,
      },
    )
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
  async updateConversation(
    id: string,
    patch: { title?: string },
  ): Promise<{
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
  ): Promise<{
    conversation: Conversation
    message: ConversationMessage
    agentMessage?: ConversationMessage
    task?: Task
  }> {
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
  async listConversationMessages(
    id: string,
  ): Promise<{ messages: ConversationMessage[] }> {
    const response = await request<{ messages: ConversationMessage[] }>(
      `/api/conversations/${encodeURIComponent(id)}/messages`,
    )
    return response
  },
}
