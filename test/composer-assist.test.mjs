import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_AUDIO_BYTES,
  MAX_COMPOSER_CHARS,
  MAX_RECORDING_SECONDS,
  appendTranscript,
  blobToBase64,
  formatRecordingTime,
  microphoneErrorMessage,
  pickRecorderMimeType,
} from '../src/lib/composerAssist.ts'

test('composer transcript appends preserve spacing and draft content', () => {
  assert.equal(MAX_COMPOSER_CHARS, 4000)
  assert.equal(MAX_RECORDING_SECONDS, 60)
  assert.equal(MAX_AUDIO_BYTES, 2 * 1024 * 1024)

  assert.equal(appendTranscript('', '  Add tests.  '), 'Add tests.')
  assert.equal(appendTranscript('   ', 'Add tests.'), 'Add tests.')
  assert.equal(appendTranscript('Existing draft', 'add tests'), 'Existing draft add tests')
  assert.equal(appendTranscript('Existing draft ', 'add tests'), 'Existing draft add tests')
  assert.equal(appendTranscript('Existing draft\n', 'add tests'), 'Existing draft\nadd tests')
  assert.equal(appendTranscript('Existing draft', '   '), 'Existing draft')
  assert.equal(appendTranscript('', '   '), '')
})

test('recording timer formatting and microphone error messages are stable', () => {
  assert.equal(formatRecordingTime(0), '0:00')
  assert.equal(formatRecordingTime(9.9), '0:09')
  assert.equal(formatRecordingTime(59), '0:59')
  assert.equal(formatRecordingTime(60), '1:00')
  assert.equal(formatRecordingTime(-5), '0:00')

  assert.match(microphoneErrorMessage({ name: 'NotAllowedError' }), /permission was denied/)
  assert.match(microphoneErrorMessage({ name: 'SecurityError' }), /permission was denied/)
  assert.match(microphoneErrorMessage({ name: 'NotFoundError' }), /No microphone was found/)
  assert.match(microphoneErrorMessage({ name: 'NotReadableError' }), /not available right now/)
  assert.match(microphoneErrorMessage({ name: 'OverconstrainedError' }), /does not support/)
  assert.match(microphoneErrorMessage(new Error('unknown')), /Could not start the microphone/)
  assert.match(microphoneErrorMessage(null), /Could not start the microphone/)
})

test('recorder mime type selection prefers formats Groq accepts', () => {
  assert.equal(pickRecorderMimeType(), undefined)
  assert.equal(
    pickRecorderMimeType((type) => type === 'audio/webm;codecs=opus' || type === 'audio/webm'),
    'audio/webm;codecs=opus',
  )
  assert.equal(
    pickRecorderMimeType((type) => type === 'audio/mp4'),
    'audio/mp4',
  )
  assert.equal(
    pickRecorderMimeType(() => false),
    undefined,
  )
})

test('audio blobs convert to base64 for the dictation request', async () => {
  const bytes = new Uint8Array(70_000)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = index % 256
  }
  const encoded = await blobToBase64(new Blob([bytes]))
  assert.equal(encoded, Buffer.from(bytes).toString('base64'))
  assert.equal(await blobToBase64(new Blob([new Uint8Array([0, 1, 2, 255])])), 'AAEC/w==')
  assert.notEqual(encoded, bytes.toString())
})
