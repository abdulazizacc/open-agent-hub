import { createServer } from 'node:http'

export const MOCK_GROQ_KEY = 'gsk_test_composer_secret_key_1234567890'
export const SAMPLE_AUDIO = Buffer.from('OggS fake audio payload for transcription tests')
export const SAMPLE_AUDIO_BASE64 = SAMPLE_AUDIO.toString('base64')

export function sendMockGroqJson(res, status, payload, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(payload))
}

export function defaultMockGroqHandler(request, res) {
  if (request.url === '/chat/completions') {
    sendMockGroqJson(res, 200, {
      choices: [{ message: { content: 'Please add keyboard shortcuts to the editor.' } }],
    })
    return
  }
  if (request.url === '/audio/transcriptions') {
    sendMockGroqJson(res, 200, { text: 'Add keyboard shortcuts to the editor.' })
    return
  }
  sendMockGroqJson(res, 404, { error: { message: 'Not found' } })
}

export async function startMockGroqServer(handler = defaultMockGroqHandler) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const request = {
      url: req.url ?? '/',
      method: req.method ?? 'GET',
      headers: req.headers,
      body,
      text: body.toString('utf8'),
    }
    requests.push(request)
    try {
      await handler(request, res)
    } catch (error) {
      sendMockGroqJson(res, 500, {
        error: { message: error instanceof Error ? error.message : 'Mock handler failed' },
      })
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`
  return {
    baseUrl,
    requests,
    async close() {
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
