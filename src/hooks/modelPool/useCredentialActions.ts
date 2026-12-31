import { useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import { errorFields, errorMessage } from '../../lib/errors'
import type { ModelPoolCredentialSaveResponse } from '../../types'
import type {
  CredentialFormState,
  LoadStatus,
  SetForm,
  SetNotice,
} from './types'

export function useCredentialActions({
  credentialForm,
  setCredentialForm,
  setNotice,
  loadStatus,
}: {
  credentialForm: CredentialFormState
  setCredentialForm: SetForm<CredentialFormState>
  setNotice: SetNotice
  loadStatus: LoadStatus
}) {
  const [credentialErrors, setCredentialErrors] = useState<Record<string, string>>({})
  const [savingCredential, setSavingCredential] = useState(false)
  const [credentialResults, setCredentialResults] =
    useState<ModelPoolCredentialSaveResponse | null>(null)

  async function handleCredentialSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCredentialErrors({})
    setCredentialResults(null)
    setNotice(null)
    const trimmedKey = credentialForm.apiKey.trim()
    const nextErrors: Record<string, string> = {}
    if (!credentialForm.provider) nextErrors.provider = 'Choose a provider.'
    if (!trimmedKey) nextErrors.apiKey = 'Paste the provider API key.'
    if (Object.keys(nextErrors).length > 0) {
      setCredentialErrors(nextErrors)
      return
    }
    setSavingCredential(true)
    try {
      const response = await api.saveModelCredential({
        provider: credentialForm.provider,
        ...(credentialForm.slot ? { slot: Number(credentialForm.slot) } : {}),
        ...(credentialForm.label.trim() ? { label: credentialForm.label.trim() } : {}),
        apiKey: trimmedKey,
      })
      setCredentialResults(response)
      setCredentialForm((current) => ({ ...current, apiKey: '', label: '', slot: '' }))
      await loadStatus()
      if (response.stored) {
        const failed = response.results.filter((result) => !result.ok).length
        const catalogSummary = [
          `added ${response.discoveredCount ?? 0} live model${(response.discoveredCount ?? 0) === 1 ? '' : 's'}`,
        ]
        if ((response.staleCount ?? 0) > 0) {
          catalogSummary.push(
            `marked ${response.staleCount} no longer listed as unavailable`,
          )
        }
        if ((response.restoredCount ?? 0) > 0) {
          catalogSummary.push(`restored ${response.restoredCount} previously unavailable`)
        }
        setNotice({
          tone: failed === 0 ? 'success' : 'warning',
          title: failed === 0 ? 'Provider key saved' : 'Provider key partially saved',
          message:
            failed === 0
              ? `Saved ${response.credential?.label ?? 'the credential'} to GitHub Actions secrets; the live catalog ${catalogSummary.join(', ')}. The raw key is not stored in the hub.`
              : 'The hub secret was saved, but some project metadata could not be validated. Check the results below.',
        })
      } else {
        setNotice({
          tone: 'danger',
          title: 'Provider key not saved',
          message: 'GitHub could not store the hub repository Actions secret. Check the error below.',
        })
      }
    } catch (error) {
      setCredentialErrors(errorFields(error))
      setNotice({
        tone: 'danger',
        title: 'Provider key not saved',
        message: errorMessage(error, 'The provider key could not be saved.'),
      })
    } finally {
      setSavingCredential(false)
    }
  }

  return {
    credentialErrors,
    setCredentialErrors,
    savingCredential,
    credentialResults,
    handleCredentialSubmit,
  }
}
