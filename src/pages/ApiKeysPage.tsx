import { ModelKeyPanel } from '../components/ModelKeyPanel'

export default function ApiKeysPage() {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>API keys</h1>
          <p className="page-lede">
            Every provider and model needs an API key. Save OpenRouter or Google Gemini keys here;
            the hub writes each provider key to its repository Actions secret and sets the active
            model for every project without storing or returning the key.
          </p>
        </div>
      </header>

      <ModelKeyPanel />
    </div>
  )
}
