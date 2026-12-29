const MAX_SUBJECT_LENGTH = 72
const MAX_PROMPT_DIFF_CHARS = 16000
const MAX_PROMPT_FILE_CHARS = 4000
const MAX_RECENT_COMMITS = 8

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

function diffStats(diffText) {
  let added = 0
  let removed = 0
  for (const line of String(diffText || "").split(/\r?\n/)) {
    if (line.startsWith("+++") || line.startsWith("---")) continue
    if (line.startsWith("+")) added += 1
    else if (line.startsWith("-")) removed += 1
  }
  return { added, removed }
}

function extractAddedSymbols(diffText) {
  const symbols = []
  const seen = new Set()
  const patterns = [
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:def|fn|func)\s+([A-Za-z_]\w*)/,
  ]
  for (const line of String(diffText || "").split(/\r?\n/)) {
    if (!line.startsWith("+") || line.startsWith("+++")) continue
    const text = line.slice(1)
    for (const pattern of patterns) {
      const match = text.match(pattern)
      if (!match) continue
      const name = match[1]
      if (!name || seen.has(name)) break
      seen.add(name)
      symbols.push(name)
      break
    }
  }
  return symbols
}

function deriveScope(paths) {
  const directories = paths.map((filePath) => {
    const parts = String(filePath || "").replace(/\\/g, "/").split("/").filter(Boolean)
    parts.pop()
    return parts
  })
  let common = directories.length > 0 ? directories[0].slice() : []
  for (const dir of directories.slice(1)) {
    let i = 0
    while (i < common.length && i < dir.length && common[i] === dir[i]) i += 1
    common = common.slice(0, i)
  }
  const generic = new Set(["src", "lib", "app", "source", "packages", "package"])
  while (common.length > 0 && generic.has(common[0].toLowerCase())) common.shift()
  if (common.length > 0) return common[common.length - 1]
  if (paths.length === 1) {
    const name = baseName(paths[0]).replace(/\.[^.]+$/, "")
    return name && name !== baseName(paths[0]) ? name : ""
  }
  return ""
}

function summarizeEntries(entries, context = {}) {
  const paths = entries.map((entry) => String(entry.path || "")).filter(Boolean)
  const names = [...new Set(paths.map((filePath) => baseName(filePath) || filePath))]
  const actions = new Set(entries.map(actionForEntry))
  const action = actions.size === 1 ? [...actions][0] : "update"
  const symbols = Array.isArray(context.symbols) ? context.symbols : []
  if (paths.length === 1) {
    if (symbols.length > 0) {
      const verb = action === "add" ? "add" : "update"
      return `${verb} ${symbols.slice(0, 2).join(" and ")} in ${names[0]}`
    }
    return `${action} ${names[0]}`
  }
  if (paths.length === 2) {
    if (actions.size === 1) return `${action} ${names.join(" and ")}`
    return `update ${names.join(" and ")}`
  }
  if (symbols.length > 0) {
    return `${action} ${symbols.slice(0, 2).join(" and ")}`
  }
  const shown = names.slice(0, 3)
  const rest = names.length - shown.length
  const joined = shown.length > 1
    ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`
    : shown[0]
  return `${action} ${joined}${rest > 0 ? ` (+${rest} more)` : ""}`
}

function inferType(entries, diffText) {
  const paths = entries.map((entry) => String(entry.path || "")).filter(Boolean)
  const stats = diffStats(diffText)
  const symbols = extractAddedSymbols(diffText)
  if (paths.length > 0 && paths.every(isDocsPath)) return "docs"
  if (paths.length > 0 && paths.every(isTestPath)) return "test"
  if (paths.length > 0 && paths.every(isCiPath)) return "ci"
  const codeEntries = entries.filter((entry) => isCodePath(entry.path))
  if (codeEntries.length === 0) return "chore"
  const allAdded = entries.every((entry) => actionForEntry(entry) === "add")
  if (allAdded || symbols.length > 0) return "feat"
  const text = String(diffText || "")
  if (/(^|\n)[+-][^\n]*\b(fix|bug|error|guard|prevent|validate|fallback|crash|retry|timeout|undefined|null)\b/i.test(text)) {
    return "fix"
  }
  if (stats.added > stats.removed + 2) return "feat"
  if (stats.removed > stats.added + 2) return "refactor"
  return "fix"
}

function suggestCommitMessage(statusState, options = {}) {
  const groups = statusState?.groups || {}
  const entries = Array.isArray(groups.staged) ? groups.staged : []
  if (entries.length === 0) return ""
  const paths = entries.map((entry) => String(entry.path || "")).filter(Boolean)
  const diffText = String(options.diffText || "")
  const symbols = extractAddedSymbols(diffText)
  const type = inferType(entries, diffText)
  const scope = deriveScope(paths)
  const summary = summarizeEntries(entries, { symbols })
  const prefix = scope ? `${type}(${scope}): ` : `${type}: `
  return trimSubject(`${prefix}${summary}`)
}

function truncateDiffForPrompt(diffText, maxChars = MAX_PROMPT_DIFF_CHARS, perFileChars = MAX_PROMPT_FILE_CHARS) {
  const raw = String(diffText || "").replace(/\r\n/g, "\n").trim()
  if (!raw) return ""
  if (raw.length <= maxChars) return raw
  const chunks = []
  let current = []
  for (const line of raw.split("\n")) {
    if (line.startsWith("diff --git ") && current.length > 0) {
      chunks.push(current)
      current = []
    }
    current.push(line)
  }
  if (current.length > 0) chunks.push(current)
  const parts = []
  let total = 0
  for (const chunk of chunks) {
    let text = chunk.join("\n")
    if (text.length > perFileChars) {
      text = `${text.slice(0, perFileChars).trimEnd()}\n… (file diff truncated)`
    }
    if (total + text.length + 2 > maxChars) {
      parts.push("… (more staged changes omitted)")
      break
    }
    parts.push(text)
    total += text.length + 2
  }
  return parts.join("\n\n")
}

function buildCommitMessagePrompt({ entries, diffText, recentSubjects, branch }) {
  const files = (Array.isArray(entries) ? entries : [])
    .map((entry) => `- ${actionForEntry(entry)} ${String(entry.path || "")}`.trimEnd())
    .join("\n")
  const recent = (Array.isArray(recentSubjects) ? recentSubjects : [])
    .map((subject) => String(subject || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, MAX_RECENT_COMMITS)
  const diff = truncateDiffForPrompt(diffText) || "(diff unavailable)"
  return [
    "You write a git commit message for the staged changes below.",
    "",
    "Return only the commit message and nothing else.",
    "Rules:",
    "- First line: Conventional Commits subject `type(scope): summary`, imperative mood, no trailing period, 72 characters maximum.",
    "- Summarize the user-visible intent of the change, not low-level implementation details (avoid internal function or variable names in the subject).",
    "- Use `feat` for new, added, or relocated user-visible behavior, UI controls, options, commands, or workflows. Use `fix` only for correcting broken behavior, `refactor` only for behavior-preserving restructuring, and docs/test/build/ci/chore as appropriate.",
    "- For UI moves/relocations, phrase the subject as `feat: move <feature> controls to <Label> status scope` (lowercase feature, capitalized UI label) when the thing moved is a group of fields, toggles, or buttons; use `controls` rather than `bar`, `row`, or internal render names. Keep `feat(scope): ...` only if recent commits use scopes.",
    "- Scope is optional: follow the repository's recent commit style; if recent subjects omit scope, omit it too.",
    "- Capitalize named UI views, tabs, and scopes as proper labels (for example `All`, `Stash`, `Status`) in the subject and body.",
    "- Never write generic messages like \"update N files\" or \"update files\".",
    "- Add a blank line and a concise body (1-3 sentences) explaining what changed and why, especially for multi-file or behavioral changes. Keep each body paragraph on one line without hard line breaks (the UI and git viewer wrap it); skip the body only for trivial changes.",
    "- Match the repository's commit style when recent commits are shown.",
    "- Write in English.",
    "- Output plain text only: no markdown fences, quotes, headings, or explanations around the message.",
    "",
    `Branch: ${String(branch || "").trim() || "(unknown)"}`,
    "",
    "Recent commit subjects:",
    recent.length > 0 ? recent.map((subject) => `- ${subject}`).join("\n") : "- (none)",
    "",
    "Staged files:",
    files || "- (none)",
    "",
    "Staged diff:",
    "<diff>",
    diff,
    "</diff>",
  ].join("\n")
}

function isGenericCommitMessage(message) {
  const value = String(message || "").trim()
  if (!value) return true
  if (/^(?:chore|update|refactor|fix|feat)(?:\([^)]*\))?:\s*(?:update|modify|change)\s+\d+\s+files?$/i.test(value)) return true
  if (/^(?:update|modify|change)\s+\d+\s+files?$/i.test(value)) return true
  if (/^(?:chore|update):\s*(?:update\s+)?files?$/i.test(value)) return true
  if (/(?:^|:\s*)(?:update|modify|change)\s+\d+\s+files?\s*$/i.test(value)) return true
  return false
}

function cleanSubjectLine(line) {
  return String(line || "")
    .replace(/^[-*•]\s+/, "")
    .replace(/^(?:commit message|message|subject)\s*:\s*/i, "")
    .replace(/^(?:here(?:'s| is| you go)[^:\n]*:)\s*/i, "")
    .replace(/^\*{1,2}|\*{1,2}$/g, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function normalizeBodyLines(lines) {
  const blocks = []
  let paragraph = []
  function flushParagraph() {
    if (paragraph.length === 0) return
    const text = paragraph.join(" ").replace(/\s+/g, " ").trim()
    if (text) blocks.push(text)
    paragraph = []
  }
  for (const rawLine of lines) {
    const trimmed = String(rawLine || "").trim()
    if (!trimmed) {
      flushParagraph()
      if (blocks.length > 0 && blocks[blocks.length - 1] !== "") blocks.push("")
      continue
    }
    if (/^(?:[-*•]|\d+[.)])\s+/.test(trimmed)) {
      flushParagraph()
      blocks.push(trimmed.replace(/\s+/g, " "))
      continue
    }
    paragraph.push(trimmed)
  }
  flushParagraph()
  return blocks.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}

function parseGeneratedCommitMessage(rawText) {
  let text = String(rawText || "").replace(/\r\n/g, "\n").trim()
  if (!text) return ""
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, "").replace(/\n?```$/, "").trim()
  const rawLines = text.split("\n")
  while (rawLines.length > 0 && /^```/.test(rawLines[0].trim())) rawLines.shift()
  while (rawLines.length > 0 && /^```/.test(rawLines[rawLines.length - 1].trim())) rawLines.pop()
  const conventional = /^(?:feat|fix|docs|test|refactor|perf|build|ci|style|chore)(?:\([^)]+\))?!?:\s*\S.+/
  let subject = ""
  let subjectIndex = -1
  let fallbackSubject = ""
  let fallbackIndex = -1
  for (let i = 0; i < rawLines.length; i += 1) {
    const cleaned = cleanSubjectLine(rawLines[i])
    if (!cleaned) continue
    if (/^(?:here(?:'s| is| you go)|sure[,!]?\b)/i.test(cleaned)) continue
    if (!fallbackSubject) {
      fallbackSubject = cleaned
      fallbackIndex = i
    }
    if (conventional.test(cleaned)) {
      subject = cleaned
      subjectIndex = i
      break
    }
  }
  if (!subject && fallbackSubject) {
    subject = fallbackSubject
    subjectIndex = fallbackIndex
  }
  if (!subject) return ""
  subject = trimSubject(subject)
  if (isGenericCommitMessage(subject)) return ""
  const bodyLines = rawLines
    .slice(subjectIndex + 1)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => !/^```/.test(line.trim()))
  while (bodyLines.length > 0 && !bodyLines[0].trim()) bodyLines.shift()
  while (bodyLines.length > 0 && !bodyLines[bodyLines.length - 1].trim()) bodyLines.pop()
  const body = normalizeBodyLines(bodyLines)
  const message = body ? `${subject}\n\n${body}` : subject
  return message.length > 2000 ? message.slice(0, 2000).trimEnd() : message
}

module.exports = {
  suggestCommitMessage,
  buildCommitMessagePrompt,
  parseGeneratedCommitMessage,
  truncateDiffForPrompt,
  isGenericCommitMessage,
  MAX_RECENT_COMMITS,
}
