import { ModelKeyPanel } from '../components/ModelKeyPanel'

export default function ApiKeysPage() {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>API keys</h1>
          <p className="page-lede">
            Save up to three write-only API keys per provider, then add the free models and
            routing limits the hub uses for tasks. No model IDs are hardcoded: saving a key
            fetches the provider&apos;s live catalog, imports free or zero-price models, and retires
            models the provider no longer lists. You can also fetch free catalog models or enter
            a free-tier model id by hand when the catalog does not publish pricing or free
            markers. The hub only stores metadata and a masked key hint; raw provider keys are
            written to repository Actions secrets and never returned here.
          </p>
        </div>
      </header>

      <ModelKeyPanel />
    </div>
  )
}
