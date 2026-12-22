const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const PAGE_SIZE = 30
const SEARCH_LIMIT = 1000
const GIT_LOG_LIMIT = 200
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
  { id: "git", label: "Git Log" },
]
const STATE_TABS = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
]
const GIT_SCOPES = [
  { id: "local", label: "Local" },
  { id: "remote", label: "Remote" },
]
const SORT_OPTIONS = [
  { value: "updatedAt", label: "Updated" },
  { value: "createdAt", label: "Newest" },
]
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

module.exports = plugin.defineWindow((ctx) => {
  const Process = ctx.GetService("Process")
  const Layout = ctx.GetService("Layout")
  const System = ctx.GetService("System")
  const Sessions = ctx.GetService("Sessions")
  const Composer = ctx.GetService("Composer")
  const changed = ctx.CreateSignal()
  const search = ctx.CreateEditor("")
  let state = { status: "idle" }
  let issueState = { status: "idle" }
  let activeSection = "prs"
  let selectedTab = "open"
  let issueScope = "open"
  let gitScope = "local"
  let sortBy = "updatedAt"
  let visible = PAGE_SIZE
  let activeDir = ""
  let gitState = createEmptyGitState("")
  let gitReqId = 0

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
    gitState = createEmptyGitState(nextDir)
    if (activeSection === "git") {
      visible = PAGE_SIZE
      task.spawn(() => refreshGit(nextDir))
    }
    return true
  }

  search.Changed.Connect(resetVisible)

  const routedConn = Sessions?.RoutedChanged?.Connect?.((session) => {
    const didChange = syncDirectory(session?.directory)
    if (didChange) changed.Fire()
  })
  ctx.Disposing?.Connect?.(() => {
    routedConn?.Disconnect?.()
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

  function refresh() {
    if (state.status === "loading") return
    state = { status: "loading" }
    changed.Fire()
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
        visible = PAGE_SIZE
      } catch (error) {
        state = { status: "error", message: String(error.message || error).slice(0, 500) }
      }
      changed.Fire()
    })
  }

  function refreshIssues() {
    if (issueState.status === "loading") return
    issueState = { status: "loading" }
    changed.Fire()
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
        visible = PAGE_SIZE
      } catch (error) {
        issueState = { status: "error", message: String(error.message || error).slice(0, 500) }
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

  function refreshGit(targetDir) {
    const dir = resolveDirectory(targetDir)
    activeDir = dir
    if (!dir) {
      gitReqId += 1
      gitState = { status: "no-workspace", directory: "", fetching: false, fetchError: null }
      changed.Fire()
      return
    }
    const reqId = ++gitReqId
    const preserveFetching = gitState.directory === dir && gitState.fetching
    gitState = {
      ...(gitState.directory === dir ? gitState : createEmptyGitState(dir)),
      status: "loading",
      directory: dir,
      fetching: preserveFetching,
      fetchError: null,
    }
    changed.Fire()
    task.spawn(async () => {
      try {
        const next = await loadGitData(dir)
        if (reqId !== gitReqId) return
        gitState = { ...next, fetching: false }
      } catch (error) {
        if (reqId !== gitReqId) return
        gitState = {
          status: "error",
          directory: dir,
          message: String(error.message || error).slice(0, 500),
          fetching: false,
          fetchError: null,
        }
      }
      changed.Fire()
    })
  }

  function fetchRemote() {
    const dir = gitState.repoRoot || resolveDirectory()
    if (!dir || gitState.fetching || !gitState.remoteName) return
    const reqId = ++gitReqId
    const remoteName = gitState.remoteName
    gitState = { ...gitState, fetching: true, fetchError: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const fetchRes = await runGit(dir, ["fetch", "--prune", remoteName], 30)
        if (reqId !== gitReqId) return
        if (!fetchRes.ok) {
          const message = String(fetchRes.stderr || fetchRes.error || "git fetch failed.").trim().slice(0, 500)
          gitState = { ...gitState, fetching: false, fetchError: message }
          changed.Fire()
          return
        }
        const next = await loadGitData(gitState.directory || dir)
        if (reqId !== gitReqId) return
        gitState = { ...next, fetching: false, fetchError: null }
      } catch (error) {
        if (reqId !== gitReqId) return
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

  function renderPanel(view) {
    const isGitTab = activeSection === "git"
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
    const matchingCommits = (scope) => (gitState.commits?.[scope] || []).filter((commit) =>
      `${commit.subject} ${commit.shortHash} ${commit.hash} ${commit.author} ${commit.refs}`.toLowerCase().includes(query),
    )
    const openRows = matching("open")
    const closedRows = matching("closed")
    const openIssueRows = matchingIssues("open")
    const closedIssueRows = matchingIssues("closed")
    const localCommits = gitState.status === "ready" ? matchingCommits("local") : []
    const remoteCommits = gitState.status === "ready" ? matchingCommits("remote") : []

    let content = [ui.text("Loading pull requests…", { px: 10, py: 10 })]
    if (isGitTab) {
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

    const isRefreshing = isGitTab
      ? gitState.status === "loading"
      : isIssuesTab
        ? issueState.status === "loading"
        : state.status === "loading"
    const headerTitle = isGitTab ? "Git log" : isIssuesTab ? "Authored issues" : "Authored by me"
    const headerGithubUrl = isGitTab && gitState.githubRepoUrl
      ? gitState.githubRepoUrl
      : isIssuesTab
        ? ISSUES_SEARCH_URL
        : SEARCH_URL
    const headerGithubLabel = isGitTab && gitState.githubRepoUrl
      ? "View repository on GitHub"
      : isIssuesTab
        ? "View authored issues on GitHub"
        : "View authored PRs on GitHub"
    const showLimitNote = isGitTab
      ? gitState.status === "ready" && gitState.limited?.[gitScope]
      : isIssuesTab
        ? Boolean(issueState.limited)
        : Boolean(state.limited)
    const searchLabel = isGitTab
      ? "Filter commits"
      : isIssuesTab
        ? "Filter issues"
        : "Filter pull requests"
    const searchPlaceholder = isGitTab
      ? "Filter by message, hash, author, or ref"
      : isIssuesTab
        ? "Filter by title, repository, #number, author, or label"
        : "Filter by title, repository, or #number"

    const subTabRow = isGitTab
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
          onPress: view.Handler(() => {
            if (isGitTab) refreshGit(activeDir)
            else if (isIssuesTab) refreshIssues()
            else refresh()
          }),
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
            if (id === "git") {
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
        ...(isGitTab ? renderGitMeta() : []),
        ui.col({
          key: isGitTab ? `git-${gitScope}-${gitState.directory}` : isIssuesTab ? `issues-${issueScope}` : selectedTab,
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
    title: "Pull Requests",
    description: "Your authored GitHub PRs and issues, plus local/remote git log",
    icon: "github",
    onFocus: (props) => {
      syncDirectory(props?.directory)
      if (activeSection === "git") {
        if (gitState.status === "idle") refreshGit(activeDir)
      } else if (activeSection === "issues") {
        if (issueState.status === "idle") refreshIssues()
      } else if (state.status === "idle") {
        refresh()
      }
    },
    render: (view, props) => {
      syncDirectory(props?.directory)
      if (activeSection === "git") {
        if (gitState.status === "idle") task.spawn(() => refreshGit(activeDir))
      } else if (activeSection === "issues") {
        if (issueState.status === "idle") task.spawn(refreshIssues)
      } else if (state.status === "idle") {
        task.spawn(refresh)
      }
      return view.Memo("opencode-authored-prs", changed.Version(), () => renderPanel(view))
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Open Authored Pull Requests",
    run: () => Layout.OpenPanel("main"),
  })
})
