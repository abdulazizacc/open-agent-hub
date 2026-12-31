import { request } from './http'

export const groqApi = {
  async improveRequest(text: string): Promise<{ suggestion: string }> {
    return request<{ suggestion: string }>('/api/groq/improve', {
      method: 'POST',
      body: { text },
    })
  },
  async transcribeAudio(input: {
    audio: string
    mimeType: string
  }): Promise<{ transcript: string }> {
    return request<{ transcript: string }>('/api/groq/transcribe', {
      method: 'POST',
      body: input,
    })
  },
}
