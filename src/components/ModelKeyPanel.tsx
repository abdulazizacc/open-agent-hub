import { useModelPool } from '../hooks/useModelPool'
import { CredentialsSection } from './model-keys/CredentialsSection'
import { ModelsSection } from './model-keys/ModelsSection'
import { ProjectKeyStatusSection } from './model-keys/ProjectKeyStatusSection'
import { RoutingSection } from './model-keys/RoutingSection'
import { TestConnectionSection } from './model-keys/TestConnectionSection'
import { Notice } from './StateViews'

export function ModelKeyPanel() {
  const pool = useModelPool()
  const {
    status,
    loading,
    loadError,
    notice,
    credentials,
    enabledWithCredential,
    poolReady,
  } = pool

  return (
    <section className="section" aria-labelledby="model-pool-heading">
      <div className="section-header">
        <div>
          <h2 id="model-pool-heading">Model pool and routing</h2>
          <p className="hint">
            Save up to three write-only API keys per provider, then add the provider models the
            hub may route tasks to. Saving or rotating a key fetches that provider&apos;s live
            model catalog and imports live models automatically: free or zero-price models are
            imported where catalogs publish pricing, and free-tier providers whose catalogs do
            not publish pricing (Google Gemini, NVIDIA NIM) have all live models imported without
            a pricing check. Retired models disappear from routing, and you can also fetch the
            live catalog or enter a provider model id by hand. The hub only stores metadata and a
            masked key hint in its database; raw keys are written to GitHub Actions secrets and
            never returned here. Each task routes by capability tags, enabled state, and
            priority, then falls back on rate limits, transient provider errors, timeouts, and
            unavailable models.
          </p>
        </div>
      </div>

      {notice ? (
        <Notice tone={notice.tone} title={notice.title}>
          <p>{notice.message}</p>
        </Notice>
      ) : null}

      {loading && !status ? (
        <Notice tone="info" title="Loading model pool">
          <p>Reading saved provider metadata and repository key status...</p>
        </Notice>
      ) : null}

      {loadError ? (
        <Notice tone="warning" title="Model pool unavailable">
          <p>{loadError}</p>
        </Notice>
      ) : null}

      {status ? (
        <>
          {poolReady ? (
            <Notice tone="success" title="Model pool ready">
              <p>
                {enabledWithCredential.length} enabled model
                {enabledWithCredential.length === 1 ? '' : 's'} can be routed for tasks. Raw
                provider keys stay in GitHub Actions secrets.
              </p>
            </Notice>
          ) : credentials.length === 0 ? (
            <Notice tone="warning" title="No provider keys saved">
              <p>
                Save an OpenCode, OpenRouter, Google Gemini, or NVIDIA NIM API key below.
                Keys are write-only and are never stored in the hub database.
              </p>
            </Notice>
          ) : (
            <Notice tone="warning" title="No enabled models">
              <p>
                Add at least one enabled model entry that uses a saved provider credential.
                Disabled models are skipped during routing.
              </p>
            </Notice>
          )}

          <CredentialsSection pool={pool} />
          <ModelsSection pool={pool} />
          <RoutingSection pool={pool} />
          <TestConnectionSection pool={pool} />
          <ProjectKeyStatusSection pool={pool} />
        </>
      ) : null}
    </section>
  )
}
