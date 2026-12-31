import type { NewTaskInput, Task } from '../types'
import { request } from './http'

export const tasksApi = {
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
}
