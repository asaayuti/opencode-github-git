const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const { PAGE_SIZE } = require("./constants")
const { createUrlOpener } = require("./open-url")
const {
  createEmptyGitState,
  createEmptyStatusState,
  createEmptyRepoInfo,
  createEmptyActionsState,
  createEmptyReleasesState,
  createEmptyBranchesState,
  createEmptyStashState,
  createEmptyCodeState,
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
  let Browser = null
  let Contracts = null
  let Workspace = null
  let App = null
  let Dialog = null
  try {
    Browser = ctx.GetService("Browser")
  } catch {}
  try {
    Contracts = ctx.GetService("Contracts")
  } catch {}
  try {
    Workspace = ctx.GetService("Workspace")
  } catch {}
  try {
    App = ctx.GetService("App")
  } catch {}
  try {
    Dialog = ctx.GetService("Dialog")
  } catch {}
  let Server = null
  try {
    Server = ctx.GetService("Server")
  } catch {}

  const changed = ctx.CreateSignal()
  const search = ctx.CreateEditor("")
  const branchInput = ctx.CreateEditor("")
  const stashInput = ctx.CreateEditor("")
  const commitInput = ctx.CreateEditor("")
  const store = {
    state: { status: "idle" },
    issueState: { status: "idle" },
    statusState: createEmptyStatusState(""),
    stashState: createEmptyStashState(""),
    codeState: createEmptyCodeState(""),
    codeFileState: { path: null, status: "idle" },
    gitState: createEmptyGitState(""),
    branchesState: createEmptyBranchesState(""),
    actionsState: createEmptyActionsState(""),
    releasesState: createEmptyReleasesState(""),
    repoInfo: createEmptyRepoInfo(""),
    gitAction: { busy: false, kind: null, error: null, message: null },
    branchAction: { busy: false, error: null, message: null },
    stashAction: { busy: false, error: null, message: null },
    stashIncludeUntracked: true,
    expandedDiffKey: null,
    collapsedStatusGroups: {},
    diffState: { key: null, status: "idle" },
    expandedStashRef: null,
    stashDiffState: { ref: null, status: "idle" },
    expandedReleaseTag: null,
    releaseDetails: {},
    activePage: "git",
    lastSectionByPage: { git: "status", github: "issues" },
    activeSection: "status",
    selectedTab: "open",
    issueScope: "open",
    statusScope: "all",
    gitScope: "local",
    branchesScope: "all",
    branchesSectionCollapsed: true,
    actionsScope: "all",
    releasesScope: "all",
    sortBy: "updatedAt",
    visible: PAGE_SIZE,
    branchesVisible: PAGE_SIZE,
    activeDir: "",
  }

  function resetVisible() {
    store.visible = PAGE_SIZE
    store.branchesVisible = PAGE_SIZE
    changed.Fire()
  }

  const openUrl = createUrlOpener({ System, Browser, Sessions, Contracts })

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
    Sessions,
    Server,
    Layout,
    Dialog,
    branchInput,
    stashInput,
    commitInput,
    store,
    changed,
    resolveDirectory,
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
    openUrl,
    search,
    branchInput,
    stashInput,
    commitInput,
    changed,
    store,
    services,
    resolveDirectory,
    resetVisible,
    onSectionChange: watcher.syncStatusPolling,
  })

  function syncDirectory(hint) {
    const nextDir = resolveDirectory(hint)
    if (nextDir === store.activeDir) return false
    store.activeDir = nextDir
    services.invalidateDirectoryRequests()
    watcher.resetPending()
    watcher.setup(nextDir)
    store.gitState = createEmptyGitState(nextDir)
    store.branchesState = createEmptyBranchesState(nextDir)
    store.statusState = createEmptyStatusState(nextDir)
    store.stashState = createEmptyStashState(nextDir)
    store.codeState = createEmptyCodeState(nextDir)
    store.codeFileState = { path: null, status: "idle" }
    store.actionsState = createEmptyActionsState(nextDir)
    store.releasesState = createEmptyReleasesState(nextDir)
    store.repoInfo = createEmptyRepoInfo(nextDir)
    store.gitAction = { busy: false, kind: null, error: null, message: null }
    if (!commitInput?.Focused?.()) commitInput?.SetText?.("")
    store.branchAction = { busy: false, error: null, message: null }
    store.stashAction = { busy: false, error: null, message: null }
    store.expandedDiffKey = null
    store.collapsedStatusGroups = {}
    store.diffState = { key: null, status: "idle" }
    store.expandedStashRef = null
    store.stashDiffState = { ref: null, status: "idle" }
    store.expandedReleaseTag = null
    store.releaseDetails = {}
    store.branchesSectionCollapsed = true
    task.spawn(() => services.refreshBranches(nextDir))
    if (store.activeSection === "git") {
      store.visible = PAGE_SIZE
      store.branchesVisible = PAGE_SIZE
      task.spawn(() => services.refreshGit(nextDir))
    } else if (store.activeSection === "status") {
      store.visible = PAGE_SIZE
      task.spawn(() => services.refreshStatus(nextDir))
      task.spawn(() => services.refreshStash(nextDir))
    } else if (store.activeSection === "code") {
      store.visible = PAGE_SIZE
      task.spawn(() => services.refreshCode(nextDir))
    } else if (store.activeSection === "actions") {
      store.visible = PAGE_SIZE
      task.spawn(() => services.refreshActions(nextDir))
    } else if (store.activeSection === "releases") {
      store.visible = PAGE_SIZE
      task.spawn(() => services.refreshReleases(nextDir))
    }
    watcher.syncStatusPolling()
    return true
  }

  search.Changed.Connect(resetVisible)
  branchInput.Changed.Connect(() => changed.Fire())
  stashInput.Changed.Connect(() => changed.Fire())
  commitInput.Changed.Connect(() => changed.Fire())

  const routedConn = Sessions?.RoutedChanged?.Connect?.((session) => {
    const didChange = syncDirectory(session?.directory)
    if (didChange) changed.Fire()
  })
  ctx.Disposing?.Connect?.(() => {
    watcher.dispose()
    routedConn?.Disconnect?.()
  })

  function ensureActiveSectionLoaded(asyncSpawn) {
    let actionsWillLoadRepoInfo = false
    if (store.branchesState.status === "idle") {
      if (asyncSpawn) task.spawn(() => services.refreshBranches(store.activeDir))
      else services.refreshBranches(store.activeDir)
    }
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
    } else if (store.activeSection === "code") {
      if (store.codeState.status === "idle") {
        if (asyncSpawn) task.spawn(() => services.refreshCode(store.activeDir))
        else services.refreshCode(store.activeDir)
      }
    } else if (store.activeSection === "actions") {
      if (store.actionsState.status === "idle") {
        actionsWillLoadRepoInfo = true
        if (asyncSpawn) task.spawn(() => services.refreshActions(store.activeDir))
        else services.refreshActions(store.activeDir)
      }
    } else if (store.activeSection === "releases") {
      if (store.releasesState.status === "idle") {
        actionsWillLoadRepoInfo = true
        if (asyncSpawn) task.spawn(() => services.refreshReleases(store.activeDir))
        else services.refreshReleases(store.activeDir)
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
    description: "GitHub repository code browser, local/remote git log, git status, branches, and your authored GitHub PRs, issues, Actions runs, and Releases",
    icon: "github",
    onFocus: (props) => {
      syncDirectory(props?.directory)
      ensureActiveSectionLoaded(false)
      if (store.activeSection === "status" && store.activeDir && store.statusState.status === "ready") {
        services.refreshStatus(store.activeDir, { silent: true })
      }
      watcher.syncStatusPolling()
    },
    render: (view, props) => {
      syncDirectory(props?.directory)
      ensureActiveSectionLoaded(true)
      const editorVersion = [
        search?.Version?.(),
        branchInput?.Version?.(),
        stashInput?.Version?.(),
        commitInput?.Version?.(),
      ].join(":")
      return view.Memo("opencode-github-git", `${changed.Version()}|${editorVersion}`, () => renderPanel(view))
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
