const PAGE_SIZE = 30
const SEARCH_LIMIT = 1000
const GIT_LOG_LIMIT = 200
const MAX_DIFF_LINES = 200
const MAX_DIFF_LINE_LENGTH = 400
const MAX_ISSUE_LABELS = 5
const SEARCH_URL = "https://github.com/pulls/authored"
const ISSUES_SEARCH_URL = "https://github.com/issues/created"
const GIT_FIELD_SEP = "\x1f"
const GIT_RECORD_SEP = "\x1e"
const GIT_LOG_FORMAT = `%H${GIT_FIELD_SEP}%h${GIT_FIELD_SEP}%s${GIT_FIELD_SEP}%an${GIT_FIELD_SEP}%aI${GIT_FIELD_SEP}%D${GIT_RECORD_SEP}`
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }
const SECTIONS = [
  { id: "git", label: "Git Log" },
  { id: "status", label: "Status" },
  { id: "issues", label: "Issues" },
  { id: "prs", label: "PR" },
]
const STATE_TABS = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
]
const STATUS_SCOPES = [
  { id: "all", label: "All" },
  { id: "staged", label: "Staged" },
  { id: "unstaged", label: "Changes" },
  { id: "untracked", label: "Untracked" },
  { id: "conflicts", label: "Conflicts" },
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
const WATCH_DEBOUNCE_MS = 300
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
const GITHUB_PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/
const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/
const GITHUB_REPO_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/
const GITHUB_COMMIT_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/commit\/[0-9a-f]{40}$/
const GITHUB_LABEL_COLOR = /^[0-9a-f]{6}$/i

module.exports = {
  PAGE_SIZE,
  SEARCH_LIMIT,
  GIT_LOG_LIMIT,
  MAX_DIFF_LINES,
  MAX_DIFF_LINE_LENGTH,
  MAX_ISSUE_LABELS,
  SEARCH_URL,
  ISSUES_SEARCH_URL,
  GIT_FIELD_SEP,
  GIT_RECORD_SEP,
  GIT_LOG_FORMAT,
  GIT_ENV,
  SECTIONS,
  STATE_TABS,
  STATUS_SCOPES,
  STATUS_GROUPS,
  STATUS_CODE_META,
  GIT_SCOPES,
  SORT_OPTIONS,
  WATCH_DEBOUNCE_MS,
  GIT_WATCH_PATHS,
  GIT_HISTORY_FILES,
  PR_STATUS,
  ISSUE_STATUS,
  COMMIT_SCOPE_COLOR,
  GITHUB_PR_URL,
  GITHUB_ISSUE_URL,
  GITHUB_REPO_URL,
  GITHUB_COMMIT_URL,
  GITHUB_LABEL_COLOR,
}
