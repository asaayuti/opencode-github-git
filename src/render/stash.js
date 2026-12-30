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

function createStashRenderers(ctx) {
  const { ui, System, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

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
        ...renderCopyableError(ui, view, System, `Could not load diff: ${diffState.message}`, { key: "stash-diff-error" }),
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
          ? renderCopyableError(ui, view, System, store.stashAction.error, { key: "stash-action-error" })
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

  return { renderStashDiffPreview, renderStashBar, renderStashRows }
}

module.exports = {
  createStashRenderers,
}
