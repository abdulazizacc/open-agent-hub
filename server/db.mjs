import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrateConversations } from './db/conversations.mjs'
import { SCHEMA, applyConversationSchema, withTransaction } from './db/schema.mjs'

export { applyConversationSchema, withTransaction }
export {
  insertSession,
  getSession,
  deleteSession,
  deleteExpiredSessions,
  getGitHubConnection,
  saveGitHubConnection,
  deleteGitHubConnection,
  insertGitHubOAuthState,
  takeGitHubOAuthState,
  deleteExpiredGitHubOAuthStates,
  deleteAllGitHubOAuthStates,
} from './db/auth.mjs'
export {
  listConversations,
  getConversation,
  insertConversation,
  updateConversationRows,
  conversationHasActiveTask,
  deleteConversationRows,
  listConversationMessages,
  insertConversationMessage,
  setConversationMessageRun,
  setTaskConversation,
  setExecutionRunConversation,
  noteTaskRun,
  migrateConversations,
} from './db/conversations.mjs'
export {
  listProjects,
  getProject,
  insertProjectRows,
  updateProjectRows,
  deleteProjectRows,
  projectHasTasks,
} from './db/projects.mjs'
export {
  listTasks,
  getTask,
  taskExists,
  insertTaskRows,
  appendTaskLog,
  cancelTaskRows,
  deleteTaskRows,
  setTaskResultRows,
} from './db/tasks.mjs'
export {
  insertExecutionRunRows,
  getExecutionRun,
  listExecutionRuns,
  updateExecutionRunRows,
  claimExecutionCallbackNonce,
  setExecutionRunRouting,
  getExecutionRunRouting,
  setExecutionRunPlan,
  getExecutionRunPlan,
  setExecutionRunPreflight,
  getExecutionRunPreflight,
  createExecutionStore,
} from './db/executions.mjs'
export {
  getAgentConfig,
  setAgentConfig,
  listModelCredentials,
  getModelCredential,
  getModelCredentialBySlot,
  insertModelCredential,
  deleteModelCredential,
  updateModelCredential,
  setModelCredentialValidation,
  listAgentModels,
  getAgentModel,
  getAgentModelByProviderModel,
  insertAgentModel,
  updateAgentModel,
  setAgentModelValidation,
  deleteAgentModel,
  getAgentRouting,
  setAgentRouting,
  listModelHealth,
  getModelHealth,
  saveModelHealth,
} from './db/model-pool.mjs'

export function openDatabase(dbPath) {
  const isMemory = dbPath === ':memory:'
  if (!isMemory) {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true })
  }
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec('PRAGMA busy_timeout = 5000;')
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;')
  }
  db.exec(SCHEMA)
  applyConversationSchema(db)
  migrateConversations(db)
  return db
}
