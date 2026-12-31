import { createRequestContext } from './context.mjs'
import { HttpError, methodNotAllowed, notFound } from './errors.mjs'
import { createRouter } from './router.mjs'
import { requireAuth } from './session.mjs'
import { authRoutes } from './routes/auth.mjs'
import { conversationRoutes } from './routes/conversations.mjs'
import { executionRoutes } from './routes/execution.mjs'
import { githubRoutes } from './routes/github.mjs'
import { groqRoutes } from './routes/groq.mjs'
import { migrationRoutes } from './routes/migration.mjs'
import { modelPoolRoutes } from './routes/model-pool.mjs'
import { projectRoutes } from './routes/projects.mjs'
import { taskRoutes } from './routes/tasks.mjs'

const allRoutes = [
  ...authRoutes,
  ...executionRoutes,
  ...githubRoutes,
  ...modelPoolRoutes,
  ...projectRoutes,
  ...taskRoutes,
  ...conversationRoutes,
  ...groqRoutes,
  ...migrationRoutes,
]

const publicRouter = createRouter(allRoutes.filter((route) => route.public))
const protectedRouter = createRouter(allRoutes.filter((route) => !route.public))

async function runRoute(baseContext, match, session) {
  const ctx = { ...baseContext, session, params: match.params }
  return match.route.handler(ctx)
}

export function createApiHandler(deps) {
  return async function handleApi(req) {
    const baseContext = createRequestContext(deps, req)

    const publicMatch = publicRouter(req.method, req.pathname)
    if (publicMatch?.route) return runRoute(baseContext, publicMatch, null)
    if (publicMatch?.allowedMethods) throw methodNotAllowed(publicMatch.allowedMethods)

    const session = await requireAuth(deps, req)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      baseContext.assertAllowedOrigin()
      baseContext.assertCsrf(session)
    }

    const protectedMatch = protectedRouter(req.method, req.pathname)
    if (protectedMatch?.route) return runRoute(baseContext, protectedMatch, session)
    if (protectedMatch?.allowedMethods) {
      throw methodNotAllowed(protectedMatch.allowedMethods)
    }
    throw notFound()
  }
}

export function errorToResponse(error, logger) {
  if (error instanceof HttpError) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.fields ? { fields: error.fields } : {}),
        },
      },
      headers: error.headers,
    }
  }
  try {
    logger.error('[open-agent-hub] request failed', error)
  } catch {
    // Logging must never crash the request handler.
  }
  return {
    status: 500,
    body: {
      error: {
        code: 'internal_error',
        message: 'The server could not complete the request.',
      },
    },
    headers: {},
  }
}
