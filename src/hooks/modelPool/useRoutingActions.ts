import { useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import { errorFields, errorMessage } from '../../lib/errors'
import type { AgentRoutingSettings } from '../../types'
import type { LoadStatus, RoutingFormState, SetForm, SetNotice } from './types'

export function useRoutingActions({
  routingForm,
  setRoutingForm,
  setNotice,
  loadStatus,
}: {
  routingForm: RoutingFormState
  setRoutingForm: SetForm<RoutingFormState>
  setNotice: SetNotice
  loadStatus: LoadStatus
}) {
  const [routingErrors, setRoutingErrors] = useState<Record<string, string>>({})
  const [savingRouting, setSavingRouting] = useState(false)

  function applyRouting(routing: AgentRoutingSettings) {
    setRoutingForm({
      fallbackAcrossTags: routing.fallbackAcrossTags,
      attemptTimeoutSeconds: String(routing.attemptTimeoutSeconds),
    })
  }

  async function handleRoutingSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setRoutingErrors({})
    setNotice(null)
    const timeout = Number(routingForm.attemptTimeoutSeconds)
    const nextErrors: Record<string, string> = {}
    if (!Number.isInteger(timeout) || timeout < 30 || timeout > 3600) {
      nextErrors.attemptTimeoutSeconds = 'Choose a timeout between 30 and 3600 seconds.'
    }
    if (Object.keys(nextErrors).length > 0) {
      setRoutingErrors(nextErrors)
      return
    }
    setSavingRouting(true)
    try {
      const response = await api.saveAgentRouting({
        fallbackAcrossTags: routingForm.fallbackAcrossTags,
        attemptTimeoutSeconds: timeout,
      })
      applyRouting(response.routing)
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Routing saved',
        message: 'New task runs will use these retry and timeout settings.',
      })
    } catch (error) {
      setRoutingErrors(errorFields(error))
      setNotice({
        tone: 'danger',
        title: 'Routing not saved',
        message: errorMessage(error, 'The routing settings could not be saved.'),
      })
    } finally {
      setSavingRouting(false)
    }
  }

  return {
    routingErrors,
    setRoutingErrors,
    savingRouting,
    handleRoutingSubmit,
  }
}
