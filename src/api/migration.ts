import type { HubData } from '../types'
import { request } from './http'

export interface MigrationCounts {
  imported: number
  alreadyPresent: number
  invalid: number
}

export interface MigrationResult {
  projects: MigrationCounts
  tasks: MigrationCounts
}

export const migrationApi = {
  async importLegacyData(data: HubData): Promise<MigrationResult> {
    return request<MigrationResult>('/api/migration/import', {
      method: 'POST',
      body: { version: 1, projects: data.projects, tasks: data.tasks },
    })
  },
}
