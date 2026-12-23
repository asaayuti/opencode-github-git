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
} = require("./constants")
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
} = require("./utils")
const { classifyDiffLine } = require("./parsers")

function createRenderer({ ui, System, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange }) {
  function renderRows(view, rows) {
    if (rows.length === 0) {
      return [ui.text(`No matching ${store.selectedTab} pull requests.`, { px: 10, py: 10 })]
    }
    const entries = rows.slice(0, store.visible).map((pr) => {
      const isDraft = pr.state === "open" && Boolean(pr.isDraft)
      const status = isDraft ? PR_STATUS.draft : PR_STATUS[pr.state]
      const id = `${pr.repository.nameWithOwner}#${pr.number}`
      const author = pr.author?.login || "Unknown author"
      return ui.frame({ key: id, gap: 3, px: 10, py: 8, border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon("review", { size: 15, color: status.color }),
          ui.button({
            text: pr.title,
            label: `${pr.title}, ${id}${isDraft ? ", Draft" : ""}`,
            help: pr.title,
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => {
              if (GITHUB_PR_URL.test(pr.url)) {
                System.OpenExternal(pr.url)
              }
            }),
          }),
          ...(isDraft
            ? [
                ui.frame({
                  key: `${id}-draft`,
                  px: 6,
                  py: 1,
                  radius: 10,
                  border: "border-weak",
                  borderWidth: 1,
                }, [
                  ui.text("Draft", { size: 11, color: "text-weak", noWrap: true }),
                ]),
              ]
            : []),
        ]),
        ui.text(`${id} · ${author} · ${status.label} · Updated ${pr.updatedAt.slice(0, 10)}`, {
          pl: 21, size: 12, color: "text-weak", wrap: true,
        }),
      ])
    })
    if (store.visible < rows.length) {
      entries.push(ui.button({
        key: "show-more",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderIssueRows(view, rows) {
    if (rows.length === 0) {
      return [ui.text(`No matching ${store.issueScope} issues.`, { px: 10, py: 10 })]
    }
    const entries = rows.slice(0, store.visible).map((issue) => {
      const status = ISSUE_STATUS[issue.state] || ISSUE_STATUS.open
      const id = `${issue.repository.nameWithOwner}#${issue.number}`
      const author = issue.author?.login || "Unknown author"
      const comments = Number.isFinite(issue.commentsCount) ? issue.commentsCount : 0
      const commentsLabel = `${comments} ${comments === 1 ? "comment" : "comments"}`
      const updated = issue.updatedAt ? issue.updatedAt.slice(0, 10) : ""
      const metaParts = [id, author, status.label, commentsLabel]
      if (updated) metaParts.push(`Updated ${updated}`)
      const labels = Array.isArray(issue.labels)
        ? issue.labels.filter((label) => label && label.name)
        : []
      const shownLabels = labels.slice(0, MAX_ISSUE_LABELS)
      const extraLabelCount = labels.length - shownLabels.length
      return ui.frame({ key: `issue-${id}`, gap: 3, px: 10, py: 8, border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon(status.icon, { size: 15, color: status.color }),
          ui.button({
            text: issue.title,
            label: `${issue.title}, ${id}`,
            help: issue.title,
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => {
              if (GITHUB_ISSUE_URL.test(issue.url)) {
                System.OpenExternal(issue.url)
              }
            }),
          }),
        ]),
        ui.text(metaParts.join(" · "), {
          pl: 21, size: 12, color: "text-weak", wrap: true,
        }),
        ...(shownLabels.length > 0
          ? [
              ui.row({ gap: 4, pl: 21, align: "center", wrap: true }, [
                ...shownLabels.map((label, index) => {
                  const color = normalizeIssueLabelColor(label.color)
                  return ui.frame({
                    key: `issue-${id}-label-${index}`,
                    px: 6,
                    py: 1,
                    radius: 10,
                    border: color || "border-weak",
                    borderWidth: 1,
                  }, [
                    ui.text(label.name, { size: 11, color: "text-weak", noWrap: true }),
                  ])
                }),
                ...(extraLabelCount > 0
                  ? [ui.text(`+${extraLabelCount}`, { size: 11, color: "text-weak" })]
                  : []),
              ]),
            ]
          : []),
      ])
    })
    if (store.visible < rows.length) {
      entries.push(ui.button({
        key: "show-more-issues",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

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
                    System.OpenExternal(commitUrl)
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
          ? [ui.text(`Fetch failed: ${gitState.fetchError}`, { size: 11, color: "#f85149", wrap: true })]
          : []),
      ]),
    ]
  }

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
        ui.text(`Could not load diff: ${diffState.message}`, { size: 11, color: "#f85149", wrap: true }),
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
    const displayPath = entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path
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
      ui.row({ gap: 6, align: "center" }, [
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
          label: `${groupLabel}: ${displayPath} (${meta.label})`,
          help: isExpanded ? "Click to hide diff" : "Click to preview diff",
          minW: 0,
          variant: "ghost",
          onPress: view.Handler(() => services.toggleDiff(entry)),
        }),
        ui.spacer({ grow: 1 }),
        ...(entry.group === "unstaged" || entry.group === "untracked"
          ? [
              ui.iconButton({
                key: `discard-${entry.key}`,
                icon: entry.group === "untracked" ? "trash" : "arrow-undo-down",
                label: entry.group === "untracked" ? `Delete ${displayPath}` : `Discard changes to ${displayPath}`,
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
          label: isStaged ? `Unstage ${displayPath}` : `Stage ${displayPath}`,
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
    const stagedCount = statusState.groups?.staged?.length || 0
    const unstagedCount = statusState.groups?.unstaged?.length || 0
    const untrackedCount = statusState.groups?.untracked?.length || 0
    const conflictsCount = statusState.groups?.conflicts?.length || 0
    const totalChanges = stagedCount + unstagedCount + untrackedCount
    const commitChangesCount = stagedCount + unstagedCount
    const canCommit = !busy && conflictsCount === 0 && commitChangesCount > 0
    const aheadCount = statusState.aheadBehind?.ahead || 0
    const hasUpstream = Boolean(statusState.upstream)
    const upToDate = hasUpstream && Boolean(statusState.aheadBehind) && aheadCount === 0
    const canPush = !busy &&
      !statusState.initial &&
      !statusState.detached &&
      Boolean(statusState.branch) &&
      Boolean(statusState.remoteName) &&
      !upToDate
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
      hasChangesSinceTag
    const releaseHelp = conflictsCount > 0
      ? "Resolve conflicts before releasing"
      : statusState.initial
        ? "No commits yet"
        : statusState.detached || !statusState.branch
          ? "Cannot release from a detached HEAD"
          : !statusState.remoteName
            ? "No Git remote configured"
            : !hasValidReleaseVersion
              ? "Could not determine a valid SemVer version"
              : !hasChangesSinceTag
                ? `No changes since ${activeRepoInfo.latestTag}`
                : `Send release prompt for ${formatVersionLabel(currentReleaseVersion)} (SemVer, changelog, tag, release, update; no extra confirmation)`
    const pushLabel = isSendingPush
      ? "Sending…"
      : aheadCount > 0
        ? `Push ↑${aheadCount}`
        : "Push"
    const pushHelp = statusState.initial
      ? "No commits to push yet"
      : statusState.detached || !statusState.branch
        ? "Cannot push from a detached HEAD"
        : !statusState.remoteName
          ? "No Git remote configured"
          : upToDate
            ? "Already up to date with upstream"
            : hasUpstream
              ? `Send push prompt to session (${statusState.upstream})`
              : `Send push prompt to session (set upstream ${statusState.remoteName}/${statusState.branch})`
    const commitHelp = conflictsCount > 0
      ? "Resolve conflicts before committing"
      : commitChangesCount === 0
        ? "No changes to commit"
        : stagedCount > 0
          ? `Send commit prompt for ${stagedCount} staged ${stagedCount === 1 ? "file" : "files"}`
          : `Send commit prompt for ${commitChangesCount} ${commitChangesCount === 1 ? "change" : "changes"}`
    const canUndoCommit = !busy && conflictsCount === 0 && !statusState.initial
    const undoCommitHelp = conflictsCount > 0
      ? "Resolve conflicts before undoing a commit"
      : statusState.initial
        ? "No commits yet"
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
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text(summaryText, { size: 11, color: "text-weak", tabular: true }),
          ui.spacer({ grow: 1 }),
          ui.button({
            key: "commit-submit",
            text: isSendingCommit ? "Sending…" : "Commit",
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
            text: "Undo commit",
            icon: "arrow-undo-down",
            size: "small",
            variant: "ghost",
            disabled: !canUndoCommit,
            help: undoCommitHelp,
            onPress: view.Handler(services.undoLastCommit),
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
          ...(showRelease
            ? [
                ui.button({
                  key: "plugin-release",
                  text: isSendingRelease ? "Sending…" : "Release",
                  icon: "cloud-upload",
                  size: "small",
                  variant: "ghost",
                  loading: isSendingRelease,
                  disabled: !canRelease,
                  help: releaseHelp,
                  onPress: view.Handler(services.releasePlugin),
                }),
              ]
            : []),
        ]),
        ...(store.gitAction?.error
          ? [ui.text(store.gitAction.error, { key: "git-action-error", size: 11, color: "#f85149", wrap: true })]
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
    const groupsToRender = store.statusScope === "all"
      ? STATUS_GROUPS.filter(({ id }) => groupedEntries[id].length > 0)
      : STATUS_GROUPS.filter(({ id }) => id === store.statusScope)

    for (const { id, label } of groupsToRender) {
      const items = groupedEntries[id]
      if (items.length === 0 || remaining <= 0) continue
      if (store.statusScope === "all") {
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
          ui.text(label, { size: 11, weight: "semibold", color: "text-weak" }),
          ui.text(String(items.length), { size: 11, tabular: true, color: "text-weak" }),
        ]))
      }
      const slice = items.slice(0, remaining)
      remaining -= slice.length
      for (const entry of slice) {
        entries.push(renderStatusEntryRow(view, entry, label))
      }
    }

    if (store.visible < totalMatches) {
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

  function renderActionRows(view, runs) {
    if (runs.length === 0) {
      let emptyText = "No matching workflow runs."
      if (!search.Text().trim()) {
        if (store.actionsScope === "failed") emptyText = "No failed workflow runs."
        else if (store.actionsScope === "running") emptyText = "No workflow runs in progress."
        else if (store.actionsScope === "success") emptyText = "No successful workflow runs."
        else emptyText = "No workflow runs yet."
      }
      return [ui.text(emptyText, { px: 10, py: 10, color: "text-weak" })]
    }
    const entries = runs.slice(0, store.visible).map((run, index) => {
      const meta = getActionRunMeta(run)
      const title = run.displayTitle || run.name || run.workflowName || "Workflow run"
      const runUrl = String(run.url || "")
      const canOpen = GITHUB_ACTION_RUN_URL.test(runUrl)
      const shortSha = run.headSha ? String(run.headSha).slice(0, 7) : ""
      const dateStr = formatCommitDate(run.updatedAt || run.createdAt)
      const metaParts = []
      if (run.workflowName && run.workflowName !== title) metaParts.push(run.workflowName)
      if (Number.isFinite(run.number)) metaParts.push(`#${run.number}`)
      metaParts.push(meta.label)
      if (run.headBranch) metaParts.push(run.headBranch)
      if (run.event) metaParts.push(run.event)
      if (shortSha) metaParts.push(shortSha)
      if (dateStr) metaParts.push(dateStr)
      const rowKey = run.databaseId ? `action-${run.databaseId}` : `action-${run.number || index}-${shortSha}`
      return ui.frame({ key: rowKey, gap: 3, px: 10, py: 8, border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon(meta.icon, { size: 15, color: meta.color }),
          canOpen
            ? ui.button({
                text: title,
                label: `${title}, ${meta.label}`,
                help: `${title} — open run on GitHub`,
                minW: 0,
                variant: "ghost",
                onPress: view.Handler(() => {
                  if (GITHUB_ACTION_RUN_URL.test(runUrl)) {
                    System.OpenExternal(runUrl)
                  }
                }),
              })
            : ui.text(title, { minW: 0, grow: 1, weight: "medium", wrap: true }),
        ]),
        ui.text(metaParts.join(" · "), {
          pl: 21, size: 12, color: "text-weak", wrap: true,
        }),
      ])
    })
    if (store.visible < runs.length) {
      entries.push(ui.button({
        key: "show-more-actions",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderReleaseNotesPreview(view, release) {
    const tagName = release.tagName
    const detail = store.releaseDetails?.[tagName]
    const frameProps = {
      key: `release-notes-${tagName}`,
      mt: 4,
      ml: 19,
      gap: 6,
      px: 10,
      py: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 6,
    }
    if (!detail || detail.status === "loading") {
      return ui.frame(frameProps, [
        ui.text("Loading release notes…", { size: 11, color: "text-weak" }),
      ])
    }
    if (detail.status === "error") {
      return ui.frame(frameProps, [
        ui.text(`Could not load release notes: ${detail.message}`, { size: 11, color: "#f85149", wrap: true }),
      ])
    }
    const releaseUrl = detail.url || (store.releasesState.githubRepoUrl ? `${store.releasesState.githubRepoUrl}/releases/tag/${encodeURIComponent(tagName)}` : "")
    const canOpen = Boolean(releaseUrl && GITHUB_RELEASE_URL.test(releaseUrl))
    const infoParts = []
    if (detail.author) infoParts.push(detail.author)
    if (detail.publishedAt) infoParts.push(formatCommitDate(detail.publishedAt))
    if (detail.assetsCount > 0) {
      infoParts.push(`${detail.assetsCount} ${detail.assetsCount === 1 ? "asset" : "assets"}`)
    }
    return ui.frame(frameProps, [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ...(infoParts.length > 0
          ? [ui.text(infoParts.join(" · "), { size: 11, color: "text-weak", wrap: true })]
          : []),
        ui.spacer({ grow: 1 }),
        ...(canOpen
          ? [
              ui.button({
                key: `release-open-${tagName}`,
                text: "Open on GitHub",
                icon: "arrow-up-right",
                size: "small",
                variant: "ghost",
                onPress: view.Handler(() => {
                  if (GITHUB_RELEASE_URL.test(releaseUrl)) {
                    System.OpenExternal(releaseUrl)
                  }
                }),
              }),
            ]
          : []),
      ]),
      ui.text(detail.body || "No release notes.", {
        size: 12,
        color: detail.body ? undefined : "text-weak",
        selectable: true,
        wrap: true,
      }),
      ...(detail.truncated
        ? [ui.text("… Release notes truncated. Open on GitHub to view full notes.", { size: 11, color: "text-weak" })]
        : []),
    ])
  }

  function renderReleaseRows(view, releases) {
    if (releases.length === 0) {
      let emptyText = "No matching releases."
      if (!search.Text().trim()) {
        if (store.releasesScope === "latest") emptyText = "No latest release found."
        else if (store.releasesScope === "draft") emptyText = "No draft releases."
        else if (store.releasesScope === "prerelease") emptyText = "No prereleases."
        else emptyText = "No releases yet."
      }
      return [ui.text(emptyText, { px: 10, py: 10, color: "text-weak" })]
    }
    const entries = releases.slice(0, store.visible).map((release, index) => {
      const tagName = release.tagName || `release-${index}`
      const title = release.name || tagName
      const isExpanded = store.expandedReleaseTag === tagName
      const dateStr = formatCommitDate(release.publishedAt || release.createdAt)
      const metaParts = [tagName]
      if (dateStr) metaParts.push(release.publishedAt ? `Published ${dateStr}` : `Created ${dateStr}`)
      const badges = []
      if (release.isLatest) badges.push({ label: "Latest", color: "#3fb950" })
      if (release.isDraft) badges.push({ label: "Draft", color: "border-weak" })
      if (release.isPrerelease) badges.push({ label: "Prerelease", color: "#d29922" })
      return ui.frame({
        key: `release-${tagName}`,
        gap: 3,
        px: 10,
        py: 8,
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.row({ gap: 6, align: "center", wrap: true }, [
          ui.icon(isExpanded ? "chevron-down" : "chevron-right", { size: 13, color: "text-weak" }),
          ui.button({
            key: `release-toggle-${tagName}`,
            text: title,
            label: `${title} (${tagName})`,
            help: isExpanded ? "Click to hide release notes" : "Click to preview release notes",
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => services.toggleReleaseNotes(release)),
          }),
          ...badges.map((badge) => ui.frame({
            key: `release-${tagName}-${badge.label.toLowerCase()}`,
            px: 6,
            py: 1,
            radius: 10,
            border: badge.color,
            borderWidth: 1,
          }, [
            ui.text(badge.label, { size: 11, color: "text-weak", noWrap: true }),
          ])),
        ]),
        ui.text(metaParts.join(" · "), {
          pl: 19, size: 12, mono: true, color: "text-weak", wrap: true,
        }),
        ...(isExpanded ? [renderReleaseNotesPreview(view, release)] : []),
      ])
    })
    if (store.visible < releases.length) {
      entries.push(ui.button({
        key: "show-more-releases",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderBranchesMeta() {
    const branchesState = store.branchesState
    const isReady = branchesState.status === "ready"
    if (!isReady && !branchesState.fetchError) return []
    const branchLabel = branchesState.currentBranch || (branchesState.detached ? "HEAD (detached)" : "HEAD")
    const localCount = branchesState.local?.length || 0
    const remoteCount = branchesState.remote?.length || 0
    return [
      ui.col({ w: "full", gap: 4, px: 10, py: 5, fill: "surface-1", border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ...(isReady
          ? [
              ui.row({ gap: 6, align: "center", wrap: true }, [
                ui.text(shortDirName(branchesState.repoRoot), { size: 11, weight: "medium", color: "text-weak" }),
                ui.text("·", { size: 11, color: "text-weak" }),
                ui.text(branchLabel, { size: 11, mono: true, color: "text-weak" }),
                ui.text(`· ${localCount} local`, { size: 11, tabular: true, color: "text-weak" }),
                ui.text(`· ${remoteCount} remote`, { size: 11, tabular: true, color: "text-weak" }),
                ...(branchesState.initial
                  ? [ui.text("(no commits yet)", { size: 11, color: "text-weak" })]
                  : []),
              ]),
            ]
          : []),
        ...(branchesState.fetchError
          ? [ui.text(`Fetch failed: ${branchesState.fetchError}`, { size: 11, color: "#f85149", wrap: true })]
          : []),
      ]),
    ]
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
        ...(store.branchAction?.error
          ? [ui.text(store.branchAction.error, { size: 11, color: "#f85149", wrap: true })]
          : store.branchAction?.message
            ? [ui.text(store.branchAction.message, { size: 11, color: "#3fb950", wrap: true })]
            : []),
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
    const entries = branches.slice(0, store.visible).map((branch) => {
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
      ])
    })
    if (store.visible < branches.length) {
      entries.push(ui.button({
        key: "show-more-branches",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderStashDiffPreview(entry) {
    const diffState = store.stashDiffState
    const frameProps = {
      key: `stash-diff-${entry.ref}`,
      mt: 4,
      ml: 18,
      px: 8,
      py: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 6,
    }
    if (!diffState || diffState.ref !== entry.ref || diffState.status === "idle" || diffState.status === "loading") {
      return ui.frame(frameProps, [
        ui.text("Loading diff…", { size: 11, color: "text-weak" }),
      ])
    }
    if (diffState.status === "error") {
      return ui.frame(frameProps, [
        ui.text(`Could not load diff: ${diffState.message}`, { size: 11, color: "#f85149", wrap: true }),
      ])
    }
    if (diffState.note) {
      return ui.frame(frameProps, [
        ui.text(diffState.note, { size: 11, color: "text-weak", wrap: true }),
      ])
    }
    return ui.frame(frameProps, [
      ui.col({ w: "full", scrollX: true, shrink: true, minW: 0 }, [
        ui.col({ gap: 1 }, diffState.lines.map((line, idx) => {
          const style = classifyDiffLine(line)
          return ui.text(line === "" ? " " : line, {
            key: `stash-diff-${entry.ref}-${idx}`,
            size: 11,
            mono: true,
            color: style.color,
            weight: style.weight,
            selectable: true,
            noWrap: true,
          })
        })),
      ]),
      ...(diffState.truncated
        ? [ui.text(`… Showing first ${MAX_DIFF_LINES} lines.`, { pt: 4, size: 11, color: "text-weak" })]
        : []),
    ])
  }

  function renderStashBar(view) {
    const statusState = store.statusState
    if (statusState.status !== "ready") return []
    const busy = Boolean(store.stashAction?.busy)
    const stagedCount = statusState.groups?.staged?.length || 0
    const unstagedCount = statusState.groups?.unstaged?.length || 0
    const untrackedCount = statusState.groups?.untracked?.length || 0
    const stashableCount = store.stashIncludeUntracked
      ? stagedCount + unstagedCount + untrackedCount
      : stagedCount + unstagedCount
    const canSave = !busy && stashableCount > 0
    const msg = (stashInput?.Text?.() || "").trim()
    return [
      ui.col({ w: "full", gap: 4, px: 8, py: 6, fill: "surface-1", border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.field({
            key: "stash-message",
            editor: stashInput,
            w: "full",
            grow: 1,
            minW: 140,
            label: "Stash message",
            placeholder: "Optional stash message",
            icon: "archive",
            clearable: msg !== "",
            onSubmit: view.Handler(() => services.saveStash()),
          }),
          ui.button({
            key: "stash-include-untracked",
            text: "+ Untracked",
            size: "small",
            pressed: Boolean(store.stashIncludeUntracked),
            variant: store.stashIncludeUntracked ? "neutral" : "ghost-muted",
            disabled: busy,
            help: store.stashIncludeUntracked
              ? "Untracked files will be included (-u)"
              : "Click to include untracked files (-u)",
            onPress: view.Handler(services.toggleStashIncludeUntracked),
          }),
          ui.button({
            key: "stash-save",
            text: busy ? "Working…" : "Save stash",
            icon: "download",
            size: "small",
            variant: canSave ? "neutral" : "ghost-muted",
            disabled: !canSave,
            help: canSave
              ? `Save ${stashableCount} changed ${stashableCount === 1 ? "file" : "files"} to stash`
              : store.stashIncludeUntracked
                ? "No changes to stash"
                : "No tracked changes to stash",
            onPress: view.Handler(() => services.saveStash()),
          }),
        ]),
        ...(store.stashAction?.error
          ? [ui.text(store.stashAction.error, { size: 11, color: "#f85149", wrap: true })]
          : store.stashAction?.message
            ? [ui.text(store.stashAction.message, { size: 11, color: "#3fb950", wrap: true })]
            : []),
      ]),
    ]
  }

  function renderStashRows(view, entries) {
    if (entries.length === 0) {
      return [
        ui.text(
          search.Text().trim() ? "No matching stashes." : "No stashes saved.",
          { px: 10, py: 10, color: "text-weak" },
        ),
      ]
    }
    const busy = Boolean(store.stashAction?.busy)
    const rows = entries.slice(0, store.visible).map((entry) => {
      const isExpanded = store.expandedStashRef === entry.ref
      const metaParts = [entry.ref]
      if (entry.hash) metaParts.push(entry.hash)
      if (entry.date) metaParts.push(formatCommitDate(entry.date))
      return ui.frame({
        key: `stash-${entry.ref}`,
        gap: 3,
        px: 10,
        py: 8,
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon(isExpanded ? "chevron-down" : "chevron-right", { size: 13, color: "text-weak" }),
          ui.button({
            key: `stash-toggle-${entry.ref}`,
            text: entry.subject,
            label: `${entry.ref}: ${entry.subject}`,
            help: isExpanded ? "Click to hide stash diff" : "Click to preview stash diff",
            minW: 0,
            shrink: true,
            variant: "ghost",
            onPress: view.Handler(() => services.toggleStashDiff(entry)),
          }),
        ]),
        ui.row({ pl: 19, gap: 6, align: "center", wrap: true }, [
          ui.text(metaParts.join(" · "), {
            size: 12,
            mono: true,
            color: "text-weak",
          }),
          ui.spacer({ grow: 1 }),
          ui.button({
            key: `stash-apply-${entry.ref}`,
            text: "Apply",
            size: "small",
            variant: "ghost",
            disabled: busy,
            help: `Apply ${entry.ref} and keep it in stash`,
            onPress: view.Handler(() => services.applyStash(entry)),
          }),
          ui.button({
            key: `stash-pop-${entry.ref}`,
            text: "Pop",
            size: "small",
            variant: "ghost",
            disabled: busy,
            help: `Apply ${entry.ref} and remove it from stash`,
            onPress: view.Handler(() => services.popStash(entry)),
          }),
          ui.iconButton({
            key: `stash-drop-${entry.ref}`,
            icon: "trash",
            size: "small",
            variant: "ghost",
            label: `Drop ${entry.ref}`,
            help: `Permanently delete ${entry.ref}`,
            disabled: busy,
            onPress: view.Handler(() => services.dropStash(entry)),
          }),
        ]),
        ...(isExpanded ? [renderStashDiffPreview(entry)] : []),
      ])
    })
    if (store.visible < entries.length) {
      rows.push(ui.button({
        key: "show-more-stashes",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return rows
  }

  function clearCodeSearch() {
    try {
      search.SetText?.("")
    } catch {}
  }

  function renderCodeNavBar(view) {
    const codeState = store.codeState
    const filePath = store.codeFileState?.path || ""
    const isReady = codeState.status === "ready"
    const currentPath = filePath || codeState.currentPath || ""
    const parts = currentPath.split("/").filter(Boolean)
    const repoName = shortDirName(codeState.repoRoot || store.activeDir) || "root"
    const canGoBack = Boolean(filePath || codeState.currentPath)
    const crumbs = [
      ui.button({
        key: "code-crumb-root",
        text: repoName,
        label: `Open repository root ${repoName}`,
        help: codeState.repoRoot || "Repository root",
        size: "small",
        variant: currentPath ? "ghost" : "neutral",
        disabled: !isReady || !canGoBack,
        onPress: view.Handler(() => {
          clearCodeSearch()
          services.openCodeDir("")
        }),
      }),
    ]
    parts.forEach((part, index) => {
      const subPath = parts.slice(0, index + 1).join("/")
      const isFile = Boolean(filePath) && index === parts.length - 1
      crumbs.push(ui.text("/", { size: 12, color: "text-weak", noWrap: true }))
      if (isFile) {
        crumbs.push(ui.text(part, {
          size: 12,
          weight: "semibold",
          noWrap: true,
          selectable: true,
          help: subPath,
        }))
      } else {
        const isCurrent = !filePath && index === parts.length - 1
        crumbs.push(ui.button({
          key: `code-crumb-${index}-${subPath}`,
          text: part,
          label: `Open folder ${subPath}`,
          help: subPath,
          size: "small",
          variant: isCurrent ? "neutral" : "ghost",
          minW: 0,
          disabled: !isReady,
          onPress: view.Handler(() => {
            clearCodeSearch()
            services.openCodeDir(subPath)
          }),
        }))
      }
    })
    return ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1", wrap: true }, [
      ui.button({
        key: "code-back",
        text: "Back",
        icon: "chevron-left",
        size: "small",
        variant: "ghost",
        disabled: !isReady || !canGoBack,
        help: filePath ? "Back to folder" : "Go to parent folder",
        onPress: view.Handler(() => {
          clearCodeSearch()
          services.goCodeBack()
        }),
      }),
      ...crumbs,
      ...(codeState.branch
        ? [
            ui.spacer({ grow: 1 }),
            ui.icon("branch", { size: 13, color: "text-weak" }),
            ui.text(codeState.branch, {
              size: 11,
              mono: true,
              color: "text-weak",
              noWrap: true,
              help: "Current Git branch",
            }),
          ]
        : []),
    ])
  }

  function renderCodeRows(view, entries) {
    if (entries.length === 0) {
      const hasQuery = Boolean(search.Text().trim())
      return [ui.text(hasQuery ? "No matching files or folders." : "This folder is empty.", {
        px: 10,
        py: 10,
        color: "text-weak",
      })]
    }
    const rows = entries.slice(0, store.visible).map((entry) => {
      const isDir = entry.type === "dir"
      return ui.frame({
        key: entry.key,
        px: 10,
        py: 6,
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon(isDir ? "folder" : "file", { size: 14, color: "text-weak" }),
          ui.button({
            key: `code-entry-${entry.key}`,
            text: entry.name,
            label: `${isDir ? "Folder" : "File"}: ${entry.path}`,
            help: isDir ? `Open folder ${entry.path}` : `Open file ${entry.path}`,
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => {
              clearCodeSearch()
              if (isDir) services.openCodeDir(entry.path)
              else services.openCodeFile(entry.path)
            }),
          }),
        ]),
      ])
    })
    if (store.visible < entries.length) {
      rows.push(ui.button({
        key: "show-more-code",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return rows
  }

  function renderCodeFile(view) {
    const fileState = store.codeFileState
    if (!fileState?.path) return []
    if (fileState.status === "loading" || fileState.status === "idle") {
      return [ui.text("Loading file…", { px: 10, py: 10 })]
    }
    if (fileState.status === "error") {
      return [
        ui.text(`Could not open ${fileState.path}.`, { px: 10, pt: 10 }),
        ui.text(fileState.message, { px: 10, pb: 10, color: "#f85149", wrap: true }),
      ]
    }
    const metaParts = [fileState.path]
    if (fileState.binary) metaParts.push("Binary")
    else if (fileState.lineCount > 0) metaParts.push(`${fileState.lineCount} ${fileState.lineCount === 1 ? "line" : "lines"}`)
    else metaParts.push("Empty file")
    return [
      ui.frame({
        key: `code-file-${fileState.path}`,
        w: "full",
        gap: 6,
        px: 10,
        py: 8,
      }, [
        ui.row({ gap: 6, align: "center", wrap: true }, [
          ui.icon("file", { size: 14, color: "text-weak" }),
          ui.text(metaParts.join(" · "), {
            size: 12,
            mono: true,
            color: "text-weak",
            wrap: true,
          }),
        ]),
        ...(fileState.binary
          ? [ui.text("Binary file — preview not available.", { size: 12, color: "text-weak", wrap: true })]
          : fileState.lines.length === 0
            ? [ui.text("Empty file.", { size: 12, color: "text-weak" })]
            : [
                ui.col({ w: "full", scrollX: true, shrink: true, minW: 0 }, [
                  ui.col({ gap: 1 }, fileState.lines.map((line, index) => {
                    const lineNo = String(index + 1).padStart(4, " ")
                    return ui.text(`${lineNo}  ${line || " "}`, {
                      key: `code-line-${index}`,
                      size: 11,
                      mono: true,
                      noWrap: true,
                      selectable: true,
                    })
                  })),
                ]),
                ...(fileState.truncated
                  ? [ui.text("… File preview truncated.", { pt: 4, size: 11, color: "text-weak" })]
                  : []),
              ]),
      ]),
    ]
  }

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

  function renderPanel(view) {
    const { state, issueState, statusState, stashState, gitState, branchesState, actionsState, releasesState, activeSection } = store
    const codeState = store.codeState
    const codeFileState = store.codeFileState
    const activePage = PAGES.find((page) => page.id === store.activePage) || PAGES[0]
    const visibleSections = activePage.sections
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
        content = [
          ui.text("Could not load repository files.", { px: 10, pt: 10 }),
          ui.text(codeState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
        ]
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
          content = [
            ui.text("Could not load Git stash.", { px: 10, pt: 10 }),
            ui.text(stashState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
          ]
        } else if (stashReady) {
          content = renderStashRows(view, filteredStashes)
        }
      } else if (statusState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to view its Git status.", { px: 10, py: 10, color: "text-weak" })]
      } else if (statusState.status === "idle" || statusState.status === "loading") {
        content = [ui.text("Loading Git status…", { px: 10, py: 10 })]
      } else if (statusState.status === "error") {
        content = [
          ui.text("Could not load Git status.", { px: 10, pt: 10 }),
          ui.text(statusState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
        ]
      } else if (statusReady) {
        content = renderStatusRows(view, filteredStatus)
      }
    } else if (isGitTab) {
      if (gitState.status === "no-workspace") {
        content = [ui.text("Open a workspace folder to view its Git log.", { px: 10, py: 10, color: "text-weak" })]
      } else if (gitState.status === "idle" || gitState.status === "loading") {
        content = [ui.text("Loading Git log…", { px: 10, py: 10 })]
      } else if (gitState.status === "error") {
        content = [
          ui.text("Could not load Git log.", { px: 10, pt: 10 }),
          ui.text(gitState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
        ]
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
        content = [
          ui.text("Could not load Git branches.", { px: 10, pt: 10 }),
          ui.text(branchesState.message, { px: 10, pb: 10, color: "text-weak", wrap: true }),
        ]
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
    const footerProjectVersion = activeRepoInfo?.projectVersion
      ? formatVersionLabel(activeRepoInfo.projectVersion)
      : ""
    const footerProjectVersionHelp = activeRepoInfo?.projectVersion
      ? `Project version from ${activeRepoInfo.projectVersionSource || "project"}: ${activeRepoInfo.projectVersion}`
      : ""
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
      ui.row({ gap: 6, align: "center" }, [
        ui.text(headerTitle, { size: 20, weight: "semibold", grow: 1 }),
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
      ...(footerGithubRepoUrl || footerProjectVersion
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
            ]),
          ]
        : []),
    ])
  }

  function renderAboutPage(view) {
    const versionText = PLUGIN_VERSION ? `v${PLUGIN_VERSION}` : "Unknown"
    return ui.col({ w: "full", gap: 14, py: 4 }, [
      ui.frame({
        w: "full",
        gap: 6,
        px: 14,
        py: 12,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 8,
      }, [
        ui.row({ gap: 8, align: "center", wrap: true }, [
          ui.icon("github", { size: 18 }),
          ui.text("GitHub & Git", { size: 16, weight: "semibold" }),
          ui.text(versionText, {
            key: "about-plugin-version",
            size: 12,
            mono: true,
            color: "text-weak",
          }),
        ]),
        ui.text(
          "Browse repository files, inspect local and remote Git logs, manage branches (switch, create, delete) and workspace status (inline diffs, stage/unstage, discard, and commit/push/release prompts), and browse authored Issues, PRs (including Draft PRs), GitHub Actions runs, and Releases in one OpenCode Desktop panel.",
          { size: 13, color: "text-weak", wrap: true },
        ),
        ui.text("Plugin ID: opencode-github-git · License: MIT", {
          size: 12,
          color: "text-weak",
          mono: true,
          wrap: true,
        }),
      ]),
      ui.col({ gap: 6 }, [
        ui.text("Links", { size: 13, weight: "semibold" }),
        ui.row({ gap: 8, wrap: true }, [
          ui.button({
            key: "about-link-repo",
            text: "Repository",
            icon: "github",
            size: "small",
            variant: "neutral",
            onPress: view.Handler(() => {
              System.OpenExternal(PLUGIN_REPO_URL)
            }),
          }),
          ui.button({
            key: "about-link-releases",
            text: "Releases",
            size: "small",
            variant: "ghost",
            onPress: view.Handler(() => {
              System.OpenExternal(PLUGIN_RELEASES_URL)
            }),
          }),
          ui.button({
            key: "about-link-issues",
            text: "Report an issue",
            size: "small",
            variant: "ghost",
            onPress: view.Handler(() => {
              System.OpenExternal(PLUGIN_ISSUES_URL)
            }),
          }),
        ]),
      ]),
      ui.col({ gap: 4 }, [
        ui.text("Requirements", { size: 13, weight: "semibold" }),
        ui.text("• OpenCode Desktop (contract 1.21)", { size: 12, color: "text-weak" }),
        ui.text("• git available on PATH (for Git Log, Status, and tag fallback version)", { size: 12, color: "text-weak", wrap: true }),
        ui.text("• GitHub CLI (gh) authenticated via gh auth login (for Issues, PR, and Actions)", { size: 12, color: "text-weak", wrap: true }),
      ]),
    ])
  }

  return {
    renderPanel,
    renderAboutPage,
  }
}

module.exports = {
  createRenderer,
}
