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

function createPrIssueRenderers(ctx) {
  const { ui, System, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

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

  return { renderRows, renderIssueRows }
}

module.exports = {
  createPrIssueRenderers,
}
