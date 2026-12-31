import { useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import { errorFields, errorMessage } from '../../lib/errors'
import type { DiscoveredModelEntry, ModelCredentialInfo } from '../../types'
import type {
  LoadStatus,
  ModelFormState,
  SetForm,
  SetNotice,
} from './types'

export function useModelActions({
  modelForm,
  setModelForm,
  credentials,
  setNotice,
  loadStatus,
}: {
  modelForm: ModelFormState
  setModelForm: SetForm<ModelFormState>
  credentials: ModelCredentialInfo[]
  setNotice: SetNotice
  loadStatus: LoadStatus
}) {
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({})
  const [savingModel, setSavingModel] = useState(false)
  const [modelBusy, setModelBusy] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<Record<string, DiscoveredModelEntry[]>>({})
  const [discoveringModels, setDiscoveringModels] = useState(false)
  const [discoverMessage, setDiscoverMessage] = useState<string | null>(null)
  const [discoverKey, setDiscoverKey] = useState('')

  function updateModelForm(field: 'provider' | 'credentialId' | 'modelId' | 'displayName' | 'priority' | 'enabled', value: string | boolean) {
    setModelForm((current) => {
      if (field === 'provider' && typeof value === 'string') {
        const matchingCredentials = credentials.filter(
          (credential) => credential.provider === value,
        )
        return {
          ...current,
          provider: value,
          credentialId: matchingCredentials.some(
            (credential) => credential.id === current.credentialId,
          )
            ? current.credentialId
            : matchingCredentials[0]?.id ?? '',
          modelId: '',
        }
      }
      return { ...current, [field]: value }
    })
    setModelErrors((current) => ({ ...current, [field]: '' }))
  }

  async function handleDiscoverModels() {
    if (!modelForm.provider) return
    setDiscoveringModels(true)
    setDiscoverMessage(null)
    try {
      const response = await api.discoverProviderModels({
        provider: modelForm.provider,
        ...(discoverKey.trim() ? { apiKey: discoverKey.trim() } : {}),
      })
      if (response.ok) {
        const liveModels = response.models.filter((entry) => entry.isFree)
        setDiscoveredModels((current) => ({
          ...current,
          [modelForm.provider]: liveModels,
        }))
        setDiscoverMessage(
          liveModels.length > 0
            ? `Loaded ${liveModels.length} live model${liveModels.length === 1 ? '' : 's'} from ${response.provider}.`
            : `No free-tier models were reported by ${response.provider}'s live catalog. Enter a model id manually if the provider offers one.`,
        )
        if (liveModels.length > 0) {
          setModelForm((current) => ({
            ...current,
            modelId: current.modelId || liveModels[0].modelId,
          }))
          setDiscoverKey('')
        }
      } else {
        setDiscoverMessage(response.message)
      }
    } catch (error) {
      setDiscoverMessage(errorMessage(error, 'Could not fetch live models.'))
    } finally {
      setDiscoveringModels(false)
    }
  }

  function toggleModelTag(tag: string) {
    setModelForm((current) => ({
      ...current,
      tags: current.tags.includes(tag)
        ? current.tags.filter((entry) => entry !== tag)
        : [...current.tags, tag],
    }))
    setModelErrors((current) => ({ ...current, tags: '' }))
  }

  async function handleModelSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setModelErrors({})
    setNotice(null)
    const nextErrors: Record<string, string> = {}
    if (!modelForm.provider) nextErrors.provider = 'Choose a provider.'
    if (!modelForm.credentialId) {
      nextErrors.credentialId = 'Save a provider key first, then choose its credential.'
    }
    if (!modelForm.modelId.trim()) nextErrors.modelId = 'Enter a model id.'
    const parsedPriority = Number(modelForm.priority)
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0 || parsedPriority > 9999) {
      nextErrors.priority = 'Priority must be a whole number between 0 and 9999.'
    }
    if (Object.keys(nextErrors).length > 0) {
      setModelErrors(nextErrors)
      return
    }
    setSavingModel(true)
    try {
      await api.saveAgentModel({
        provider: modelForm.provider,
        credentialId: modelForm.credentialId,
        modelId: modelForm.modelId.trim(),
        ...(modelForm.displayName.trim()
          ? { displayName: modelForm.displayName.trim() }
          : {}),
        enabled: modelForm.enabled,
        priority: parsedPriority,
        tags: modelForm.tags,
      })
      setModelForm((current) => ({
        ...current,
        modelId: '',
        displayName: '',
      }))
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Model added',
        message: 'The model entry is saved and can be used for task routing.',
      })
    } catch (error) {
      setModelErrors(errorFields(error))
      setNotice({
        tone: 'danger',
        title: 'Model not added',
        message: errorMessage(error, 'The model entry could not be saved.'),
      })
    } finally {
      setSavingModel(false)
    }
  }

  async function handleUpdateModel(
    id: string,
    patch: {
      displayName?: string
      enabled?: boolean
      priority?: number
      tags?: string[]
    },
  ): Promise<boolean> {
    setModelBusy(true)
    setNotice(null)
    try {
      await api.updateAgentModel(id, patch)
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Model updated',
        message: 'The model entry changes are saved.',
      })
      return true
    } catch (error) {
      setNotice({
        tone: 'danger',
        title: 'Model not updated',
        message: errorMessage(error, 'The model entry could not be updated.'),
      })
      return false
    } finally {
      setModelBusy(false)
    }
  }

  async function handleDeleteModel(id: string) {
    setModelBusy(true)
    setNotice(null)
    try {
      await api.deleteAgentModel(id)
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Model removed',
        message: 'The model entry was deleted from the routing pool.',
      })
    } catch (error) {
      setNotice({
        tone: 'danger',
        title: 'Model not removed',
        message: errorMessage(error, 'The model entry could not be deleted.'),
      })
    } finally {
      setModelBusy(false)
    }
  }

  return {
    modelErrors,
    savingModel,
    modelBusy,
    discoveredModels,
    discoveringModels,
    discoverMessage,
    discoverKey,
    setDiscoverKey,
    updateModelForm,
    toggleModelTag,
    handleDiscoverModels,
    handleModelSubmit,
    handleUpdateModel,
    handleDeleteModel,
  }
}
