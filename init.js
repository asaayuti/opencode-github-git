const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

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
  { id: "prs", label: "PR" },
  { id: "issues", label: "Issues" },
  { id: "status", label: "Status" },
  { id: "git", label: "Git Log" },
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

function normalizeWatchPath(rawPath) {
  return String(rawPath || "").replace(/\\/g, "/").replace(/^\.\//, "")
}

function classifyGitInnerPath(innerPath) {
  const rel = normalizeWatchPath(innerPath).replace(/^\/+/, "")
  if (!rel) return { status: false, git: false }
  const lower = rel.toLowerCase()
  if (lower.endsWith(".lock") || lower === "commit_editmsg") {
    return { status: false, git: false }
  }
  if (lower === "objects" || lower.startsWith("objects/")) {
    return { status: false, git: false }
  }
  if (
    GIT_HISTORY_FILES.has(lower) ||
    lower === "refs" ||
    lower.startsWith("refs/") ||
    lower === "logs" ||
    lower.startsWith("logs/")
  ) {
    return { status: true, git: true }
  }
  if (lower === "index" || lower === "info/exclude") {
    return { status: true, git: false }
  }
  return { status: false, git: false }
}

function classifyChangedPath(rawPath, source) {
  const norm = normalizeWatchPath(rawPath)
  if (!norm) return { status: false, git: false }
  const lower = norm.toLowerCase()
  if (lower.endsWith(".lock")) return { status: false, git: false }

  if (source === "git-ref") {
    return { status: true, git: true }
  }
  if (source === "git-dir") {
    const gitIdx = lower.lastIndexOf("/.git/")
    if (gitIdx >= 0) return classifyGitInnerPath(norm.slice(gitIdx + 6))
    if (lower.startsWith(".git/")) return classifyGitInnerPath(norm.slice(5))
    return classifyGitInnerPath(norm)
  }

  const gitIdx = lower.lastIndexOf("/.git/")
  if (gitIdx >= 0) return classifyGitInnerPath(norm.slice(gitIdx + 6))
  if (lower === ".git") return { status: false, git: false }
  if (lower.startsWith(".git/")) return classifyGitInnerPath(norm.slice(5))
  return { status: true, git: false }
}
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

function normalizeIssueLabelColor(color) {
  const raw = String(color || "").trim()
  return GITHUB_LABEL_COLOR.test(raw) ? `#${raw}` : null
}

function parseGithubRepoUrl(remoteUrl) {
  const raw = String(remoteUrl || "").trim()
  if (!raw) return null
  let path = null
  const httpsMatch = raw.match(/^https:\/\/github\.com\/([^?#]+)$/i)
  const sshScpMatch = raw.match(/^git@github\.com:(.+)$/i)
  const sshUrlMatch = raw.match(/^ssh:\/\/(?:[^@]+@)?github\.com(?::\d+)?\/(.+)$/i)
  if (httpsMatch) path = httpsMatch[1]
  else if (sshScpMatch) path = sshScpMatch[1]
  else if (sshUrlMatch) path = sshUrlMatch[1]
  if (!path) return null
  const cleaned = path.replace(/\/+$/, "").replace(/\.git$/i, "")
  const parts = cleaned.split("/")
  if (parts.length !== 2) return null
  if (!parts.every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..")) return null
  const url = `https://github.com/${parts[0]}/${parts[1]}`
  return GITHUB_REPO_URL.test(url) ? url : null
}

function parseAheadBehind(output) {
  const match = String(output || "").trim().match(/^(\d+)\s+(\d+)$/)
  if (!match) return null
  return { ahead: Number(match[1]), behind: Number(match[2]) }
}

function parseGitLog(output) {
  const text = String(output || "")
  if (!text.trim()) return []
  const commits = []
  for (const record of text.split(GIT_RECORD_SEP)) {
    const trimmed = record.replace(/^\r?\n+/, "")
    if (!trimmed) continue
    const [hash, shortHash, subject, author, date, refs] = trimmed.split(GIT_FIELD_SEP)
    if (!hash || !shortHash) continue
    commits.push({
      hash: hash.trim(),
      shortHash: shortHash.trim(),
      subject: (subject || "(no message)").trim(),
      author: (author || "Unknown author").trim(),
      date: (date || "").trim(),
      refs: (refs || "").trim(),
    })
  }
  return commits
}

function formatCommitDate(isoDate) {
  return isoDate ? isoDate.slice(0, 10) : ""
}

function formatSyncSummary(git) {
  if (!git.remoteName) return "No remote"
  if (!git.remoteRef) return "No tracking ref"
  if (!git.aheadBehind) return `vs ${git.remoteRef}`
  const { ahead, behind } = git.aheadBehind
  const parts = []
  if (ahead > 0) parts.push(`↑${ahead}`)
  if (behind > 0) parts.push(`↓${behind}`)
  if (parts.length === 0) return `In sync`
  return parts.join(" ")
}

function shortDirName(dir) {
  if (!dir) return ""
  const normalized = dir.replace(/\/+$/, "")
  const idx = normalized.lastIndexOf("/")
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function createEmptyGitState(directory) {
  return {
    status: "idle",
    directory: directory || "",
    fetching: false,
    fetchError: null,
  }
}

function createEmptyStatusState(directory) {
  return {
    status: "idle",
    directory: directory || "",
  }
}

function getStatusCodeMeta(code, group) {
  if (group === "conflicts") return STATUS_CODE_META.U
  if (group === "untracked") return STATUS_CODE_META["??"]
  return STATUS_CODE_META[code] || { label: "Changed", color: "text-weak" }
}

function parseGitStatus(output) {
  const tokens = String(output || "").split("\0")
  let branch = ""
  let detached = false
  let initial = false
  let upstream = ""
  let aheadBehind = null
  const groups = {
    conflicts: [],
    staged: [],
    unstaged: [],
    untracked: [],
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.startsWith("# branch.oid ")) {
      if (token.slice(13).trim() === "(initial)") initial = true
    } else if (token.startsWith("# branch.head ")) {
      const head = token.slice(14).trim()
      if (head === "(detached)") {
        detached = true
        branch = ""
      } else {
        branch = head
      }
    } else if (token.startsWith("# branch.upstream ")) {
      upstream = token.slice(18).trim()
    } else if (token.startsWith("# branch.ab ")) {
      const match = token.slice(12).trim().match(/^\+(\d+)\s+-(\d+)$/)
      if (match) aheadBehind = { ahead: Number(match[1]), behind: Number(match[2]) }
    } else if (token.startsWith("1 ")) {
      const match = token.match(/^1 (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]*)$/)
      if (!match) continue
      const [, xy, filePath] = match
      if (!filePath) continue
      const x = xy[0]
      const y = xy[1]
      if (x && x !== ".") {
        groups.staged.push({ key: `staged:${filePath}`, group: "staged", code: x, path: filePath, origPath: "" })
      }
      if (y && y !== ".") {
        groups.unstaged.push({ key: `unstaged:${filePath}`, group: "unstaged", code: y, path: filePath, origPath: "" })
      }
    } else if (token.startsWith("2 ")) {
      const match = token.match(/^2 (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]*)$/)
      const origPath = i + 1 < tokens.length ? tokens[++i] : ""
      if (!match) continue
      const [, xy, filePath] = match
      if (!filePath) continue
      const x = xy[0]
      const y = xy[1]
      if (x && x !== ".") {
        groups.staged.push({ key: `staged:${filePath}`, group: "staged", code: x, path: filePath, origPath })
      }
      if (y && y !== ".") {
        groups.unstaged.push({ key: `unstaged:${filePath}`, group: "unstaged", code: y, path: filePath, origPath: "" })
      }
    } else if (token.startsWith("u ")) {
      const match = token.match(/^u (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]*)$/)
      if (!match) continue
      const [, xy, filePath] = match
      if (!filePath) continue
      groups.conflicts.push({ key: `conflicts:${filePath}`, group: "conflicts", code: xy, path: filePath, origPath: "" })
    } else if (token.startsWith("? ")) {
      const filePath = token.slice(2)
      if (!filePath) continue
      groups.untracked.push({ key: `untracked:${filePath}`, group: "untracked", code: "??", path: filePath, origPath: "" })
    }
  }

  const totalCount =
    groups.conflicts.length +
    groups.staged.length +
    groups.unstaged.length +
    groups.untracked.length

  return {
    branch,
    detached,
    initial,
    upstream,
    aheadBehind,
    groups,
    totalCount,
  }
}

function classifyDiffLine(line) {
  if (line.startsWith("@@")) return { color: "#58a6ff", weight: "medium" }
  if (
    line.startsWith("diff --git ") ||
    line.startsWith("index ") ||
    line.startsWith("--- ") ||
    line.startsWith("+++ ") ||
    line.startsWith("rename from ") ||
    line.startsWith("rename to ") ||
    line.startsWith("similarity index ") ||
    line.startsWith("new file mode ") ||
    line.startsWith("deleted file mode ") ||
    line.startsWith("old mode ") ||
    line.startsWith("new mode ")
  ) {
    return { color: "text-weak", weight: undefined }
  }
  if (line.startsWith("+")) return { color: "#3fb950", weight: undefined }
  if (line.startsWith("-")) return { color: "#f85149", weight: undefined }
  return { color: undefined, weight: undefined }
}

function parseDiffPreview(output) {
  const raw = String(output || "")
  if (!raw.trim()) return { lines: [], truncated: false, binary: false }
  if (raw.includes("\0") || /^Binary files .+ differ$/m.test(raw)) {
    return { lines: [], truncated: false, binary: true }
  }
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\n$/, "")
  const allLines = normalized.split("\n")
  const truncated = allLines.length > MAX_DIFF_LINES
  const lines = allLines.slice(0, MAX_DIFF_LINES).map((line) =>
    line.length > MAX_DIFF_LINE_LENGTH ? `${line.slice(0, MAX_DIFF_LINE_LENGTH)}…` : line,
  )
  return { lines, truncated, binary: false }
}

function formatStatusSyncSummary(status) {
  if (!status.remoteName) return "No remote"
  if (!status.upstream) return "No upstream"
  if (!status.aheadBehind) return ""
  const { ahead, behind } = status.aheadBehind
  const parts = []
  if (ahead > 0) parts.push(`↑${ahead}`)
  if (behind > 0) parts.push(`↓${behind}`)
  return parts.length === 0 ? "In sync" : parts.join(" ")
}

function findStatusEntryByKey(status, key) {
  if (!status?.groups || !key) return null
  for (const { id } of STATUS_GROUPS) {
    const match = status.groups[id]?.find((entry) => entry.key === key)
    if (match) return match
  }
  return null
}

module.exports = plugin.defineWindow((ctx) => {
  const Process = ctx.GetService("Process")
  const Layout = ctx.GetService("Layout")
  const System = ctx.GetService("System")
  const Sessions = ctx.GetService("Sessions")
  const Composer = ctx.GetService("Composer")
  let Workspace = null
  let App = null
  try {
    Workspace = ctx.GetService("Workspace")
  } catch {}
  try {
    App = ctx.GetService("App")
  } catch {}
  const changed = ctx.CreateSignal()
  const search = ctx.CreateEditor("")
  let state = { status: "idle" }
  let issueState = { status: "idle" }
  let prReqId = 0
  let issuesReqId = 0
  let prInFlight = false
  let issuesInFlight = false
  let statusInFlight = false
  let gitInFlight = false
  let windowVisible = true
  let watchHandles = []
  let watchConns = []
  let watchedDir = ""
  let watchDebounceTimer = null
  let pendingStatusRefresh = false
  let pendingGitRefresh = false
  let activeSection = "prs"
  let selectedTab = "open"
  let issueScope = "open"
  let statusScope = "all"
  let gitScope = "local"
  let sortBy = "updatedAt"
  let visible = PAGE_SIZE
  let activeDir = ""
  let statusState = createEmptyStatusState("")
  let statusReqId = 0
  let expandedDiffKey = null
  let diffState = { key: null, status: "idle" }
  let diffReqId = 0
  let gitState = createEmptyGitState("")
  let gitReqId = 0

  function refreshActiveSection(options) {
    if (activeSection === "status") refreshStatus(activeDir, options)
    else if (activeSection === "git") refreshGit(activeDir, options)
    else if (activeSection === "issues") refreshIssues(options)
    else refresh(options)
  }

  function clearWatchDebounce() {
    if (watchDebounceTimer !== null) {
      clearTimeout(watchDebounceTimer)
      watchDebounceTimer = null
    }
  }

  function closeGitWatchers() {
    for (const conn of watchConns) {
      try {
        conn?.Disconnect?.()
      } catch {}
    }
    watchConns = []
    for (const handle of watchHandles) {
      try {
        handle?.Close?.()
      } catch {}
    }
    watchHandles = []
    watchedDir = ""
  }

  function flushPendingWatchRefreshes() {
    if (!windowVisible) return
    const doStatus = pendingStatusRefresh
    const doGit = pendingGitRefresh
    pendingStatusRefresh = false
    pendingGitRefresh = false
    if (doStatus && statusState.status !== "idle") {
      refreshStatus(activeDir, { silent: true })
    }
    if (doGit && gitState.status !== "idle") {
      refreshGit(activeDir, { silent: true })
    }
  }

  function scheduleWatchRefresh(effect) {
    if (effect.status && statusState.status !== "idle") pendingStatusRefresh = true
    if (effect.git && gitState.status !== "idle") pendingGitRefresh = true
    if (!pendingStatusRefresh && !pendingGitRefresh) return
    if (!windowVisible) return
    clearWatchDebounce()
    watchDebounceTimer = setTimeout(() => {
      watchDebounceTimer = null
      flushPendingWatchRefreshes()
    }, WATCH_DEBOUNCE_MS)
  }

  function handleWatchedPath(rawPath, source) {
    const effect = classifyChangedPath(rawPath, source)
    if (!effect.status && !effect.git) return
    scheduleWatchRefresh(effect)
  }

  function setupGitWatchers(dir) {
    if (!Workspace?.WatchPath) return
    const targetDir = dir || ""
    if (!targetDir) {
      closeGitWatchers()
      return
    }
    if (targetDir === watchedDir && watchHandles.length > 0) return
    closeGitWatchers()
    watchedDir = targetDir
    for (const relPath of GIT_WATCH_PATHS) {
      try {
        const handle = Workspace.WatchPath(relPath)
        if (!handle) continue
        watchHandles.push(handle)
        const source = relPath === ".git" ? "git-dir" : "git-ref"
        const conn = handle.Changed?.Connect?.((changedPath) => {
          handleWatchedPath(changedPath || relPath, source)
        })
        if (conn) watchConns.push(conn)
      } catch {
        // Path may not exist yet (e.g. non-git folder or repo without remotes).
      }
    }
  }

  function resetVisible() {
    visible = PAGE_SIZE
    changed.Fire()
  }

  function resolveDirectory(hint) {
    if (hint) return hint
    try {
      const routed = Sessions?.Routed?.()
      if (routed?.directory) return routed.directory
    } catch {}
    try {
      const composerDir = Composer?.Directory?.()
      if (composerDir) return composerDir
    } catch {}
    return activeDir || ""
  }

  function syncDirectory(hint) {
    const nextDir = resolveDirectory(hint)
    if (nextDir === activeDir) return false
    activeDir = nextDir
    gitReqId += 1
    statusReqId += 1
    diffReqId += 1
    statusInFlight = false
    gitInFlight = false
    pendingStatusRefresh = false
    pendingGitRefresh = false
    clearWatchDebounce()
    setupGitWatchers(nextDir)
    gitState = createEmptyGitState(nextDir)
    statusState = createEmptyStatusState(nextDir)
    expandedDiffKey = null
    diffState = { key: null, status: "idle" }
    if (activeSection === "git") {
      visible = PAGE_SIZE
      task.spawn(() => refreshGit(nextDir))
    } else if (activeSection === "status") {
      visible = PAGE_SIZE
      task.spawn(() => refreshStatus(nextDir))
    }
    return true
  }

  search.Changed.Connect(resetVisible)

  const routedConn = Sessions?.RoutedChanged?.Connect?.((session) => {
    const didChange = syncDirectory(session?.directory)
    if (didChange) changed.Fire()
  })
  const fileChangedConn = Workspace?.FileChanged?.Connect?.((changedPath) => {
    handleWatchedPath(changedPath, "workspace")
  })
  const visibilityConn = App?.VisibilityChanged?.Connect?.((isVisible) => {
    const nextVisible = Boolean(isVisible)
    if (nextVisible === windowVisible) return
    windowVisible = nextVisible
    if (!windowVisible) {
      clearWatchDebounce()
      return
    }
    flushPendingWatchRefreshes()
  })
  ctx.Disposing?.Connect?.(() => {
    clearWatchDebounce()
    closeGitWatchers()
    routedConn?.Disconnect?.()
    fileChangedConn?.Disconnect?.()
    visibilityConn?.Disconnect?.()
  })

  function runGit(dir, args, timeout = 15) {
    return Process.RunAsync({
      program: "git",
      args,
      cwd: dir,
      env: GIT_ENV,
      timeout,
    })
  }

  function refresh(options) {
    const silent = Boolean(options?.silent)
    if (silent && (prInFlight || state.status === "loading")) return
    if (!silent && state.status === "loading") return
    const reqId = ++prReqId
    prInFlight = true
    const hadReady = state.status === "ready"
    if (!silent) {
      state = { status: "loading" }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const result = await Process.RunAsync({
          program: "gh",
          args: [
            "search", "prs", "--author", "@me", "--archived=false",
            "--sort", "updated", "--order", "desc", "--limit", String(SEARCH_LIMIT),
            "--json", "number,title,url,repository,state,updatedAt,createdAt,author",
          ],
          env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
          timeout: 30,
        })
        if (reqId !== prReqId) return
        if (!result.ok) {
          throw new Error(String(result.stderr || result.error || "GitHub CLI failed.").trim())
        }
        const rows = JSON.parse(result.stdout)
        if (!Array.isArray(rows)) throw new Error("Unexpected response from GitHub CLI.")
        state = {
          status: "ready",
          tabs: {
            open: rows.filter((pr) => pr.state === "open"),
            closed: rows.filter((pr) => pr.state === "closed" || pr.state === "merged"),
          },
          limited: rows.length === SEARCH_LIMIT,
        }
        if (!silent) visible = PAGE_SIZE
        prInFlight = false
      } catch (error) {
        if (reqId !== prReqId) return
        prInFlight = false
        if (!(silent && hadReady)) {
          state = { status: "error", message: String(error.message || error).slice(0, 500) }
        }
      }
      changed.Fire()
    })
  }

  function refreshIssues(options) {
    const silent = Boolean(options?.silent)
    if (silent && (issuesInFlight || issueState.status === "loading")) return
    if (!silent && issueState.status === "loading") return
    const reqId = ++issuesReqId
    issuesInFlight = true
    const hadReady = issueState.status === "ready"
    if (!silent) {
      issueState = { status: "loading" }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const result = await Process.RunAsync({
          program: "gh",
          args: [
            "search", "issues", "--author", "@me", "--archived=false",
            "--sort", "updated", "--order", "desc", "--limit", String(SEARCH_LIMIT),
            "--json", "number,title,url,repository,state,updatedAt,createdAt,author,labels,commentsCount",
          ],
          env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
          timeout: 30,
        })
        if (reqId !== issuesReqId) return
        if (!result.ok) {
          throw new Error(String(result.stderr || result.error || "GitHub CLI failed.").trim())
        }
        const rows = JSON.parse(result.stdout)
        if (!Array.isArray(rows)) throw new Error("Unexpected response from GitHub CLI.")
        issueState = {
          status: "ready",
          tabs: {
            open: rows.filter((issue) => issue.state === "open"),
            closed: rows.filter((issue) => issue.state === "closed"),
          },
          limited: rows.length === SEARCH_LIMIT,
        }
        if (!silent) visible = PAGE_SIZE
        issuesInFlight = false
      } catch (error) {
        if (reqId !== issuesReqId) return
        issuesInFlight = false
        if (!(silent && hadReady)) {
          issueState = { status: "error", message: String(error.message || error).slice(0, 500) }
        }
      }
      changed.Fire()
    })
  }

  async function loadStatusData(dir) {
    const topResult = await runGit(dir, ["rev-parse", "--show-toplevel"])
    if (!topResult.ok) {
      const detail = String(topResult.stderr || topResult.error || "").trim()
      if (/not a git repository/i.test(detail)) {
        throw new Error("Current workspace is not a Git repository.")
      }
      throw new Error(detail || "Could not read Git repository.")
    }
    const repoRoot = topResult.stdout.trim() || dir

    const [statusRes, remotesRes] = await Promise.all([
      runGit(repoRoot, ["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch"]),
      runGit(repoRoot, ["remote"]),
    ])
    if (!statusRes.ok) {
      throw new Error(String(statusRes.stderr || statusRes.error || "Failed to read git status.").trim())
    }

    const parsed = parseGitStatus(statusRes.stdout)
    const remotes = remotesRes.ok
      ? remotesRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : []
    let remoteName = ""
    if (parsed.upstream) {
      const slash = parsed.upstream.indexOf("/")
      remoteName = slash > 0 ? parsed.upstream.slice(0, slash) : ""
    }
    if (!remoteName && remotes.length > 0) {
      remoteName = remotes.includes("origin") ? "origin" : remotes[0]
    }
    const remoteUrlRes = remoteName
      ? await runGit(repoRoot, ["remote", "get-url", remoteName])
      : { ok: false, stdout: "" }
    const githubRepoUrl = remoteUrlRes.ok ? parseGithubRepoUrl(remoteUrlRes.stdout) : null

    return {
      status: "ready",
      directory: dir,
      repoRoot,
      remoteName,
      githubRepoUrl,
      ...parsed,
    }
  }

  function loadDiff(entry, repoRoot, options) {
    const silent = Boolean(options?.silent)
    const dir = repoRoot || statusState.repoRoot || activeDir
    if (!dir || !entry) return
    const reqId = ++diffReqId
    if (entry.group === "untracked" && entry.path.endsWith("/")) {
      diffState = {
        key: entry.key,
        status: "ready",
        lines: [],
        truncated: false,
        binary: false,
        note: "Untracked directory — preview is available for individual files only.",
      }
      changed.Fire()
      return
    }
    const hadReady = diffState.key === entry.key && diffState.status === "ready"
    if (!silent || !hadReady) {
      diffState = { key: entry.key, status: "loading" }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        let args
        let allowExit1 = false
        if (entry.group === "staged") {
          args = entry.origPath
            ? ["--no-optional-locks", "diff", "--cached", "--no-color", "--no-ext-diff", "-M", "--", entry.origPath, entry.path]
            : ["--no-optional-locks", "diff", "--cached", "--no-color", "--no-ext-diff", "--", entry.path]
        } else if (entry.group === "untracked") {
          args = ["--no-optional-locks", "diff", "--no-index", "--no-color", "--no-ext-diff", "--", "/dev/null", entry.path]
          allowExit1 = true
        } else {
          args = ["--no-optional-locks", "diff", "--no-color", "--no-ext-diff", "--", entry.path]
        }
        const res = await runGit(dir, args, 15)
        if (reqId !== diffReqId) return
        const succeeded = res.ok || (allowExit1 && res.code === 1 && !res.error && !res.timedOut)
        if (!succeeded) {
          throw new Error(String(res.stderr || res.error || "Failed to load diff.").trim())
        }
        const preview = parseDiffPreview(res.stdout)
        diffState = {
          key: entry.key,
          status: "ready",
          ...preview,
          note: preview.binary
            ? "Binary file — no text diff available."
            : preview.lines.length === 0
              ? "No textual diff to display."
              : "",
        }
      } catch (error) {
        if (reqId !== diffReqId) return
        if (!(silent && hadReady)) {
          diffState = {
            key: entry.key,
            status: "error",
            message: String(error.message || error).slice(0, 500),
          }
        }
      }
      changed.Fire()
    })
  }

  function toggleDiff(entry) {
    if (!entry) return
    if (expandedDiffKey === entry.key) {
      expandedDiffKey = null
      diffReqId += 1
      diffState = { key: null, status: "idle" }
      changed.Fire()
      return
    }
    expandedDiffKey = entry.key
    loadDiff(entry, statusState.repoRoot)
  }

  function refreshStatus(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    activeDir = dir
    if (!dir) {
      statusReqId += 1
      diffReqId += 1
      statusInFlight = false
      statusState = { status: "no-workspace", directory: "" }
      expandedDiffKey = null
      diffState = { key: null, status: "idle" }
      changed.Fire()
      return
    }
    if (silent && (statusInFlight || statusState.status === "loading")) return
    const reqId = ++statusReqId
    statusInFlight = true
    const hadReady = statusState.directory === dir && statusState.status === "ready"
    if (!silent || !hadReady) {
      statusState = {
        ...(statusState.directory === dir ? statusState : createEmptyStatusState(dir)),
        status: "loading",
        directory: dir,
      }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const next = await loadStatusData(dir)
        if (reqId !== statusReqId) return
        statusState = next
        statusInFlight = false
        if (expandedDiffKey) {
          const existing = findStatusEntryByKey(next, expandedDiffKey)
          if (existing) {
            loadDiff(existing, next.repoRoot, { silent })
          } else {
            expandedDiffKey = null
            diffReqId += 1
            diffState = { key: null, status: "idle" }
          }
        }
      } catch (error) {
        if (reqId !== statusReqId) return
        statusInFlight = false
        if (!(silent && hadReady)) {
          statusState = {
            status: "error",
            directory: dir,
            message: String(error.message || error).slice(0, 500),
          }
          expandedDiffKey = null
          diffReqId += 1
          diffState = { key: null, status: "idle" }
        }
      }
      changed.Fire()
    })
  }

  async function loadGitData(dir) {
    const topResult = await runGit(dir, ["rev-parse", "--show-toplevel"])
    if (!topResult.ok) {
      const detail = String(topResult.stderr || topResult.error || "").trim()
      if (/not a git repository/i.test(detail)) {
        throw new Error("Current workspace is not a Git repository.")
      }
      throw new Error(detail || "Could not read Git repository.")
    }
    const repoRoot = topResult.stdout.trim() || dir

    const [branchRes, upstreamRes, remotesRes] = await Promise.all([
      runGit(repoRoot, ["branch", "--show-current"]),
      runGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
      runGit(repoRoot, ["remote"]),
    ])

    const branch = branchRes.ok ? branchRes.stdout.trim() : ""
    const remotes = remotesRes.ok
      ? remotesRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : []

    let remoteRef = ""
    let hasUpstream = false
    let remoteName = ""
    if (upstreamRes.ok && upstreamRes.stdout.trim()) {
      remoteRef = upstreamRes.stdout.trim()
      hasUpstream = true
      const slash = remoteRef.indexOf("/")
      remoteName = slash > 0 ? remoteRef.slice(0, slash) : ""
    }
    if (!remoteName && remotes.length > 0) {
      remoteName = remotes.includes("origin") ? "origin" : remotes[0]
    }
    if (!remoteRef && remoteName && branch) {
      const candidate = `${remoteName}/${branch}`
      const verifyRes = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/${candidate}`])
      if (verifyRes.ok) remoteRef = candidate
    }
    if (!remoteRef && remoteName) {
      const symRes = await runGit(repoRoot, ["symbolic-ref", "--short", `refs/remotes/${remoteName}/HEAD`])
      if (symRes.ok && symRes.stdout.trim()) remoteRef = symRes.stdout.trim()
    }

    const remoteUrlRes = remoteName
      ? await runGit(repoRoot, ["remote", "get-url", remoteName])
      : { ok: false, stdout: "" }
    const githubRepoUrl = remoteUrlRes.ok ? parseGithubRepoUrl(remoteUrlRes.stdout) : null

    const localLogPromise = runGit(repoRoot, [
      "log", `--max-count=${GIT_LOG_LIMIT}`, `--format=${GIT_LOG_FORMAT}`, "HEAD",
    ])
    const remoteLogPromise = remoteRef
      ? runGit(repoRoot, [
          "log", `--max-count=${GIT_LOG_LIMIT}`, `--format=${GIT_LOG_FORMAT}`, remoteRef,
        ])
      : remoteName
        ? runGit(repoRoot, [
            "log", `--max-count=${GIT_LOG_LIMIT}`, `--format=${GIT_LOG_FORMAT}`, `--remotes=${remoteName}`,
          ])
        : Promise.resolve({ ok: true, stdout: "", stderr: "" })
    const revListPromise = remoteRef
      ? runGit(repoRoot, ["rev-list", "--left-right", "--count", `HEAD...${remoteRef}`])
      : Promise.resolve({ ok: false, stdout: "" })

    const [localLogRes, remoteLogRes, revListRes] = await Promise.all([
      localLogPromise,
      remoteLogPromise,
      revListPromise,
    ])

    let localCommits = []
    if (localLogRes.ok) {
      localCommits = parseGitLog(localLogRes.stdout)
    } else if (!/does not have any commits yet|ambiguous argument 'HEAD'/i.test(String(localLogRes.stderr || ""))) {
      throw new Error(String(localLogRes.stderr || localLogRes.error || "Failed to read local git log.").trim())
    }

    let remoteCommits = []
    let remoteUsingAllRefs = false
    if (remoteLogRes.ok) {
      remoteCommits = parseGitLog(remoteLogRes.stdout)
      if (!remoteRef && remoteName && remoteCommits.length > 0) {
        remoteUsingAllRefs = true
      }
    }

    return {
      status: "ready",
      directory: dir,
      repoRoot,
      branch,
      hasUpstream,
      remoteName,
      remoteRef,
      remoteUsingAllRefs,
      githubRepoUrl,
      aheadBehind: revListRes.ok ? parseAheadBehind(revListRes.stdout) : null,
      commits: {
        local: localCommits,
        remote: remoteCommits,
      },
      limited: {
        local: localCommits.length === GIT_LOG_LIMIT,
        remote: remoteCommits.length === GIT_LOG_LIMIT,
      },
      fetching: false,
      fetchError: null,
    }
  }

  function refreshGit(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    activeDir = dir
    if (!dir) {
      gitReqId += 1
      gitInFlight = false
      gitState = { status: "no-workspace", directory: "", fetching: false, fetchError: null }
      changed.Fire()
      return
    }
    if (silent && (gitInFlight || gitState.status === "loading" || gitState.fetching)) return
    const reqId = ++gitReqId
    gitInFlight = true
    const hadReady = gitState.directory === dir && gitState.status === "ready"
    const preserveFetching = gitState.directory === dir && gitState.fetching
    if (!silent || !hadReady) {
      gitState = {
        ...(gitState.directory === dir ? gitState : createEmptyGitState(dir)),
        status: "loading",
        directory: dir,
        fetching: preserveFetching,
        fetchError: null,
      }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const next = await loadGitData(dir)
        if (reqId !== gitReqId) return
        gitState = { ...next, fetching: false }
        gitInFlight = false
      } catch (error) {
        if (reqId !== gitReqId) return
        gitInFlight = false
        if (!(silent && hadReady)) {
          gitState = {
            status: "error",
            directory: dir,
            message: String(error.message || error).slice(0, 500),
            fetching: false,
            fetchError: null,
          }
        }
      }
      changed.Fire()
    })
  }

  function fetchRemote() {
    const dir = gitState.repoRoot || resolveDirectory()
    if (!dir || gitState.fetching || !gitState.remoteName) return
    const reqId = ++gitReqId
    gitInFlight = true
    const remoteName = gitState.remoteName
    gitState = { ...gitState, fetching: true, fetchError: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const fetchRes = await runGit(dir, ["fetch", "--prune", remoteName], 30)
        if (reqId !== gitReqId) return
        if (!fetchRes.ok) {
          gitInFlight = false
          const message = String(fetchRes.stderr || fetchRes.error || "git fetch failed.").trim().slice(0, 500)
          gitState = { ...gitState, fetching: false, fetchError: message }
          changed.Fire()
          return
        }
        const next = await loadGitData(gitState.directory || dir)
        if (reqId !== gitReqId) return
        gitInFlight = false
        gitState = { ...next, fetching: false, fetchError: null }
      } catch (error) {
        if (reqId !== gitReqId) return
        gitInFlight = false
        gitState = {
          ...gitState,
          fetching: false,
          fetchError: String(error.message || error).slice(0, 500),
        }
      }
      changed.Fire()
    })
  }

  function renderRows(view, rows) {
    if (rows.length === 0) {
      return [ui.text(`No matching ${selectedTab} pull requests.`, { px: 10, py: 10 })]
    }
    const entries = rows.slice(0, visible).map((pr) => {
      const status = PR_STATUS[pr.state]
      const id = `${pr.repository.nameWithOwner}#${pr.number}`
      const author = pr.author?.login || "Unknown author"
      return ui.frame({ key: id, gap: 3, px: 10, py: 8, border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon("review", { size: 15, color: status.color }),
          ui.button({
            text: pr.title,
            label: `${pr.title}, ${id}`,
            help: pr.title,
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => {
              if (GITHUB_PR_URL.test(pr.url)) {
                System.OpenExternal(pr.url)
              }
            }),
          }),
        ]),
        ui.text(`${id} · ${author} · ${status.label} · Updated ${pr.updatedAt.slice(0, 10)}`, {
          pl: 21, size: 12, color: "text-weak", wrap: true,
        }),
      ])
    })
    if (visible < rows.length) {
      entries.push(ui.button({
        key: "show-more",
        text: "Show more",
        onPress: view.Handler(() => {
          visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderIssueRows(view, rows) {
    if (rows.length === 0) {
      return [ui.text(`No matching ${issueScope} issues.`, { px: 10, py: 10 })]
    }
    const entries = rows.slice(0, visible).map((issue) => {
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
    if (visible < rows.length) {
      entries.push(ui.button({
        key: "show-more-issues",
        text: "Show more",
        onPress: view.Handler(() => {
          visible += PAGE_SIZE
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
        if (gitScope === "remote" && !gitState.remoteName) {
          emptyText = "No Git remote configured."
        } else if (gitScope === "remote" && !gitState.remoteRef) {
          emptyText = "No remote-tracking ref found. Click Fetch to update remotes."
        } else {
          emptyText = "No commits yet."
        }
      }
      return [ui.text(emptyText, { px: 10, py: 10, color: "text-weak" })]
    }
    const repoUrl = gitState.githubRepoUrl
    const iconColor = COMMIT_SCOPE_COLOR[gitScope]
    const entries = commits.slice(0, visible).map((commit) => {
      const commitUrl = repoUrl ? `${repoUrl}/commit/${commit.hash}` : null
      const canOpen = commitUrl && GITHUB_COMMIT_URL.test(commitUrl)
      const metaParts = [commit.author, formatCommitDate(commit.date)].filter(Boolean)
      if (commit.refs) metaParts.push(commit.refs)
      return ui.frame({
        key: `${gitScope}-${commit.hash}`,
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
    if (visible < commits.length) {
      entries.push(ui.button({
        key: "show-more-commits",
        text: "Show more",
        onPress: view.Handler(() => {
          visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderGitMeta() {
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
    if (diffState.key !== entry.key || diffState.status === "idle" || diffState.status === "loading") {
      return ui.frame({
        key: `diff-${entry.key}`,
        mt: 4,
        ml: 18,
        px: 8,
        py: 6,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 6,
      }, [
        ui.text("Loading diff…", { size: 11, color: "text-weak" }),
      ])
    }
    if (diffState.status === "error") {
      return ui.frame({
        key: `diff-${entry.key}`,
        mt: 4,
        ml: 18,
        px: 8,
        py: 6,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 6,
      }, [
        ui.text(`Could not load diff: ${diffState.message}`, { size: 11, color: "#f85149", wrap: true }),
      ])
    }
    if (diffState.note) {
      return ui.frame({
        key: `diff-${entry.key}`,
        mt: 4,
        ml: 18,
        px: 8,
        py: 6,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 6,
      }, [
        ui.text(diffState.note, { size: 11, color: "text-weak", wrap: true }),
      ])
    }
    return ui.frame({
      key: `diff-${entry.key}`,
      mt: 4,
      ml: 18,
      px: 8,
      py: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 6,
    }, [
      ui.col({ w: "full", gap: 1, scrollX: true }, diffState.lines.map((line, index) => {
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
    const isExpanded = expandedDiffKey === entry.key
    const displayPath = entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path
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
          onPress: view.Handler(() => toggleDiff(entry)),
        }),
      ]),
      ...(isExpanded ? [renderDiffPreview(entry)] : []),
    ])
  }

  function renderStatusRows(view, groupedEntries) {
    const hasQuery = Boolean(search.Text().trim())
    const totalMatches = STATUS_GROUPS.reduce((sum, { id }) => sum + groupedEntries[id].length, 0)
    if (totalMatches === 0) {
      if (hasQuery) {
        return [ui.text("No matching files.", { px: 10, py: 10, color: "text-weak" })]
      }
      if (statusScope === "all") {
        return [ui.text("Working tree is clean.", { px: 10, py: 10, color: "text-weak" })]
      }
      const scopeLabel = STATUS_SCOPES.find((s) => s.id === statusScope)?.label?.toLowerCase() || statusScope
      return [ui.text(`No ${scopeLabel} files.`, { px: 10, py: 10, color: "text-weak" })]
    }

    const entries = []
    let remaining = visible
    const groupsToRender = statusScope === "all"
      ? STATUS_GROUPS.filter(({ id }) => groupedEntries[id].length > 0)
      : STATUS_GROUPS.filter(({ id }) => id === statusScope)

    for (const { id, label } of groupsToRender) {
      const items = groupedEntries[id]
      if (items.length === 0 || remaining <= 0) continue
      if (statusScope === "all") {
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

    if (visible < totalMatches) {
      entries.push(ui.button({
        key: "show-more-status",
        text: "Show more",
        onPress: view.Handler(() => {
          visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderStatusMeta() {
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

  function renderPanel(view) {
    const isGitTab = activeSection === "git"
    const isStatusTab = activeSection === "status"
    const isIssuesTab = activeSection === "issues"
    const query = search.Text().trim().toLowerCase()
    const tabs = state.tabs
    const issueTabs = issueState.tabs
    const matching = (tab) => (tabs?.[tab] || []).filter((pr) =>
      `${pr.title} ${pr.repository.nameWithOwner}#${pr.number}`.toLowerCase().includes(query),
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
    const openRows = matching("open")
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
    const localCommits = gitState.status === "ready" ? matchingCommits("local") : []
    const remoteCommits = gitState.status === "ready" ? matchingCommits("remote") : []

    let content = [ui.text("Loading pull requests…", { px: 10, py: 10 })]
    if (isStatusTab) {
      if (statusState.status === "no-workspace") {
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
        const rows = gitScope === "local" ? localCommits : remoteCommits
        content = renderCommitRows(view, rows)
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
        const rows = issueScope === "open" ? openIssueRows : closedIssueRows
        rows.sort((a, b) => (b[sortBy] || "").localeCompare(a[sortBy] || ""))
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
        const rows = selectedTab === "open" ? openRows : closedRows
        rows.sort((a, b) => b[sortBy].localeCompare(a[sortBy]))
        content = renderRows(view, rows)
      }
    }

    const isRefreshing = isStatusTab
      ? statusState.status === "loading"
      : isGitTab
        ? gitState.status === "loading"
        : isIssuesTab
          ? issueState.status === "loading"
          : state.status === "loading"
    const headerTitle = isStatusTab
      ? "Git status"
      : isGitTab
        ? "Git log"
        : isIssuesTab
          ? "Authored issues"
          : "Authored by me"
    const headerGithubUrl = isStatusTab && statusState.githubRepoUrl
      ? statusState.githubRepoUrl
      : isGitTab && gitState.githubRepoUrl
        ? gitState.githubRepoUrl
        : isIssuesTab
          ? ISSUES_SEARCH_URL
          : SEARCH_URL
    const headerGithubLabel = (isStatusTab && statusState.githubRepoUrl) || (isGitTab && gitState.githubRepoUrl)
      ? "View repository on GitHub"
      : isIssuesTab
        ? "View authored issues on GitHub"
        : "View authored PRs on GitHub"
    const showLimitNote = isStatusTab
      ? false
      : isGitTab
        ? gitState.status === "ready" && gitState.limited?.[gitScope]
        : isIssuesTab
          ? Boolean(issueState.limited)
          : Boolean(state.limited)
    const searchLabel = isStatusTab
      ? "Filter changed files"
      : isGitTab
        ? "Filter commits"
        : isIssuesTab
          ? "Filter issues"
          : "Filter pull requests"
    const searchPlaceholder = isStatusTab
      ? "Filter by path or status (e.g. modified, staged, untracked)"
      : isGitTab
        ? "Filter by message, hash, author, or ref"
        : isIssuesTab
          ? "Filter by title, repository, #number, author, or label"
          : "Filter by title, repository, or #number"

    const hasConflicts = Boolean(statusState.groups?.conflicts?.length) || statusScope === "conflicts"
    const visibleStatusScopes = STATUS_SCOPES.filter(({ id }) => id !== "conflicts" || hasConflicts)

    const subTabRow = isStatusTab
      ? ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1", wrap: true }, [
          ...visibleStatusScopes.map(({ id, label }) => {
            const count = id === "all" ? statusTotalCount : filteredStatus[id].length
            return ui.button({
              key: `status-scope-${id}`,
              text: statusReady ? `${label}  ${count}` : label,
              pressed: statusScope === id,
              variant: statusScope === id ? "neutral" : "ghost-muted",
              onPress: view.Handler(() => {
                statusScope = id
                resetVisible()
              }),
            })
          }),
        ])
      : isGitTab
        ? ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1" }, [
            ...GIT_SCOPES.map(({ id, label }) => {
              const count = id === "local" ? localCommits.length : remoteCommits.length
              return ui.button({
                key: `git-scope-${id}`,
                text: gitState.status === "ready" ? `${label}  ${count}` : label,
                pressed: gitScope === id,
                variant: gitScope === id ? "neutral" : "ghost-muted",
                onPress: view.Handler(() => {
                  gitScope = id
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
              onPress: view.Handler(fetchRemote),
            }),
          ])
        : ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1" }, [
            ...STATE_TABS.map(({ id, label }) => {
              const isLoaded = isIssuesTab ? Boolean(issueTabs) : Boolean(tabs)
              const count = isIssuesTab
                ? (id === "open" ? openIssueRows.length : closedIssueRows.length)
                : (id === "open" ? openRows.length : closedRows.length)
              const current = isIssuesTab ? issueScope : selectedTab
              return ui.button({
                key: `${activeSection}-${id}`,
                text: isLoaded ? `${label}  ${count}` : label,
                pressed: current === id,
                variant: current === id ? "neutral" : "ghost-muted",
                onPress: view.Handler(() => {
                  if (isIssuesTab) issueScope = id
                  else selectedTab = id
                  resetVisible()
                }),
              })
            }),
            ui.spacer({ grow: 1 }),
            ui.select({
              label: isIssuesTab ? "Sort issues" : "Sort pull requests",
              value: sortBy,
              options: SORT_OPTIONS,
              onChange: view.Handler(({ value }) => {
                if (!SORT_OPTIONS.some((option) => option.value === value)) return
                sortBy = value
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
          onPress: view.Handler(() => refreshActiveSection()),
        }),
        ui.iconButton({
          icon: "github",
          label: headerGithubLabel,
          variant: "ghost",
          onPress: view.Handler(() => {
            if (
              headerGithubUrl === SEARCH_URL ||
              headerGithubUrl === ISSUES_SEARCH_URL ||
              GITHUB_REPO_URL.test(headerGithubUrl)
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
      }, SECTIONS.map(({ id, label }) => {
        const count = id === "prs"
          ? (tabs ? openRows.length + closedRows.length : null)
          : id === "issues"
            ? (issueTabs ? openIssueRows.length + closedIssueRows.length : null)
            : id === "status"
              ? (statusReady ? statusTotalCount : null)
              : (gitState.status === "ready" ? (gitScope === "local" ? localCommits.length : remoteCommits.length) : null)
        return ui.button({
          key: `section-${id}`,
          text: count !== null ? `${label}  ${count}` : label,
          size: "small",
          grow: 1,
          pressed: activeSection === id,
          variant: activeSection === id ? "neutral" : "ghost-muted",
          onPress: view.Handler(() => {
            activeSection = id
            visible = PAGE_SIZE
            if (id === "status") {
              const dir = resolveDirectory()
              if (dir !== activeDir || statusState.status === "idle") {
                refreshStatus(dir)
                return
              }
            } else if (id === "git") {
              const dir = resolveDirectory()
              if (dir !== activeDir || gitState.status === "idle") {
                refreshGit(dir)
                return
              }
            } else if (id === "issues") {
              if (issueState.status === "idle") {
                refreshIssues()
                return
              }
            } else if (state.status === "idle") {
              refresh()
              return
            }
            changed.Fire()
          }),
        })
      })),
      ui.field({
        key: "search",
        editor: search,
        w: "full",
        label: searchLabel,
        placeholder: searchPlaceholder,
        icon: "magnifying-glass",
        clearable: query !== "",
      }),
      ui.frame({ w: "full", grow: 1, minH: 0, border: "border-weak", borderWidth: 1 }, [
        subTabRow,
        ...(isStatusTab ? renderStatusMeta() : []),
        ...(isGitTab ? renderGitMeta() : []),
        ui.col({
          key: isStatusTab
            ? `status-${statusScope}-${statusState.directory}`
            : isGitTab
              ? `git-${gitScope}-${gitState.directory}`
              : isIssuesTab
                ? `issues-${issueScope}`
                : selectedTab,
          w: "full",
          grow: 1,
          minH: 0,
          scrollY: true,
        }, content),
      ]),
      ...(showLimitNote
        ? [
            ui.text(
              isGitTab
                ? `Showing up to ${GIT_LOG_LIMIT} recent commits.`
                : isIssuesTab
                  ? "Showing up to 1,000 recent issues from GitHub search."
                  : "Showing up to 1,000 recent PRs from GitHub search.",
              { color: "text-weak" },
            ),
          ]
        : []),
    ])
  }

  ctx.AddPanel({
    id: "main",
    title: "GitHub & Git",
    description: "Your authored GitHub PRs and issues, plus git status and local/remote git log",
    icon: "github",
    onFocus: (props) => {
      syncDirectory(props?.directory)
      if (activeSection === "status") {
        if (statusState.status === "idle") refreshStatus(activeDir)
      } else if (activeSection === "git") {
        if (gitState.status === "idle") refreshGit(activeDir)
      } else if (activeSection === "issues") {
        if (issueState.status === "idle") refreshIssues()
      } else if (state.status === "idle") {
        refresh()
      }
    },
    render: (view, props) => {
      syncDirectory(props?.directory)
      if (activeSection === "status") {
        if (statusState.status === "idle") task.spawn(() => refreshStatus(activeDir))
      } else if (activeSection === "git") {
        if (gitState.status === "idle") task.spawn(() => refreshGit(activeDir))
      } else if (activeSection === "issues") {
        if (issueState.status === "idle") task.spawn(refreshIssues)
      } else if (state.status === "idle") {
        task.spawn(refresh)
      }
      return view.Memo("opencode-github-git", changed.Version(), () => renderPanel(view))
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Open GitHub & Git",
    run: () => Layout.OpenPanel("main"),
  })
})
