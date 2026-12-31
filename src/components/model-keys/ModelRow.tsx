import { useState } from 'react'
import type {
  AgentModelEntry,
  ModelCredentialInfo,
  ModelProviderInfo,
} from '../../types'
import { CAPABILITY_TAGS, providerLabel, ValidationBadge } from './shared'

export function ModelRow({
  model,
  providers,
  credentials,
  busy,
  onUpdate,
  onDelete,
}: {
  model: AgentModelEntry
  providers: ModelProviderInfo[]
  credentials: ModelCredentialInfo[]
  busy: boolean
  onUpdate: (
    id: string,
    patch: {
      displayName?: string
      enabled?: boolean
      priority?: number
      tags?: string[]
    },
  ) => Promise<boolean>
  onDelete: (id: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [displayName, setDisplayName] = useState(model.displayName)
  const [enabled, setEnabled] = useState(model.enabled)
  const [priority, setPriority] = useState(String(model.priority))
  const [tags, setTags] = useState<string[]>(model.tags)
  const credential = credentials.find((entry) => entry.id === model.credentialId)

  function startEditing() {
    setDisplayName(model.displayName)
    setEnabled(model.enabled)
    setPriority(String(model.priority))
    setTags(model.tags)
    setEditing(true)
  }

  function toggleTag(tag: string) {
    setTags((current) =>
      current.includes(tag) ? current.filter((entry) => entry !== tag) : [...current, tag],
    )
  }

  async function handleSave() {
    const parsedPriority = Number(priority)
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0 || parsedPriority > 9999) {
      return
    }
    const saved = await onUpdate(model.id, {
      displayName: displayName.trim(),
      enabled,
      priority: parsedPriority,
      tags,
    })
    if (saved) setEditing(false)
  }

  return (
    <article className="card">
      <div className="project-card-header">
        <div>
          <strong>{model.displayName}</strong>{' '}
          <code className="small">{model.modelId}</code>
          <div className="muted small">
            {providerLabel(providers, model.provider)} · priority {model.priority} ·{' '}
            {credential
              ? `${credential.label} (slot ${credential.slot})`
              : 'credential missing'}
          </div>
        </div>
        <div className="badge-row">
          <span className={`badge ${model.enabled ? 'badge-success' : ''}`}>
            {model.enabled ? 'Enabled' : 'Disabled'}
          </span>
          <ValidationBadge status={model.validationStatus} />
        </div>
      </div>
      {model.validationMessage ? (
        <p className="hint">{model.validationMessage}</p>
      ) : null}
      {model.tags.length > 0 ? (
        <p className="hint">Capability tags: {model.tags.join(', ')}</p>
      ) : (
        <p className="hint">No capability tags: used as a general fallback by priority.</p>
      )}

      {editing ? (
        <div className="form">
          <div className="field-row">
            <div className="field">
              <label htmlFor={`model-name-${model.id}`}>Display name</label>
              <input
                id={`model-name-${model.id}`}
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                disabled={busy}
              />
            </div>
            <div className="field">
              <label htmlFor={`model-priority-${model.id}`}>Priority</label>
              <input
                id={`model-priority-${model.id}`}
                type="number"
                min={0}
                max={9999}
                step={1}
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
                disabled={busy}
              />
            </div>
          </div>
          <div className="field">
            <span>Capability tags</span>
            <div className="button-row">
              {CAPABILITY_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`button small ${tags.includes(tag) ? 'primary' : 'secondary'}`}
                  aria-pressed={tags.includes(tag)}
                  onClick={() => toggleTag(tag)}
                  disabled={busy}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              disabled={busy}
            />
            Enabled for routing
          </label>
          <div className="button-row">
            <button
              type="button"
              className="button primary small"
              onClick={() => void handleSave()}
              disabled={busy}
            >
              Save changes
            </button>
            <button
              type="button"
              className="button secondary small"
              onClick={() => setEditing(false)}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="button-row">
          <button
            type="button"
            className="button secondary small"
            onClick={startEditing}
            disabled={busy}
          >
            Edit model
          </button>
          <button
            type="button"
            className="button ghost danger-text small"
            onClick={() => void onDelete(model.id)}
            disabled={busy}
          >
            Delete model
          </button>
        </div>
      )}
    </article>
  )
}
