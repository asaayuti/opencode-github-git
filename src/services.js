const {
  PAGE_SIZE,
  SEARCH_LIMIT,
  ACTIONS_LIMIT,
  GIT_LOG_LIMIT,
  AI_DIFF_MAX_CHARS,
  AI_COMMIT_TIMEOUT,
  GIT_LOG_FORMAT,
  GIT_ENV,
  PROJECT_MANIFEST_FILES,
} = require("./constants")
const {
  parseGithubRepoUrl,
  formatGithubRepoSlug,
  createEmptyGitState,
  createEmptyStatusState,
  createEmptyActionsState,
  findStatusEntryByKey,
} = require("./utils")
const {
  parseAheadBehind,
  parseGitLog,
  parseGitStatus,
  parseDiffPreview,
  parseProjectVersion,
  parseOpenCodeJsonText,
  sanitizeCommitMessage,
} = require("./parsers")

function createDataServices({ Process, Workspace, Composer, store, changed, resolveDirectory, commitEditor }) {
  let prReqId = 0
  let issuesReqId = 0
  let statusReqId = 0
  let diffReqId = 0
  let gitReqId = 0
  let repoReqId = 0
  let actionsReqId = 0
  let prInFlight = false
  let issuesInFlight = false
  let statusInFlight = false
  let gitInFlight = false
  let repoInFlight = false
  let actionsInFlight = false

  function runGit(dir, args, timeout = 15) {
    return Process.RunAsync({
      program: "git",
      args,
      cwd: dir,
      env: GIT_ENV,
      timeout,
    })
  }

  function invalidateDirectoryRequests() {
    gitReqId += 1
    statusReqId += 1
    diffReqId += 1
    repoReqId += 1
    actionsReqId += 1
    statusInFlight = false
    gitInFlight = false
    repoInFlight = false
    actionsInFlight = false
  }

  function syncRepoInfo(dir, githubRepoUrl) {
    if (dir !== store.activeDir) return
    const prev = store.repoInfo?.directory === dir ? store.repoInfo : null
    if (prev?.versionLoaded) {
      store.repoInfo = {
        ...prev,
        status: "ready",
        directory: dir,
        githubRepoUrl: githubRepoUrl || null,
      }
      return
    }
    store.repoInfo = {
      status: prev?.status || "idle",
      directory: dir,
      githubRepoUrl: githubRepoUrl || null,
      versionLoaded: false,
      projectVersion: prev?.projectVersion || "",
      projectVersionSource: prev?.projectVersionSource || "",
    }
  }

  async function resolveRemoteGithubUrl(repoRoot, preferredUpstream) {
    const remotesRes = await runGit(repoRoot, ["remote"])
    const remotes = remotesRes.ok
      ? remotesRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : []
    let remoteName = ""
    if (preferredUpstream) {
      const slash = preferredUpstream.indexOf("/")
      remoteName = slash > 0 ? preferredUpstream.slice(0, slash) : ""
    }
    if (!remoteName && remotes.length > 0) {
      remoteName = remotes.includes("origin") ? "origin" : remotes[0]
    }
    const remoteUrlRes = remoteName
      ? await runGit(repoRoot, ["remote", "get-url", remoteName])
      : { ok: false, stdout: "" }
    return remoteUrlRes.ok ? parseGithubRepoUrl(remoteUrlRes.stdout) : null
  }

  async function loadProjectVersion(dir, repoRoot) {
    if (Workspace?.ReadFileAsync && dir && dir === store.activeDir) {
      const reads = await Promise.all(
        PROJECT_MANIFEST_FILES.map(async (fileName) => {
          try {
            const res = await Workspace.ReadFileAsync(fileName)
            return { fileName, text: typeof res?.text === "string" ? res.text : "" }
          } catch {
            return { fileName, text: "" }
          }
        }),
      )
      for (const { fileName, text } of reads) {
        const version = parseProjectVersion(fileName, text)
        if (version) return { projectVersion: version, projectVersionSource: fileName }
      }
    }
    if (repoRoot) {
      const tagRes = await runGit(repoRoot, ["describe", "--tags", "--abbrev=0"])
      if (tagRes.ok) {
        const tag = String(tagRes.stdout || "").trim().split(/\r?\n/)[0]
        if (tag) return { projectVersion: tag, projectVersionSource: "Git tag" }
      }
    }
    return { projectVersion: "", projectVersionSource: "" }
  }

  async function loadRepoInfo(dir) {
    const topResult = await runGit(dir, ["rev-parse", "--show-toplevel"])
    const repoRoot = topResult.ok ? (topResult.stdout.trim() || dir) : ""
    const [githubRepoUrl, versionInfo] = await Promise.all([
      (async () => {
        if (!repoRoot) return null
        const upstreamRes = await runGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
        const upstream = upstreamRes.ok ? upstreamRes.stdout.trim() : ""
        return resolveRemoteGithubUrl(repoRoot, upstream)
      })(),
      loadProjectVersion(dir, repoRoot),
    ])
    return {
      status: "ready",
      directory: dir,
      githubRepoUrl,
      versionLoaded: true,
      projectVersion: versionInfo.projectVersion,
      projectVersionSource: versionInfo.projectVersionSource,
    }
  }

  function refreshRepoInfo(targetDir, options) {
    const force = Boolean(options?.force)
    const dir = resolveDirectory(targetDir)
    if (!dir) {
      repoReqId += 1
      repoInFlight = false
      store.repoInfo = {
        status: "ready",
        directory: "",
        githubRepoUrl: null,
        versionLoaded: true,
        projectVersion: "",
        projectVersionSource: "",
      }
      return
    }
    if (repoInFlight && store.repoInfo?.directory === dir && !force) return
    if (!force && store.repoInfo?.directory === dir && store.repoInfo?.versionLoaded && store.repoInfo?.status === "ready") return
    const reqId = ++repoReqId
    repoInFlight = true
    const prev = store.repoInfo?.directory === dir ? store.repoInfo : null
    store.repoInfo = {
      status: "loading",
      directory: dir,
      githubRepoUrl: prev?.githubRepoUrl || null,
      versionLoaded: Boolean(prev?.versionLoaded),
      projectVersion: prev?.projectVersion || "",
      projectVersionSource: prev?.projectVersionSource || "",
    }
    task.spawn(async () => {
      try {
        const next = await loadRepoInfo(dir)
        if (reqId !== repoReqId) return
        store.repoInfo = next
        repoInFlight = false
      } catch {
        if (reqId !== repoReqId) return
        store.repoInfo = {
          status: "ready",
          directory: dir,
          githubRepoUrl: prev?.githubRepoUrl || null,
          versionLoaded: true,
          projectVersion: "",
          projectVersionSource: "",
        }
        repoInFlight = false
      }
      changed.Fire()
    })
  }

  function refresh(options) {
    const silent = Boolean(options?.silent)
    if (silent && (prInFlight || store.state.status === "loading")) return
    if (!silent && store.state.status === "loading") return
    const reqId = ++prReqId
    prInFlight = true
    const hadReady = store.state.status === "ready"
    if (!silent) {
      store.state = { status: "loading" }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const result = await Process.RunAsync({
          program: "gh",
          args: [
            "search", "prs", "--author", "@me", "--archived=false",
            "--sort", "updated", "--order", "desc", "--limit", String(SEARCH_LIMIT),
            "--json", "number,title,url,repository,state,isDraft,updatedAt,createdAt,author",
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
        store.state = {
          status: "ready",
          tabs: {
            open: rows.filter((pr) => pr.state === "open"),
            draft: rows.filter((pr) => pr.state === "open" && Boolean(pr.isDraft)),
            closed: rows.filter((pr) => pr.state === "closed" || pr.state === "merged"),
          },
          limited: rows.length === SEARCH_LIMIT,
        }
        if (!silent) store.visible = PAGE_SIZE
        prInFlight = false
      } catch (error) {
        if (reqId !== prReqId) return
        prInFlight = false
        if (!(silent && hadReady)) {
          store.state = { status: "error", message: String(error.message || error).slice(0, 500) }
        }
      }
      changed.Fire()
    })
  }

  function refreshIssues(options) {
    const silent = Boolean(options?.silent)
    if (silent && (issuesInFlight || store.issueState.status === "loading")) return
    if (!silent && store.issueState.status === "loading") return
    const reqId = ++issuesReqId
    issuesInFlight = true
    const hadReady = store.issueState.status === "ready"
    if (!silent) {
      store.issueState = { status: "loading" }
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
        store.issueState = {
          status: "ready",
          tabs: {
            open: rows.filter((issue) => issue.state === "open"),
            closed: rows.filter((issue) => issue.state === "closed"),
          },
          limited: rows.length === SEARCH_LIMIT,
        }
        if (!silent) store.visible = PAGE_SIZE
        issuesInFlight = false
      } catch (error) {
        if (reqId !== issuesReqId) return
        issuesInFlight = false
        if (!(silent && hadReady)) {
          store.issueState = { status: "error", message: String(error.message || error).slice(0, 500) }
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
    const dir = repoRoot || store.statusState.repoRoot || store.activeDir
    if (!dir || !entry) return
    const reqId = ++diffReqId
    if (entry.group === "untracked" && entry.path.endsWith("/")) {
      store.diffState = {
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
    const hadReady = store.diffState.key === entry.key && store.diffState.status === "ready"
    if (!silent || !hadReady) {
      store.diffState = { key: entry.key, status: "loading" }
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
        store.diffState = {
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
          store.diffState = {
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
    if (store.expandedDiffKey === entry.key) {
      store.expandedDiffKey = null
      diffReqId += 1
      store.diffState = { key: null, status: "idle" }
      changed.Fire()
      return
    }
    store.expandedDiffKey = entry.key
    loadDiff(entry, store.statusState.repoRoot)
  }

  function refreshStatus(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      statusReqId += 1
      diffReqId += 1
      statusInFlight = false
      store.statusState = { status: "no-workspace", directory: "" }
      store.expandedDiffKey = null
      store.diffState = { key: null, status: "idle" }
      changed.Fire()
      return
    }
    if (silent && (statusInFlight || store.statusState.status === "loading")) return
    const reqId = ++statusReqId
    statusInFlight = true
    const hadReady = store.statusState.directory === dir && store.statusState.status === "ready"
    if (!silent || !hadReady) {
      store.statusState = {
        ...(store.statusState.directory === dir ? store.statusState : createEmptyStatusState(dir)),
        status: "loading",
        directory: dir,
      }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const next = await loadStatusData(dir)
        if (reqId !== statusReqId) return
        store.statusState = next
        statusInFlight = false
        syncRepoInfo(dir, next.githubRepoUrl)
        if (store.expandedDiffKey) {
          const existing = findStatusEntryByKey(next, store.expandedDiffKey)
          if (existing) {
            loadDiff(existing, next.repoRoot, { silent })
          } else {
            store.expandedDiffKey = null
            diffReqId += 1
            store.diffState = { key: null, status: "idle" }
          }
        }
      } catch (error) {
        if (reqId !== statusReqId) return
        statusInFlight = false
        if (!(silent && hadReady)) {
          store.statusState = {
            status: "error",
            directory: dir,
            message: String(error.message || error).slice(0, 500),
          }
          store.expandedDiffKey = null
          diffReqId += 1
          store.diffState = { key: null, status: "idle" }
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
    store.activeDir = dir
    if (!dir) {
      gitReqId += 1
      gitInFlight = false
      store.gitState = { status: "no-workspace", directory: "", fetching: false, fetchError: null }
      changed.Fire()
      return
    }
    if (silent && (gitInFlight || store.gitState.status === "loading" || store.gitState.fetching)) return
    const reqId = ++gitReqId
    gitInFlight = true
    const hadReady = store.gitState.directory === dir && store.gitState.status === "ready"
    const preserveFetching = store.gitState.directory === dir && store.gitState.fetching
    if (!silent || !hadReady) {
      store.gitState = {
        ...(store.gitState.directory === dir ? store.gitState : createEmptyGitState(dir)),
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
        store.gitState = { ...next, fetching: false }
        gitInFlight = false
        syncRepoInfo(dir, next.githubRepoUrl)
      } catch (error) {
        if (reqId !== gitReqId) return
        gitInFlight = false
        if (!(silent && hadReady)) {
          store.gitState = {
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
    const dir = store.gitState.repoRoot || resolveDirectory()
    if (!dir || store.gitState.fetching || !store.gitState.remoteName) return
    const reqId = ++gitReqId
    gitInFlight = true
    const remoteName = store.gitState.remoteName
    store.gitState = { ...store.gitState, fetching: true, fetchError: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const fetchRes = await runGit(dir, ["fetch", "--prune", remoteName], 30)
        if (reqId !== gitReqId) return
        if (!fetchRes.ok) {
          gitInFlight = false
          const message = String(fetchRes.stderr || fetchRes.error || "git fetch failed.").trim().slice(0, 500)
          store.gitState = { ...store.gitState, fetching: false, fetchError: message }
          changed.Fire()
          return
        }
        const next = await loadGitData(store.gitState.directory || dir)
        if (reqId !== gitReqId) return
        gitInFlight = false
        store.gitState = { ...next, fetching: false, fetchError: null }
        syncRepoInfo(store.gitState.directory || dir, next.githubRepoUrl)
      } catch (error) {
        if (reqId !== gitReqId) return
        gitInFlight = false
        store.gitState = {
          ...store.gitState,
          fetching: false,
          fetchError: String(error.message || error).slice(0, 500),
        }
      }
      changed.Fire()
    })
  }

  function refreshActions(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      actionsReqId += 1
      actionsInFlight = false
      store.actionsState = { status: "no-workspace", directory: "", githubRepoUrl: null }
      changed.Fire()
      return
    }
    if (silent && (actionsInFlight || store.actionsState.status === "loading")) return
    const reqId = ++actionsReqId
    actionsInFlight = true
    const hadReady = store.actionsState.directory === dir && store.actionsState.status === "ready"
    if (!silent || !hadReady) {
      store.actionsState = {
        ...(store.actionsState.directory === dir ? store.actionsState : createEmptyActionsState(dir)),
        status: "loading",
        directory: dir,
      }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        let githubRepoUrl =
          store.repoInfo?.directory === dir && store.repoInfo?.status === "ready"
            ? store.repoInfo.githubRepoUrl
            : null
        if (!(store.repoInfo?.directory === dir && store.repoInfo?.status === "ready")) {
          const info = await loadRepoInfo(dir)
          if (reqId !== actionsReqId) return
          repoReqId += 1
          repoInFlight = false
          store.repoInfo = info
          githubRepoUrl = info.githubRepoUrl
        }
        const slug = githubRepoUrl ? formatGithubRepoSlug(githubRepoUrl) : ""
        if (!slug) {
          actionsInFlight = false
          store.actionsState = { status: "no-github-repo", directory: dir, githubRepoUrl: null }
          changed.Fire()
          return
        }
        const result = await Process.RunAsync({
          program: "gh",
          args: [
            "run", "list",
            "--repo", slug,
            "--limit", String(ACTIONS_LIMIT),
            "--json", "databaseId,name,workflowName,displayTitle,status,conclusion,event,headBranch,headSha,number,url,createdAt,updatedAt,startedAt",
          ],
          env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
          timeout: 30,
        })
        if (reqId !== actionsReqId) return
        if (!result.ok) {
          throw new Error(String(result.stderr || result.error || "GitHub CLI failed.").trim())
        }
        const runs = JSON.parse(result.stdout)
        if (!Array.isArray(runs)) throw new Error("Unexpected response from GitHub CLI.")
        store.actionsState = {
          status: "ready",
          directory: dir,
          githubRepoUrl,
          runs,
          limited: runs.length === ACTIONS_LIMIT,
        }
        actionsInFlight = false
        if (!silent) store.visible = PAGE_SIZE
      } catch (error) {
        if (reqId !== actionsReqId) return
        actionsInFlight = false
        if (!(silent && hadReady)) {
          store.actionsState = {
            status: "error",
            directory: dir,
            githubRepoUrl: store.repoInfo?.directory === dir ? store.repoInfo.githubRepoUrl : null,
            message: String(error.message || error).slice(0, 500),
          }
        }
      }
      changed.Fire()
    })
  }

  function runGitAction(args, options) {
    const dir = store.statusState.repoRoot || store.activeDir
    if (!dir || store.gitAction?.busy) return
    const actionDir = store.activeDir
    store.gitAction = { busy: true, error: null, message: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await runGit(dir, args, options?.timeout || 30)
        if (store.activeDir !== actionDir) return
        if (!res.ok) {
          const detail = String(res.stderr || res.stdout || res.error || "Git command failed.").trim().slice(0, 500)
          store.gitAction = { busy: false, error: detail, message: null }
          changed.Fire()
          return
        }
        let message = null
        if (options?.onSuccess) {
          message = options.onSuccess(res) || null
        }
        store.gitAction = { busy: false, error: null, message }
        refreshStatus(actionDir, { silent: true })
        if (options?.refreshGitLog && store.gitState.status !== "idle") {
          refreshGit(actionDir, { silent: true })
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.gitAction = {
          busy: false,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
    })
  }

  function stageEntry(entry) {
    if (!entry || entry.group === "staged") return
    runGitAction(["add", "-A", "--", entry.path])
  }

  function unstageEntry(entry) {
    if (!entry || entry.group !== "staged") return
    const paths = entry.origPath ? [entry.origPath, entry.path] : [entry.path]
    if (store.statusState.initial) {
      runGitAction(["rm", "--cached", "-r", "--", ...paths])
    } else {
      runGitAction(["reset", "-q", "HEAD", "--", ...paths])
    }
  }

  function stageAll() {
    runGitAction(["add", "-A"])
  }

  function unstageAll() {
    if (store.statusState.initial) {
      runGitAction(["rm", "--cached", "-r", "--", "."])
    } else {
      runGitAction(["reset", "-q", "HEAD"])
    }
  }

  function commitChanges(rawMessage) {
    if (store.gitAction?.busy) return
    const message = String(rawMessage !== undefined ? rawMessage : (commitEditor?.Text?.() || "")).trim()
    if (!message) {
      store.gitAction = { busy: false, error: "Commit message is required.", message: null }
      changed.Fire()
      return
    }
    const stagedCount = store.statusState.groups?.staged?.length || 0
    const conflictsCount = store.statusState.groups?.conflicts?.length || 0
    if (conflictsCount > 0) {
      store.gitAction = { busy: false, error: "Resolve conflicts before committing.", message: null }
      changed.Fire()
      return
    }
    if (stagedCount === 0) {
      store.gitAction = { busy: false, error: "No staged changes to commit.", message: null }
      changed.Fire()
      return
    }
    runGitAction(["commit", "-m", message], {
      refreshGitLog: true,
      onSuccess: (res) => {
        commitEditor?.SetText?.("")
        const summary = String(res.stdout || "").trim().split(/\r?\n/)[0]
        return summary ? `Committed: ${summary}` : "Committed successfully."
      },
    })
  }

  function generateCommitMessageWithAi() {
    if (store.gitAction?.busy) return
    const dir = store.statusState.repoRoot || store.activeDir
    if (!dir) return
    const groups = store.statusState.groups || {}
    const stagedEntries = groups.staged || []
    const unstagedEntries = groups.unstaged || []
    const untrackedEntries = groups.untracked || []
    const conflictEntries = groups.conflicts || []
    const totalChanges = stagedEntries.length + unstagedEntries.length + untrackedEntries.length + conflictEntries.length
    if (totalChanges === 0) {
      store.gitAction = { busy: false, kind: null, error: "No changes available to generate a commit message.", message: null }
      changed.Fire()
      return
    }
    const useStaged = stagedEntries.length > 0
    const actionDir = store.activeDir
    store.gitAction = {
      busy: true,
      kind: "ai",
      error: null,
      message: "Generating commit message with AI…",
    }
    changed.Fire()
    task.spawn(async () => {
      try {
        const diffArgs = useStaged
          ? ["diff", "--cached", "--no-color", "--no-ext-diff"]
          : ["diff", "--no-color", "--no-ext-diff"]
        const diffRes = await runGit(dir, diffArgs, 20)
        if (store.activeDir !== actionDir) return
        const fileLines = (useStaged
          ? stagedEntries.map((entry) => `${entry.code} ${entry.origPath ? `${entry.origPath} -> ${entry.path}` : entry.path}`)
          : [
              ...conflictEntries.map((entry) => `${entry.code} ${entry.path}`),
              ...unstagedEntries.map((entry) => `${entry.code} ${entry.path}`),
              ...untrackedEntries.map((entry) => `?? ${entry.path}`),
            ]
        ).slice(0, 50)
        let diffText = diffRes.ok ? String(diffRes.stdout || "") : ""
        if (diffText.length > AI_DIFF_MAX_CHARS) {
          diffText = `${diffText.slice(0, AI_DIFF_MAX_CHARS)}\n... [diff truncated]`
        }
        const scopeLabel = useStaged ? "staged" : "working-tree"
        const prompt = [
          `Write a concise, single-line Git commit message for the following ${scopeLabel} changes.`,
          "Rules:",
          "- Output ONLY the commit message line, nothing else.",
          "- No quotes, no markdown, no code fences, no explanation.",
          "- Use clear imperative mood (max 72 characters).",
          "- Do not run any tools or modify any files.",
          "",
          "Changed files:",
          fileLines.join("\n") || "(none)",
          ...(diffText.trim() ? ["", "Diff:", diffText] : []),
        ].join("\n")

        let modelArg = ""
        try {
          const model = Composer?.Model?.()
          if (model?.providerId && model?.modelId) {
            modelArg = `${model.providerId}/${model.modelId}`
          }
        } catch {}

        const args = ["run", "--archived", "--format", "json"]
        if (modelArg) args.push("--model", modelArg)
        args.push(prompt)

        const res = await Process.RunAsync({
          program: "opencode",
          args,
          cwd: dir,
          timeout: AI_COMMIT_TIMEOUT,
        })
        if (store.activeDir !== actionDir) return
        const parsed = parseOpenCodeJsonText(res.stdout)
        if (!res.ok) {
          const detail = String(parsed.error || res.stderr || res.error || "opencode run failed.").trim().slice(0, 500)
          store.gitAction = { busy: false, kind: null, error: detail, message: null }
          changed.Fire()
          return
        }
        const message = sanitizeCommitMessage(parsed.text)
        if (!message) {
          const detail = parsed.error || "AI did not return a commit message."
          store.gitAction = { busy: false, kind: null, error: detail, message: null }
          changed.Fire()
          return
        }
        commitEditor?.SetText?.(message)
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: useStaged
            ? "AI message generated from staged changes. Review before committing."
            : "AI message generated from all changes. Stage files to commit.",
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.gitAction = {
          busy: false,
          kind: null,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
    })
  }

  function pushChanges() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    if (statusState.initial) {
      store.gitAction = { busy: false, kind: null, error: "No commits to push yet.", message: null }
      changed.Fire()
      return
    }
    if (statusState.detached || !statusState.branch) {
      store.gitAction = { busy: false, kind: null, error: "Cannot push from a detached HEAD.", message: null }
      changed.Fire()
      return
    }
    if (!statusState.remoteName) {
      store.gitAction = { busy: false, kind: null, error: "No Git remote configured.", message: null }
      changed.Fire()
      return
    }
    const settingUpstream = !statusState.upstream
    const remoteName = statusState.remoteName
    const branch = statusState.branch
    const args = settingUpstream
      ? ["push", "-u", remoteName, branch]
      : ["push"]
    const targetLabel = settingUpstream ? `${remoteName}/${branch}` : statusState.upstream
    const actionDir = store.activeDir
    store.gitAction = {
      busy: true,
      kind: "push",
      error: null,
      message: `Pushing to ${targetLabel}…`,
    }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await runGit(dir, args, 60)
        if (store.activeDir !== actionDir) return
        if (!res.ok) {
          const detail = String(res.stderr || res.stdout || res.error || "git push failed.").trim().slice(0, 500)
          store.gitAction = { busy: false, kind: null, error: detail, message: null }
          changed.Fire()
          return
        }
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: settingUpstream
            ? `Pushed and set upstream to ${targetLabel}.`
            : `Pushed to ${targetLabel}.`,
        }
        refreshStatus(actionDir, { silent: true })
        if (store.gitState.status !== "idle") {
          refreshGit(actionDir, { silent: true })
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.gitAction = {
          busy: false,
          kind: null,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
    })
  }

  function refreshActiveSection(options) {
    if (!options?.silent && store.activeDir) {
      refreshRepoInfo(store.activeDir, { force: true })
    }
    if (store.activeSection === "status") refreshStatus(store.activeDir, options)
    else if (store.activeSection === "git") refreshGit(store.activeDir, options)
    else if (store.activeSection === "actions") refreshActions(store.activeDir, options)
    else if (store.activeSection === "issues") refreshIssues(options)
    else refresh(options)
  }

  return {
    runGit,
    invalidateDirectoryRequests,
    refresh,
    refreshIssues,
    refreshStatus,
    refreshGit,
    refreshActions,
    refreshRepoInfo,
    refreshActiveSection,
    loadDiff,
    toggleDiff,
    fetchRemote,
    stageEntry,
    unstageEntry,
    stageAll,
    unstageAll,
    commitChanges,
    pushChanges,
    generateCommitMessageWithAi,
  }
}

module.exports = {
  createDataServices,
}
