/**
 * Public, non-secret configuration only.
 * Never put API keys, tokens, or GitHub App private keys in VITE_* variables:
 * anything prefixed with VITE_ is bundled into the browser code.
 */
export const appConfig = {
  appName: import.meta.env.VITE_APP_NAME?.trim() || 'Open Agent Hub',
} as const
