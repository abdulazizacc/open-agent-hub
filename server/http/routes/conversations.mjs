import { hasOnlyKeys, isRecord } from '../../validation.mjs'
import {
  HttpError,
  conversationArchived,
  conversationNotFound,
  projectNotFound,
} from '../errors.mjs'
import { buildConversationMessages, createId, makeBranchName } from '../util.mjs'

const SAVED_MESSAGE_REPLY =
  'I’ve saved this in the conversation. Choose “Run task” when you want me to make code changes.'

async function listOrCreateConversations(ctx) {
  const { deps, store } = ctx
  if (ctx.req.method === 'GET') {
    let projectId = null
    try {
      const queryProjectId = ctx.req.searchParams.get('projectId')
      if (queryProjectId !== null) projectId = queryProjectId
    } catch {
      // Ignore malformed query strings and list all conversations.
    }
    if (projectId !== null && !(await store.getProject(projectId))) {
      throw projectNotFound()
    }
    return ctx.json(200, {
      conversations: await store.listConversations({ projectId }),
    })
  }
  const body = await ctx.readJsonBody(64 * 1024)
  if (!isRecord(body) || !hasOnlyKeys(body, ['projectId', 'title'])) {
    throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', {
      projectId: 'Choose a project.',
      title: 'The conversation title is invalid.',
    })
  }
  if (typeof body.projectId !== 'string' || !body.projectId) {
    throw new HttpError(422, 'validation_failed', 'Choose a project.', {
      projectId: 'Choose a project.',
    })
  }
  const project = await store.getProject(body.projectId)
  if (!project) {
    throw new HttpError(422, 'validation_failed', 'That project is not registered.', {
      projectId: 'That project is not registered.',
    })
  }
  if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 200)) {
    throw new HttpError(422, 'validation_failed', 'The conversation title is invalid.', {
      title: 'The conversation title must be a string of at most 200 characters.',
    })
  }
  const timestamp = new Date(deps.now()).toISOString()
  const conversation = {
    id: createId('conv'),
    projectId: project.id,
    title: body.title ?? '',
    archived: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  await store.insertConversation(conversation)
  return ctx.json(201, { conversation })
}

async function archiveConversation(ctx) {
  const { store } = ctx
  const conversationId = ctx.decodeSegment(ctx.params.id)
  const conversation = await store.getConversation(conversationId)
  if (!conversation) throw conversationNotFound()
  await store.updateConversation(conversation.id, { archived: !conversation.archived })
  return ctx.json(200, { conversation: await store.getConversation(conversation.id) })
}

async function conversationItem(ctx) {
  const { store } = ctx
  const conversationId = ctx.decodeSegment(ctx.params.id)
  if (ctx.req.method === 'GET') {
    const conversation = await store.getConversation(conversationId)
    if (!conversation) throw conversationNotFound()
    return ctx.json(200, {
      conversation,
      messages: await buildConversationMessages(store, conversation.id),
    })
  }
  if (ctx.req.method === 'PATCH') {
    const current = await store.getConversation(conversationId)
    if (!current) throw conversationNotFound()
    const body = await ctx.readJsonBody(64 * 1024)
    if (!isRecord(body) || !hasOnlyKeys(body, ['title'])) {
      throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', {
        title: 'The conversation title is invalid.',
      })
    }
    if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 200)) {
      throw new HttpError(422, 'validation_failed', 'The conversation title is invalid.', {
        title: 'The conversation title must be a string of at most 200 characters.',
      })
    }
    if (body.title !== undefined) {
      await store.updateConversation(current.id, { title: body.title })
    }
    return ctx.json(200, { conversation: await store.getConversation(current.id) })
  }
  const current = await store.getConversation(conversationId)
  if (!current) throw conversationNotFound()
  if (await store.conversationHasActiveTask(current.id)) {
    throw new HttpError(
      409,
      'conversation_run_in_progress',
      'This conversation has an active request. Cancel it before removing the conversation.',
    )
  }
  await store.deleteConversation(current.id)
  return ctx.json(200, { ok: true })
}

async function listOrCreateMessages(ctx) {
  const { deps, store } = ctx
  const conversationId = ctx.decodeSegment(ctx.params.id)
  if (ctx.req.method === 'GET') {
    const conversation = await store.getConversation(conversationId)
    if (!conversation) throw conversationNotFound()
    return ctx.json(200, {
      messages: await buildConversationMessages(store, conversation.id),
    })
  }
  const body = await ctx.readJsonBody(64 * 1024)
  if (!isRecord(body) || !hasOnlyKeys(body, ['content', 'runTask'])) {
    throw new HttpError(422, 'validation_failed', 'The message content is required.', {
      content: 'Enter a message.',
    })
  }
  if (
    typeof body.content !== 'string' ||
    body.content.length === 0 ||
    body.content.length > 4000
  ) {
    throw new HttpError(422, 'validation_failed', 'The message content is invalid.', {
      content: 'The message must be between 1 and 4000 characters.',
    })
  }
  if (body.runTask === false) {
    const conversation = await store.getConversation(conversationId)
    if (!conversation) throw conversationNotFound()
    if (conversation.archived) throw conversationArchived()
    const timestamp = new Date(deps.now()).toISOString()
    const position = await store.nextConversationMessagePosition(conversationId)
    const message = {
      id: createId('msg'),
      conversationId,
      position,
      role: 'user',
      content: body.content,
      taskId: null,
      executionRunId: null,
      createdAt: timestamp,
    }
    await store.insertConversationMessage(message)
    const agentMessage = {
      id: createId('msg'),
      conversationId,
      position: position + 1,
      role: 'agent',
      content: SAVED_MESSAGE_REPLY,
      taskId: null,
      executionRunId: null,
      createdAt: new Date(deps.now()).toISOString(),
    }
    await store.insertConversationMessage(agentMessage)
    return ctx.json(201, {
      conversation: await store.getConversation(conversationId),
      message,
      agentMessage,
    })
  }

  const conversation = await store.getConversation(conversationId)
  if (!conversation) throw conversationNotFound()
  if (conversation.archived) throw conversationArchived()
  if (await store.conversationHasActiveTask(conversationId)) {
    throw new HttpError(
      409,
      'conversation_run_in_progress',
      'This conversation already has an active request.',
    )
  }
  const previous = await store.findLatestConversationTask(conversationId)
  const project = await store.getProject(conversation.projectId)
  if (!project) throw projectNotFound()
  const previousPr = await store.findLatestConversationPullRequest(conversationId)
  let reusableBranch = previousPr?.branchName ?? null
  if (previousPr && deps.githubActions?.getPullRequestState) {
    const repository = new URL(project.repositoryUrl).pathname.split('/').filter(Boolean)
    const pullNumber =
      previousPr.pullRequestNumber ??
      Number(previousPr.pullRequestUrl?.match(/\/pull\/(\d+)$/)?.[1])
    const state = await deps.githubActions.getPullRequestState({
      owner: repository[0],
      repo: repository[1],
      number: pullNumber,
    })
    if (state !== 'open') reusableBranch = null
  }
  const pushedFailedBranch =
    previous?.status === 'failed' &&
    (await store.conversationHasPushedFailedBranch(previous.id, previous.branchName))
  const branchName =
    previous && (reusableBranch === previous.branchName || pushedFailedBranch)
      ? previous.branchName
      : makeBranchName(body.content, createId('run').slice(-6))
  const timestamp = new Date(deps.now()).toISOString()
  const task = {
    id: createId('tsk'),
    projectId: conversation.projectId,
    prompt: body.content,
    status: 'queued',
    branchName,
    createdAt: timestamp,
    updatedAt: timestamp,
    logs: [
      {
        id: createId('log'),
        at: timestamp,
        level: 'info',
        message: `Task queued for ${project.name}. Waiting for an execution provider to start it.`,
      },
    ],
    tests: [],
    changedFiles: [],
    conversationId: conversation.id,
  }
  const position = await store.nextConversationMessagePosition(conversationId)
  const message = {
    id: createId('msg'),
    conversationId,
    position,
    role: 'user',
    content: body.content,
    taskId: task.id,
    executionRunId: null,
    createdAt: timestamp,
  }
  await store.insertConversationTaskWithMessage(task, message)
  return ctx.json(201, { conversation, message, task })
}

export const conversationRoutes = [
  { method: 'GET', path: '/api/conversations', handler: listOrCreateConversations },
  { method: 'POST', path: '/api/conversations', handler: listOrCreateConversations },
  { method: 'POST', path: '/api/conversations/:id/archive', handler: archiveConversation },
  { method: 'GET', path: '/api/conversations/:id', handler: conversationItem },
  { method: 'PATCH', path: '/api/conversations/:id', handler: conversationItem },
  { method: 'DELETE', path: '/api/conversations/:id', handler: conversationItem },
  { method: 'GET', path: '/api/conversations/:id/messages', handler: listOrCreateMessages },
  { method: 'POST', path: '/api/conversations/:id/messages', handler: listOrCreateMessages },
]
