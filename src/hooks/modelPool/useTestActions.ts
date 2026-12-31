import { useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import { errorFields } from '../../lib/errors'
import type { ModelPoolTestResponse } from '../../types'
import type { LoadStatus, SetForm, SetNotice, TestFormState } from './types'

export function useTestActions({
  testForm,
  setTestForm,
  setNotice,
  loadStatus,
}: {
  testForm: TestFormState
  setTestForm: SetForm<TestFormState>
  setNotice: SetNotice
  loadStatus: LoadStatus
}) {
  const [testErrors, setTestErrors] = useState<Record<string, string>>({})
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ModelPoolTestResponse | null>(null)

  async function handleTestSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setTestErrors({})
    setTestResult(null)
    setNotice(null)
    const trimmedKey = testForm.apiKey.trim()
    const nextErrors: Record<string, string> = {}
    if (!testForm.provider) nextErrors.provider = 'Choose a provider.'
    if (!testForm.model.trim()) nextErrors.model = 'Enter a model id.'
    if (!trimmedKey) nextErrors.apiKey = 'Paste the provider API key to test.'
    if (Object.keys(nextErrors).length > 0) {
      setTestErrors(nextErrors)
      return
    }
    setTesting(true)
    try {
      const result = await api.testModelConnection({
        provider: testForm.provider,
        model: testForm.model.trim(),
        apiKey: trimmedKey,
        ...(testForm.credentialId ? { credentialId: testForm.credentialId } : {}),
        ...(testForm.modelEntryId ? { modelEntryId: testForm.modelEntryId } : {}),
      })
      setTestResult(result)
      setTestForm((current) => ({ ...current, apiKey: '' }))
      if (testForm.credentialId || testForm.modelEntryId) {
        await loadStatus()
      }
    } catch (error) {
      setTestErrors(errorFields(error))
    } finally {
      setTesting(false)
    }
  }

  return {
    testErrors,
    setTestErrors,
    testing,
    testResult,
    setTestResult,
    handleTestSubmit,
  }
}
