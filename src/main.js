const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const { PAGE_SIZE } = require("./constants")
const {
  createEmptyGitState,
  createEmptyStatusState,
  createEmptyRepoInfo,
  createEmptyActionsState,
} = require("./utils")
const { createDataServices } = require("./services")
const { createGitWatcher } = require("./watchers")
const { createRenderer } = require("./render")

module.exports = plugin.defineWindow((ctx) => {
  const Process = ctx.GetService("Process")
  const Layout = ctx.GetService("Layout")
  const System = ctx.GetService("System")
  const Sessions = ctx.GetService("Sessions")
  const Composer = ctx.GetService("Composer")
  let Workspace = null
  let App = null
  try {
    Workspace = ctx.GetService("Workspace")
  } catch {}
  try {
    App = ctx.GetService("App")
  } catch {}

  const changed = ctx.CreateSignal()
  const search = ctx.CreateEditor("")
  const commitEditor = ctx.CreateEditor("")
  const store = {
    state: { status: "idle" },
    issueState: { status: "idle" },
    statusState: createEmptyStatusState(""),
    gitState: createEmptyGitState(""),
    actionsState: createEmptyActionsState(""),
    repoInfo: createEmptyRepoInfo(""),
    gitAction: { busy: false, error: null, message: null },
    expandedDiffKey: null,
    diffState: { key: null, status: "idle" },
    activeSection: "git",
    selectedTab: "open",
    issueScope: "open",
    statusScope: "all",
    gitScope: "local",
    actionsScope: "all",
    sortBy: "updatedAt",
    visible: PAGE_SIZE,
    activeDir: "",
  }

  function resetVisible() {
    store.visible = PAGE_SIZE
    changed.Fire()
  }

  function resolveDirectory(hint) {
    if (hint) return hint
    try {
      const routed = Sessions?.Routed?.()
      if (routed?.directory) return routed.directory
    } catch {}
    try {
      const composerDir = Composer?.Directory?.()
      if (composerDir) return composerDir
    } catch {}
    return store.activeDir || ""
  }

  const services = createDataServices({
    Process,
    Workspace,
    Composer,
    store,
    changed,
    resolveDirectory,
    commitEditor,
  })
  const watcher = createGitWatcher({
    Workspace,
    App,
    store,
    services,
  })
  const { renderPanel, renderAboutPage } = createRenderer({
    ui,
    System,
    Layout,
    search,
    commitEditor,
    changed,
    store,
    services,
    resolveDirectory,
    resetVisible,
  })

  function syncDirectory(hint) {
    const nextDir = resolveDirectory(hint)
    if (nextDir === store.activeDir) return false
    store.activeDir = nextDir
    services.invalidateDirectoryRequests()
    watcher.resetPending()
    watcher.setup(nextDir)
    store.gitState = createEmptyGitState(nextDir)
    store.statusState = createEmptyStatusState(nextDir)
    store.actionsState = createEmptyActionsState(nextDir)
    store.repoInfo = createEmptyRepoInfo(nextDir)
    store.gitAction = { busy: false, error: null, message: null }
    store.expandedDiffKey = null
    store.diffState = { key: null, status: "idle" }
    if (store.activeSection === "git") {
      store.visible = PAGE_SIZE
      task.spawn(() => services.refreshGit(nextDir))
    } else if (store.activeSection === "status") {
      store.visible = PAGE_SIZE
      task.spawn(() => services.refreshStatus(nextDir))
    } else if (store.activeSection === "actions") {
      store.visible = PAGE_SIZE
      task.spawn(() => services.refreshActions(nextDir))
    }
    return true
  }

  search.Changed.Connect(resetVisible)
  const commitChangedConn = commitEditor.Changed.Connect(() => {
    if (store.gitAction.error) {
      store.gitAction = { ...store.gitAction, error: null }
    }
    if (store.gitAction.message && commitEditor.Text().trim()) {
      store.gitAction = { ...store.gitAction, message: null }
    }
    changed.Fire()
  })

  const routedConn = Sessions?.RoutedChanged?.Connect?.((session) => {
    const didChange = syncDirectory(session?.directory)
    if (didChange) changed.Fire()
  })
  ctx.Disposing?.Connect?.(() => {
    watcher.dispose()
    routedConn?.Disconnect?.()
    commitChangedConn?.Disconnect?.()
  })

  function ensureActiveSectionLoaded(asyncSpawn) {
    let actionsWillLoadRepoInfo = false
    if (store.activeSection === "status") {
      if (store.statusState.status === "idle") {
        if (asyncSpawn) task.spawn(() => services.refreshStatus(store.activeDir))
        else services.refreshStatus(store.activeDir)
      }
    } else if (store.activeSection === "git") {
      if (store.gitState.status === "idle") {
        if (asyncSpawn) task.spawn(() => services.refreshGit(store.activeDir))
        else services.refreshGit(store.activeDir)
      }
    } else if (store.activeSection === "actions") {
      if (store.actionsState.status === "idle") {
        actionsWillLoadRepoInfo = true
        if (asyncSpawn) task.spawn(() => services.refreshActions(store.activeDir))
        else services.refreshActions(store.activeDir)
      }
    } else if (store.activeSection === "issues") {
      if (store.issueState.status === "idle") {
        if (asyncSpawn) task.spawn(services.refreshIssues)
        else services.refreshIssues()
      }
    } else if (store.state.status === "idle") {
      if (asyncSpawn) task.spawn(services.refresh)
      else services.refresh()
    }
    if (
      !actionsWillLoadRepoInfo &&
      store.activeDir &&
      !store.repoInfo.versionLoaded &&
      store.repoInfo.status !== "loading"
    ) {
      if (asyncSpawn) task.spawn(() => services.refreshRepoInfo(store.activeDir))
      else services.refreshRepoInfo(store.activeDir)
    }
  }

  ctx.AddPanel({
    id: "main",
    title: "GitHub & Git",
    description: "Your authored GitHub PRs and issues, GitHub Actions runs, plus git status and local/remote git log",
    icon: "github",
    onFocus: (props) => {
      syncDirectory(props?.directory)
      ensureActiveSectionLoaded(false)
    },
    render: (view, props) => {
      syncDirectory(props?.directory)
      ensureActiveSectionLoaded(true)
      return view.Memo("opencode-github-git", changed.Version(), () => renderPanel(view))
    },
  })

  ctx.AddSettingsPage?.({
    id: "about",
    title: "GitHub & Git",
    description: "Plugin version, links, and requirements",
    icon: "info",
    about: true,
    render: (view) => renderAboutPage(view),
  })

  ctx.AddCommand({
    id: "open",
    title: "Open GitHub & Git",
    run: () => Layout.OpenPanel("main"),
  })
})
