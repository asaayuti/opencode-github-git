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

function createAboutRenderer(ctx) {
  const { ui, System, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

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

  return { renderAboutPage }
}

module.exports = {
  createAboutRenderer,
}
