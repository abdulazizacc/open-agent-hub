import {
  MAX_IMPROVE_BODY_BYTES,
  MAX_TRANSCRIBE_BODY_BYTES,
  improveRequest,
  transcribeAudio,
} from '../../groq.mjs'

async function groqRoute(ctx) {
  const { deps } = ctx
  await deps.rateLimit.consume('groq', ctx.req)
  try {
    if (ctx.req.pathname === '/api/groq/improve') {
      const body = await ctx.readJsonBody(MAX_IMPROVE_BODY_BYTES)
      return ctx.json(200, await improveRequest(deps.groq, body))
    }
    const body = await ctx.readJsonBody(MAX_TRANSCRIBE_BODY_BYTES)
    return ctx.json(200, await transcribeAudio(deps.groq, body))
  } catch (error) {
    throw ctx.groqErrorToHttpError(error)
  }
}

export const groqRoutes = [
  { method: 'POST', path: '/api/groq/improve', handler: groqRoute },
  { method: 'POST', path: '/api/groq/transcribe', handler: groqRoute },
]
