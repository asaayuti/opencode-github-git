const MAX_SUBJECT_LENGTH = 72

function baseName(rawPath) {
  const normalized = String(rawPath || "").replace(/\/+$/, "").replace(/\\/g, "/")
  const idx = normalized.lastIndexOf("/")
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function trimSubject(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim()
  if (value.length <= MAX_SUBJECT_LENGTH) return value
  return `${value.slice(0, MAX_SUBJECT_LENGTH - 1).trimEnd()}…`
}

function isDocsPath(filePath) {
  const lower = String(filePath || "").toLowerCase()
  return (
    /(^|\/)(docs?|documentation)(\/|$)/.test(lower) ||
    /(^|\/)(readme|changelog|contributing|license)(\.[a-z0-9]+)?$/.test(lower) ||
    lower.endsWith(".md") ||
    lower.endsWith(".mdx")
  )
}

function isTestPath(filePath) {
  const lower = String(filePath || "").toLowerCase()
  return (
    /(^|\/)(__tests__|tests?|spec|specs)(\/|$)/.test(lower) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(lower)
  )
}

function isCiPath(filePath) {
  const lower = String(filePath || "").toLowerCase()
  return (
    /^\.github\/workflows\//.test(lower) ||
    /(^|\/)(\.gitlab-ci\.ya?ml|jenkinsfile|azure-pipelines\.ya?ml)$/.test(lower)
  )
}

function isCodePath(filePath) {
  const lower = String(filePath || "").toLowerCase()
  return /\.(js|jsx|ts|tsx|mjs|cjs|rs|go|py|rb|java|kt|kts|swift|c|cc|cpp|h|hpp|cs|php|sh|css|scss|less|html|vue|svelte)$/.test(lower)
}

function actionForEntry(entry) {
  const code = String(entry?.code || "").trim()
  if (code === "??" || code === "A" || code === "a") return "add"
  if (code === "D" || code === "d") return "delete"
  if (code === "R" || code === "r" || code === "C" || code === "c") return "rename"
  return "update"
}

function summarizeEntries(entries) {
  const actions = new Set(entries.map(actionForEntry))
  if (entries.length === 1) {
    const entry = entries[0]
    return `${actionForEntry(entry)} ${baseName(entry.path) || entry.path}`
  }
  if (entries.length === 2) {
    const names = entries.map((entry) => baseName(entry.path) || entry.path).join(" and ")
    if (actions.size === 1) return `${[...actions][0]} ${names}`
    return `update ${names}`
  }
  if (actions.size === 1) return `${[...actions][0]} ${entries.length} files`
  return `update ${entries.length} files`
}

function suggestCommitMessage(statusState) {
  const groups = statusState?.groups || {}
  const staged = Array.isArray(groups.staged) ? groups.staged : []
  const unstaged = Array.isArray(groups.unstaged) ? groups.unstaged : []
  const entries = staged.length > 0 ? staged : unstaged
  if (entries.length === 0) return ""
  const paths = entries.map((entry) => String(entry.path || "")).filter(Boolean)
  const allAdded = entries.every((entry) => actionForEntry(entry) === "add")
  let type = "chore"
  if (paths.length > 0 && paths.every(isDocsPath)) type = "docs"
  else if (paths.length > 0 && paths.every(isTestPath)) type = "test"
  else if (paths.length > 0 && paths.every(isCiPath)) type = "ci"
  else if (allAdded && paths.some(isCodePath)) type = "feat"
  return trimSubject(`${type}: ${summarizeEntries(entries)}`)
}

module.exports = {
  suggestCommitMessage,
}
