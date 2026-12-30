const {
  STATUS_GROUPS,
  STATUS_CODE_META,
  ACTION_STATUS_META,
  GITHUB_REPO_URL,
  GITHUB_LABEL_COLOR,
} = require("./constants")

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

function createEmptyRepoInfo(directory) {
  return {
    status: "idle",
    directory: directory || "",
    githubRepoUrl: null,
    branch: "",
    detached: false,
    initial: false,
    isFork: null,
    forkParent: null,
    forkRepo: null,
    forkRemoteName: "",
    versionLoaded: false,
    projectVersion: "",
    projectVersionSource: "",
    hasPluginToml: false,
    pluginId: "",
    pluginVersion: "",
    hasPackageJson: false,
    latestTag: "",
    commitsSinceTag: null,
  }
}

function formatVersionLabel(rawVersion) {
  const raw = String(rawVersion || "").trim()
  if (!raw) return ""
  return /^v/i.test(raw) ? raw : `v${raw}`
}

function bumpPatchVersion(rawVersion) {
  const match = String(rawVersion || "").trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)$/)
  if (!match) return ""
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`
}

function isSemverVersion(rawVersion) {
  return /^\d+\.\d+\.\d+$/.test(String(rawVersion || "").trim().replace(/^v/i, ""))
}

function createEmptyActionsState(directory) {
  return {
    status: "idle",
    directory: directory || "",
    githubRepoUrl: null,
  }
}

function createEmptyReleasesState(directory) {
  return {
    status: "idle",
    directory: directory || "",
    githubRepoUrl: null,
  }
}

function createEmptyBranchesState(directory) {
  return {
    status: "idle",
    directory: directory || "",
    githubRepoUrl: null,
    fetching: false,
    fetchError: null,
  }
}

function createEmptyStashState(directory) {
  return {
    status: "idle",
    directory: directory || "",
    entries: [],
  }
}

function createEmptyCodeState(directory) {
  return {
    status: "idle",
    directory: directory || "",
    currentPath: "",
    entries: [],
    branch: "",
    ref: "",
    slug: "",
    githubRepoUrl: null,
  }
}

function getStashSignature(stashState) {
  if (!stashState || stashState.status !== "ready") return ""
  return (stashState.entries || [])
    .map((e) => `${e.ref}|${e.hash}|${e.date}|${e.subject}`)
    .join("\x1e")
}

function formatBranchTrack(track) {
  if (!track) return ""
  if (track.gone) return "Upstream gone"
  const parts = []
  if (track.ahead > 0) parts.push(`↑${track.ahead}`)
  if (track.behind > 0) parts.push(`↓${track.behind}`)
  return parts.length === 0 ? "In sync" : parts.join(" ")
}

function isValidBranchName(rawName) {
  const name = String(rawName || "").trim()
  if (!name || name.length > 200) return false
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) return false
  if (name.endsWith(".lock") || name.includes("/.")) return false
  if (name.includes("..") || name.includes("@{") || name.includes("//")) return false
  if (/[\s\\~^:?*[\]\x00-\x1f\x7f]/.test(name)) return false
  return true
}

function getActionRunMeta(run) {
  const status = String(run?.status || "").toLowerCase()
  const conclusion = String(run?.conclusion || "").toLowerCase()
  const key = status === "completed" && conclusion ? conclusion : status
  return ACTION_STATUS_META[key] || { label: key || "Unknown", icon: "clock", color: "text-weak", bucket: "other" }
}

function formatGithubRepoSlug(url) {
  if (!url || !GITHUB_REPO_URL.test(url)) return ""
  return url.slice("https://github.com/".length)
}

function resolvePushRemoteName(status, repoInfo) {
  const remotes = Array.isArray(status?.remotes) ? status.remotes : []
  const isValid = (name) => Boolean(name) && (remotes.length === 0 || remotes.includes(name))
  if (isValid(status?.pushRemoteName)) return status.pushRemoteName
  if (isValid(repoInfo?.forkRemoteName)) return repoInfo.forkRemoteName
  if (isValid("fork") && remotes.includes("fork") && status?.remoteName !== "fork") return "fork"
  if (isValid(status?.remoteName)) return status.remoteName
  if (remotes.length > 0) return remotes.includes("origin") ? "origin" : remotes[0]
  return ""
}

function getStatusCodeMeta(code, group) {
  if (group === "conflicts") return STATUS_CODE_META.U
  if (group === "untracked") return STATUS_CODE_META["??"]
  return STATUS_CODE_META[code] || { label: "Changed", color: "text-weak" }
}

function findStatusEntryByKey(status, key) {
  if (!status?.groups || !key) return null
  for (const { id } of STATUS_GROUPS) {
    const match = status.groups[id]?.find((entry) => entry.key === key)
    if (match) return match
  }
  return null
}

function getStatusSignature(status) {
  if (!status || status.status !== "ready") return ""
  const ab = status.aheadBehind ? `${status.aheadBehind.ahead}:${status.aheadBehind.behind}` : ""
  const groups = STATUS_GROUPS.map(({ id }) =>
    (status.groups?.[id] || []).map((e) => `${e.key}|${e.code}|${e.origPath || ""}|${e.path}`).join("\n"),
  ).join("\x1e")
  return [
    status.repoRoot || "",
    status.remoteName || "",
    status.githubRepoUrl || "",
    status.branch || "",
    status.detached ? "1" : "0",
    status.initial ? "1" : "0",
    status.lastCommitPushed ? "1" : "0",
    status.hasParentCommit ? "1" : "0",
    status.upstream || "",
    ab,
    groups,
  ].join("\x1f")
}

function getDiffSignature(diff) {
  if (!diff || diff.status !== "ready") return ""
  return [
    diff.key || "",
    diff.binary ? "1" : "0",
    diff.truncated ? "1" : "0",
    diff.note || "",
    Array.isArray(diff.lines) ? diff.lines.join("\n") : "",
  ].join("\x1f")
}

module.exports = {
  normalizeIssueLabelColor,
  parseGithubRepoUrl,
  formatCommitDate,
  formatSyncSummary,
  formatStatusSyncSummary,
  shortDirName,
  createEmptyGitState,
  createEmptyStatusState,
  createEmptyRepoInfo,
  createEmptyActionsState,
  createEmptyReleasesState,
  createEmptyBranchesState,
  createEmptyStashState,
  createEmptyCodeState,
  formatBranchTrack,
  isValidBranchName,
  formatGithubRepoSlug,
  formatVersionLabel,
  bumpPatchVersion,
  isSemverVersion,
  getActionRunMeta,
  getStatusCodeMeta,
  resolvePushRemoteName,
  findStatusEntryByKey,
  getStatusSignature,
  getDiffSignature,
  getStashSignature,
}
