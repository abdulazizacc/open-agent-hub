import type { NewProjectInput, Project } from '../types'
import { request } from './http'

export const projectsApi = {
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
}
