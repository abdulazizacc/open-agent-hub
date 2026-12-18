import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createExecutionCallbackToken,
  verifyExecutionCallback,
} from '../server/execution-callback.mjs'

const SECRET = 'test-secret'

test('execution callback token verifies for the expected payload', () => {
  const payload = { taskId: 'tsk_1', expiresAt: Date.now() + 60_000 }
  const token = createExecutionCallbackToken(payload, SECRET)
  assert.equal(verifyExecutionCallback(token, payload, SECRET, Date.now()), true)
})

test('execution callback token rejects a different payload', () => {
  const payload = { taskId: 'tsk_1', expiresAt: Date.now() + 60_000 }
  const token = createExecutionCallbackToken(payload, SECRET)
  const wrong = { taskId: 'tsk_2', expiresAt: Date.now() + 60_000 }
  assert.equal(verifyExecutionCallback(token, wrong, SECRET, Date.now()), false)
})

test('execution callback token rejects an expired payload', () => {
  const payload = { taskId: 'tsk_1', expiresAt: Date.now() - 1000 }
  const token = createExecutionCallbackToken(payload, SECRET)
  assert.equal(verifyExecutionCallback(token, payload, SECRET, Date.now()), false)
})

test('execution callback token rejects a tampered signature', () => {
  const payload = { taskId: 'tsk_1', expiresAt: Date.now() + 60_000 }
  const token = createExecutionCallbackToken(payload, SECRET)
  const [message, signature] = token.split('.')
  const tampered = `${message}.${Buffer.from(signature).toString('base64url').slice(0, -2)}xx`
  assert.equal(verifyExecutionCallback(tampered, payload, SECRET, Date.now()), false)
})
