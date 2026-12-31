import { request } from './http'

export const executionApi = {
  async startConversationTask(taskId: string): Promise<void> {
    await request(`/api/tasks/${encodeURIComponent(taskId)}/runs`, { method: 'POST' })
  },
  async syncConversationTask(taskId: string): Promise<void> {
    await request(`/api/tasks/${encodeURIComponent(taskId)}/run`)
  },
}
