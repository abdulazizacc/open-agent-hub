import { useCallback, useEffect, useState } from 'react'
import { api } from '../api/client'
import { errorMessage } from '../lib/errors'
import type { ModelPoolStatusResponse } from '../types'
import { useCredentialActions } from './modelPool/useCredentialActions'
import { useModelActions } from './modelPool/useModelActions'
import { useRoutingActions } from './modelPool/useRoutingActions'
import { useTestActions } from './modelPool/useTestActions'
import type {
  CredentialFormState,
  ModelFormState,
  ModelPoolNotice,
  RoutingFormState,
  TestFormState,
} from './modelPool/types'

export type {
  CredentialFormState,
  ModelFormState,
  ModelPoolNotice,
  RoutingFormState,
  TestFormState,
} from './modelPool/types'

export function useModelPool() {
  const [status, setStatus] = useState<ModelPoolStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<ModelPoolNotice | null>(null)

  const [credentialForm, setCredentialForm] = useState<CredentialFormState>({
    provider: '',
    slot: '',
    label: '',
    apiKey: '',
  })

  const [modelForm, setModelForm] = useState<ModelFormState>({
    provider: '',
    credentialId: '',
    modelId: '',
    displayName: '',
    enabled: true,
    priority: '100',
    tags: [],
  })

  const [routingForm, setRoutingForm] = useState<RoutingFormState>({
    fallbackAcrossTags: true,
    attemptTimeoutSeconds: '1800',
  })

  const [testForm, setTestForm] = useState<TestFormState>({
    provider: '',
    model: '',
    apiKey: '',
    credentialId: '',
    modelEntryId: '',
  })

  const applyStatus = useCallback(
    (next: ModelPoolStatusResponse, syncRouting = false) => {
      setStatus(next)
      const firstProvider = next.providers[0]
      setCredentialForm((current) => ({
        ...current,
        provider: next.providers.some((provider) => provider.id === current.provider)
          ? current.provider
          : firstProvider?.id ?? '',
      }))
      setModelForm((current) => {
        const provider =
          next.providers.find((entry) => entry.id === current.provider) ?? firstProvider
        const providerId = provider?.id ?? ''
        const providerCredentials = next.credentials.filter(
          (credential) => credential.provider === providerId,
        )
        const credentialId = providerCredentials.some(
          (credential) => credential.id === current.credentialId,
        )
          ? current.credentialId
          : providerCredentials[0]?.id ?? ''
        return {
          ...current,
          provider: providerId,
          credentialId,
        }
      })
      setTestForm((current) => ({
        ...current,
        provider:
          next.providers.some((entry) => entry.id === current.provider)
            ? current.provider
            : firstProvider?.id ?? '',
      }))
      if (syncRouting) {
        setRoutingForm({
          fallbackAcrossTags: next.routing.fallbackAcrossTags,
          attemptTimeoutSeconds: String(next.routing.attemptTimeoutSeconds),
        })
      }
    },
    [],
  )

  const loadStatus = useCallback(
    async (syncRouting = false) => {
      setLoading(true)
      setLoadError(null)
      try {
        const next = await api.getModelPoolStatus()
        applyStatus(next, syncRouting)
      } catch (error) {
        setLoadError(errorMessage(error, 'Could not load the model pool.'))
      } finally {
        setLoading(false)
      }
    },
    [applyStatus],
  )

  useEffect(() => {
    void loadStatus(true)
  }, [loadStatus])

  const providers = status?.providers ?? []
  const credentials = status?.credentials ?? []
  const models = status?.models ?? []

  const credentialActions = useCredentialActions({
    credentialForm,
    setCredentialForm,
    setNotice,
    loadStatus,
  })
  const modelActions = useModelActions({
    modelForm,
    setModelForm,
    credentials,
    setNotice,
    loadStatus,
  })
  const routingActions = useRoutingActions({
    routingForm,
    setRoutingForm,
    setNotice,
    loadStatus,
  })
  const testActions = useTestActions({
    testForm,
    setTestForm,
    setNotice,
    loadStatus,
  })

  const { discoveredModels } = modelActions
  const selectedCredentialProvider = providers.find(
    (provider) => provider.id === credentialForm.provider,
  )
  const modelFormProvider = providers.find((provider) => provider.id === modelForm.provider)
  const liveModelsForForm = discoveredModels[modelForm.provider] ?? []
  const modelFormCredentials = credentials.filter(
    (credential) => credential.provider === modelForm.provider,
  )
  const testProvider = providers.find((provider) => provider.id === testForm.provider)
  const testCredentials = credentials.filter(
    (credential) => credential.provider === testForm.provider,
  )
  const testModels = models.filter((model) => model.provider === testForm.provider)
  const testModelOptions = Array.from(
    new Set([
      ...testModels.map((model) => model.modelId),
      ...(discoveredModels[testForm.provider] ?? []).map((entry) => entry.modelId),
    ]),
  )
  const enabledModels = models.filter((model) => model.enabled)
  const enabledWithCredential = enabledModels.filter(
    (model) =>
      model.validationStatus !== 'invalid' &&
      credentials.some((credential) => credential.id === model.credentialId),
  )
  const poolReady = enabledWithCredential.length > 0

  return {
    status,
    loading,
    loadError,
    notice,
    loadStatus,
    credentialForm,
    setCredentialForm,
    ...credentialActions,
    modelForm,
    ...modelActions,
    routingForm,
    setRoutingForm,
    ...routingActions,
    testForm,
    setTestForm,
    ...testActions,
    providers,
    credentials,
    models,
    selectedCredentialProvider,
    modelFormProvider,
    liveModelsForForm,
    modelFormCredentials,
    testProvider,
    testCredentials,
    testModels,
    testModelOptions,
    enabledModels,
    enabledWithCredential,
    poolReady,
  }
}

export type ModelPoolState = ReturnType<typeof useModelPool>
