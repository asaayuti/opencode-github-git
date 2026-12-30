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
  resolvePushRemoteName,
} = require("../utils")
const { classifyDiffLine } = require("../parsers")
const { suggestCommitMessage } = require("../commit-message")
const { renderCopyableError } = require("./error")

function shortenDisplayPath(rawPath, maxLength = 58) {
  const value = String(rawPath || "")
  if (value.length <= maxLength) return value
  const slash = value.lastIndexOf("/")
  const base = slash >= 0 ? value.slice(slash + 1) : value
  if (base.length >= maxLength - 4) return `…${value.slice(-(maxLength - 1))}`
  const prefixBudget = maxLength - base.length - 3
  const prefixSlice = value.slice(0, Math.max(0, prefixBudget))
  const prefixSlash = prefixSlice.lastIndexOf("/")
  const prefix = prefixSlash > 0 ? prefixSlice.slice(0, prefixSlash) : prefixSlice
  if (!prefix) return `…/${base}`
  return `${prefix}/…/${base}`
}

function createStatusRenderers(ctx) {
  const { ui, System, search, branchInput, stashInput, commitInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

  function renderDiffPreview(entry) {
    const diffState = store.diffState
    const frameProps = {
      key: `diff-${entry.key}`,
      mt: 4,
      ml: 18,
      px: 8,
      py: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 6,
    }
    if (diffState.key !== entry.key || diffState.status === "idle" || diffState.status === "loading") {
      return ui.frame(frameProps, [
        ui.text("Loading diff…", { size: 11, color: "text-weak" }),
      ])
    }
    if (diffState.status === "error") {
      return ui.frame(frameProps, [
        ...renderCopyableError(ui, view, System, `Could not load diff: ${diffState.message}`, { key: "status-diff-error" }),
      ])
    }
    if (diffState.note) {
      return ui.frame(frameProps, [
        ui.text(diffState.note, { size: 11, color: "text-weak", wrap: true }),
      ])
    }
    return ui.frame(frameProps, [
      ui.col({ w: "full", scrollX: true, shrink: true, minW: 0 }, [
        ui.col({ gap: 1 }, diffState.lines.map((line, index) => {
          const style = classifyDiffLine(line)
          return ui.text(line || " ", {
            key: `diff-line-${index}`,
            size: 11,
            mono: true,
            noWrap: true,
            selectable: true,
            ...(style.color ? { color: style.color } : {}),
            ...(style.weight ? { weight: style.weight } : {}),
          })
        })),
      ]),
      ...(diffState.truncated
        ? [
            ui.text(`… Diff truncated (showing first ${MAX_DIFF_LINES} lines).`, {
              pt: 4,
              size: 11,
              color: "text-weak",
            }),
          ]
        : []),
    ])
  }

  function renderStatusEntryRow(view, entry, groupLabel) {
    const meta = getStatusCodeMeta(entry.code, entry.group)
    const isExpanded = store.expandedDiffKey === entry.key
    const fullPath = entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path
    const displayPath = shortenDisplayPath(fullPath)
    const isStaged = entry.group === "staged"
    const busy = Boolean(store.gitAction?.busy)
    return ui.frame({
      key: entry.key,
      gap: 2,
      px: 10,
      py: 6,
      border: "border-weak",
      borderSides: [1, 0, 0, 0],
    }, [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.icon(isExpanded ? "chevron-down" : "chevron-right", { size: 13, color: "text-weak" }),
        ui.text(entry.code, {
          size: 11,
          mono: true,
          weight: "semibold",
          color: meta.color,
          noWrap: true,
        }),
        ui.button({
          text: displayPath,
          label: `${groupLabel}: ${fullPath} (${meta.label})`,
          help: isExpanded ? "Click to hide diff" : "Click to preview diff",
          minW: 0,
          shrink: true,
          variant: "ghost",
          onPress: view.Handler(() => services.toggleDiff(entry)),
        }),
        ui.spacer({ grow: 1 }),
        ...(entry.group === "unstaged" || entry.group === "untracked"
          ? [
              ui.iconButton({
                key: `discard-${entry.key}`,
                icon: entry.group === "untracked" ? "trash" : "arrow-undo-down",
                label: entry.group === "untracked" ? `Delete ${fullPath}` : `Discard changes to ${fullPath}`,
                help: entry.group === "untracked" ? "Delete untracked file" : "Discard unstaged changes",
                size: "small",
                variant: "ghost",
                disabled: busy,
                onPress: view.Handler(() => services.discardEntry(entry)),
              }),
            ]
          : []),
        ui.iconButton({
          key: isStaged ? `unstage-${entry.key}` : `stage-${entry.key}`,
          icon: isStaged ? "minus" : "plus",
          label: isStaged ? `Unstage ${fullPath}` : `Stage ${fullPath}`,
          help: isStaged ? "Unstage file" : "Stage file",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            if (isStaged) services.unstageEntry(entry)
            else services.stageEntry(entry)
          }),
        }),
      ]),
      ...(isExpanded ? [renderDiffPreview(entry)] : []),
    ])
  }

  function renderCommitBox(view) {
    const statusState = store.statusState
    if (statusState.status !== "ready") return []
    const activeRepoInfo = store.repoInfo?.directory === store.activeDir ? store.repoInfo : null
    const busy = Boolean(store.gitAction?.busy)
    const isSendingCommit = busy && store.gitAction?.kind === "commit"
    const isSendingPush = busy && store.gitAction?.kind === "push"
    const isSendingRelease = busy && store.gitAction?.kind === "release"
    const isRollingBack = busy && store.gitAction?.kind === "rollback-changes"
    const isGeneratingMessage = busy && store.gitAction?.kind === "generate-message"
    const stagedCount = statusState.groups?.staged?.length || 0
    const unstagedCount = statusState.groups?.unstaged?.length || 0
    const untrackedCount = statusState.groups?.untracked?.length || 0
    const conflictsCount = statusState.groups?.conflicts?.length || 0
    const totalChanges = stagedCount + unstagedCount + untrackedCount
    const localChangesCount = totalChanges + conflictsCount
    const commitMessage = String(commitInput?.Text?.() || "").trim()
    const suggestedMessage = suggestCommitMessage(statusState)
    const displayCommitMessage = commitMessage || suggestedMessage
    const previewSource = displayCommitMessage.replace(/\s+/g, " ").trim()
    const commitMessagePreview = previewSource.length > 80
      ? `${previewSource.slice(0, 77)}…`
      : previewSource
    const messageLineCount = commitMessage
      ? commitMessage
          .split("\n")
          .reduce((total, line) => total + Math.max(1, Math.ceil(String(line || "").length / 64)), 0)
      : 1
    const messageFieldMinH = Math.min(260, Math.max(40, messageLineCount * 20 + 16))
    const canCommit = !busy && conflictsCount === 0 && stagedCount > 0 && Boolean(commitMessage)
    const canRollbackChanges = !busy && !statusState.initial && localChangesCount > 0
    const rollbackChangesHelp = statusState.initial
      ? "No commits yet — nothing to roll back to"
      : localChangesCount === 0
        ? "No local changes to roll back"
        : `Discard all local changes (${localChangesCount} ${localChangesCount === 1 ? "entry" : "entries"}: staged, unstaged, untracked, and conflicts) and reset to HEAD`
    const aheadCount = statusState.aheadBehind?.ahead || 0
    const hasUpstream = Boolean(statusState.upstream)
    const pushRemoteName = resolvePushRemoteName(statusState, activeRepoInfo)
    const upstreamRemote = statusState.upstream ? statusState.upstream.slice(0, statusState.upstream.indexOf("/")) : ""
    const upToDate = hasUpstream &&
      Boolean(statusState.aheadBehind) &&
      aheadCount === 0 &&
      (!pushRemoteName || pushRemoteName === upstreamRemote)
    const canPush = !busy &&
      !statusState.initial &&
      !statusState.detached &&
      Boolean(statusState.branch) &&
      Boolean(pushRemoteName) &&
      conflictsCount === 0 &&
      (!upToDate || stagedCount > 0) &&
      (stagedCount === 0 || Boolean(commitMessage))
    const showRelease = Boolean(activeRepoInfo?.hasPluginToml)
    const currentReleaseVersion = showRelease
      ? (activeRepoInfo.pluginVersion || activeRepoInfo.projectVersion)
      : ""
    const hasValidReleaseVersion = showRelease && isSemverVersion(currentReleaseVersion)
    const hasChangesSinceTag = showRelease
      ? (!activeRepoInfo.latestTag || activeRepoInfo.commitsSinceTag === null || activeRepoInfo.commitsSinceTag > 0 || totalChanges > 0)
      : false
    const canRelease = showRelease &&
      !busy &&
      conflictsCount === 0 &&
      !statusState.initial &&
      !statusState.detached &&
      Boolean(statusState.branch) &&
      Boolean(statusState.remoteName) &&
      hasValidReleaseVersion &&
      totalChanges === 0 &&
      hasChangesSinceTag
    const releaseHelp = !showRelease
      ? "Release is only available in OpenCode plugin repositories with plugin.toml"
      : conflictsCount > 0
        ? "Resolve conflicts before releasing"
        : statusState.initial
          ? "No commits yet"
          : statusState.detached || !statusState.branch
            ? "Cannot release from a detached HEAD"
            : !statusState.remoteName
              ? "No Git remote configured"
              : !hasValidReleaseVersion
                ? "Could not determine a valid SemVer version"
                : totalChanges > 0
                  ? "Commit or stash local changes before releasing"
                  : !hasChangesSinceTag
                    ? `No changes since ${activeRepoInfo.latestTag}`
                    : `Release the next version (current ${formatVersionLabel(currentReleaseVersion)}): update version/changelog, commit, tag, push, and publish GitHub Release`
    const pushLabel = isSendingPush
      ? "Pushing…"
      : aheadCount > 0
        ? `Push ${aheadCount}`
        : "Push"
    const pushHelp = conflictsCount > 0
      ? "Resolve conflicts before pushing"
      : statusState.initial
        ? "No commits to push yet"
        : statusState.detached || !statusState.branch
          ? "Cannot push from a detached HEAD"
          : !pushRemoteName
            ? "No Git remote configured"
            : stagedCount > 0 && !commitMessage
              ? "Enter a commit message before committing and pushing staged changes"
              : stagedCount > 0
                ? hasUpstream
                  ? pushRemoteName === upstreamRemote
                    ? `Commit ${stagedCount} staged ${stagedCount === 1 ? "file" : "files"} then push to ${statusState.upstream}`
                    : `Commit ${stagedCount} staged ${stagedCount === 1 ? "file" : "files"} then push to ${pushRemoteName}/${statusState.branch}`
                  : `Commit ${stagedCount} staged ${stagedCount === 1 ? "file" : "files"} then push and set upstream ${pushRemoteName}/${statusState.branch}`
                : upToDate
                  ? "Already up to date with upstream"
                  : hasUpstream
                    ? pushRemoteName === upstreamRemote
                      ? `Push to ${statusState.upstream}`
                      : `Push to ${pushRemoteName}`
                    : `Push and set upstream ${pushRemoteName}/${statusState.branch}`
    const canGenerateMessage = !busy && conflictsCount === 0 && Boolean(suggestedMessage)
    const generateMessageHelp = isGeneratingMessage
      ? "Generating commit message from staged changes…"
      : conflictsCount > 0
        ? "Resolve conflicts before generating a commit message"
        : !suggestedMessage
          ? "No staged changes to summarize"
          : commitMessage
            ? "Replace the current input with a commit message generated from the staged diff"
            : "Generate a commit message from the staged diff"
    const commitHelp = conflictsCount > 0
      ? "Resolve conflicts before committing"
      : stagedCount === 0
        ? (unstagedCount + untrackedCount > 0 ? "Stage changes before committing" : "No staged changes to commit")
        : !commitMessage
          ? "Enter a commit message or click Generate message"
          : `Commit ${stagedCount} staged ${stagedCount === 1 ? "file" : "files"} with message: ${commitMessagePreview}`
    const lastCommitPushed = Boolean(statusState.lastCommitPushed)
    const hasParentCommit = statusState.hasParentCommit !== false
    const canUndoCommit = !busy &&
      conflictsCount === 0 &&
      !statusState.initial &&
      hasParentCommit &&
      !lastCommitPushed
    const undoCommitHelp = conflictsCount > 0
      ? "Resolve conflicts before undoing a commit"
      : statusState.initial
        ? "No commits yet"
        : !hasParentCommit
          ? "Cannot undo the first commit of the repository"
          : lastCommitPushed
            ? "Last commit is already pushed to a remote branch"
            : "Undo the last commit (git reset --soft HEAD~1); changes return to Staged"
    const summaryText = conflictsCount > 0
      ? `${conflictsCount} ${conflictsCount === 1 ? "conflict" : "conflicts"}`
      : stagedCount > 0
        ? `${stagedCount} staged`
        : unstagedCount > 0
          ? `${unstagedCount} unstaged`
          : untrackedCount > 0
            ? `${untrackedCount} untracked`
            : aheadCount > 0
              ? `${aheadCount} ahead`
              : "Ready"
    const discardableCount = unstagedCount + untrackedCount
    const stageableCount = discardableCount + conflictsCount
    return [
      ui.col({
        key: "status-commit-box",
        w: "full",
        gap: 4,
        px: 8,
        py: 6,
        fill: "surface-1",
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.row({ key: "commit-message-row", w: "full", gap: 6, align: "center", wrap: true }, [
          ui.field({
            key: "commit-message",
            editor: commitInput,
            w: "full",
            grow: 1,
            minW: 160,
            minH: messageFieldMinH,
            multiline: true,
            label: "Commit message",
            placeholder: suggestedMessage
              ? `Type a commit message, or generate: ${suggestedMessage}`
              : "Type a commit message",
            icon: "check",
            onSubmit: view.Handler(() => services.commitChanges()),
          }),
          ui.button({
            key: "commit-message-generate",
            text: isGeneratingMessage ? "Generating…" : "Generate message",
            size: "small",
            variant: "ghost",
            loading: isGeneratingMessage,
            disabled: !canGenerateMessage,
            help: generateMessageHelp,
            onPress: view.Handler(services.fillCommitMessage),
          }),
        ]),
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text(summaryText, { size: 11, color: "text-weak", tabular: true }),
          ui.spacer({ grow: 1 }),
          ui.button({
            key: "status-discard-all",
            text: "Discard all",
            icon: "arrow-undo-down",
            size: "small",
            variant: "ghost",
            disabled: busy || discardableCount === 0,
            help: discardableCount > 0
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
            disabled: busy || stageableCount === 0,
            help: stageableCount > 0
              ? "Stage all changes (git add -A)"
              : "No changes to stage",
            onPress: view.Handler(services.stageAll),
          }),
          ui.button({
            key: "status-unstage-all",
            text: "Unstage all",
            icon: "minus",
            size: "small",
            variant: "ghost",
            disabled: busy || stagedCount === 0,
            help: stagedCount > 0
              ? "Unstage all staged changes"
              : "No staged changes to unstage",
            onPress: view.Handler(services.unstageAll),
          }),
          ui.button({
            key: "commit-submit",
            text: isSendingCommit ? "Committing…" : "Commit",
            icon: "check",
            size: "small",
            variant: "neutral",
            loading: isSendingCommit,
            disabled: !canCommit,
            help: commitHelp,
            onPress: view.Handler(services.commitChanges),
          }),
          ui.button({
            key: "git-undo-commit",
            text: "Undo last commit",
            icon: "arrow-undo-down",
            size: "small",
            variant: "ghost",
            disabled: !canUndoCommit,
            help: undoCommitHelp,
            onPress: view.Handler(services.undoLastCommit),
          }),
          ui.button({
            key: "git-rollback-changes",
            text: isRollingBack ? "Rolling back…" : "Rollback",
            icon: "arrow-undo-down",
            size: "small",
            variant: "ghost",
            loading: isRollingBack,
            disabled: !canRollbackChanges,
            help: rollbackChangesHelp,
            onPress: view.Handler(services.rollbackLocalChanges),
          }),
          ui.button({
            key: "git-push",
            text: pushLabel,
            icon: "arrow-up",
            size: "small",
            variant: "ghost",
            loading: isSendingPush,
            disabled: !canPush,
            help: pushHelp,
            onPress: view.Handler(services.pushChanges),
          }),
          ui.button({
            key: "plugin-release",
            text: isSendingRelease ? "Releasing…" : "Release",
            icon: "cloud-upload",
            size: "small",
            variant: "ghost",
            loading: isSendingRelease,
            disabled: !canRelease,
            help: releaseHelp,
            onPress: view.Handler(services.releasePlugin),
          }),
        ]),
        ...(store.gitAction?.error
          ? renderCopyableError(ui, view, System, store.gitAction.error, { key: "git-action-error" })
          : []),
        ...(store.gitAction?.message
          ? [
              ui.text(store.gitAction.message, {
                key: "git-action-message",
                size: 11,
                color: busy ? "text-weak" : "#3fb950",
                wrap: true,
              }),
            ]
          : []),
      ]),
    ]
  }

  function renderStatusRows(view, groupedEntries) {
    const hasQuery = Boolean(search.Text().trim())
    const totalMatches = STATUS_GROUPS.reduce((sum, { id }) => sum + groupedEntries[id].length, 0)
    if (totalMatches === 0) {
      if (hasQuery) {
        return [ui.text("No matching files.", { px: 10, py: 10, color: "text-weak" })]
      }
      if (store.statusScope === "all") {
        return [ui.text("Working tree is clean.", { px: 10, py: 10, color: "text-weak" })]
      }
      const scopeLabel = STATUS_SCOPES.find((s) => s.id === store.statusScope)?.label?.toLowerCase() || store.statusScope
      return [ui.text(`No ${scopeLabel} files.`, { px: 10, py: 10, color: "text-weak" })]
    }

    const entries = []
    let remaining = store.visible
    const isAllScope = store.statusScope === "all"
    const isGroupCollapsed = (id) => isAllScope && Boolean(store.collapsedStatusGroups?.[id])
    const toggleGroup = (id) => {
      store.collapsedStatusGroups = {
        ...(store.collapsedStatusGroups || {}),
        [id]: !store.collapsedStatusGroups?.[id],
      }
      changed.Fire()
    }
    const groupsToRender = isAllScope
      ? STATUS_GROUPS.filter(({ id }) => groupedEntries[id].length > 0)
      : STATUS_GROUPS.filter(({ id }) => id === store.statusScope)
    const expandableMatches = groupsToRender.reduce((sum, { id }) => {
      return sum + (isGroupCollapsed(id) ? 0 : groupedEntries[id].length)
    }, 0)

    for (const { id, label } of groupsToRender) {
      const items = groupedEntries[id]
      if (items.length === 0) continue
      const collapsed = isGroupCollapsed(id)
      if (!collapsed && remaining <= 0) continue
      if (isAllScope) {
        entries.push(ui.row({
          key: `status-group-${id}`,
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
            key: `status-group-toggle-${id}`,
            text: label,
            label: `${label} (${items.length})`,
            help: collapsed ? `Show ${label} files` : `Minimize ${label} files`,
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => toggleGroup(id)),
          }),
          ui.text(String(items.length), { size: 11, tabular: true, color: "text-weak" }),
        ]))
      }
      if (collapsed) continue
      const slice = items.slice(0, remaining)
      remaining -= slice.length
      for (const entry of slice) {
        entries.push(renderStatusEntryRow(view, entry, label))
      }
    }

    if (store.visible < expandableMatches) {
      entries.push(ui.button({
        key: "show-more-status",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderStatusMeta() {
    const statusState = store.statusState
    if (statusState.status !== "ready") return []
    const branchLabel = statusState.detached
      ? "HEAD (detached)"
      : statusState.branch || "HEAD"
    const syncText = formatStatusSyncSummary(statusState)
    const stateText = statusState.totalCount === 0
      ? "Clean"
      : `${statusState.totalCount} ${statusState.totalCount === 1 ? "change" : "changes"}`
    return [
      ui.col({ w: "full", gap: 4, px: 10, py: 5, fill: "surface-1", border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ gap: 6, align: "center", wrap: true }, [
          ui.text(shortDirName(statusState.repoRoot), { size: 11, weight: "medium", color: "text-weak" }),
          ui.text("·", { size: 11, color: "text-weak" }),
          ui.text(branchLabel, { size: 11, mono: true, color: "text-weak" }),
          ...(statusState.upstream ? [
            ui.text("⇄", { size: 11, color: "text-weak" }),
            ui.text(statusState.upstream, { size: 11, mono: true, color: "text-weak" }),
          ] : []),
          ...(syncText ? [
            ui.text(`· ${syncText}`, { size: 11, tabular: true, color: "text-weak" }),
          ] : []),
          ui.text(`· ${stateText}`, {
            size: 11,
            tabular: true,
            color: statusState.totalCount === 0 ? "#3fb950" : "text-weak",
          }),
          ...(statusState.initial ? [
            ui.text("(no commits yet)", { size: 11, color: "text-weak" }),
          ] : []),
        ]),
      ]),
    ]
  }

  return { renderDiffPreview, renderStatusEntryRow, renderCommitBox, renderStatusRows, renderStatusMeta }
}

module.exports = {
  createStatusRenderers,
}
