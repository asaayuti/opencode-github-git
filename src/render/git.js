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
const { renderCopyableError } = require("./error")

function createGitRenderers(ctx) {
  const { ui, System, openUrl, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

  function renderCommitRows(view, commits) {
    if (commits.length === 0) {
      let emptyText = "No matching commits."
      if (!search.Text().trim()) {
        if (store.gitScope === "remote" && !store.gitState.remoteName) {
          emptyText = "No Git remote configured."
        } else if (store.gitScope === "remote" && !store.gitState.remoteRef) {
          emptyText = "No remote-tracking ref found. Click Fetch to update remotes."
        } else {
          emptyText = "No commits yet."
        }
      }
      return [ui.text(emptyText, { px: 10, py: 10, color: "text-weak" })]
    }
    const repoUrl = store.gitState.githubRepoUrl
    const iconColor = COMMIT_SCOPE_COLOR[store.gitScope]
    const entries = commits.slice(0, store.visible).map((commit) => {
      const commitUrl = repoUrl ? `${repoUrl}/commit/${commit.hash}` : null
      const canOpen = commitUrl && GITHUB_COMMIT_URL.test(commitUrl)
      const metaParts = [commit.author, formatCommitDate(commit.date)].filter(Boolean)
      if (commit.refs) metaParts.push(commit.refs)
      return ui.frame({
        key: `${store.gitScope}-${commit.hash}`,
        gap: 3,
        px: 10,
        py: 8,
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon("branch", { size: 14, color: iconColor }),
          canOpen
            ? ui.button({
                text: commit.subject,
                label: `${commit.subject}, ${commit.shortHash}`,
                help: `${commit.subject} (${commit.shortHash}) — open on GitHub`,
                minW: 0,
                variant: "ghost",
                onPress: view.Handler(() => {
                  if (GITHUB_COMMIT_URL.test(commitUrl)) {
                    openUrl(commitUrl)
                  }
                }),
              })
            : ui.text(commit.subject, { minW: 0, grow: 1, weight: "medium", wrap: true }),
        ]),
        ui.row({ gap: 6, pl: 20, align: "center", wrap: true }, [
          ui.text(commit.shortHash, { size: 12, mono: true, color: "text-weak" }),
          ui.text(`· ${metaParts.join(" · ")}`, { size: 12, color: "text-weak", wrap: true }),
        ]),
      ])
    })
    if (store.visible < commits.length) {
      entries.push(ui.button({
        key: "show-more-commits",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderCommitsHeader(count) {
    return ui.row({
      key: "git-commits-header",
      w: "full",
      gap: 6,
      px: 10,
      py: 5,
      align: "center",
      fill: "surface-1",
      border: "border-weak",
      borderSides: [1, 0, 0, 0],
    }, [
      ui.text("Commits", { size: 12, weight: "medium" }),
      ui.text(String(count), { size: 11, tabular: true, color: "text-weak" }),
    ])
  }

  function renderBranchPicker(view) {
    const branchesState = store.branchesState
    const branchesReady = branchesState.status === "ready"
    const busy = Boolean(store.branchAction?.busy)
    const localBranches = branchesReady ? (branchesState.local || []) : []
    const remoteBranches = branchesReady ? (branchesState.remote || []) : []
    const currentBranch = branchesReady ? (branchesState.currentBranch || "") : ""
    const options = [
      ...localBranches.map((branch) => ({
        value: `local:${branch.name}`,
        label: branch.name === currentBranch || branch.isCurrent ? `${branch.name} (current)` : branch.name,
      })),
      ...remoteBranches.map((branch) => ({
        value: `remote:${branch.name}`,
        label: `${branch.name} (remote)`,
      })),
    ]
    const placeholder = !branchesReady
      ? "Loading branches…"
      : branchesState.detached
        ? "HEAD (detached)"
        : branchesState.initial || options.length === 0
          ? "No branches yet"
          : "Select branch"
    return ui.select({
      key: "git-branch-picker",
      label: "Branch",
      help: "Switch branch for Status, Log, and Code",
      value: currentBranch ? `local:${currentBranch}` : "",
      placeholder,
      options,
      disabled: !branchesReady || busy || options.length === 0,
      onChange: view.Handler(({ value }) => {
        const separator = value.indexOf(":")
        if (separator <= 0) return
        const scope = value.slice(0, separator)
        const name = value.slice(separator + 1)
        if (scope !== "local" && scope !== "remote") return
        const branch = (scope === "local" ? localBranches : remoteBranches).find((item) => item.name === name)
        if (!branch || branch.isCurrent) {
          changed.Fire()
          return
        }
        services.checkoutBranch(branch)
      }),
    })
  }

  function renderGitMeta() {
    const gitState = store.gitState
    const isReady = gitState.status === "ready"
    if (!isReady && !gitState.fetchError) return []
    const branchLabel = gitState.branch || "HEAD (detached)"
    const syncText = isReady ? formatSyncSummary(gitState) : ""
    const remoteLabel = isReady
      ? (gitState.remoteRef || (gitState.remoteUsingAllRefs ? `${gitState.remoteName}/*` : gitState.remoteName || "none"))
      : ""
    return [
      ui.col({ w: "full", gap: 4, px: 10, py: 5, fill: "surface-1", border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ...(isReady
          ? [
              ui.row({ gap: 6, align: "center", wrap: true }, [
                ui.text(shortDirName(gitState.repoRoot), { size: 11, weight: "medium", color: "text-weak" }),
                ui.text("·", { size: 11, color: "text-weak" }),
                ui.text(branchLabel, { size: 11, mono: true, color: "text-weak" }),
                ...(remoteLabel ? [
                  ui.text("⇄", { size: 11, color: "text-weak" }),
                  ui.text(remoteLabel, { size: 11, mono: true, color: "text-weak" }),
                ] : []),
                ...(syncText ? [
                  ui.text(`· ${syncText}`, { size: 11, tabular: true, color: "text-weak" }),
                ] : []),
                ...(!gitState.hasUpstream && gitState.remoteRef ? [
                  ui.text("(no upstream)", { size: 11, color: "text-weak" }),
                ] : []),
              ]),
            ]
          : []),
        ...(gitState.fetchError
          ? renderCopyableError(ui, view, System, `Fetch failed: ${gitState.fetchError}`, { key: "git-fetch-error" })
          : []),
      ]),
    ]
  }

  return { renderCommitRows, renderCommitsHeader, renderGitMeta, renderBranchPicker }
}

module.exports = {
  createGitRenderers,
}
