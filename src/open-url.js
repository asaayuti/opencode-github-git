function createUrlOpener({ System, Browser, Sessions, Contracts }) {
  function openExternalFallback(url) {
    try {
      System.OpenExternal(url)
    } catch {}
  }

  function getBrowserContract() {
    try {
      return Contracts?.Use?.("browser")?.Get?.() || null
    } catch {
      return null
    }
  }

  function getRoutedSessionId() {
    try {
      return Sessions?.Routed?.()?.id || ""
    } catch {
      return ""
    }
  }

  return function openUrl(url) {
    if (!url) return
    const sessionId = getRoutedSessionId()
    const fallback = () => openExternalFallback(url)
    try {
      const contract = getBrowserContract()
      if (contract && typeof contract.open === "function" && sessionId) {
        if (!contract.canOpen || contract.canOpen(sessionId, url)) {
          contract.open(sessionId, url)
          return
        }
      }
    } catch {}
    try {
      if (Browser && typeof Browser.OpenAsync === "function") {
        const spec = { url }
        if (sessionId) spec.sessionId = sessionId
        const pending = Browser.OpenAsync(spec)
        if (pending && typeof pending.then === "function") {
          pending.then(
            (tab) => {
              if (!tab) fallback()
            },
            fallback
          )
          return
        }
        if (pending) return
      }
    } catch {}
    fallback()
  }
}

module.exports = {
  createUrlOpener,
}
