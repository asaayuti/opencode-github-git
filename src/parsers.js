const {
  MAX_DIFF_LINES,
  MAX_DIFF_LINE_LENGTH,
  GIT_FIELD_SEP,
  GIT_RECORD_SEP,
  GIT_HISTORY_FILES,
} = require("./constants")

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

function normalizeProjectVersion(raw) {
  const value = String(raw || "").trim()
  if (!value || value.length > 64) return ""
  return /^[\w.+-]+$/.test(value) ? value : ""
}

function parseTomlSectionVersion(text, allowedSections) {
  let section = ""
  const lines = String(text || "").split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#")) continue
    const tableMatch = line.match(/^\[([^\]]+)\]$/)
    if (tableMatch) {
      section = tableMatch[1].trim()
      continue
    }
    if (!allowedSections.includes(section)) continue
    const verMatch = line.match(/^version\s*=\s*["']([^"']+)["'](?:\s*#.*)?$/)
    if (verMatch) {
      const normalized = normalizeProjectVersion(verMatch[1])
      if (normalized) return normalized
    }
  }
  return ""
}

function parseProjectVersion(fileName, text) {
  if (!text) return ""
  if (fileName === "package.json") {
    try {
      const pkg = JSON.parse(text)
      return typeof pkg?.version === "string" ? normalizeProjectVersion(pkg.version) : ""
    } catch {
      return ""
    }
  }
  if (fileName === "plugin.toml") return parseTomlSectionVersion(text, [""])
  if (fileName === "Cargo.toml") return parseTomlSectionVersion(text, ["package"])
  if (fileName === "pyproject.toml") return parseTomlSectionVersion(text, ["project", "tool.poetry"])
  return ""
}

function parseOpenCodeJsonText(stdout) {
  const chunks = []
  let error = ""
  const lines = String(stdout || "").split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || !line.startsWith("{")) continue
    try {
      const event = JSON.parse(line)
      if (event?.type === "text" && typeof event?.part?.text === "string") {
        chunks.push(event.part.text)
      } else if (event?.type === "error") {
        error = String(
          event?.error?.data?.message ||
          event?.error?.message ||
          event?.message ||
          "AI command failed.",
        ).trim()
      }
    } catch {
      // Ignore non-JSON diagnostic lines.
    }
  }
  return { text: chunks.join(""), error }
}

function sanitizeCommitMessage(rawText) {
  let text = String(rawText || "").trim()
  if (!text) return ""
  const fenceMatch = text.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n?```$/)
  if (fenceMatch) text = fenceMatch[1].trim()
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return ""
  let subject = lines[0].replace(/^(?:commit\s+message|message)\s*:\s*/i, "").trim()
  if (
    (subject.startsWith("\"") && subject.endsWith("\"")) ||
    (subject.startsWith("'") && subject.endsWith("'")) ||
    (subject.startsWith("`") && subject.endsWith("`"))
  ) {
    subject = subject.slice(1, -1).trim()
  }
  return subject.slice(0, 200)
}

module.exports = {
  normalizeWatchPath,
  classifyGitInnerPath,
  classifyChangedPath,
  parseAheadBehind,
  parseGitLog,
  parseGitStatus,
  classifyDiffLine,
  parseDiffPreview,
  parseProjectVersion,
  parseOpenCodeJsonText,
  sanitizeCommitMessage,
}
