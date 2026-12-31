import {
  cancelTaskRows,
  conversationHasActiveTask,
  deleteAgentModel,
  deleteAllGitHubOAuthStates,
  deleteConversationRows,
  deleteExpiredGitHubOAuthStates,
  deleteExpiredSessions,
  deleteGitHubConnection,
  deleteProjectRows,
  deleteSession,
  deleteTaskRows,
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
  insertProjectRows,
  insertSession,
  insertTaskRows,
  listAgentModels,
  listConversationMessages,
  listConversations,
  listExecutionRuns,
  listModelCredentials,
  listProjects,
  listTasks,
  migrateConversations,
  projectHasTasks,
  saveGitHubConnection,
  setAgentConfig,
  setAgentModelValidation,
  setAgentRouting,
  setModelCredentialValidation,
  takeGitHubOAuthState,
  updateAgentModel,
  updateConversationRows,
  updateModelCredential,
  updateProjectRows,
  withTransaction,
} from './db.mjs'
import { importLegacyData as importLegacyDataInto } from './migration.mjs'

export function createServerStore(db) {
  return {
    ping: () => db.prepare('SELECT 1 AS ok').get(),

    getSession: (tokenHash) => getSession(db, tokenHash),
    insertSession: (session) => insertSession(db, session),
    deleteSession: (tokenHash) => deleteSession(db, tokenHash),
    deleteExpiredSessions: (now) => deleteExpiredSessions(db, now),

    listProjects: () => listProjects(db),
    getProject: (id) => getProject(db, id),
    insertProject: (project) => insertProjectRows(db, project),
    insertProjects: (projects) =>
      withTransaction(db, () => {
        for (const project of projects) insertProjectRows(db, project)
      }),
    updateProject: (project) => updateProjectRows(db, project),
    deleteProject: (id) => deleteProjectRows(db, id),
    projectHasTasks: (projectId) => projectHasTasks(db, projectId),

    listTasks: () => listTasks(db),
    getTask: (id) => getTask(db, id),
    insertTask: (task) =>
      withTransaction(db, () => {
        insertTaskRows(db, task)
      }),
    cancelTask: (taskId, updatedAt, log) => cancelTaskRows(db, taskId, updatedAt, log),
    deleteTask: (id) => deleteTaskRows(db, id),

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
    updateConversation: (id, patch) => updateConversationRows(db, id, patch),
    deleteConversation: (id) => deleteConversationRows(db, id),
    conversationHasActiveTask: (conversationId) =>
      conversationHasActiveTask(db, conversationId),
    listConversationMessages: (conversationId) =>
      listConversationMessages(db, conversationId),
    insertConversationMessage: (message) => insertConversationMessage(db, message),
    nextConversationMessagePosition: (conversationId) =>
      db
        .prepare(
          'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
        )
        .get(conversationId).next_position,
    findLatestConversationTask: (conversationId) => {
      const row = db
        .prepare(
          'SELECT id FROM tasks WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .get(conversationId)
      return row ? getTask(db, row.id) : null
    },
    findLatestConversationPullRequest: (conversationId) => {
      const row = db
        .prepare(
          'SELECT branch_name, pull_request_number, pull_request_url FROM tasks WHERE conversation_id = ? AND pull_request_url IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .get(conversationId)
      if (!row) return null
      return {
        branchName: row.branch_name,
        pullRequestNumber: row.pull_request_number,
        pullRequestUrl: row.pull_request_url,
      }
    },
    conversationHasPushedFailedBranch: (taskId, branchName) =>
      Boolean(
        db
          .prepare('SELECT 1 AS found FROM task_logs WHERE task_id = ? AND message = ? LIMIT 1')
          .get(taskId, `Pushed branch ${branchName}.`),
      ),
    insertConversationTaskWithMessage: (task, message) =>
      withTransaction(db, () => {
        insertTaskRows(db, task)
        insertConversationMessage(db, message)
      }),

    importLegacyData: (body) => {
      const result = importLegacyDataInto(db, body)
      migrateConversations(db)
      return result
    },
  }
}

