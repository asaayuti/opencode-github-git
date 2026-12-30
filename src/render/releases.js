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

function createReleaseRenderers(ctx) {
  const { ui, System, openUrl, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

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
        ...renderCopyableError(ui, view, System, `Could not load release notes: ${detail.message}`, { key: "release-notes-error" }),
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
                    openUrl(releaseUrl)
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

  return { renderReleaseNotesPreview, renderReleaseRows }
}

module.exports = {
  createReleaseRenderers,
}
