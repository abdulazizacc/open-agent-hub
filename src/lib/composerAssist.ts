export const MAX_COMPOSER_CHARS = 4000
export const MAX_RECORDING_SECONDS = 60
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024

export function appendTranscript(draft: string, transcript: string): string {
  const clean = transcript.trim()
  if (!clean) return draft
  if (!draft.trim()) return clean
  if (/\s$/.test(draft)) return `${draft}${clean}`
  return `${draft} ${clean}`
}

export function formatRecordingTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

export function microphoneErrorMessage(error: unknown): string {
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Microphone permission was denied. Allow microphone access in your browser and try again.'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was found. Connect a microphone and try again.'
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The microphone is not available right now. Close other apps using it and try again.'
    case 'OverconstrainedError':
      return 'The microphone does not support the required recording settings.'
    default:
      return 'Could not start the microphone. Check browser permissions and try again.'
  }
}

export function pickRecorderMimeType(
  isTypeSupported?: (type: string) => boolean,
): string | undefined {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ]
  if (typeof isTypeSupported !== 'function') return undefined
  return candidates.find((type) => isTypeSupported(type))
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}
