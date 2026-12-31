import { conversationsApi } from './conversations'
import { executionApi } from './execution'
import { githubApi } from './github'
import { groqApi } from './groq'
import { migrationApi } from './migration'
import { modelPoolApi } from './modelPool'
import { projectsApi } from './projects'
import { tasksApi } from './tasks'

export {
  ApiError,
  getApiCsrfToken,
  setApiCsrfToken,
  setApiUnauthorizedHandler,
} from './http'
export { fetchSession, login, logout } from './auth'
export type { SessionResponse } from './auth'
export type { MigrationCounts, MigrationResult } from './migration'

export const api = {
  ...projectsApi,
  ...tasksApi,
  ...groqApi,
  ...conversationsApi,
  ...executionApi,
  ...migrationApi,
  ...githubApi,
  ...modelPoolApi,
}
