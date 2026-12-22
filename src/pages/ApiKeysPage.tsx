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
            limits the hub uses for tasks. Free models, including OpenCode&apos;s free models such
            as opencode/deepseek-v4.1-flash-free, are listed by default, and you can enter a custom
            model id by hand whenever you need one. The hub only stores metadata and a masked key
            hint; raw provider keys are written to repository Actions secrets and never returned
            here.
          </p>
        </div>
      </header>

      <ModelKeyPanel />
    </div>
  )
}
