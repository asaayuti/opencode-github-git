const {
  MAX_DIFF_LINES,
  MAX_DIFF_LINE_LENGTH,
  GIT_FIELD_SEP,
  GIT_RECORD_SEP,
  GIT_HISTORY_FILES,
  STASH_REF_RE,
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

function normalizeCodePath(rawPath) {
  const parts = String(rawPath || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part && part !== ".")
  if (parts.some((part) => part === "..")) return ""
  return parts.join("/")
}

function parseCodeEntries(fileOutput, deletedOutput, currentPath) {
  const current = normalizeCodePath(currentPath)
  const prefix = current ? `${current}/` : ""
  const deleted = new Set()
  for (const raw of String(deletedOutput || "").split("\0")) {
    if (!raw) continue
    const normalized = String(raw).replace(/\\/g, "/").replace(/^\.\//, "")
    if (normalized) deleted.add(normalized)
  }
  const dirs = new Map()
  const files = new Map()
  for (const raw of String(fileOutput || "").split("\0")) {
    if (!raw) continue
    const filePath = String(raw).replace(/\\/g, "/").replace(/^\.\//, "")
    if (!filePath || deleted.has(filePath)) continue
    if (prefix && !filePath.startsWith(prefix)) continue
    const rel = prefix ? filePath.slice(prefix.length) : filePath
    if (!rel) continue
    const slash = rel.indexOf("/")
    if (slash >= 0) {
      const name = rel.slice(0, slash)
      if (!name) continue
      const dirPath = prefix ? `${prefix}${name}` : name
      if (!dirs.has(dirPath)) {
        dirs.set(dirPath, { key: `code:dir:${dirPath}`, type: "dir", name, path: dirPath })
      }
    } else {
      const fullPath = prefix ? `${prefix}${rel}` : rel
      if (!files.has(fullPath)) {
        files.set(fullPath, { key: `code:file:${fullPath}`, type: "file", name: rel, path: fullPath })
      }
    }
  }
  const sortByName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  return [...dirs.values()].sort(sortByName).concat([...files.values()].sort(sortByName))
}

function parseGithubCodeEntries(items, currentPath) {
  const current = normalizeCodePath(currentPath)
  const dirs = new Map()
  const files = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.name) continue
    const type = item.type === "dir" ? "dir" : "file"
    const fallback = current ? `${current}/${item.name}` : item.name
    const path = normalizeCodePath(item.path || fallback)
    if (!path || path === current) continue
    const entry = {
      key: `code:${type}:${path}`,
      type,
      name: item.name,
      path,
      size: Number(item.size) || 0,
      sha: item.sha || "",
    }
    const target = type === "dir" ? dirs : files
    if (!target.has(path)) target.set(path, entry)
  }
  const sortByName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  return [...dirs.values()].sort(sortByName).concat([...files.values()].sort(sortByName))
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

function parsePluginTomlMeta(text) {
  if (!text) return null
  let section = ""
  let id = ""
  let version = ""
  const lines = String(text || "").split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#")) continue
    const tableMatch = line.match(/^\[([^\]]+)\]$/)
    if (tableMatch) {
      section = tableMatch[1].trim()
      continue
    }
    if (section !== "") continue
    const idMatch = line.match(/^id\s*=\s*["']([^"']+)["'](?:\s*#.*)?$/)
    if (idMatch) id = idMatch[1].trim()
    const verMatch = line.match(/^version\s*=\s*["']([^"']+)["'](?:\s*#.*)?$/)
    if (verMatch) version = normalizeProjectVersion(verMatch[1])
  }
  if (!id || !version) return null
  return { id, version }
}

function parseUpstreamTrack(rawTrack) {
  const text = String(rawTrack || "").trim()
  if (!text) return null
  if (/\[gone\]/i.test(text)) return { ahead: 0, behind: 0, gone: true }
  const aheadMatch = text.match(/ahead\s+(\d+)/i)
  const behindMatch = text.match(/behind\s+(\d+)/i)
  if (!aheadMatch && !behindMatch) return null
  return {
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
    gone: false,
  }
}

function parseGitBranches(output, remoteNames) {
  const text = String(output || "")
  const local = []
  const remote = []
  const knownRemotes = Array.isArray(remoteNames)
    ? remoteNames.slice().sort((a, b) => b.length - a.length)
    : []
  let currentBranch = ""
  if (text.trim()) {
    for (const record of text.split(GIT_RECORD_SEP)) {
      const trimmed = record.replace(/^\r?\n+/, "")
      if (!trimmed) continue
      const [headMark, refname, shortName, hash, upstream, trackRaw, date, subject, symref] =
        trimmed.split(GIT_FIELD_SEP)
      if (!refname || !shortName) continue
      if (symref && symref.trim()) continue
      const isLocal = refname.startsWith("refs/heads/")
      const isRemote = refname.startsWith("refs/remotes/")
      if (!isLocal && !isRemote) continue
      if (isRemote && shortName.endsWith("/HEAD")) continue
      const isCurrent = isLocal && headMark.trim() === "*"
      if (isCurrent) currentBranch = shortName.trim()
      let remoteName = ""
      let shortRemoteBranch = ""
      if (isRemote) {
        const matchedRemote = knownRemotes.find((r) => shortName.startsWith(`${r}/`))
        if (matchedRemote) {
          remoteName = matchedRemote
          shortRemoteBranch = shortName.slice(matchedRemote.length + 1)
        } else {
          const slashIdx = shortName.indexOf("/")
          if (slashIdx > 0) {
            remoteName = shortName.slice(0, slashIdx)
            shortRemoteBranch = shortName.slice(slashIdx + 1)
          }
        }
      }
      const entry = {
        refname: refname.trim(),
        name: shortName.trim(),
        scope: isLocal ? "local" : "remote",
        remoteName,
        shortRemoteBranch,
        isCurrent,
        hash: (hash || "").trim(),
        upstream: (upstream || "").trim(),
        track: parseUpstreamTrack(trackRaw),
        date: (date || "").trim(),
        subject: (subject || "").trim(),
      }
      if (isLocal) local.push(entry)
      else remote.push(entry)
    }
  }
  local.sort((a, b) => (a.isCurrent === b.isCurrent ? 0 : a.isCurrent ? -1 : 1))
  return { local, remote, currentBranch }
}

function parseGitStashList(output) {
  const text = String(output || "")
  if (!text.trim()) return []
  const entries = []
  for (const record of text.split(GIT_RECORD_SEP)) {
    const trimmed = record.replace(/^\r?\n+/, "")
    if (!trimmed) continue
    const [ref, hash, date, subject] = trimmed.split(GIT_FIELD_SEP)
    const cleanRef = (ref || "").trim()
    if (!cleanRef || !STASH_REF_RE.test(cleanRef)) continue
    entries.push({
      ref: cleanRef,
      hash: (hash || "").trim(),
      date: (date || "").trim(),
      subject: (subject || "(no message)").trim(),
    })
  }
  return entries
}

module.exports = {
  normalizeWatchPath,
  classifyGitInnerPath,
  classifyChangedPath,
  normalizeCodePath,
  parseCodeEntries,
  parseGithubCodeEntries,
  parseAheadBehind,
  parseGitLog,
  parseGitStatus,
  classifyDiffLine,
  parseDiffPreview,
  parseProjectVersion,
  parsePluginTomlMeta,
  parseUpstreamTrack,
  parseGitBranches,
  parseGitStashList,
}
