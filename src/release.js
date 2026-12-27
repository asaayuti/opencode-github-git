const DEFAULT_CHANGELOG_HEADER = [
  "# Changelog",
  "",
  "All notable changes to this project will be documented in this file.",
  "",
  "The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),",
  "and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).",
].join("\n")

const CATEGORY_ORDER = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"]

const CATEGORY_BY_TYPE = {
  feat: "Added",
  fix: "Fixed",
  perf: "Changed",
  refactor: "Changed",
  docs: "Changed",
  revert: "Fixed",
  security: "Security",
  deprecate: "Deprecated",
  remove: "Removed",
}

const IGNORED_COMMIT_TYPES = new Set(["chore", "build", "ci", "test", "style"])

function normalizeVersion(raw) {
  return String(raw || "").trim().replace(/^v/i, "")
}

function parseSemver(raw) {
  const match = normalizeVersion(raw).match(/^(\d+)\.(\d+)\.(\d+)$/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  }
}

function isSemverVersion(raw) {
  return Boolean(parseSemver(raw))
}

function compareVersions(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) return null
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  return 0
}

function bumpVersion(raw, level) {
  const parsed = parseSemver(raw)
  if (!parsed) return ""
  if (level === "major") return `${parsed.major + 1}.0.0`
  if (level === "minor") return `${parsed.major}.${parsed.minor + 1}.0`
  return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`
}

function formatLocalDate(date) {
  const value = date instanceof Date ? date : new Date()
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, "0")
  const day = String(value.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function parseCommitLog(output) {
  const commits = []
  for (const rawRecord of String(output || "").split("\x1e")) {
    const record = rawRecord.replace(/^\r?\n+/, "")
    if (!record.trim()) continue
    const sep = record.indexOf("\x1f")
    const subject = (sep >= 0 ? record.slice(0, sep) : record).trim()
    const body = sep >= 0 ? record.slice(sep + 1).trim() : ""
    if (subject) commits.push({ subject, body })
  }
  return commits
}

function classifyCommit(commit) {
  const subject = String(commit?.subject || "").trim()
  const body = String(commit?.body || "")
  const match = subject.match(/^([A-Za-z]+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/)
  const type = match ? match[1].toLowerCase() : ""
  const scope = match?.[2]?.trim() || ""
  const description = match ? match[4].trim() : subject
  const breaking = Boolean(match?.[3]) || /(^|\n)BREAKING[ -]CHANGE:/i.test(body)
  const category = CATEGORY_BY_TYPE[type] || (IGNORED_COMMIT_TYPES.has(type) ? "" : "Changed")
  return { subject, type, scope, description, breaking, category }
}

function detectBumpLevel(commits) {
  const classified = (commits || []).map(classifyCommit)
  const breaking = classified.find((commit) => commit.breaking)
  if (breaking) {
    return {
      level: "major",
      reason: `breaking change in "${breaking.subject}"`,
    }
  }
  const feature = classified.find((commit) => commit.type === "feat")
  if (feature) {
    return {
      level: "minor",
      reason: `new feature in "${feature.subject}"`,
    }
  }
  return {
    level: "patch",
    reason: classified.length > 0 ? "changes since the latest tag are fixes/maintenance" : "no new features or breaking changes",
  }
}

function buildChangelogBody(commits, version) {
  const grouped = new Map()
  for (const commit of (commits || []).map(classifyCommit)) {
    if (!commit.category) continue
    if (!grouped.has(commit.category)) grouped.set(commit.category, [])
    const prefix = commit.breaking ? "**Breaking:** " : ""
    const scope = commit.scope ? `**${commit.scope}:** ` : ""
    const line = `- ${prefix}${scope}${commit.description}`
    const bucket = grouped.get(commit.category)
    if (!bucket.includes(line)) bucket.push(line)
  }
  const sections = []
  for (const category of CATEGORY_ORDER) {
    const lines = grouped.get(category)
    if (!lines || lines.length === 0) continue
    sections.push(`### ${category}\n${lines.join("\n")}`)
  }
  if (sections.length === 0) {
    sections.push(`### Changed\n- Release v${version}.`)
  }
  return sections.join("\n\n")
}

function extractChangelogSection(text, version) {
  const normalized = String(text || "").replace(/\r\n/g, "\n")
  if (!normalized.trim()) return ""
  const escaped = normalizeVersion(version).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const headingRe = new RegExp(`^## \\[v?${escaped}\\](?:\\s+-\\s+[^\\n]+)?\\s*$`, "m")
  const match = headingRe.exec(normalized)
  if (!match) return ""
  const afterStart = match.index + match[0].length
  const rest = normalized.slice(afterStart)
  const next = /^## \[/m.exec(rest)
  return (next ? rest.slice(0, next.index) : rest).trim()
}

function insertChangelogSection(text, section) {
  const normalized = String(text || "").replace(/\r\n/g, "\n")
  if (!normalized.trim()) {
    return `${DEFAULT_CHANGELOG_HEADER}\n\n## [Unreleased]\n\n${section}\n`
  }
  let insertAt = -1
  const unreleased = /^## \[Unreleased\][^\n]*\n?/m.exec(normalized)
  if (unreleased) {
    const afterStart = unreleased.index + unreleased[0].length
    const remainder = normalized.slice(afterStart)
    const next = /^## \[/m.exec(remainder)
    insertAt = next ? afterStart + next.index : normalized.length
  } else {
    const firstVersion = /^## \[/m.exec(normalized)
    insertAt = firstVersion ? firstVersion.index : normalized.length
  }
  const before = normalized.slice(0, insertAt).replace(/\n+$/, "")
  const after = normalized.slice(insertAt).replace(/^\n+/, "")
  const glued = after ? `${before}\n\n${section}\n\n${after}` : `${before}\n\n${section}`
  return `${glued.replace(/\n+$/, "")}\n`
}

function updatePluginTomlVersion(text, version) {
  const source = String(text || "")
  const re = /^(\s*version\s*=\s*["'])([^"']*)(["'])(.*)$/m
  if (!re.test(source)) return null
  const next = source.replace(re, (_full, start, _value, end, rest) => `${start}${version}${end}${rest}`)
  return next === source ? source : next
}

function updatePackageJsonVersion(text, version) {
  const source = String(text || "")
  const re = /^(\s{0,4}"version"\s*:\s*")([^"]*)(")/m
  if (!re.test(source)) return null
  const next = source.replace(re, (_full, start, _value, end) => `${start}${version}${end}`)
  try {
    JSON.parse(next)
  } catch {
    return null
  }
  return next
}

function planRelease(input) {
  const currentVersion = normalizeVersion(input?.currentVersion)
  if (!isSemverVersion(currentVersion)) {
    return { ok: false, error: `Could not determine a valid SemVer version from "${input?.currentVersion || ""}".` }
  }
  const latestTagRaw = String(input?.latestTag || "").trim()
  const latestTag = latestTagRaw ? normalizeVersion(latestTagRaw) : ""
  const tagIsSemver = Boolean(latestTag) && isSemverVersion(latestTag)
  const commits = Array.isArray(input?.commits) ? input.commits : []
  const today = input?.today || formatLocalDate(new Date())

  let suggestedVersion = currentVersion
  let level = "prepared"
  let reason = "no SemVer release tag exists yet"
  if (tagIsSemver) {
    const cmp = compareVersions(currentVersion, latestTag)
    if (cmp < 0) {
      return {
        ok: false,
        error: `Current version ${currentVersion} is lower than latest tag v${latestTag}.`,
      }
    }
    if (cmp > 0) {
      suggestedVersion = currentVersion
      level = "prepared"
      reason = `manifest version ${currentVersion} is already ahead of latest tag v${latestTag}`
    } else {
      const bump = detectBumpLevel(commits)
      level = bump.level
      suggestedVersion = bumpVersion(currentVersion, bump.level)
      reason = bump.reason
    }
  } else if (latestTagRaw) {
    reason = `latest tag "${latestTagRaw}" is not SemVer; using manifest version ${currentVersion}`
  }

  const explicit = input?.explicitVersion !== undefined && input?.explicitVersion !== null && String(input.explicitVersion).trim() !== ""
    ? normalizeVersion(input.explicitVersion)
    : ""
  const version = explicit || suggestedVersion
  if (!isSemverVersion(version)) {
    return { ok: false, error: `Invalid SemVer version "${input?.explicitVersion}".` }
  }
  if (compareVersions(version, currentVersion) < 0) {
    return {
      ok: false,
      error: `Version ${version} is lower than current version ${currentVersion}.`,
    }
  }

  const pluginTomlText = String(input?.pluginTomlText || "")
  const nextPluginToml = updatePluginTomlVersion(pluginTomlText, version)
  if (nextPluginToml === null) {
    return { ok: false, error: "Could not find a version field in plugin.toml." }
  }
  const packageJsonText = String(input?.packageJsonText || "")
  let nextPackageJson = packageJsonText
  if (packageJsonText.trim()) {
    nextPackageJson = updatePackageJsonVersion(packageJsonText, version)
    if (nextPackageJson === null) {
      return { ok: false, error: "Could not update the version field in package.json." }
    }
  }
  const changelogText = String(input?.changelogText || "")
  const existingNotes = extractChangelogSection(changelogText, version)
  let nextChangelog = changelogText
  let notes = existingNotes
  if (!existingNotes) {
    const body = buildChangelogBody(commits, version)
    const section = `## [${version}] - ${today}\n\n${body}`
    nextChangelog = insertChangelogSection(changelogText, section)
    notes = body
  }

  const updates = []
  if (nextPluginToml !== pluginTomlText) {
    updates.push({ fileName: "plugin.toml", original: pluginTomlText, content: nextPluginToml })
  }
  if (packageJsonText.trim() && nextPackageJson !== packageJsonText) {
    updates.push({ fileName: "package.json", original: packageJsonText, content: nextPackageJson })
  }
  if (nextChangelog !== changelogText) {
    updates.push({ fileName: "CHANGELOG.md", original: changelogText, content: nextChangelog })
  }

  return {
    ok: true,
    version,
    suggestedVersion,
    level,
    reason,
    updates,
    notes: notes || `Release v${version}.`,
  }
}

module.exports = {
  normalizeVersion,
  parseSemver,
  isSemverVersion,
  compareVersions,
  bumpVersion,
  formatLocalDate,
  parseCommitLog,
  detectBumpLevel,
  buildChangelogBody,
  extractChangelogSection,
  updatePluginTomlVersion,
  updatePackageJsonVersion,
  planRelease,
}
