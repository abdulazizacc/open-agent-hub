(function () {
  try {
    var stored = window.localStorage.getItem('open-agent-hub:theme')
    var preference = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system'
    var prefersDark =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    var resolved = preference === 'system' ? (prefersDark ? 'dark' : 'light') : preference
    document.documentElement.dataset.theme = resolved
    document.documentElement.style.colorScheme = resolved
  } catch (error) {
    // The app still applies its default theme if storage or matchMedia is unavailable.
  }
})()
