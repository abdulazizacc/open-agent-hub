import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { api } from '../api/client'
import {
  MAX_AUDIO_BYTES,
  MAX_COMPOSER_CHARS,
  MAX_RECORDING_SECONDS,
  appendTranscript,
  blobToBase64,
  microphoneErrorMessage,
  pickRecorderMimeType,
} from '../lib/composerAssist'

export type RecordingPhase = 'idle' | 'requesting' | 'recording' | 'transcribing'

export interface ComposerAssistState {
  improving: boolean
  recordingPhase: RecordingPhase
  recordingSeconds: number
  error: string | null
  suggestion: string | null
  busy: boolean
  canImprove: boolean
  improve: () => Promise<void>
  toggleRecording: () => Promise<void>
  updateSuggestion: (value: string) => void
  applySuggestion: () => void
  discardSuggestion: () => void
  clearError: () => void
  reset: () => void
}

interface UseComposerAssistOptions {
  value: string
  setValue: Dispatch<SetStateAction<string>>
  maxLength?: number
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export function useComposerAssist({
  value,
  setValue,
  maxLength = MAX_COMPOSER_CHARS,
}: UseComposerAssistOptions): ComposerAssistState {
  const [improving, setImproving] = useState(false)
  const [recordingPhase, setRecordingPhase] = useState<RecordingPhase>('idle')
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [suggestion, setSuggestion] = useState<string | null>(null)

  const valueRef = useRef(value)
  valueRef.current = value
  const mountedRef = useRef(true)
  const generationRef = useRef(0)
  const improvingRef = useRef(false)
  const phaseRef = useRef<RecordingPhase>('idle')
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const discardRef = useRef(false)
  const stoppingRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const startedAtRef = useRef(0)

  function clearTimer() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }

  function releaseStream() {
    const stream = streamRef.current
    streamRef.current = null
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
    }
  }

  function setPhase(next: RecordingPhase) {
    phaseRef.current = next
    if (mountedRef.current) setRecordingPhase(next)
  }

  function requestStop(discard: boolean) {
    if (stoppingRef.current) return
    const recorder = recorderRef.current
    clearTimer()
    if (discard) {
      discardRef.current = true
      setPhase('idle')
      if (mountedRef.current) setRecordingSeconds(0)
    } else {
      discardRef.current = false
      setPhase('transcribing')
    }
    if (!recorder || recorder.state === 'inactive') {
      recorderRef.current = null
      releaseStream()
      stoppingRef.current = false
      discardRef.current = false
      if (!discard) {
        setPhase('idle')
        if (mountedRef.current) {
          setRecordingSeconds(0)
          setError('The microphone recording failed. Your draft was not changed.')
        }
      }
      return
    }
    stoppingRef.current = true
    try {
      recorder.stop()
    } catch {
      stoppingRef.current = false
      recorderRef.current = null
      releaseStream()
      if (discard) {
        discardRef.current = false
        setPhase('idle')
      } else {
        setPhase('idle')
        if (mountedRef.current) {
          setRecordingSeconds(0)
          setError('The microphone recording failed. Your draft was not changed.')
        }
      }
    }
  }

  async function transcribe(blob: Blob, generation: number) {
    try {
      const audio = await blobToBase64(blob)
      const result = await api.transcribeAudio({
        audio,
        mimeType: blob.type || 'audio/webm',
      })
      if (!mountedRef.current || generation !== generationRef.current) return
      const transcript =
        typeof result.transcript === 'string' ? result.transcript.trim() : ''
      if (!transcript) {
        setError('No speech was detected in the recording. Try again.')
        return
      }
      const next = appendTranscript(valueRef.current, transcript)
      if (next.length > maxLength) {
        setError(
          `The transcript would make this longer than ${maxLength.toLocaleString()} characters. Shorten the draft and try again.`,
        )
        return
      }
      setValue(next)
    } catch (caught) {
      if (!mountedRef.current || generation !== generationRef.current) return
      setError(
        errorText(
          caught,
          'Could not transcribe the recording. Your draft was not changed.',
        ),
      )
    } finally {
      if (generation === generationRef.current) {
        stoppingRef.current = false
        if (mountedRef.current) {
          setPhase('idle')
          setRecordingSeconds(0)
        }
      }
    }
  }

  function createRecorder(stream: MediaStream): MediaRecorder {
    const mimeType = pickRecorderMimeType(
      typeof MediaRecorder.isTypeSupported === 'function'
        ? (type) => MediaRecorder.isTypeSupported(type)
        : undefined,
    )
    const options: MediaRecorderOptions = { audioBitsPerSecond: 48000 }
    if (mimeType) options.mimeType = mimeType
    try {
      return new MediaRecorder(stream, options)
    } catch {
      return new MediaRecorder(stream)
    }
  }

  async function startRecording() {
    const generation = generationRef.current
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Voice recording is not supported in this browser.')
      return
    }
    setError(null)
    setSuggestion(null)
    stoppingRef.current = false
    discardRef.current = false
    setPhase('requesting')

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (caught) {
      if (!mountedRef.current || generation !== generationRef.current) return
      setPhase('idle')
      setError(microphoneErrorMessage(caught))
      return
    }

    if (!mountedRef.current || generation !== generationRef.current) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    streamRef.current = stream
    let recorder: MediaRecorder
    try {
      recorder = createRecorder(stream)
    } catch {
      releaseStream()
      setPhase('idle')
      setError('Could not start the microphone. Check browser permissions and try again.')
      return
    }

    recorderRef.current = recorder
    chunksRef.current = []
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data)
    }
    recorder.onerror = () => {
      discardRef.current = true
      chunksRef.current = []
      clearTimer()
      recorderRef.current = null
      releaseStream()
      stoppingRef.current = false
      if (!mountedRef.current) return
      setPhase('idle')
      setRecordingSeconds(0)
      setError('The microphone recording failed. Your draft was not changed.')
    }
    recorder.onstop = () => {
      clearTimer()
      stoppingRef.current = false
      const stoppedRecorder = recorderRef.current
      recorderRef.current = null
      releaseStream()
      const chunks = chunksRef.current
      chunksRef.current = []
      const shouldDiscard = discardRef.current
      discardRef.current = false
      if (!mountedRef.current) return
      if (shouldDiscard) {
        setPhase('idle')
        setRecordingSeconds(0)
        return
      }
      const blob = new Blob(chunks, {
        type: stoppedRecorder?.mimeType || chunks[0]?.type || 'audio/webm',
      })
      const durationMs = Date.now() - startedAtRef.current
      if (durationMs < 250 || blob.size === 0) {
        setPhase('idle')
        setRecordingSeconds(0)
        setError('The recording was too short. Try again and speak clearly.')
        return
      }
      if (blob.size > MAX_AUDIO_BYTES) {
        setPhase('idle')
        setRecordingSeconds(0)
        setError('The recording is too large. Keep it under 60 seconds and try again.')
        return
      }
      const stopGeneration = generationRef.current
      setPhase('transcribing')
      void transcribe(blob, stopGeneration)
    }

    try {
      recorder.start()
    } catch {
      recorderRef.current = null
      releaseStream()
      setPhase('idle')
      setError('Could not start the microphone. Check browser permissions and try again.')
      return
    }

    startedAtRef.current = Date.now()
    setRecordingSeconds(0)
    setPhase('recording')
    timerRef.current = window.setInterval(() => {
      if (!mountedRef.current) return
      const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000)
      setRecordingSeconds(Math.min(elapsed, MAX_RECORDING_SECONDS))
      if (elapsed >= MAX_RECORDING_SECONDS) {
        requestStop(false)
      }
    }, 250)
  }

  async function improve() {
    const text = valueRef.current.trim()
    if (!text || improvingRef.current || phaseRef.current !== 'idle') return
    const generation = generationRef.current
    setError(null)
    setSuggestion(null)
    improvingRef.current = true
    setImproving(true)
    try {
      const result = await api.improveRequest(text)
      if (!mountedRef.current || generation !== generationRef.current) return
      if (valueRef.current.trim() !== text) return
      const next = typeof result.suggestion === 'string' ? result.suggestion.trim() : ''
      if (!next) {
        setError('Groq returned an empty suggestion. Try again.')
        return
      }
      if (next.length > maxLength) {
        setError('The suggestion was too long to use. Try again or shorten the draft.')
        return
      }
      setSuggestion(next)
    } catch (caught) {
      if (!mountedRef.current || generation !== generationRef.current) return
      setError(
        errorText(caught, 'Could not improve the request. Your draft was not changed.'),
      )
    } finally {
      if (generation === generationRef.current) {
        improvingRef.current = false
        if (mountedRef.current) setImproving(false)
      }
    }
  }

  async function toggleRecording() {
    if (phaseRef.current === 'recording') {
      requestStop(false)
      return
    }
    if (phaseRef.current !== 'idle' || improvingRef.current) return
    await startRecording()
  }

  function updateSuggestion(next: string) {
    setSuggestion(next)
    setError(null)
  }

  function applySuggestion() {
    if (suggestion === null) return
    const next = suggestion.trim()
    if (!next) {
      setError('The suggestion is empty. Edit it or discard it.')
      return
    }
    if (next.length > maxLength) {
      setError(`Keep the request under ${maxLength.toLocaleString()} characters.`)
      return
    }
    setValue(next)
    setSuggestion(null)
    setError(null)
  }

  function discardSuggestion() {
    setSuggestion(null)
    setError(null)
  }

  function clearError() {
    setError(null)
  }

  function reset() {
    generationRef.current += 1
    setSuggestion(null)
    setError(null)
    setRecordingSeconds(0)
    if (phaseRef.current === 'recording') {
      requestStop(true)
    } else {
      setPhase('idle')
    }
    if (improvingRef.current) {
      improvingRef.current = false
      setImproving(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      generationRef.current += 1
      clearTimer()
      discardRef.current = true
      const recorder = recorderRef.current
      recorderRef.current = null
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop()
        } catch {
          // Ignore stop failures during teardown.
        }
      }
      releaseStream()
    }
  }, [])

  const busy = improving || recordingPhase !== 'idle'
  const canImprove = value.trim().length > 0 && !busy

  return {
    improving,
    recordingPhase,
    recordingSeconds,
    error,
    suggestion,
    busy,
    canImprove,
    improve,
    toggleRecording,
    updateSuggestion,
    applySuggestion,
    discardSuggestion,
    clearError,
    reset,
  }
}
