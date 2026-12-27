import { ModelKeyPanel } from '../components/ModelKeyPanel'

export default function ApiKeysPage() {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>API keys</h1>
          <p className="page-lede">
            Save up to three write-only API keys per provider, then add the models and routing
            limits the hub uses for tasks. No model IDs are hardcoded: saving a key fetches the
            provider&apos;s live catalog, imports live models automatically (free or zero-price
            models where pricing is published, and all live models for free-tier providers such as
            Google Gemini and NVIDIA NIM), and retires models the provider no longer lists. You
            can also fetch live catalog models or enter a provider model id by hand. The hub only
            stores metadata and a masked key hint; raw provider keys are written to repository
            Actions secrets and never returned here.
          </p>
        </div>
      </header>

      <ModelKeyPanel />
    </div>
  )
}
