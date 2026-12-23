const PAGE_SIZE = 30
const SEARCH_LIMIT = 1000
const ACTIONS_LIMIT = 50
const RELEASES_LIMIT = 50
const GIT_LOG_LIMIT = 200
const BRANCHES_LIMIT = 200
const STASH_LIMIT = 50
const MAX_RELEASE_NOTES_CHARS = 8000
const PLUGIN_VERSION = typeof __OPENCODE_PLUGIN_VERSION__ === "string"
  ? __OPENCODE_PLUGIN_VERSION__
  : ""
const PLUGIN_REPO_URL = "https://github.com/asaayuti/opencode-github-git"
const PLUGIN_RELEASES_URL = "https://github.com/asaayuti/opencode-github-git/releases"
const PLUGIN_ISSUES_URL = "https://github.com/asaayuti/opencode-github-git/issues"
const PROJECT_MANIFEST_FILES = [
  "package.json",
  "plugin.toml",
  "Cargo.toml",
  "pyproject.toml",
]
const MAX_DIFF_LINES = 200
const MAX_DIFF_LINE_LENGTH = 400
const CODE_MAX_LINES = 400
const CODE_MAX_LINE_LENGTH = 400
const CODE_MAX_FILE_CHARS = 256 * 1024
const MAX_ISSUE_LABELS = 5
const SEARCH_URL = "https://github.com/pulls/authored"
const ISSUES_SEARCH_URL = "https://github.com/issues/created"
const GIT_FIELD_SEP = "\x1f"
const GIT_RECORD_SEP = "\x1e"
const GIT_LOG_FORMAT = `%H${GIT_FIELD_SEP}%h${GIT_FIELD_SEP}%s${GIT_FIELD_SEP}%an${GIT_FIELD_SEP}%aI${GIT_FIELD_SEP}%D${GIT_RECORD_SEP}`
const GIT_BRANCH_FORMAT = `%(HEAD)${GIT_FIELD_SEP}%(refname)${GIT_FIELD_SEP}%(refname:short)${GIT_FIELD_SEP}%(objectname:short)${GIT_FIELD_SEP}%(upstream:short)${GIT_FIELD_SEP}%(upstream:track)${GIT_FIELD_SEP}%(committerdate:iso-strict)${GIT_FIELD_SEP}%(contents:subject)${GIT_FIELD_SEP}%(symref)${GIT_RECORD_SEP}`
const GIT_STASH_FORMAT = `%gd${GIT_FIELD_SEP}%h${GIT_FIELD_SEP}%aI${GIT_FIELD_SEP}%s${GIT_RECORD_SEP}`
const STASH_REF_RE = /^stash@\{\d+\}$/
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }
const PAGES = [
  {
    id: "git",
    label: "Git",
    icon: "branch",
    defaultSection: "status",
    sections: [
      { id: "status", label: "Status" },
      { id: "git", label: "Log" },
      { id: "code", label: "Code" },
      { id: "branches", label: "Branches" },
    ],
  },
  {
    id: "github",
    label: "GitHub",
    icon: "github",
    defaultSection: "issues",
    sections: [
      { id: "issues", label: "Issues" },
      { id: "prs", label: "PR" },
      { id: "actions", label: "Actions" },
      { id: "releases", label: "Releases" },
    ],
  },
]
const SECTIONS = PAGES.flatMap((page) => page.sections)
const BRANCHES_SCOPES = [
  { id: "all", label: "All" },
  { id: "local", label: "Local" },
  { id: "remote", label: "Remote" },
]
const RELEASES_SCOPES = [
  { id: "all", label: "All" },
  { id: "latest", label: "Latest" },
  { id: "draft", label: "Draft" },
  { id: "prerelease", label: "Prerelease" },
]
const ACTIONS_SCOPES = [
  { id: "all", label: "All" },
  { id: "failed", label: "Failed" },
  { id: "running", label: "Running" },
  { id: "success", label: "Success" },
]
const STATE_TABS = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
]
const PR_STATE_TABS = [
  { id: "open", label: "Open" },
  { id: "draft", label: "Draft" },
  { id: "closed", label: "Closed" },
]
const STATUS_SCOPES = [
  { id: "all", label: "All" },
  { id: "staged", label: "Staged" },
  { id: "unstaged", label: "Changes" },
  { id: "untracked", label: "Untracked" },
  { id: "conflicts", label: "Conflicts" },
  { id: "stash", label: "Stash" },
]
const STATUS_GROUPS = [
  { id: "conflicts", label: "Conflicts" },
  { id: "staged", label: "Staged" },
  { id: "unstaged", label: "Changes" },
  { id: "untracked", label: "Untracked" },
]
const STATUS_CODE_META = {
  M: { label: "Modified", color: "#d29922" },
  A: { label: "Added", color: "#3fb950" },
  D: { label: "Deleted", color: "#f85149" },
  R: { label: "Renamed", color: "#58a6ff" },
  C: { label: "Copied", color: "#58a6ff" },
  T: { label: "Type changed", color: "#d29922" },
  "??": { label: "Untracked", color: "#3fb950" },
  U: { label: "Conflict", color: "#f85149" },
}
const GIT_SCOPES = [
  { id: "local", label: "Local" },
  { id: "remote", label: "Remote" },
]
const SORT_OPTIONS = [
  { value: "updatedAt", label: "Updated" },
  { value: "createdAt", label: "Newest" },
]
const EDITOR_OPTIONS = [
  { value: "vscode", label: "VS Code", command: "code" },
  { value: "cursor", label: "Cursor", command: "cursor" },
  { value: "antigravity", label: "Antigravity", command: "antigravity" },
  { value: "openidea", label: "OpenIDEA", command: "openidea" },
  { value: "zed", label: "Zed", command: "zed" },
  { value: "vscodium", label: "VSCodium", command: "codium" },
]
const WATCH_DEBOUNCE_MS = 300
const STATUS_AUTO_REFRESH_MS = 3000
const GIT_WATCH_PATHS = [
  ".git",
  ".git/logs",
  ".git/refs/heads",
  ".git/refs/remotes",
]
const GIT_HISTORY_FILES = new Set([
  "head",
  "orig_head",
  "fetch_head",
  "merge_head",
  "cherry_pick_head",
  "revert_head",
  "rebase_head",
  "packed-refs",
])
const PR_STATUS = {
  open: { label: "Open", color: "#3fb950" },
  draft: { label: "Draft", color: "text-weak" },
  merged: { label: "Merged", color: "#a371f7" },
  closed: { label: "Closed", color: "#f85149" },
}
const ISSUE_STATUS = {
  open: { label: "Open", icon: "info", color: "#3fb950" },
  closed: { label: "Closed", icon: "circle-check", color: "#a371f7" },
}
const COMMIT_SCOPE_COLOR = {
  local: "#3fb950",
  remote: "#58a6ff",
}
const ACTION_STATUS_META = {
  success: { label: "Success", icon: "circle-check", color: "#3fb950", bucket: "success" },
  failure: { label: "Failed", icon: "circle-x", color: "#f85149", bucket: "failed" },
  startup_failure: { label: "Startup failed", icon: "circle-x", color: "#f85149", bucket: "failed" },
  timed_out: { label: "Timed out", icon: "circle-x", color: "#f85149", bucket: "failed" },
  action_required: { label: "Action required", icon: "circle-exclamation", color: "#d29922", bucket: "failed" },
  cancelled: { label: "Cancelled", icon: "circle-ban-sign", color: "text-weak", bucket: "other" },
  skipped: { label: "Skipped", icon: "circle-ban-sign", color: "text-weak", bucket: "other" },
  neutral: { label: "Neutral", icon: "circle-ban-sign", color: "text-weak", bucket: "other" },
  stale: { label: "Stale", icon: "circle-ban-sign", color: "text-weak", bucket: "other" },
  in_progress: { label: "Running", icon: "clock", color: "#d29922", bucket: "running" },
  queued: { label: "Queued", icon: "clock", color: "#d29922", bucket: "running" },
  waiting: { label: "Waiting", icon: "clock", color: "#d29922", bucket: "running" },
  requested: { label: "Requested", icon: "clock", color: "#d29922", bucket: "running" },
  pending: { label: "Pending", icon: "clock", color: "#d29922", bucket: "running" },
  completed: { label: "Completed", icon: "circle-check", color: "text-weak", bucket: "other" },
}
const GITHUB_PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/
const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/
const GITHUB_REPO_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/
const GITHUB_ACTIONS_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions$/
const GITHUB_ACTION_RUN_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/
const GITHUB_RELEASES_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases$/
const GITHUB_RELEASE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases(?:\/[^\s?#]*)?$/
const GITHUB_COMMIT_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/commit\/[0-9a-f]{40}$/
const GITHUB_LABEL_COLOR = /^[0-9a-f]{6}$/i

module.exports = {
  PLUGIN_VERSION,
  PLUGIN_REPO_URL,
  PLUGIN_RELEASES_URL,
  PLUGIN_ISSUES_URL,
  PROJECT_MANIFEST_FILES,
  PAGE_SIZE,
  SEARCH_LIMIT,
  ACTIONS_LIMIT,
  RELEASES_LIMIT,
  GIT_LOG_LIMIT,
  BRANCHES_LIMIT,
  STASH_LIMIT,
  MAX_DIFF_LINES,
  MAX_DIFF_LINE_LENGTH,
  CODE_MAX_LINES,
  CODE_MAX_LINE_LENGTH,
  CODE_MAX_FILE_CHARS,
  MAX_RELEASE_NOTES_CHARS,
  MAX_ISSUE_LABELS,
  SEARCH_URL,
  ISSUES_SEARCH_URL,
  GIT_FIELD_SEP,
  GIT_RECORD_SEP,
  GIT_LOG_FORMAT,
  GIT_BRANCH_FORMAT,
  GIT_STASH_FORMAT,
  STASH_REF_RE,
  GIT_ENV,
  PAGES,
  SECTIONS,
  ACTIONS_SCOPES,
  RELEASES_SCOPES,
  BRANCHES_SCOPES,
  STATE_TABS,
  PR_STATE_TABS,
  STATUS_SCOPES,
  STATUS_GROUPS,
  STATUS_CODE_META,
  GIT_SCOPES,
  SORT_OPTIONS,
  EDITOR_OPTIONS,
  WATCH_DEBOUNCE_MS,
  STATUS_AUTO_REFRESH_MS,
  GIT_WATCH_PATHS,
  GIT_HISTORY_FILES,
  PR_STATUS,
  ISSUE_STATUS,
  COMMIT_SCOPE_COLOR,
  ACTION_STATUS_META,
  GITHUB_PR_URL,
  GITHUB_ISSUE_URL,
  GITHUB_REPO_URL,
  GITHUB_ACTIONS_URL,
  GITHUB_ACTION_RUN_URL,
  GITHUB_RELEASES_URL,
  GITHUB_RELEASE_URL,
  GITHUB_COMMIT_URL,
  GITHUB_LABEL_COLOR,
}
