const { WATCH_DEBOUNCE_MS, STATUS_AUTO_REFRESH_MS, GIT_WATCH_PATHS } = require("./constants")
const { classifyChangedPath } = require("./parsers")

function createGitWatcher({ Workspace, App, store, services }) {
  let windowVisible = true
  let watchHandles = []
  let watchConns = []
  let watchedDir = ""
  let watchDebounceTimer = null
  let statusPollTimer = null
  let pendingStatusRefresh = false
  let pendingGitRefresh = false
  let pendingBranchesRefresh = false
  let pendingStashRefresh = false

  function clearDebounce() {
    if (watchDebounceTimer !== null) {
      clearTimeout(watchDebounceTimer)
      watchDebounceTimer = null
    }
  }

  function stopStatusPolling() {
    if (statusPollTimer !== null) {
      clearInterval(statusPollTimer)
      statusPollTimer = null
    }
  }

  function syncStatusPolling() {
    const shouldPoll =
      windowVisible &&
      store.activeSection === "status" &&
      Boolean(store.activeDir)
    if (!shouldPoll) {
      stopStatusPolling()
      return
    }
    if (statusPollTimer !== null) return
    statusPollTimer = setInterval(() => {
      if (!windowVisible || store.activeSection !== "status" || !store.activeDir) {
        stopStatusPolling()
        return
      }
      if (store.gitAction?.busy || store.statusState.status !== "ready") return
      services.refreshStatus(store.activeDir, { silent: true })
    }, STATUS_AUTO_REFRESH_MS)
  }

  function resetPending() {
    pendingStatusRefresh = false
    pendingGitRefresh = false
    pendingBranchesRefresh = false
    pendingStashRefresh = false
    clearDebounce()
  }

  function closeWatchers() {
    for (const conn of watchConns) {
      try {
        conn?.Disconnect?.()
      } catch {}
    }
    watchConns = []
    for (const handle of watchHandles) {
      try {
        handle?.Close?.()
      } catch {}
    }
    watchHandles = []
    watchedDir = ""
  }

  function flushPending() {
    if (!windowVisible) return
    const doStatus = pendingStatusRefresh
    const doGit = pendingGitRefresh
    const doBranches = pendingBranchesRefresh
    const doStash = pendingStashRefresh
    pendingStatusRefresh = false
    pendingGitRefresh = false
    pendingBranchesRefresh = false
    pendingStashRefresh = false
    if (doStatus && store.statusState.status !== "idle") {
      services.refreshStatus(store.activeDir, { silent: true })
    }
    if (doGit && store.gitState.status !== "idle") {
      services.refreshGit(store.activeDir, { silent: true })
    }
    if (doBranches && store.branchesState.status !== "idle") {
      services.refreshBranches(store.activeDir, { silent: true })
    }
    if (doStash && store.stashState.status !== "idle") {
      services.refreshStash(store.activeDir, { silent: true })
    }
  }

  function scheduleRefresh(effect) {
    if (effect.status && store.statusState.status !== "idle") pendingStatusRefresh = true
    if (effect.git && store.gitState.status !== "idle") pendingGitRefresh = true
    if (effect.git && store.branchesState.status !== "idle") pendingBranchesRefresh = true
    if (effect.git && store.stashState.status !== "idle") pendingStashRefresh = true
    if (!pendingStatusRefresh && !pendingGitRefresh && !pendingBranchesRefresh && !pendingStashRefresh) return
    if (!windowVisible) return
    clearDebounce()
    watchDebounceTimer = setTimeout(() => {
      watchDebounceTimer = null
      flushPending()
    }, WATCH_DEBOUNCE_MS)
  }

  function handlePath(rawPath, source) {
    const effect = classifyChangedPath(rawPath, source)
    if (!effect.status && !effect.git) return
    scheduleRefresh(effect)
  }

  function setup(dir) {
    if (!Workspace?.WatchPath) return
    const targetDir = dir || ""
    if (!targetDir) {
      closeWatchers()
      return
    }
    if (targetDir === watchedDir && watchHandles.length > 0) return
    closeWatchers()
    watchedDir = targetDir
    for (const relPath of GIT_WATCH_PATHS) {
      try {
        const handle = Workspace.WatchPath(relPath)
        if (!handle) continue
        watchHandles.push(handle)
        const source = relPath === ".git" ? "git-dir" : "git-ref"
        const conn = handle.Changed?.Connect?.((changedPath) => {
          handlePath(changedPath || relPath, source)
        })
        if (conn) watchConns.push(conn)
      } catch {
        // Path may not exist yet (e.g. non-git folder or repo without remotes).
      }
    }
  }

  const fileChangedConn = Workspace?.FileChanged?.Connect?.((changedPath) => {
    handlePath(changedPath, "workspace")
  })
  const visibilityConn = App?.VisibilityChanged?.Connect?.((isVisible) => {
    const nextVisible = Boolean(isVisible)
    if (nextVisible === windowVisible) return
    windowVisible = nextVisible
    if (!windowVisible) {
      clearDebounce()
      stopStatusPolling()
      return
    }
    if (store.activeSection === "status" && store.activeDir && store.statusState.status === "ready") {
      pendingStatusRefresh = true
    }
    flushPending()
    syncStatusPolling()
  })

  function dispose() {
    clearDebounce()
    stopStatusPolling()
    closeWatchers()
    fileChangedConn?.Disconnect?.()
    visibilityConn?.Disconnect?.()
  }

  return {
    setup,
    resetPending,
    syncStatusPolling,
    dispose,
  }
}

module.exports = {
  createGitWatcher,
}
