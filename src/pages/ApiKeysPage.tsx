import { ModelKeyPanel } from '../components/ModelKeyPanel'

export default function ApiKeysPage() {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>API keys</h1>
          <p className="page-lede">
            The default free model runs without a key. Paste a provider API key here to run tasks
            with a model that requires one.
          </p>
        </div>
      </header>

      <ModelKeyPanel />
    </div>
  )
}
