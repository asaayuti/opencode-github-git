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

function createActionRenderers(ctx) {
  const { ui, System, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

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

  return { renderActionRows }
}

module.exports = {
  createActionRenderers,
}
