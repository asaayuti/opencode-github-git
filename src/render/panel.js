const {
  PLUGIN_VERSION,
  PLUGIN_REPO_URL,
  PLUGIN_RELEASES_URL,
  PLUGIN_ISSUES_URL,
  PAGE_SIZE,
  ACTIONS_LIMIT,
  RELEASES_LIMIT,
  GIT_LOG_LIMIT,
  BRANCHES_LIMIT,
  STASH_LIMIT,
  MAX_DIFF_LINES,
  MAX_ISSUE_LABELS,
  SEARCH_URL,
  ISSUES_SEARCH_URL,
  PAGES,
  ACTIONS_SCOPES,
  RELEASES_SCOPES,
  BRANCHES_SCOPES,
  STATE_TABS,
  PR_STATE_TABS,
  STATUS_SCOPES,
  STATUS_GROUPS,
  GIT_SCOPES,
  SORT_OPTIONS,
  EDITOR_OPTIONS,
  PR_STATUS,
  ISSUE_STATUS,
  COMMIT_SCOPE_COLOR,
  GITHUB_PR_URL,
  GITHUB_ISSUE_URL,
  GITHUB_REPO_URL,
  GITHUB_ACTIONS_URL,
  GITHUB_ACTION_RUN_URL,
  GITHUB_RELEASES_URL,
  GITHUB_RELEASE_URL,
  GITHUB_COMMIT_URL,
} = require("../constants")
const {
  normalizeIssueLabelColor,
  formatCommitDate,
  formatSyncSummary,
  formatStatusSyncSummary,
  formatGithubRepoSlug,
  formatVersionLabel,
  isSemverVersion,
  shortDirName,
  formatBranchTrack,
  isValidBranchName,
  getActionRunMeta,
  getStatusCodeMeta,
} = require("../utils")
const { classifyDiffLine } = require("../parsers")

function createPanelRenderer(ctx, renderers) {
  const { ui, System, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx
  const { renderRows, renderIssueRows, renderCommitRows, renderGitMeta, renderDiffPreview, renderStatusEntryRow, renderCommitBox, renderStatusRows, renderStatusMeta, renderActionRows, renderReleaseNotesPreview, renderReleaseRows, renderBranchesMeta, renderCreateBranchBar, renderBranchRows, renderStashDiffPreview, renderStashBar, renderStashRows, renderCodeNavBar, renderCodeRows, renderCodeFile } = renderers

  function activateSection(id) {
    const page = PAGES.find((candidate) => candidate.sections.some((section) => section.id === id))
    if (page) {
      store.activePage = page.id
      store.lastSectionByPage = {
        ...(store.lastSectionByPage || {}),
        [page.id]: id,
      }
    }
    store.activeSection = id
    store.visible = PAGE_SIZE
    onSectionChange?.()
    if (id === "code") {
      const dir = resolveDirectory()
      if (dir !== store.activeDir || store.codeState.status === "idle") {
        services.refreshCode(dir)
        return
      }
      services.refreshCode(dir, { silent: true })
    } else if (id === "status") {
      const dir = resolveDirectory()
      if (dir !== store.activeDir || store.statusState.status === "idle") {
        services.refreshStatus(dir)
        return
      }
    } else if (id === "git") {
      const dir = resolveDirectory()
      if (dir !== store.activeDir || store.gitState.status === "idle") {
        services.refreshGit(dir)
        return
      }
    } else if (id === "actions") {
      const dir = resolveDirectory()
      if (dir !== store.activeDir || store.actionsState.status === "idle") {
        services.refreshActions(dir)
        return
      }
    } else if (id === "releases") {
      const dir = resolveDirectory()
      if (dir !== store.activeDir || store.releasesState.status === "idle") {
        services.refreshReleases(dir)
        return
      }
    } else if (id === "branches") {
      const dir = resolveDirectory()
      if (dir !== store.activeDir || store.branchesState.status === "idle") {
        services.refreshBranches(dir)
        return
      }
    } else if (id === "issues") {
      if (store.issueState.status === "idle") {
        services.refreshIssues()
        return
      }
    } else if (store.state.status === "idle") {
      services.refresh()
      return
    }
    changed.Fire()
  }

  function isNotGitRepositoryError(message) {
    return /not a git repository/i.test(String(message || ""))
  }

  function renderGitInitPrompt(view) {
    const busy = Boolean(store.gitAction?.busy)
    const isSendingInit = busy && store.gitAction?.kind === "init"
    return ui.col({ key: "git-init-prompt", gap: 4, px: 10, pb: 10 }, [
      ui.button({
        key: "git-init",
        text: isSendingInit ? "Sending…" : "Git init",
        icon: "plus",
        size: "small",
        variant: "neutral",
        loading: isSendingInit,
        disabled: busy,
        help: "Send a git init prompt to the active session",
        onPress: view.Handler(services.initRepository),
      }),
      ...(store.gitAction?.error
        ? [ui.text(store.gitAction.error, { key: "git-init-error", size: 11, color: "#f85149", wrap: true })]
        : []),
      ...(store.gitAction?.message
        ? [
            ui.text(store.gitAction.message, {
              key: "git-init-message",
              size: 11,
              color: busy ? "text-weak" : "#3fb950",
              wrap: true,
            }),
          ]
        : []),
    ])
  }

  function renderTabError(view, title, errorState) {
    if (isNotGitRepositoryError(errorState?.message)) {
      return [
        ui.text("Not a Git repository yet.", { px: 10, pt: 10, weight: "medium" }),
        ui.text(
          "Initialize Git in this workspace to use Git status, log, branches, and code views.",
          { px: 10, pb: 6, color: "text-weak", wrap: true },
        ),
        renderGitInitPrompt(view),
      ]
    }
    return [
      ui.text(title, { px: 10, pt: 10 }),
      ui.text(errorState?.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
    ]
  }

  function renderPanel(view) {
    const { state, issueState, statusState, stashState, gitState, branchesState, actionsState, releasesState, activeSection } = store
    const codeState = store.codeState
    const codeFileState = store.codeFileState
    const activePage = PAGES.find((page) => page.id === store.activePage) || PAGES[0]
    const visibleSections = activePage.sections
    const selectedEditor = EDITOR_OPTIONS.find((option) => option.value === store.openEditor) || EDITOR_OPTIONS[0]
    const isCodeTab = activeSection === "code"
    const isGitTab = activeSection === "git"
    const isBranchesTab = activeSection === "branches"
    const isStatusTab = activeSection === "status"
    const isStashScope = isStatusTab && store.statusScope === "stash"
    const isIssuesTab = activeSection === "issues"
    const isActionsTab = activeSection === "actions"
    const isReleasesTab = activeSection === "releases"
    const query = search.Text().trim().toLowerCase()
    const tabs = state.tabs
    const issueTabs = issueState.tabs
    const matching = (tab) => (tabs?.[tab] || []).filter((pr) =>
      `${pr.title} ${pr.repository.nameWithOwner}#${pr.number} ${pr.state === "open" && pr.isDraft ? "draft" : ""}`
        .toLowerCase()
        .includes(query),
    )
    const matchingIssues = (scope) => (issueTabs?.[scope] || []).filter((issue) => {
      const labelText = Array.isArray(issue.labels)
        ? issue.labels.map((label) => label?.name || "").join(" ")
        : ""
      return `${issue.title || ""} ${issue.repository?.nameWithOwner || ""}#${issue.number} ${issue.author?.login || ""} ${labelText}`
        .toLowerCase()
        .includes(query)
    })
    const matchingStatusGroup = (groupId) => (statusState.groups?.[groupId] || []).filter((entry) => {
      const meta = getStatusCodeMeta(entry.code, entry.group)
      return `${entry.path} ${entry.origPath || ""} ${entry.code} ${meta.label} ${groupId}`
        .toLowerCase()
        .includes(query)
    })
    const matchingCommits = (scope) => (gitState.commits?.[scope] || []).filter((commit) =>
      `${commit.subject} ${commit.shortHash} ${commit.hash} ${commit.author} ${commit.refs}`.toLowerCase().includes(query),
    )
    const actionsReady = actionsState.status === "ready"
    const matchingActions = (actionsReady && Array.isArray(actionsState.runs) ? actionsState.runs : []).filter((run) => {
      const meta = getActionRunMeta(run)
      return `${run.displayTitle || ""} ${run.name || ""} ${run.workflowName || ""} ${run.headBranch || ""} ${run.headSha || ""} ${run.event || ""} ${meta.label} #${run.number || ""}`
        .toLowerCase()
        .includes(query)
    })
    const actionBuckets = {
      all: matchingActions,
      failed: matchingActions.filter((run) => getActionRunMeta(run).bucket === "failed"),
      running: matchingActions.filter((run) => getActionRunMeta(run).bucket === "running"),
      success: matchingActions.filter((run) => getActionRunMeta(run).bucket === "success"),
    }
    const releasesReady = releasesState.status === "ready"
    const matchingReleases = (releasesReady && Array.isArray(releasesState.releases) ? releasesState.releases : []).filter((rel) => {
      const tags = [
        rel.isLatest ? "latest" : "",
        rel.isDraft ? "draft" : "",
        rel.isPrerelease ? "prerelease" : "",
      ].join(" ")
      return `${rel.tagName || ""} ${rel.name || ""} ${tags}`.toLowerCase().includes(query)
    })
    const releaseBuckets = {
      all: matchingReleases,
      latest: matchingReleases.filter((rel) => Boolean(rel.isLatest)),
      draft: matchingReleases.filter((rel) => Boolean(rel.isDraft)),
      prerelease: matchingReleases.filter((rel) => Boolean(rel.isPrerelease)),
    }
    const branchesReady = branchesState.status === "ready"
    const matchBranch = (branch) => {
      const flags = [
        branch.scope,
        branch.isCurrent ? "current" : "",
        branch.track?.gone ? "gone" : "",
      ].join(" ")
      return `${branch.name} ${branch.upstream || ""} ${branch.hash || ""} ${branch.subject || ""} ${flags}`
        .toLowerCase()
        .includes(query)
    }
    const localBranches = branchesReady ? (branchesState.local || []).filter(matchBranch) : []
    const remoteBranches = branchesReady ? (branchesState.remote || []).filter(matchBranch) : []
    const branchBuckets = {
      all: [...localBranches, ...remoteBranches],
      local: localBranches,
      remote: remoteBranches,
    }
    const openRows = matching("open")
    const draftRows = matching("draft")
    const closedRows = matching("closed")
    const openIssueRows = matchingIssues("open")
    const closedIssueRows = matchingIssues("closed")
    const statusReady = statusState.status === "ready"
    const filteredStatus = {
      conflicts: statusReady ? matchingStatusGroup("conflicts") : [],
      staged: statusReady ? matchingStatusGroup("staged") : [],
      unstaged: statusReady ? matchingStatusGroup("unstaged") : [],
      untracked: statusReady ? matchingStatusGroup("untracked") : [],
    }
    const statusTotalCount =
      filteredStatus.conflicts.length +
      filteredStatus.staged.length +
      filteredStatus.unstaged.length +
      filteredStatus.untracked.length
    const stashReady = stashState.status === "ready"
    const filteredStashes = (stashReady && Array.isArray(stashState.entries) ? stashState.entries : []).filter((entry) =>
      `${entry.ref} ${entry.hash} ${entry.subject} stash`.toLowerCase().includes(query),
    )
    const localCommits = gitState.status === "ready" ? matchingCommits("local") : []
    const remoteCommits = gitState.status === "ready" ? matchingCommits("remote") : []
    const codeReady = codeState.status === "ready"
    const matchingCodeEntries = codeReady
      ? (codeState.entries || []).filter((entry) =>
          `${entry.name} ${entry.path} ${entry.type}`.toLowerCase().includes(query),
        )
      : []
    const codeGithubUrl = codeState.githubRepoUrl ||
      (store.repoInfo?.directory === store.activeDir ? store.repoInfo?.githubRepoUrl : null)

    let content = [ui.text("Loading pull requests…", { px: 10, py: 10 })]
    if (isCodeTab) {
      if (codeState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to browse repository files.", { px: 10, py: 10, color: "text-weak" })]
      } else if (codeState.status === "idle" || codeState.status === "loading") {
        content = [ui.text("Loading repository files…", { px: 10, py: 10 })]
      } else if (codeState.status === "error") {
        content = renderTabError(view, "Could not load repository files.", codeState)
      } else if (codeReady) {
        content = codeFileState?.path
          ? renderCodeFile(view)
          : renderCodeRows(view, matchingCodeEntries)
      }
    } else if (isStatusTab) {
      if (isStashScope) {
        if (stashState.status === "no-workspace") {
          content = [ui.text("Open a workspace folder to view its Git stash.", { px: 10, py: 10, color: "text-weak" })]
        } else if (stashState.status === "idle" || stashState.status === "loading") {
          content = [ui.text("Loading stashes…", { px: 10, py: 10 })]
        } else if (stashState.status === "error") {
          content = renderTabError(view, "Could not load Git stash.", stashState)
        } else if (stashReady) {
          content = renderStashRows(view, filteredStashes)
        }
      } else if (statusState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to view its Git status.", { px: 10, py: 10, color: "text-weak" })]
      } else if (statusState.status === "idle" || statusState.status === "loading") {
        content = [ui.text("Loading Git status…", { px: 10, py: 10 })]
      } else if (statusState.status === "error") {
        content = renderTabError(view, "Could not load Git status.", statusState)
      } else if (statusReady) {
        content = renderStatusRows(view, filteredStatus)
      }
    } else if (isGitTab) {
      if (gitState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to view its Git log.", { px: 10, py: 10, color: "text-weak" })]
      } else if (gitState.status === "idle" || gitState.status === "loading") {
        content = [ui.text("Loading Git log…", { px: 10, py: 10 })]
      } else if (gitState.status === "error") {
        content = renderTabError(view, "Could not load Git log.", gitState)
      } else if (gitState.status === "ready") {
        const rows = store.gitScope === "local" ? localCommits : remoteCommits
        content = renderCommitRows(view, rows)
      }
    } else if (isActionsTab) {
      if (actionsState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to view its GitHub Actions.", { px: 10, py: 10, color: "text-weak" })]
      } else if (actionsState.status === "no-github-repo") {
        content = [ui.text("Current workspace does not have a GitHub remote.", { px: 10, py: 10, color: "text-weak" })]
      } else if (actionsState.status === "idle" || actionsState.status === "loading") {
        content = [ui.text("Loading GitHub Actions…", { px: 10, py: 10 })]
      } else if (actionsState.status === "error") {
        content = [
          ui.text("Could not load GitHub Actions.", { px: 10, pt: 10 }),
          ui.text(actionsState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
        ]
      } else if (actionsReady) {
        const rows = actionBuckets[store.actionsScope] || actionBuckets.all
        content = renderActionRows(view, rows)
      }
    } else if (isReleasesTab) {
      if (releasesState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to view its GitHub Releases.", { px: 10, py: 10, color: "text-weak" })]
      } else if (releasesState.status === "no-github-repo") {
        content = [ui.text("Current workspace does not have a GitHub remote.", { px: 10, py: 10, color: "text-weak" })]
      } else if (releasesState.status === "idle" || releasesState.status === "loading") {
        content = [ui.text("Loading GitHub Releases…", { px: 10, py: 10 })]
      } else if (releasesState.status === "error") {
        content = [
          ui.text("Could not load GitHub Releases.", { px: 10, pt: 10 }),
          ui.text(releasesState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
        ]
      } else if (releasesReady) {
        const rows = releaseBuckets[store.releasesScope] || releaseBuckets.all
        content = renderReleaseRows(view, rows)
      }
    } else if (isBranchesTab) {
      if (branchesState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to view its Git branches.", { px: 10, py: 10, color: "text-weak" })]
      } else if (branchesState.status === "idle" || branchesState.status === "loading") {
        content = [ui.text("Loading branches…", { px: 10, py: 10 })]
      } else if (branchesState.status === "error") {
        content = renderTabError(view, "Could not load Git branches.", branchesState)
      } else if (branchesReady) {
        const rows = branchBuckets[store.branchesScope] || branchBuckets.all
        content = renderBranchRows(view, rows)
      }
    } else if (isIssuesTab) {
      if (issueState.status === "idle" || issueState.status === "loading") {
        content = [ui.text("Loading issues…", { px: 10, py: 10 })]
      } else if (issueState.status === "error") {
        content = [
          ui.text("Could not load your issues.", { px: 10, pt: 10 }),
          ui.text(issueState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
        ]
      } else if (issueState.status === "ready") {
        const rows = store.issueScope === "open" ? openIssueRows : closedIssueRows
        rows.sort((a, b) => (b[store.sortBy] || "").localeCompare(a[store.sortBy] || ""))
        content = renderIssueRows(view, rows)
      }
    } else {
      if (state.status === "error") {
        content = [
          ui.text("Could not load your pull requests.", { px: 10, pt: 10 }),
          ui.text(state.message, { px: 10, pb: 10, color: "text-weak" }),
        ]
      }
      if (state.status === "ready") {
        const rows = store.selectedTab === "open"
          ? openRows
          : store.selectedTab === "draft"
            ? draftRows
            : closedRows
        rows.sort((a, b) => b[store.sortBy].localeCompare(a[store.sortBy]))
        content = renderRows(view, rows)
      }
    }

    const isRefreshing = isCodeTab
      ? codeState.status === "loading"
      : isStatusTab
        ? (isStashScope ? stashState.status === "loading" : statusState.status === "loading")
        : isGitTab
          ? gitState.status === "loading"
          : isBranchesTab
            ? branchesState.status === "loading"
            : isActionsTab
              ? actionsState.status === "loading"
              : isReleasesTab
                ? releasesState.status === "loading"
                : isIssuesTab
                  ? issueState.status === "loading"
                  : state.status === "loading"
    const headerTitle = isCodeTab
      ? "Code"
      : isStatusTab
        ? "Git status"
        : isGitTab
          ? "Git log"
          : isBranchesTab
            ? "Branches"
            : isActionsTab
              ? "GitHub Actions"
              : isReleasesTab
                ? "Releases"
                : isIssuesTab
                  ? "Authored issues"
                  : "Authored by me"
    const headerGithubUrl = isCodeTab
      ? (codeGithubUrl || "")
      : isStatusTab && statusState.githubRepoUrl
        ? statusState.githubRepoUrl
        : isGitTab && gitState.githubRepoUrl
          ? gitState.githubRepoUrl
          : isBranchesTab && branchesState.githubRepoUrl
            ? branchesState.githubRepoUrl
            : isActionsTab && actionsState.githubRepoUrl
              ? `${actionsState.githubRepoUrl}/actions`
              : isReleasesTab && releasesState.githubRepoUrl
                ? `${releasesState.githubRepoUrl}/releases`
                : isIssuesTab
                  ? ISSUES_SEARCH_URL
                  : SEARCH_URL
    const headerGithubLabel = isCodeTab
      ? "View repository on GitHub"
      : (isStatusTab && statusState.githubRepoUrl) || (isGitTab && gitState.githubRepoUrl) || (isBranchesTab && branchesState.githubRepoUrl)
        ? "View repository on GitHub"
        : isActionsTab && actionsState.githubRepoUrl
          ? "View Actions on GitHub"
          : isReleasesTab && releasesState.githubRepoUrl
            ? "View Releases on GitHub"
            : isIssuesTab
              ? "View authored issues on GitHub"
              : "View authored PRs on GitHub"
    const rawFooterRepoUrl =
      (isCodeTab && codeState.status === "ready" && codeState.directory === store.activeDir
        ? codeState.githubRepoUrl
        : null) ||
      (isStatusTab && statusState.status === "ready" && statusState.directory === store.activeDir
        ? statusState.githubRepoUrl
        : null) ||
      (isGitTab && gitState.status === "ready" && gitState.directory === store.activeDir
        ? gitState.githubRepoUrl
        : null) ||
      (isBranchesTab && branchesState.status === "ready" && branchesState.directory === store.activeDir
        ? branchesState.githubRepoUrl
        : null) ||
      (isActionsTab && actionsState.status === "ready" && actionsState.directory === store.activeDir
        ? actionsState.githubRepoUrl
        : null) ||
      (isReleasesTab && releasesState.status === "ready" && releasesState.directory === store.activeDir
        ? releasesState.githubRepoUrl
        : null) ||
      (store.repoInfo?.directory === store.activeDir ? store.repoInfo?.githubRepoUrl : null)
    const footerGithubRepoUrl = rawFooterRepoUrl && GITHUB_REPO_URL.test(rawFooterRepoUrl)
      ? rawFooterRepoUrl
      : null
    const footerRepoSlug = footerGithubRepoUrl ? formatGithubRepoSlug(footerGithubRepoUrl) : ""
    const activeRepoInfo = store.repoInfo?.directory === store.activeDir ? store.repoInfo : null
    const footerIsFork = Boolean(footerGithubRepoUrl && activeRepoInfo?.isFork === true)
    const footerForkParentSlug = footerIsFork ? (activeRepoInfo?.forkParent?.slug || "") : ""
    const footerForkRepoSlug = footerIsFork ? (activeRepoInfo?.forkRepo?.slug || "") : ""
    const footerForkHelp = footerForkRepoSlug && footerForkRepoSlug !== footerRepoSlug
      ? `Fork remote: ${footerForkRepoSlug}${footerForkParentSlug ? ` (fork of ${footerForkParentSlug})` : ""}`
      : footerForkParentSlug
        ? `This repository is a fork of ${footerForkParentSlug}`
        : "This repository is a fork"
    const footerBranchInfo =
      statusState.status === "ready" && statusState.directory === store.activeDir
        ? { branch: statusState.branch || "", detached: Boolean(statusState.detached), initial: Boolean(statusState.initial) }
        : branchesState.status === "ready" && branchesState.directory === store.activeDir
          ? { branch: branchesState.currentBranch || "", detached: Boolean(branchesState.detached), initial: Boolean(branchesState.initial) }
          : gitState.status === "ready" && gitState.directory === store.activeDir
            ? { branch: gitState.branch || "", detached: !gitState.branch, initial: false }
            : activeRepoInfo && typeof activeRepoInfo.branch === "string"
              ? { branch: activeRepoInfo.branch, detached: Boolean(activeRepoInfo.detached), initial: Boolean(activeRepoInfo.initial) }
              : null
    const footerBranchLabel = footerBranchInfo
      ? (footerBranchInfo.detached ? "HEAD (detached)" : footerBranchInfo.branch)
      : ""
    const footerBranchHelp = footerBranchInfo?.detached
      ? "Current branch: HEAD (detached)"
      : footerBranchInfo?.initial
        ? `Current branch: ${footerBranchLabel} (no commits yet)`
        : `Current branch: ${footerBranchLabel}`
    const footerProjectVersion = activeRepoInfo?.projectVersion
      ? formatVersionLabel(activeRepoInfo.projectVersion)
      : ""
    const footerProjectVersionHelp = activeRepoInfo?.projectVersion
      ? `Project version from ${activeRepoInfo.projectVersionSource || "project"}: ${activeRepoInfo.projectVersion}`
      : ""
    const footerPluginVersion = PLUGIN_VERSION ? `Plugin ${formatVersionLabel(PLUGIN_VERSION)}` : "Plugin unknown"
    const footerPluginVersionHelp = PLUGIN_VERSION
      ? `Installed plugin version: ${PLUGIN_VERSION}`
      : "Installed plugin version unknown"
    const showLimitNote = isCodeTab
      ? false
      : isStatusTab
        ? (isStashScope && stashReady && Boolean(stashState.limited))
        : isGitTab
          ? gitState.status === "ready" && gitState.limited?.[store.gitScope]
          : isBranchesTab
            ? branchesReady && Boolean(branchesState.limited)
            : isActionsTab
              ? actionsReady && Boolean(actionsState.limited)
              : isReleasesTab
                ? releasesReady && Boolean(releasesState.limited)
                : isIssuesTab
                  ? Boolean(issueState.limited)
                  : Boolean(state.limited)
    const searchLabel = isCodeTab
      ? "Filter files"
      : isStatusTab
        ? (isStashScope ? "Filter stashes" : "Filter changed files")
        : isGitTab
          ? "Filter commits"
          : isBranchesTab
            ? "Filter branches"
            : isActionsTab
              ? "Filter workflow runs"
              : isReleasesTab
                ? "Filter releases"
                : isIssuesTab
                  ? "Filter issues"
                  : "Filter pull requests"
    const searchPlaceholder = isCodeTab
      ? "Filter by file or folder name"
      : isStatusTab
        ? (isStashScope ? "Filter by ref, message, or hash" : "Filter by path or status (e.g. modified, staged, untracked)")
        : isGitTab
          ? "Filter by message, hash, author, or ref"
          : isBranchesTab
            ? "Filter by branch name, upstream, hash, or subject"
            : isActionsTab
              ? "Filter by workflow, title, branch, event, sha, or status"
              : isReleasesTab
                ? "Filter by tag, name, latest, draft, or prerelease"
                : isIssuesTab
                  ? "Filter by title, repository, #number, author, or label"
                  : "Filter by title, repository, #number, or draft"

    const hasConflicts = Boolean(statusState.groups?.conflicts?.length) || store.statusScope === "conflicts"
    const visibleStatusScopes = STATUS_SCOPES.filter(({ id }) => id !== "conflicts" || hasConflicts)

    const rawStagedTotal = statusReady ? (statusState.groups?.staged?.length || 0) : 0
    const rawDiscardableTotal = statusReady
      ? (statusState.groups?.unstaged?.length || 0) + (statusState.groups?.untracked?.length || 0)
      : 0
    const rawUnstagedTotal = statusReady
      ? rawDiscardableTotal + (statusState.groups?.conflicts?.length || 0)
      : 0
    const gitActionBusy = Boolean(store.gitAction?.busy)
    const subTabRow = isCodeTab
      ? renderCodeNavBar(view)
      : isStatusTab
        ? ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1", wrap: true }, [
          ...visibleStatusScopes.map(({ id, label }) => {
            const isStashItem = id === "stash"
            const count = isStashItem
              ? filteredStashes.length
              : id === "all"
                ? statusTotalCount
                : filteredStatus[id].length
            const isReady = isStashItem ? stashReady : statusReady
            return ui.button({
              key: `status-scope-${id}`,
              text: isReady ? `${label}  ${count}` : label,
              pressed: store.statusScope === id,
              variant: store.statusScope === id ? "neutral" : "ghost-muted",
              onPress: view.Handler(() => {
                store.statusScope = id
                store.visible = PAGE_SIZE
                if (id === "stash") {
                  const dir = resolveDirectory()
                  if (dir !== store.activeDir || store.stashState.status === "idle") {
                    services.refreshStash(dir)
                    return
                  }
                }
                changed.Fire()
              }),
            })
          }),
          ...(!isStashScope
            ? [
                ui.spacer({ grow: 1 }),
                ui.button({
                  key: "status-discard-all",
                  text: "Discard all",
                  icon: "arrow-undo-down",
                  size: "small",
                  variant: "ghost",
                  disabled: gitActionBusy || !statusReady || rawDiscardableTotal === 0,
                  help: rawDiscardableTotal > 0
                    ? "Discard all unstaged and untracked changes (with confirmation)"
                    : "No unstaged or untracked changes to discard",
                  onPress: view.Handler(services.discardAll),
                }),
                ui.button({
                  key: "status-stage-all",
                  text: "Stage all",
                  icon: "plus",
                  size: "small",
                  variant: "ghost",
                  disabled: gitActionBusy || !statusReady || rawUnstagedTotal === 0,
                  help: rawUnstagedTotal > 0
                    ? "Stage all changes (git add -A)"
                    : "No changes to stage",
                  onPress: view.Handler(services.stageAll),
                }),
                ...(statusReady && rawStagedTotal > 0
                  ? [
                      ui.button({
                        key: "status-unstage-all",
                        text: "Unstage all",
                        icon: "minus",
                        size: "small",
                        variant: "ghost",
                        disabled: gitActionBusy,
                        help: "Unstage all staged changes",
                        onPress: view.Handler(services.unstageAll),
                      }),
                    ]
                  : []),
              ]
            : []),
        ])
      : isActionsTab
        ? ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1", wrap: true }, [
            ...ACTIONS_SCOPES.map(({ id, label }) => {
              const count = actionBuckets[id]?.length || 0
              return ui.button({
                key: `actions-scope-${id}`,
                text: actionsReady ? `${label}  ${count}` : label,
                pressed: store.actionsScope === id,
                variant: store.actionsScope === id ? "neutral" : "ghost-muted",
                onPress: view.Handler(() => {
                  store.actionsScope = id
                  resetVisible()
                }),
              })
            }),
          ])
      : isReleasesTab
        ? ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1", wrap: true }, [
            ...RELEASES_SCOPES.map(({ id, label }) => {
              const count = releaseBuckets[id]?.length || 0
              return ui.button({
                key: `releases-scope-${id}`,
                text: releasesReady ? `${label}  ${count}` : label,
                pressed: store.releasesScope === id,
                variant: store.releasesScope === id ? "neutral" : "ghost-muted",
                onPress: view.Handler(() => {
                  store.releasesScope = id
                  resetVisible()
                }),
              })
            }),
          ])
      : isBranchesTab
        ? ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1", wrap: true }, [
            ...BRANCHES_SCOPES.map(({ id, label }) => {
              const count = branchBuckets[id]?.length || 0
              return ui.button({
                key: `branches-scope-${id}`,
                text: branchesReady ? `${label}  ${count}` : label,
                pressed: store.branchesScope === id,
                variant: store.branchesScope === id ? "neutral" : "ghost-muted",
                onPress: view.Handler(() => {
                  store.branchesScope = id
                  resetVisible()
                }),
              })
            }),
            ui.spacer({ grow: 1 }),
            ui.button({
              key: "branches-fetch",
              text: branchesState.fetching ? "Fetching…" : "Fetch",
              icon: "download",
              size: "small",
              variant: "ghost",
              loading: branchesState.fetching,
              disabled: !branchesReady || !branchesState.remoteName || branchesState.fetching,
              help: branchesState.remoteName
                ? `Fetch updates and prune deleted branches from ${branchesState.remoteName}`
                : "No Git remote configured",
              onPress: view.Handler(services.fetchBranchesRemote),
            }),
          ])
      : isGitTab
        ? ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1" }, [
            ...GIT_SCOPES.map(({ id, label }) => {
              const count = id === "local" ? localCommits.length : remoteCommits.length
              return ui.button({
                key: `git-scope-${id}`,
                text: gitState.status === "ready" ? `${label}  ${count}` : label,
                pressed: store.gitScope === id,
                variant: store.gitScope === id ? "neutral" : "ghost-muted",
                onPress: view.Handler(() => {
                  store.gitScope = id
                  resetVisible()
                }),
              })
            }),
            ui.spacer({ grow: 1 }),
            ui.button({
              key: "git-fetch",
              text: gitState.fetching ? "Fetching…" : "Fetch",
              icon: "download",
              size: "small",
              variant: "ghost",
              loading: gitState.fetching,
              disabled: gitState.status !== "ready" || !gitState.remoteName || gitState.fetching,
              help: gitState.remoteName
                ? `Fetch ${gitState.remoteName} (--prune)`
                : "No Git remote configured",
              onPress: view.Handler(services.fetchRemote),
            }),
          ])
        : ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1" }, [
            ...(isIssuesTab ? STATE_TABS : PR_STATE_TABS).map(({ id, label }) => {
              const isLoaded = isIssuesTab ? Boolean(issueTabs) : Boolean(tabs)
              const count = isIssuesTab
                ? (id === "open" ? openIssueRows.length : closedIssueRows.length)
                : (id === "open" ? openRows.length : id === "draft" ? draftRows.length : closedRows.length)
              const current = isIssuesTab ? store.issueScope : store.selectedTab
              return ui.button({
                key: `${activeSection}-${id}`,
                text: isLoaded ? `${label}  ${count}` : label,
                pressed: current === id,
                variant: current === id ? "neutral" : "ghost-muted",
                onPress: view.Handler(() => {
                  if (isIssuesTab) store.issueScope = id
                  else store.selectedTab = id
                  resetVisible()
                }),
              })
            }),
            ui.spacer({ grow: 1 }),
            ui.select({
              label: isIssuesTab ? "Sort issues" : "Sort pull requests",
              value: store.sortBy,
              options: SORT_OPTIONS,
              onChange: view.Handler(({ value }) => {
                if (!SORT_OPTIONS.some((option) => option.value === value)) return
                store.sortBy = value
                resetVisible()
              }),
            }),
          ])

    return ui.col({ w: "full", h: "full", gap: 8, px: 12, py: 12 }, [
      ui.row({ gap: 6, align: "center", wrap: true }, [
        ui.text(headerTitle, { size: 20, weight: "semibold", grow: 1 }),
        ui.select({
          label: "Editor",
          value: selectedEditor.value,
          options: EDITOR_OPTIONS.map(({ value, label }) => ({ value, label })),
          onChange: view.Handler(({ value }) => {
            if (!EDITOR_OPTIONS.some((option) => option.value === value)) return
            store.openEditor = value
            changed.Fire()
          }),
        }),
        ui.button({
          key: "open-in-editor",
          text: store.editorAction?.busy ? "Opening…" : "Open in Editor",
          icon: "arrow-up-right",
          size: "small",
          variant: "ghost",
          loading: Boolean(store.editorAction?.busy),
          disabled: !store.activeDir || Boolean(store.editorAction?.busy),
          help: `Open project folder in ${selectedEditor.label} (${selectedEditor.command})`,
          onPress: view.Handler(() => services.openProjectInEditor(selectedEditor.value)),
        }),
        ui.button({
          text: "Refresh",
          disabled: isRefreshing,
          onPress: view.Handler(() => services.refreshActiveSection()),
        }),
        ui.iconButton({
          icon: "github",
          label: headerGithubLabel,
          variant: "ghost",
          onPress: view.Handler(() => {
            if (
              headerGithubUrl === SEARCH_URL ||
              headerGithubUrl === ISSUES_SEARCH_URL ||
              GITHUB_REPO_URL.test(headerGithubUrl) ||
              GITHUB_ACTIONS_URL.test(headerGithubUrl) ||
              GITHUB_RELEASES_URL.test(headerGithubUrl)
            ) {
              System.OpenExternal(headerGithubUrl)
            }
          }),
        }),
      ]),
      ...(store.editorAction?.error
        ? [ui.text(store.editorAction.error, { key: "editor-action-error", size: 11, color: "#f85149", wrap: true })]
        : []),
      ...(store.editorAction?.message
        ? [ui.text(store.editorAction.message, { key: "editor-action-message", size: 11, color: "#3fb950", wrap: true })]
        : []),
      ui.row({
        w: "full",
        gap: 4,
        px: 4,
        py: 4,
        align: "center",
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 8,
      }, PAGES.map((page) => {
        const isActive = activePage.id === page.id
        return ui.button({
          key: `page-${page.id}`,
          text: page.label,
          icon: page.icon,
          size: "small",
          grow: 1,
          pressed: isActive,
          variant: isActive ? "neutral" : "ghost-muted",
          onPress: view.Handler(() => {
            if (store.activePage === page.id) return
            const target = store.lastSectionByPage?.[page.id] || page.defaultSection
            activateSection(target)
          }),
        })
      })),
      ui.row({
        w: "full",
        gap: 4,
        px: 4,
        py: 4,
        align: "center",
        wrap: true,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 8,
      }, visibleSections.map(({ id, label }) => {
        const count = id === "code"
          ? (codeReady ? matchingCodeEntries.length : null)
          : id === "prs"
            ? (tabs ? openRows.length + closedRows.length : null)
            : id === "issues"
              ? (issueTabs ? openIssueRows.length + closedIssueRows.length : null)
              : id === "status"
                ? (statusReady ? statusTotalCount : null)
                : id === "actions"
                  ? (actionsReady ? matchingActions.length : null)
                  : id === "releases"
                    ? (releasesReady ? matchingReleases.length : null)
                    : id === "branches"
                      ? (branchesReady ? branchBuckets.all.length : null)
                      : (gitState.status === "ready" ? (store.gitScope === "local" ? localCommits.length : remoteCommits.length) : null)
        return ui.button({
          key: `section-${id}`,
          text: count !== null ? `${label}  ${count}` : label,
          size: "small",
          grow: 1,
          pressed: activeSection === id,
          variant: activeSection === id ? "neutral" : "ghost-muted",
          onPress: view.Handler(() => activateSection(id)),
        })
      })),
      ...(isCodeTab && codeFileState?.path
        ? []
        : [
            ui.field({
              key: "search",
              editor: search,
              w: "full",
              label: searchLabel,
              placeholder: searchPlaceholder,
              icon: "magnifying-glass",
              clearable: query !== "",
            }),
          ]),
      ui.frame({ w: "full", grow: 1, minH: 0, border: "border-weak", borderWidth: 1 }, [
        subTabRow,
        ...(isStatusTab ? renderStatusMeta() : []),
        ...(isStatusTab && !isStashScope ? renderCommitBox(view) : []),
        ...(isStashScope ? renderStashBar(view) : []),
        ...(isBranchesTab ? renderBranchesMeta() : []),
        ...(isBranchesTab ? renderCreateBranchBar(view) : []),
        ...(isGitTab ? renderGitMeta() : []),
        ui.col({
          key: isCodeTab
            ? `code-${codeState.directory}-${codeState.currentPath}-${codeFileState?.path || "dir"}`
            : isStatusTab
              ? `status-${store.statusScope}-${statusState.directory}`
              : isGitTab
                ? `git-${store.gitScope}-${gitState.directory}`
                : isBranchesTab
                  ? `branches-${store.branchesScope}-${branchesState.directory}`
                  : isActionsTab
                    ? `actions-${store.actionsScope}-${actionsState.directory}`
                    : isReleasesTab
                      ? `releases-${store.releasesScope}-${releasesState.directory}`
                      : isIssuesTab
                        ? `issues-${store.issueScope}`
                        : store.selectedTab,
          w: "full",
          grow: 1,
          minH: 0,
          scrollY: true,
        }, content),
      ]),
      ...(showLimitNote
        ? [
            ui.text(
              isStashScope
                ? `Showing up to ${STASH_LIMIT} recent stashes.`
                : isGitTab
                  ? `Showing up to ${GIT_LOG_LIMIT} recent commits.`
                : isBranchesTab
                  ? `Showing up to ${BRANCHES_LIMIT} local and ${BRANCHES_LIMIT} remote branches.`
                  : isActionsTab
                    ? `Showing up to ${ACTIONS_LIMIT} recent workflow runs.`
                    : isReleasesTab
                      ? `Showing up to ${RELEASES_LIMIT} recent releases.`
                      : isIssuesTab
                        ? "Showing up to 1,000 recent issues from GitHub search."
                        : "Showing up to 1,000 recent PRs from GitHub search.",
              { color: "text-weak" },
            ),
          ]
        : []),
      ...(footerGithubRepoUrl || footerProjectVersion || footerPluginVersion
        ? [
            ui.row({
              key: "panel-footer",
              w: "full",
              gap: 6,
              px: 10,
              py: 4,
              align: "center",
              border: "border-weak",
              borderSides: [1, 0, 0, 0],
            }, [
              ...(footerGithubRepoUrl
                ? [
                    ui.icon("github", { size: 13, color: "text-weak" }),
                    ui.button({
                      key: "footer-repo-button",
                      text: footerRepoSlug,
                      label: `View repository on GitHub: ${footerRepoSlug}`,
                      help: footerGithubRepoUrl,
                      size: "small",
                      variant: "ghost-muted",
                      minW: 0,
                      onPress: view.Handler(() => {
                        if (GITHUB_REPO_URL.test(footerGithubRepoUrl)) {
                          System.OpenExternal(footerGithubRepoUrl)
                        }
                      }),
                    }),
                  ]
                : []),
              ...(footerIsFork
                ? [
                    ui.frame({
                      key: "footer-fork-badge",
                      px: 6,
                      py: 1,
                      radius: 10,
                      border: "#d29922",
                      borderWidth: 1,
                    }, [
                      ui.text("Fork", {
                        size: 11,
                        color: "#d29922",
                        noWrap: true,
                        help: footerForkHelp,
                      }),
                    ]),
                  ]
                : []),
              ...(footerBranchLabel
                ? [
                    ui.icon("branch", { size: 12, color: "text-weak" }),
                    ui.text(footerBranchLabel, {
                      key: "footer-branch",
                      size: 11,
                      mono: true,
                      color: "text-weak",
                      noWrap: true,
                      help: footerBranchHelp,
                    }),
                  ]
                : []),
              ui.spacer({ grow: 1 }),
              ...(footerProjectVersion
                ? [
                    ui.text(footerProjectVersion, {
                      key: "footer-project-version",
                      size: 11,
                      mono: true,
                      color: "text-weak",
                      noWrap: true,
                      help: footerProjectVersionHelp,
                    }),
                  ]
                : []),
              ...(footerProjectVersion && footerPluginVersion
                ? [ui.text("·", { size: 11, color: "text-weak", noWrap: true })]
                : []),
              ui.text(footerPluginVersion, {
                key: "footer-plugin-version",
                size: 11,
                mono: true,
                color: "text-weak",
                noWrap: true,
                help: footerPluginVersionHelp,
              }),
            ]),
          ]
        : []),
    ])
  }

  return { activateSection, renderPanel }
}

module.exports = {
  createPanelRenderer,
}
