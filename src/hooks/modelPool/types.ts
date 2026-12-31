import type { Dispatch, SetStateAction } from 'react'

export interface CredentialFormState {
  provider: string
  slot: string
  label: string
  apiKey: string
}

export interface ModelFormState {
  provider: string
  credentialId: string
  modelId: string
  displayName: string
  enabled: boolean
  priority: string
  tags: string[]
}

export interface RoutingFormState {
  fallbackAcrossTags: boolean
  attemptTimeoutSeconds: string
}

export interface TestFormState {
  provider: string
  model: string
  apiKey: string
  credentialId: string
  modelEntryId: string
}

export interface ModelPoolNotice {
  tone: 'success' | 'warning' | 'danger' | 'info'
  title: string
  message: string
}

export type SetForm<T> = Dispatch<SetStateAction<T>>
export type SetNotice = Dispatch<SetStateAction<ModelPoolNotice | null>>
export type LoadStatus = (syncRouting?: boolean) => Promise<void>
