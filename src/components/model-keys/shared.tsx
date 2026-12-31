import type { ModelProviderInfo, ModelValidationStatus } from '../../types'

export const CAPABILITY_TAGS = ['general', 'coding', 'planning', 'fast', 'simple', 'review', 'docs'] as const

export function providerLabel(providers: ModelProviderInfo[], providerId: string): string {
  return providers.find((provider) => provider.id === providerId)?.label ?? providerId
}

export function modelIdHint(provider: ModelProviderInfo | undefined): string {
  if (!provider) return 'provider/model-id'
  const prefixes = (provider.modelPrefixes?.length ? provider.modelPrefixes : [provider.id])
    .map((prefix) => `${prefix}/`)
    .join(' or ')
  return `${prefixes}<model-id>`
}

function validationLabel(status: ModelValidationStatus): string {
  if (status === 'valid') return 'Verified'
  if (status === 'invalid') return 'Needs attention'
  return 'Not tested'
}

export function ValidationBadge({ status }: { status: ModelValidationStatus }) {
  return (
    <span
      className={`badge ${status === 'invalid' ? 'badge-danger' : status === 'valid' ? 'badge-success' : ''}`}
    >
      {validationLabel(status)}
    </span>
  )
}
