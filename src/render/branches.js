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
  MAIN_BRANCH,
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

function createBranchRenderers(ctx) {
  const { ui, System, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

  function renderBranchesSection(view, branchBuckets) {
    const branchesState = store.branchesState
    const branchesReady = branchesState.status === "ready"
    const collapsed = Boolean(store.branchesSectionCollapsed)
    const total = branchesReady ? (branchBuckets?.all?.length || 0) : null
    const entries = [
      ui.row({
        key: "log-branches-header",
        w: "full",
        gap: 6,
        px: 10,
        py: 5,
        align: "center",
        fill: "surface-1",
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.icon(collapsed ? "chevron-right" : "chevron-down", { size: 13, color: "text-weak" }),
        ui.button({
          key: "log-branches-toggle",
          text: "Branches",
          label: total !== null ? `Branches (${total})` : "Branches",
          help: collapsed ? "Show branches" : "Hide branches",
          minW: 0,
          variant: "ghost",
          onPress: view.Handler(() => {
            store.branchesSectionCollapsed = !collapsed
            changed.Fire()
          }),
        }),
        ...(total !== null
          ? [ui.text(String(total), { size: 11, tabular: true, color: "text-weak" })]
          : []),
      ]),
    ]
    if (collapsed) return entries
    if (branchesState.status === "no-workspace") {
      entries.push(ui.text("Open a workspace folder to manage branches.", { px: 10, py: 10, color: "text-weak" }))
      return entries
    }
    if (branchesState.status === "idle" || branchesState.status === "loading") {
      entries.push(ui.text("Loading branches…", { px: 10, py: 10, color: "text-weak" }))
      return entries
    }
    if (branchesState.status === "error") {
      entries.push(ui.text("Could not load Git branches.", { px: 10, pt: 10 }))
      entries.push(...renderCopyableError(ui, view, System, branchesState.message, { key: "branches-error", px: 10, pb: 10, color: "text-weak" }))
      return entries
    }
    entries.push(ui.row({
      key: "log-branches-scopes",
      w: "full",
      gap: 4,
      px: 6,
      py: 6,
      align: "center",
      fill: "surface-1",
      wrap: true,
    }, BRANCHES_SCOPES.map(({ id, label }) => {
      const count = branchBuckets?.[id]?.length || 0
      return ui.button({
        key: `log-branches-scope-${id}`,
        text: `${label}  ${count}`,
        pressed: store.branchesScope === id,
        variant: store.branchesScope === id ? "neutral" : "ghost-muted",
        onPress: view.Handler(() => {
          store.branchesScope = id
          resetVisible()
        }),
      })
    })))
    entries.push(...renderCreateBranchBar(view))
    entries.push(...renderBranchRows(view, branchBuckets?.[store.branchesScope] || branchBuckets?.all || []))
    return entries
  }

  function renderCreateBranchBar(view) {
    const branchesState = store.branchesState
    if (branchesState.status !== "ready") return []
    const busy = Boolean(store.branchAction?.busy)
    const rawName = (branchInput?.Text?.() || "").trim()
    const canCreate = !busy && rawName.length > 0 && isValidBranchName(rawName)
    return [
      ui.col({ w: "full", gap: 4, px: 8, py: 6, fill: "surface-1", border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.field({
            key: "branch-new-name",
            editor: branchInput,
            w: "full",
            grow: 1,
            minW: 0,
            label: "New branch name",
            placeholder: "New branch name (from HEAD)",
            icon: "branch",
            clearable: rawName !== "",
            onSubmit: view.Handler(() => services.createBranch()),
          }),
          ui.button({
            key: "branch-create",
            text: busy ? "Working…" : "Create",
            icon: "plus",
            size: "small",
            variant: canCreate ? "neutral" : "ghost-muted",
            disabled: !canCreate,
            help: !rawName
              ? "Enter a branch name"
              : !isValidBranchName(rawName)
                ? "Invalid branch name"
                : `Create and switch to "${rawName}"`,
            onPress: view.Handler(() => services.createBranch()),
          }),
        ]),
      ]),
    ]
  }

  function renderBranchRows(view, branches) {
    if (branches.length === 0) {
      let emptyText = "No matching branches."
      if (!search.Text().trim()) {
        if (store.branchesScope === "local") emptyText = "No local branches found."
        else if (store.branchesScope === "remote") emptyText = "No remote branches found."
        else emptyText = "No branches yet."
      }
      return [ui.text(emptyText, { px: 10, py: 10, color: "text-weak" })]
    }
    const busy = Boolean(store.branchAction?.busy)
    const visibleBranches = store.branchesVisible ?? store.visible
    const entries = branches.slice(0, visibleBranches).map((branch) => {
      const isRemote = branch.scope === "remote"
      const iconColor = branch.isCurrent
        ? "#3fb950"
        : isRemote
          ? "#58a6ff"
          : "text-weak"
      const trackText = formatBranchTrack(branch.track)
      const metaParts = []
      if (branch.hash) metaParts.push(branch.hash)
      if (branch.date) metaParts.push(formatCommitDate(branch.date))
      if (branch.upstream) metaParts.push(`→ ${branch.upstream}`)
      if (trackText) metaParts.push(trackText)
      if (branch.subject) metaParts.push(branch.subject)
      const switchLabel = isRemote ? "Checkout" : "Switch"
      const switchHelp = isRemote
        ? `Check out "${branch.shortRemoteBranch || branch.name}" tracking ${branch.name}`
        : `Switch to branch "${branch.name}"`
      return ui.frame({
        key: `branch-${branch.scope}-${branch.name}`,
        gap: 3,
        px: 10,
        py: 8,
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon("branch", { size: 14, color: iconColor }),
          ui.text(branch.name, {
            size: 13,
            mono: true,
            weight: branch.isCurrent ? "semibold" : undefined,
            grow: 1,
            minW: 0,
            truncate: true,
          }),
          ...(branch.isCurrent
            ? [
                ui.frame({
                  key: `branch-current-${branch.name}`,
                  px: 6,
                  py: 1,
                  radius: 10,
                  border: "#3fb950",
                  borderWidth: 1,
                }, [
                  ui.text("Current", { size: 11, color: "#3fb950", noWrap: true }),
                ]),
              ]
            : []),
          ...(isRemote
            ? [
                ui.frame({
                  key: `branch-remote-${branch.name}`,
                  px: 6,
                  py: 1,
                  radius: 10,
                  border: "#58a6ff",
                  borderWidth: 1,
                }, [
                  ui.text("Remote", { size: 11, color: "#58a6ff", noWrap: true }),
                ]),
              ]
            : []),
          ...(!branch.isCurrent
            ? [
                ui.button({
                  key: `branch-switch-${branch.scope}-${branch.name}`,
                  text: switchLabel,
                  size: "small",
                  variant: "ghost",
                  disabled: busy,
                  help: switchHelp,
                  onPress: view.Handler(() => services.checkoutBranch(branch)),
                }),
              ]
            : []),
          ...(!isRemote
            ? [
                ui.button({
                  key: `branch-upstream-${branch.name}`,
                  text: "Set upstream",
                  size: "small",
                  variant: "ghost",
                  disabled: busy,
                  help: branch.upstream
                    ? `Change upstream of "${branch.name}" (currently ${branch.upstream})`
                    : `Set upstream remote-tracking branch for "${branch.name}"`,
                  onPress: view.Handler(() => {
                    store.upstreamPickerBranch = store.upstreamPickerBranch === branch.name ? null : branch.name
                    changed.Fire()
                  }),
                }),
              ]
            : []),
          ...(!isRemote && !branch.isCurrent
            ? [
                ui.iconButton({
                  key: `branch-delete-${branch.name}`,
                  icon: "trash",
                  size: "small",
                  variant: "ghost",
                  label: `Delete local branch ${branch.name}`,
                  help: `Delete local branch "${branch.name}"`,
                  disabled: busy,
                  onPress: view.Handler(() => services.deleteBranch(branch)),
                }),
              ]
            : []),
        ]),
        ...(metaParts.length > 0
          ? [
              ui.text(metaParts.join(" · "), {
                pl: 20,
                size: 12,
                color: "text-weak",
                truncate: true,
              }),
            ]
          : []),
        ...(!isRemote && store.upstreamPickerBranch === branch.name
          ? [
              renderUpstreamPicker(view, branch, busy),
            ]
          : []),
      ])
    })
    if (visibleBranches < branches.length) {
      entries.push(ui.button({
        key: "show-more-branches",
        text: "Show more",
        onPress: view.Handler(() => {
          store.branchesVisible = visibleBranches + PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderUpstreamPicker(view, branch, busy) {
    const remoteBranches = (store.branchesState.remote || [])
      .map((item) => item.name)
      .filter(Boolean)
    const options = remoteBranches.map((name) => ({ value: name, label: name }))
    return ui.select({
      key: `branch-upstream-picker-${branch.name}`,
      label: `Set upstream for ${branch.name}`,
      help: "Choose a remote-tracking branch, e.g. fork/main",
      value: branch.upstream || "",
      placeholder: options.length > 0 ? "Select remote-tracking branch" : "No remote-tracking branches (fetch first)",
      options,
      disabled: busy || options.length === 0,
      onChange: view.Handler(({ value }) => {
        store.upstreamPickerBranch = null
        services.setUpstream(branch, value)
      }),
    })
  }

  function branchesUnavailableHelp(state) {
    if (state.status === "no-workspace") return "Open a workspace folder to manage branches"
    if (state.status === "error") return "Could not load branches"
    if (state.status !== "ready") return "Branches are still loading"
    return ""
  }

  function renderBranchHeaderActions(view) {
    const state = store.branchesState
    const busy = Boolean(store.branchAction?.busy)
    const ready = state.status === "ready"
    const unavailableHelp = branchesUnavailableHelp(state)
    const currentBranch = ready && !state.detached ? String(state.currentBranch || "").trim() : ""
    const branch = currentBranch && currentBranch !== MAIN_BRANCH ? currentBranch : ""
    const createHelp = busy
      ? "Branch action in progress"
      : !ready
        ? unavailableHelp
        : state.initial
          ? "No commits yet — create a branch after the first commit"
          : "Create a new branch from HEAD and switch to it"
    const mergeHelp = busy
      ? "Branch action in progress"
      : !ready
        ? unavailableHelp
        : state.initial
          ? "No commits yet — nothing to merge"
          : state.detached
            ? "Cannot merge from a detached HEAD"
            : !currentBranch
              ? "No active branch to merge"
              : currentBranch === MAIN_BRANCH
                ? `Already on "${MAIN_BRANCH}"`
                : `Switch to "${MAIN_BRANCH}" and merge "${branch}" into it (with confirmation); not pushed`
    const deleteHelp = busy
      ? "Branch action in progress"
      : !ready
        ? unavailableHelp
        : state.initial
          ? "No commits yet — no branch to delete"
          : state.detached
            ? "Cannot delete a branch from a detached HEAD"
            : !currentBranch
              ? "No active branch to delete"
              : currentBranch === MAIN_BRANCH
                ? `Cannot delete the "${MAIN_BRANCH}" branch`
                : `Switch to "${MAIN_BRANCH}" and delete active branch "${branch}" (with confirmation)`
    return [
      ui.button({
        key: "branch-create-header",
        text: "New branch",
        icon: "plus",
        size: "small",
        variant: "ghost",
        disabled: busy || !ready || Boolean(state.initial),
        help: createHelp,
        onPress: view.Handler(services.promptCreateBranch),
      }),
      ui.button({
        key: "branch-merge-master",
        text: "Merge to master",
        size: "small",
        variant: "ghost",
        disabled: busy || !branch,
        help: mergeHelp,
        onPress: view.Handler(services.mergeToMaster),
      }),
      ui.button({
        key: "branch-delete-active",
        text: "Delete branch",
        icon: "trash",
        size: "small",
        variant: "ghost",
        disabled: busy || !branch,
        help: deleteHelp,
        onPress: view.Handler(services.deleteActiveBranch),
      }),
    ]
  }

  return { renderBranchesSection, renderCreateBranchBar, renderBranchRows, renderBranchHeaderActions }
}

module.exports = {
  createBranchRenderers,
}
