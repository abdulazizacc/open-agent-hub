import { HttpError } from '../server/http/errors.mjs'
import {
  buildTaskInsertStatements,
  cancelTask,
  conversationHasActiveTask,
  deleteAgentModel,
  deleteAllGitHubOAuthStates,
  deleteConversation,
  deleteExpiredGitHubOAuthStates,
  deleteExpiredSessions,
  deleteGitHubConnection,
  deleteProject,
  deleteSession,
  deleteTask,
  getAgentConfig,
  getAgentModel,
  getAgentModelByProviderModel,
  getAgentRouting,
  getConversation,
  getExecutionRun,
  getGitHubConnection,
  getModelCredential,
  getProject,
  getSession,
  getTask,
  insertAgentModel,
  insertConversation,
  insertConversationMessage,
  insertGitHubOAuthState,
  insertModelCredential,
  insertProject,
  insertSession,
  insertTask,
  listAgentModels,
  listConversationMessages,
  listConversations,
  listExecutionRuns,
  listModelCredentials,
  listProjects,
  listTasks,
  projectHasTasks,
  projectInsertStatement,
  saveGitHubConnection,
  setAgentConfig,
  setAgentModelValidation,
  setAgentRouting,
  setModelCredentialValidation,
  takeGitHubOAuthState,
  updateAgentModel,
  updateConversation,
  updateModelCredential,
  updateProject,
} from './db.mjs'
import { importLegacyData as importLegacyDataInto } from './migration.mjs'

function firstRow(result) {
  return result ?? null
}

export function createWorkerStore(db) {
  return {
    ping: () => db.prepare('SELECT 1 AS ok').first(),

    getSession: (tokenHash) => getSession(db, tokenHash),
    insertSession: (session) => insertSession(db, session),
    deleteSession: (tokenHash) => deleteSession(db, tokenHash),
    deleteExpiredSessions: (now) => deleteExpiredSessions(db, now),

    listProjects: () => listProjects(db),
    getProject: (id) => getProject(db, id),
    insertProject: (project) => insertProject(db, project),
    insertProjects: (projects) =>
      db.batch(projects.map((project) => projectInsertStatement(db, project))),
    updateProject: (project) => updateProject(db, project),
    deleteProject: (id) => deleteProject(db, id),
    projectHasTasks: (projectId) => projectHasTasks(db, projectId),

    listTasks: () => listTasks(db),
    getTask: (id) => getTask(db, id),
    insertTask: (task) => insertTask(db, task),
    cancelTask: (taskId, updatedAt, log) => cancelTask(db, taskId, updatedAt, log),
    deleteTask: (id) => deleteTask(db, id),

    getExecutionRun: (id) => getExecutionRun(db, id),
    listExecutionRuns: (taskId) => listExecutionRuns(db, taskId),

    listModelCredentials: () => listModelCredentials(db),
    getModelCredential: (id) => getModelCredential(db, id),
    insertModelCredential: (credential) => insertModelCredential(db, credential),
    updateModelCredential: (credential) => updateModelCredential(db, credential),
    setModelCredentialValidation: (id, result) =>
      setModelCredentialValidation(db, id, result),
    listAgentModels: () => listAgentModels(db),
    getAgentModel: (id) => getAgentModel(db, id),
    getAgentModelByProviderModel: (provider, modelId) =>
      getAgentModelByProviderModel(db, provider, modelId),
    insertAgentModel: (model) => insertAgentModel(db, model),
    updateAgentModel: (model) => updateAgentModel(db, model),
    setAgentModelValidation: (id, result) => setAgentModelValidation(db, id, result),
    deleteAgentModel: (id) => deleteAgentModel(db, id),
    getAgentRouting: () => getAgentRouting(db),
    setAgentRouting: (routing, updatedAt) => setAgentRouting(db, routing, updatedAt),
    getAgentConfig: () => getAgentConfig(db),
    setAgentConfig: (config) => setAgentConfig(db, config),

    getGitHubConnection: () => getGitHubConnection(db),
    saveGitHubConnection: (connection) => saveGitHubConnection(db, connection),
    deleteGitHubConnection: () => deleteGitHubConnection(db),
    insertGitHubOAuthState: (state) => insertGitHubOAuthState(db, state),
    takeGitHubOAuthState: (stateHash, now) => takeGitHubOAuthState(db, stateHash, now),
    deleteExpiredGitHubOAuthStates: (now) => deleteExpiredGitHubOAuthStates(db, now),
    deleteAllGitHubOAuthStates: () => deleteAllGitHubOAuthStates(db),

    listConversations: (options) => listConversations(db, options),
    getConversation: (id) => getConversation(db, id),
    insertConversation: (conversation) => insertConversation(db, conversation),
    updateConversation: (id, patch) => updateConversation(db, id, patch),
    deleteConversation: (id) => deleteConversation(db, id),
    conversationHasActiveTask: (conversationId) =>
      conversationHasActiveTask(db, conversationId),
    listConversationMessages: (conversationId) =>
      listConversationMessages(db, conversationId),
    insertConversationMessage: (message) => insertConversationMessage(db, message),
    nextConversationMessagePosition: async (conversationId) => {
      const row = await firstRow(
        await db
          .prepare(
            'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
          )
          .bind(conversationId)
          .first(),
      )
      return row.next_position
    },
    findLatestConversationTask: async (conversationId) => {
      const row = await db
        .prepare(
          'SELECT id FROM tasks WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .bind(conversationId)
        .first()
      return row ? getTask(db, row.id) : null
    },
    findLatestConversationPullRequest: async (conversationId) => {
      const row = await db
        .prepare(
          'SELECT branch_name, pull_request_number, pull_request_url FROM tasks WHERE conversation_id = ? AND pull_request_url IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .bind(conversationId)
        .first()
      if (!row) return null
      return {
        branchName: row.branch_name,
        pullRequestNumber: row.pull_request_number,
        pullRequestUrl: row.pull_request_url,
      }
    },
    conversationHasPushedFailedBranch: async (taskId, branchName) =>
      Boolean(
        await db
          .prepare('SELECT 1 AS found FROM task_logs WHERE task_id = ? AND message = ? LIMIT 1')
          .bind(taskId, `Pushed branch ${branchName}.`)
          .first(),
      ),
    insertConversationTaskWithMessage: async (task, message) => {
      const statement = db
        .prepare(
          `INSERT INTO conversation_messages
           (id, conversation_id, position, role, content, task_id, execution_run_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          message.id,
          message.conversationId,
          message.position,
          message.role,
          message.content,
          message.taskId,
          null,
          message.createdAt,
        )
      try {
        await db.batch([...buildTaskInsertStatements(db, task), statement])
      } catch (error) {
        if (String(error).includes('UNIQUE constraint failed')) {
          throw new HttpError(
            409,
            'conversation_run_in_progress',
            'This conversation already has an active request.',
          )
        }
        throw error
      }
    },

    importLegacyData: (body) => importLegacyDataInto(db, body),
  }
}
