import type {
  GitHubConnection,
  GitHubRepository,
  GitHubStatus,
  Project,
} from '../types'
import { request } from './http'

export const githubApi = {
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
    return request<{ connection: GitHubConnection }>(
      '/api/github/connect/complete',
      {
        method: 'POST',
        body: input,
      },
    )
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
}
