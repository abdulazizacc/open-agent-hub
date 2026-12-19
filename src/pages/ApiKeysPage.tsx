import { ModelKeyPanel } from '../components/ModelKeyPanel'

export default function ApiKeysPage() {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>API keys</h1>
          <p className="page-lede">
            Every provider and model needs an API key. Save the key here; the hub writes it to
            the repository Actions secret without storing it.
          </p>
        </div>
      </header>

      <ModelKeyPanel />
    </div>
  )
}
