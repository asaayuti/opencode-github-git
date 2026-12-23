const {
  PAGE_SIZE,
  SEARCH_LIMIT,
  ACTIONS_LIMIT,
  RELEASES_LIMIT,
  GIT_LOG_LIMIT,
  BRANCHES_LIMIT,
  STASH_LIMIT,
  CODE_MAX_LINES,
  CODE_MAX_LINE_LENGTH,
  CODE_MAX_FILE_CHARS,
  MAX_RELEASE_NOTES_CHARS,
  GIT_LOG_FORMAT,
  GIT_BRANCH_FORMAT,
  GIT_STASH_FORMAT,
  STASH_REF_RE,
  GIT_ENV,
  PROJECT_MANIFEST_FILES,
} = require("./constants")
const {
  parseGithubRepoUrl,
  formatGithubRepoSlug,
  isSemverVersion,
  createEmptyGitState,
  createEmptyStatusState,
  createEmptyActionsState,
  createEmptyReleasesState,
  createEmptyBranchesState,
  createEmptyStashState,
  createEmptyCodeState,
  isValidBranchName,
  findStatusEntryByKey,
  getStatusSignature,
  getDiffSignature,
  getStashSignature,
} = require("./utils")
const {
  normalizeCodePath,
  parseCodeEntries,
  parseAheadBehind,
  parseGitLog,
  parseGitStatus,
  parseDiffPreview,
  parseProjectVersion,
  parsePluginTomlMeta,
  parseGitBranches,
  parseGitStashList,
} = require("./parsers")

function createDataServices({ Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory }) {
  let prReqId = 0
  let issuesReqId = 0
  let statusReqId = 0
  let diffReqId = 0
  let gitReqId = 0
  let repoReqId = 0
  let actionsReqId = 0
  let releasesReqId = 0
  let releaseDetailReqId = 0
  let branchesReqId = 0
  let stashReqId = 0
  let stashDiffReqId = 0
  let codeReqId = 0
  let codeFileReqId = 0
  let prInFlight = false
  let issuesInFlight = false
  let statusInFlight = false
  let statusPendingSilent = false
  let gitInFlight = false
  let repoInFlight = false
  let actionsInFlight = false
  let releasesInFlight = false
  let branchesInFlight = false
  let stashInFlight = false
  let codeInFlight = false
  let codeFileInFlight = false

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
    releasesReqId += 1
    releaseDetailReqId += 1
    branchesReqId += 1
    stashReqId += 1
    stashDiffReqId += 1
    codeReqId += 1
    codeFileReqId += 1
    statusInFlight = false
    statusPendingSilent = false
    gitInFlight = false
    repoInFlight = false
    actionsInFlight = false
    releasesInFlight = false
    branchesInFlight = false
    stashInFlight = false
    codeInFlight = false
    codeFileInFlight = false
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
    let hasPluginToml = false
    let pluginId = ""
    let pluginVersion = ""
    let hasPackageJson = false
    let projectVersion = ""
    let projectVersionSource = ""
    let latestTag = ""
    let commitsSinceTag = null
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
        if (fileName === "package.json" && text) hasPackageJson = true
        if (fileName === "plugin.toml" && text) {
          const meta = parsePluginTomlMeta(text)
          if (meta) {
            hasPluginToml = true
            pluginId = meta.id
            pluginVersion = meta.version
          }
        }
        if (!projectVersion) {
          const version = parseProjectVersion(fileName, text)
          if (version) {
            projectVersion = version
            projectVersionSource = fileName
          }
        }
      }
    }
    if (repoRoot && (!projectVersion || hasPluginToml)) {
      const tagRes = await runGit(repoRoot, ["describe", "--tags", "--abbrev=0"])
      if (tagRes.ok) {
        const tag = String(tagRes.stdout || "").trim().split(/\r?\n/)[0]
        if (tag) {
          latestTag = tag
          if (!projectVersion) {
            projectVersion = tag
            projectVersionSource = "Git tag"
          }
        }
      }
    }
    if (repoRoot && hasPluginToml && latestTag) {
      const countRes = await runGit(repoRoot, ["rev-list", "--count", `${latestTag}..HEAD`])
      if (countRes.ok) {
        const parsedCount = Number(String(countRes.stdout || "").trim())
        if (Number.isInteger(parsedCount) && parsedCount >= 0) {
          commitsSinceTag = parsedCount
        }
      }
    }
    return {
      projectVersion,
      projectVersionSource,
      hasPluginToml,
      pluginId,
      pluginVersion,
      hasPackageJson,
      latestTag,
      commitsSinceTag,
    }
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
      ...versionInfo,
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
        hasPluginToml: false,
        pluginId: "",
        pluginVersion: "",
        hasPackageJson: false,
        latestTag: "",
        commitsSinceTag: null,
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
      hasPluginToml: Boolean(prev?.hasPluginToml),
      pluginId: prev?.pluginId || "",
      pluginVersion: prev?.pluginVersion || "",
      hasPackageJson: Boolean(prev?.hasPackageJson),
      latestTag: prev?.latestTag || "",
      commitsSinceTag: prev?.commitsSinceTag ?? null,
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
        const nextDiff = {
          key: entry.key,
          status: "ready",
          ...preview,
          note: preview.binary
            ? "Binary file — no text diff available."
            : preview.lines.length === 0
              ? "No textual diff to display."
              : "",
        }
        if (silent && hadReady && getDiffSignature(nextDiff) === getDiffSignature(store.diffState)) {
          return
        }
        store.diffState = nextDiff
      } catch (error) {
        if (reqId !== diffReqId) return
        if (silent && hadReady) return
        store.diffState = {
          key: entry.key,
          status: "error",
          message: String(error.message || error).slice(0, 500),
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
      statusPendingSilent = false
      store.statusState = { status: "no-workspace", directory: "" }
      store.expandedDiffKey = null
      store.diffState = { key: null, status: "idle" }
      changed.Fire()
      return
    }
    if (silent && (statusInFlight || store.statusState.status === "loading")) {
      statusPendingSilent = true
      return
    }
    if (!silent) {
      statusPendingSilent = false
    }
    const reqId = ++statusReqId
    statusInFlight = true
    const hadReady = store.statusState.directory === dir && store.statusState.status === "ready"
    const prevSignature = hadReady ? getStatusSignature(store.statusState) : ""
    if (!silent || !hadReady) {
      store.statusState = {
        ...(store.statusState.directory === dir ? store.statusState : createEmptyStatusState(dir)),
        status: "loading",
        directory: dir,
      }
      changed.Fire()
    }
    task.spawn(async () => {
      let shouldFire = true
      try {
        const next = await loadStatusData(dir)
        if (reqId !== statusReqId) return
        const nextSignature = getStatusSignature(next)
        const didChange = !hadReady || nextSignature !== prevSignature
        store.statusState = next
        statusInFlight = false
        if (store.stashState.status === "idle" && !stashInFlight) {
          refreshStash(dir, { silent: true })
        }
        if (didChange || !silent) {
          syncRepoInfo(dir, next.githubRepoUrl)
          if (store.repoInfo?.directory === dir && store.repoInfo?.hasPluginToml && !repoInFlight) {
            refreshRepoInfo(dir, { force: true })
          }
        } else {
          shouldFire = false
        }
        if (store.expandedDiffKey) {
          const existing = findStatusEntryByKey(next, store.expandedDiffKey)
          if (existing) {
            loadDiff(existing, next.repoRoot, { silent })
          } else {
            store.expandedDiffKey = null
            diffReqId += 1
            store.diffState = { key: null, status: "idle" }
            shouldFire = true
          }
        }
      } catch (error) {
        if (reqId !== statusReqId) return
        statusInFlight = false
        if (silent && hadReady) {
          shouldFire = false
        } else {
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
      if (shouldFire) changed.Fire()
      if (statusPendingSilent && store.activeDir === dir) {
        statusPendingSilent = false
        refreshStatus(dir, { silent: true })
      }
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
        if (store.branchesState.status !== "idle") {
          refreshBranches(store.gitState.directory || dir, { silent: true })
        }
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

  function sendPromptToSession(prompt, kind, successLabel) {
    if (store.gitAction?.busy) return
    const dir = store.statusState.repoRoot || store.activeDir
    if (!dir) return
    const actionDir = store.activeDir
    let session = null
    try {
      session = Sessions?.Routed?.()
    } catch {}
    if (session?.id && Server?.RequestAsync) {
      store.gitAction = {
        busy: true,
        kind,
        error: null,
        message: kind === "push" ? "Sending push prompt…" : "Sending commit prompt…",
      }
      changed.Fire()
      task.spawn(async () => {
        try {
          const encodedId = Server.EncodeUri ? Server.EncodeUri(session.id) : encodeURIComponent(session.id)
          const res = await Server.RequestAsync("POST", `/api/session/${encodedId}/prompt`, { text: prompt })
          if (store.activeDir !== actionDir) return
          if (!res?.ok) {
            const detail = String(res?.error || res?.text || `Failed to send prompt (HTTP ${res?.status || 0}).`).trim().slice(0, 500)
            store.gitAction = { busy: false, kind: null, error: detail, message: null }
            changed.Fire()
            return
          }
          store.gitAction = {
            busy: false,
            kind: null,
            error: null,
            message: successLabel,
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
      return
    }
    try {
      if (Composer?.Active?.() && Composer?.SetText) {
        Composer.SetText(prompt)
        Composer.Focus?.()
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: "Prompt placed in composer — press Enter to run.",
        }
        changed.Fire()
        return
      }
    } catch {}
    try {
      if (Layout?.NewDraft) {
        Layout.NewDraft(dir, prompt)
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: "New draft opened — press Enter to run.",
        }
        changed.Fire()
        return
      }
    } catch {}
    store.gitAction = {
      busy: false,
      kind: null,
      error: "Open a session to send this prompt.",
      message: null,
    }
    changed.Fire()
  }

  function commitChanges() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    const groups = statusState.groups || {}
    const stagedEntries = groups.staged || []
    const unstagedEntries = groups.unstaged || []
    const conflictEntries = groups.conflicts || []
    if (conflictEntries.length > 0) {
      store.gitAction = { busy: false, kind: null, error: "Resolve conflicts before committing.", message: null }
      changed.Fire()
      return
    }
    const trackedChanges = stagedEntries.length + unstagedEntries.length
    if (trackedChanges === 0) {
      store.gitAction = { busy: false, kind: null, error: "No changes to commit.", message: null }
      changed.Fire()
      return
    }
    const useStaged = stagedEntries.length > 0
    const fileLines = (useStaged
      ? stagedEntries.map((entry) => `- ${entry.code} ${entry.origPath ? `${entry.origPath} -> ${entry.path}` : entry.path}`)
      : unstagedEntries.map((entry) => `- ${entry.code} ${entry.path}`)
    ).slice(0, 50)
    const prompt = useStaged
      ? [
          `In ${dir}, review the currently staged Git changes (git diff --cached), write a concise commit message, and run git commit. Do NOT push.`,
          "",
          "Staged files:",
          ...fileLines,
        ].join("\n")
      : [
          `In ${dir}, review the current tracked Git changes (git diff), stage only the listed changed files (do not stage untracked files), write a concise commit message, and run git commit. Do NOT push.`,
          "",
          "Changed files:",
          ...fileLines,
        ].join("\n")
    sendPromptToSession(prompt, "commit", "Commit prompt sent to session.")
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
    const aheadCount = statusState.aheadBehind?.ahead || 0
    const prompt = settingUpstream
      ? `In ${dir}, push branch \`${branch}\` to remote \`${remoteName}\` and set upstream (\`git push -u ${remoteName} ${branch}\`). Report the result clearly.`
      : `In ${dir}, push branch \`${branch}\`${aheadCount > 0 ? ` (${aheadCount} ${aheadCount === 1 ? "commit" : "commits"} ahead)` : ""} to \`${statusState.upstream}\` (\`git push\`). Report the result clearly.`
    sendPromptToSession(prompt, "push", "Push prompt sent to session.")
  }

  function discardEntry(entry) {
    if (!entry || store.gitAction?.busy) return
    if (entry.group !== "unstaged" && entry.group !== "untracked") return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir) return
    if (!Dialog?.ConfirmAsync) {
      store.gitAction = {
        busy: false,
        kind: null,
        error: "Confirmation dialog is unavailable — discard aborted for safety.",
        message: null,
      }
      changed.Fire()
      return
    }
    const isUntracked = entry.group === "untracked"
    const isDir = isUntracked && entry.path.endsWith("/")
    const actionDir = store.activeDir
    task.spawn(async () => {
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: isUntracked
            ? (isDir ? "Delete untracked directory?" : "Delete untracked file?")
            : "Discard changes?",
          body: isUntracked
            ? `This will permanently delete "${entry.path}". This cannot be undone.`
            : `This will permanently discard unstaged changes to "${entry.path}". This cannot be undone.`,
          confirmLabel: isUntracked ? "Delete" : "Discard",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.gitAction?.busy) return
      const args = isUntracked
        ? ["clean", "-fd", "--", entry.path]
        : ["restore", "--worktree", "--", entry.path]
      runGitAction(args, {
        onSuccess: () => (isUntracked ? `Deleted ${entry.path}.` : `Discarded changes to ${entry.path}.`),
      })
    })
  }

  function discardAll() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    const unstagedEntries = statusState.groups?.unstaged || []
    const untrackedEntries = statusState.groups?.untracked || []
    if (unstagedEntries.length === 0 && untrackedEntries.length === 0) return
    if (!Dialog?.ConfirmAsync) {
      store.gitAction = {
        busy: false,
        kind: null,
        error: "Confirmation dialog is unavailable — discard aborted for safety.",
        message: null,
      }
      changed.Fire()
      return
    }
    const parts = []
    if (unstagedEntries.length > 0) {
      parts.push(`restore ${unstagedEntries.length} modified/deleted ${unstagedEntries.length === 1 ? "file" : "files"}`)
    }
    if (untrackedEntries.length > 0) {
      parts.push(`permanently delete ${untrackedEntries.length} untracked ${untrackedEntries.length === 1 ? "entry" : "entries"}`)
    }
    const actionDir = store.activeDir
    task.spawn(async () => {
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: "Discard all unstaged changes?",
          body: `This will ${parts.join(" and ")}. Staged changes and conflicts are not affected. This cannot be undone.`,
          confirmLabel: "Discard all",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.gitAction?.busy) return
      store.gitAction = { busy: true, kind: "discard", error: null, message: null }
      changed.Fire()
      try {
        if (unstagedEntries.length > 0) {
          const restoreRes = await runGit(dir, ["restore", "--worktree", "--", ...unstagedEntries.map((e) => e.path)], 30)
          if (store.activeDir !== actionDir) return
          if (!restoreRes.ok) {
            const detail = String(restoreRes.stderr || restoreRes.stdout || restoreRes.error || "git restore failed.").trim().slice(0, 500)
            store.gitAction = { busy: false, kind: null, error: detail, message: null }
            changed.Fire()
            return
          }
        }
        if (untrackedEntries.length > 0) {
          const cleanRes = await runGit(dir, ["clean", "-fd", "--", ...untrackedEntries.map((e) => e.path)], 30)
          if (store.activeDir !== actionDir) return
          if (!cleanRes.ok) {
            const detail = String(cleanRes.stderr || cleanRes.stdout || cleanRes.error || "git clean failed.").trim().slice(0, 500)
            store.gitAction = { busy: false, kind: null, error: detail, message: null }
            changed.Fire()
            return
          }
        }
        const total = unstagedEntries.length + untrackedEntries.length
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: `Discarded ${total} ${total === 1 ? "change" : "changes"}.`,
        }
        refreshStatus(actionDir, { silent: true })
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

  function undoLastCommit() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready" || statusState.initial) return
    if (statusState.groups?.conflicts?.length) return
    const fail = (error) => {
      store.gitAction = { busy: false, kind: null, error, message: null }
      changed.Fire()
    }
    if (!Dialog?.ConfirmAsync) {
      fail("Confirmation dialog is unavailable — undo aborted for safety.")
      return
    }
    const actionDir = store.activeDir
    task.spawn(async () => {
      const headRes = await runGit(dir, ["log", "-1", "--format=%h%x00%s"], 15)
      if (store.activeDir !== actionDir) return
      if (!headRes.ok) {
        fail(String(headRes.stderr || headRes.error || "Could not read the last commit.").trim().slice(0, 500))
        return
      }
      const [shortHash = "", subject = ""] = String(headRes.stdout || "").trim().split("\0")
      const parentRes = await runGit(dir, ["rev-parse", "--verify", "-q", "HEAD~1"], 15)
      if (store.activeDir !== actionDir) return
      if (!parentRes.ok) {
        fail("Cannot undo the first commit of the repository.")
        return
      }
      const remoteRes = await runGit(dir, ["branch", "-r", "--contains", "HEAD"], 15)
      if (store.activeDir !== actionDir) return
      const pushed = remoteRes.ok && String(remoteRes.stdout || "").trim().length > 0
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: "Undo last commit?",
          body: `This runs \`git reset --soft HEAD~1\` and removes commit ${shortHash} "${subject}". Its changes stay in Staged; working files are not touched.` +
            (pushed
              ? " Warning: this commit is already on a remote branch. Undoing it will rewrite history and require a force push."
              : ""),
          confirmLabel: "Undo commit",
          cancelLabel: "Cancel",
          destructive: pushed,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.gitAction?.busy) return
      runGitAction(["reset", "--soft", "HEAD~1"], {
        refreshGitLog: true,
        onSuccess: () => `Undid commit ${shortHash} — changes are back in Staged.`,
      })
    })
  }

  function releasePlugin() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const repoInfo = store.repoInfo?.directory === store.activeDir ? store.repoInfo : null
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    if (!repoInfo?.hasPluginToml) {
      store.gitAction = { busy: false, kind: null, error: "No plugin.toml found in this workspace.", message: null }
      changed.Fire()
      return
    }
    if ((statusState.groups?.conflicts?.length || 0) > 0) {
      store.gitAction = { busy: false, kind: null, error: "Resolve conflicts before releasing.", message: null }
      changed.Fire()
      return
    }
    if (statusState.initial) {
      store.gitAction = { busy: false, kind: null, error: "No commits yet.", message: null }
      changed.Fire()
      return
    }
    if (statusState.detached || !statusState.branch) {
      store.gitAction = { busy: false, kind: null, error: "Cannot release from a detached HEAD.", message: null }
      changed.Fire()
      return
    }
    if (!statusState.remoteName) {
      store.gitAction = { busy: false, kind: null, error: "No Git remote configured.", message: null }
      changed.Fire()
      return
    }
    const groups = statusState.groups || {}
    const hasWorkingChanges = (groups.staged?.length || 0) + (groups.unstaged?.length || 0) + (groups.untracked?.length || 0) > 0
    if (repoInfo.latestTag && repoInfo.commitsSinceTag === 0 && !hasWorkingChanges) {
      store.gitAction = { busy: false, kind: null, error: `No changes since ${repoInfo.latestTag}.`, message: null }
      changed.Fire()
      return
    }
    const currentVersion = repoInfo.pluginVersion || repoInfo.projectVersion
    if (!isSemverVersion(currentVersion)) {
      store.gitAction = { busy: false, kind: null, error: `Could not determine a valid SemVer version from "${currentVersion}".`, message: null }
      changed.Fire()
      return
    }
    const targetManifests = repoInfo.hasPackageJson ? "`plugin.toml` and `package.json`" : "`plugin.toml`"
    const slug = repoInfo.githubRepoUrl ? formatGithubRepoSlug(repoInfo.githubRepoUrl) : ""
    const updateTarget = slug ? `github:${slug}` : repoInfo.pluginId
    const latestTag = repoInfo.latestTag || "none"
    const branchTarget = `${statusState.remoteName}/${statusState.branch}`
    const prompt = [
      `In ${dir}, prepare and publish the next release following the app-versioning rules (SemVer 2.0.0, Keep a Changelog, annotated tags). The user already pressed the Release button, so treat that as explicit approval to proceed without asking for further confirmation:`,
      `Current version: \`${currentVersion}\` in ${targetManifests}; latest tag: \`${latestTag}\`.`,
      "",
      "1. Review changes since the latest tag and the working tree; identify all version sources and whether CHANGELOG.md exists.",
      "2. Determine the appropriate SemVer bump (MAJOR, MINOR, or PATCH) with a reason based on the actual changes. Do not pause for confirmation.",
      `3. Update the version in ${targetManifests} (and rebuild the bundle if the repo has a build/bundle script), update CHANGELOG.md using Keep a Changelog (create it if missing), and run the relevant checks.`,
      `4. Commit and push to \`${branchTarget}\`, wait for GitHub Actions CI to pass, create and push annotated tag \`vX.Y.Z\`, publish GitHub Release \`vX.Y.Z\` with concise release notes, then update the installed plugin (\`opencode plugin update ${updateTarget}\`) and verify the installed version.`,
      "Never delete, move, or overwrite an already published version tag; if a mistake happens after publishing, create a new patch release. Do not ask for confirmation at any step; report each step and result clearly.",
    ].join("\n")
    sendPromptToSession(prompt, "release", "Release prompt sent to session.")
  }

  function refreshReleases(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      releasesReqId += 1
      releaseDetailReqId += 1
      releasesInFlight = false
      store.releasesState = { status: "no-workspace", directory: "", githubRepoUrl: null }
      store.expandedReleaseTag = null
      store.releaseDetails = {}
      changed.Fire()
      return
    }
    if (silent && (releasesInFlight || store.releasesState.status === "loading")) return
    const reqId = ++releasesReqId
    releasesInFlight = true
    const hadReady = store.releasesState.directory === dir && store.releasesState.status === "ready"
    if (!silent || !hadReady) {
      store.releasesState = {
        ...(store.releasesState.directory === dir ? store.releasesState : createEmptyReleasesState(dir)),
        status: "loading",
        directory: dir,
      }
      if (!silent) {
        store.releaseDetails = {}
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
          if (reqId !== releasesReqId) return
          repoReqId += 1
          repoInFlight = false
          store.repoInfo = info
          githubRepoUrl = info.githubRepoUrl
        }
        const slug = githubRepoUrl ? formatGithubRepoSlug(githubRepoUrl) : ""
        if (!slug) {
          releasesInFlight = false
          store.releasesState = { status: "no-github-repo", directory: dir, githubRepoUrl: null }
          store.expandedReleaseTag = null
          store.releaseDetails = {}
          changed.Fire()
          return
        }
        const result = await Process.RunAsync({
          program: "gh",
          args: [
            "release", "list",
            "--repo", slug,
            "--limit", String(RELEASES_LIMIT),
            "--json", "tagName,name,isDraft,isLatest,isPrerelease,createdAt,publishedAt",
          ],
          env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
          timeout: 30,
        })
        if (reqId !== releasesReqId) return
        if (!result.ok) {
          throw new Error(String(result.stderr || result.error || "GitHub CLI failed.").trim())
        }
        const releases = JSON.parse(result.stdout)
        if (!Array.isArray(releases)) throw new Error("Unexpected response from GitHub CLI.")
        store.releasesState = {
          status: "ready",
          directory: dir,
          githubRepoUrl,
          releases,
          limited: releases.length === RELEASES_LIMIT,
        }
        releasesInFlight = false
        if (!silent) store.visible = PAGE_SIZE
        if (store.expandedReleaseTag) {
          const stillExists = releases.some((r) => r.tagName === store.expandedReleaseTag)
          if (stillExists) {
            loadReleaseDetail(store.expandedReleaseTag, slug, dir)
          } else {
            store.expandedReleaseTag = null
          }
        }
      } catch (error) {
        if (reqId !== releasesReqId) return
        releasesInFlight = false
        if (!(silent && hadReady)) {
          store.releasesState = {
            status: "error",
            directory: dir,
            githubRepoUrl: store.repoInfo?.directory === dir ? store.repoInfo.githubRepoUrl : null,
            message: String(error.message || error).slice(0, 500),
          }
          store.expandedReleaseTag = null
          store.releaseDetails = {}
        }
      }
      changed.Fire()
    })
  }

  function loadReleaseDetail(tagName, repoSlug, targetDir) {
    const dir = targetDir || store.releasesState.directory || store.activeDir
    const githubRepoUrl = store.releasesState.githubRepoUrl || null
    const slug = repoSlug || (githubRepoUrl ? formatGithubRepoSlug(githubRepoUrl) : "")
    if (!tagName || !slug || tagName.startsWith("-")) return
    const reqId = ++releaseDetailReqId
    store.releaseDetails = {
      ...store.releaseDetails,
      [tagName]: { status: "loading" },
    }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await Process.RunAsync({
          program: "gh",
          args: [
            "release", "view", tagName,
            "--repo", slug,
            "--json", "tagName,name,body,url,author,publishedAt,createdAt,isDraft,isPrerelease,assets",
          ],
          env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
          timeout: 30,
        })
        if (reqId !== releaseDetailReqId || store.activeDir !== dir) return
        if (!res.ok) {
          throw new Error(String(res.stderr || res.error || "Failed to load release notes.").trim())
        }
        const detail = JSON.parse(res.stdout)
        const rawBody = typeof detail?.body === "string" ? detail.body.trim() : ""
        const truncated = rawBody.length > MAX_RELEASE_NOTES_CHARS
        const body = truncated ? rawBody.slice(0, MAX_RELEASE_NOTES_CHARS) : rawBody
        store.releaseDetails = {
          ...store.releaseDetails,
          [tagName]: {
            status: "ready",
            body,
            truncated,
            url: typeof detail?.url === "string" ? detail.url : "",
            author: detail?.author?.login || "",
            publishedAt: detail?.publishedAt || detail?.createdAt || "",
            assetsCount: Array.isArray(detail?.assets) ? detail.assets.length : 0,
          },
        }
      } catch (error) {
        if (reqId !== releaseDetailReqId || store.activeDir !== dir) return
        store.releaseDetails = {
          ...store.releaseDetails,
          [tagName]: {
            status: "error",
            message: String(error.message || error).slice(0, 500),
          },
        }
      }
      changed.Fire()
    })
  }

  function toggleReleaseNotes(release) {
    const tagName = release?.tagName
    if (!tagName) return
    if (store.expandedReleaseTag === tagName) {
      store.expandedReleaseTag = null
      changed.Fire()
      return
    }
    store.expandedReleaseTag = tagName
    const cached = store.releaseDetails?.[tagName]
    if (!cached || cached.status === "error") {
      loadReleaseDetail(tagName)
      return
    }
    changed.Fire()
  }

  async function loadBranchesData(dir) {
    const topResult = await runGit(dir, ["rev-parse", "--show-toplevel"])
    if (!topResult.ok) {
      const detail = String(topResult.stderr || topResult.error || "").trim()
      if (/not a git repository/i.test(detail)) {
        throw new Error("Current workspace is not a Git repository.")
      }
      throw new Error(detail || "Could not read Git repository.")
    }
    const repoRoot = topResult.stdout.trim() || dir

    const [refsRes, headRes, remotesRes] = await Promise.all([
      runGit(repoRoot, [
        "--no-optional-locks",
        "for-each-ref",
        "--sort=-committerdate",
        `--format=${GIT_BRANCH_FORMAT}`,
        "refs/heads",
        "refs/remotes",
      ]),
      runGit(repoRoot, ["--no-optional-locks", "rev-parse", "--abbrev-ref", "HEAD"]),
      runGit(repoRoot, ["remote"]),
    ])
    if (!refsRes.ok) {
      throw new Error(String(refsRes.stderr || refsRes.error || "Failed to list branches.").trim())
    }

    const remotes = remotesRes.ok
      ? remotesRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : []
    const parsed = parseGitBranches(refsRes.stdout, remotes)
    const headName = headRes.ok ? headRes.stdout.trim() : ""
    const initial = !headRes.ok && parsed.local.length === 0
    const detached = headName === "HEAD"

    let remoteName = ""
    if (remotes.includes("origin")) remoteName = "origin"
    else if (remotes.length > 0) remoteName = remotes[0]
    let githubRepoUrl = null
    if (remoteName) {
      const urlRes = await runGit(repoRoot, ["remote", "get-url", remoteName])
      if (urlRes.ok) githubRepoUrl = parseGithubRepoUrl(urlRes.stdout)
    }

    return {
      status: "ready",
      directory: dir,
      repoRoot,
      githubRepoUrl,
      remoteName,
      remotes,
      currentBranch: parsed.currentBranch || (!detached && !initial && headName !== "HEAD" ? headName : ""),
      detached,
      initial,
      local: parsed.local.slice(0, BRANCHES_LIMIT),
      remote: parsed.remote.slice(0, BRANCHES_LIMIT),
      limited: parsed.local.length > BRANCHES_LIMIT || parsed.remote.length > BRANCHES_LIMIT,
      fetching: false,
      fetchError: null,
    }
  }

  function refreshBranches(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      branchesReqId += 1
      branchesInFlight = false
      store.branchesState = { status: "no-workspace", directory: "", githubRepoUrl: null, fetching: false, fetchError: null }
      changed.Fire()
      return
    }
    if (silent && (branchesInFlight || store.branchesState.status === "loading")) return
    const reqId = ++branchesReqId
    branchesInFlight = true
    const hadReady = store.branchesState.directory === dir && store.branchesState.status === "ready"
    if (!silent || !hadReady) {
      store.branchesState = {
        ...(store.branchesState.directory === dir ? store.branchesState : createEmptyBranchesState(dir)),
        status: "loading",
        directory: dir,
        fetching: false,
      }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const next = await loadBranchesData(dir)
        if (reqId !== branchesReqId) return
        branchesInFlight = false
        store.branchesState = next
        syncRepoInfo(dir, next.githubRepoUrl)
      } catch (error) {
        if (reqId !== branchesReqId) return
        branchesInFlight = false
        if (!(silent && hadReady)) {
          store.branchesState = {
            status: "error",
            directory: dir,
            githubRepoUrl: null,
            fetching: false,
            fetchError: null,
            message: String(error.message || error).slice(0, 500),
          }
        }
      }
      changed.Fire()
    })
  }

  function fetchBranchesRemote() {
    const dir = store.branchesState.repoRoot || resolveDirectory()
    const remoteName = store.branchesState.remoteName
    if (!dir || store.branchesState.fetching || !remoteName) return
    const reqId = ++branchesReqId
    branchesInFlight = true
    store.branchesState = { ...store.branchesState, fetching: true, fetchError: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const fetchRes = await runGit(dir, ["fetch", "--prune", remoteName], 30)
        if (reqId !== branchesReqId) return
        if (!fetchRes.ok) {
          branchesInFlight = false
          const message = String(fetchRes.stderr || fetchRes.error || "git fetch failed.").trim().slice(0, 500)
          store.branchesState = { ...store.branchesState, fetching: false, fetchError: message }
          changed.Fire()
          return
        }
        const next = await loadBranchesData(store.branchesState.directory || dir)
        if (reqId !== branchesReqId) return
        branchesInFlight = false
        store.branchesState = next
        syncRepoInfo(store.branchesState.directory || dir, next.githubRepoUrl)
        if (store.gitState.status !== "idle") {
          refreshGit(store.branchesState.directory || dir, { silent: true })
        }
      } catch (error) {
        if (reqId !== branchesReqId) return
        branchesInFlight = false
        store.branchesState = {
          ...store.branchesState,
          fetching: false,
          fetchError: String(error.message || error).slice(0, 500),
        }
      }
      changed.Fire()
    })
  }

  function runBranchAction(args, options) {
    const dir = store.branchesState.repoRoot || store.activeDir
    if (!dir || store.branchAction?.busy) return
    const actionDir = store.activeDir
    store.branchAction = { busy: true, error: null, message: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await runGit(dir, args, options?.timeout || 30)
        if (store.activeDir !== actionDir) return
        if (!res.ok) {
          const detail = String(res.stderr || res.stdout || res.error || "Git branch command failed.").trim().slice(0, 500)
          if (options?.onError) {
            const handled = await options.onError(detail, actionDir)
            if (handled) return
          }
          store.branchAction = { busy: false, error: detail, message: null }
          changed.Fire()
          return
        }
        const message = options?.onSuccess ? (options.onSuccess(res) || null) : null
        store.branchAction = { busy: false, error: null, message }
        refreshBranches(actionDir, { silent: true })
        if (store.statusState.status !== "idle") {
          refreshStatus(actionDir, { silent: true })
        }
        if (store.gitState.status !== "idle") {
          refreshGit(actionDir, { silent: true })
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.branchAction = {
          busy: false,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
    })
  }

  function checkoutBranch(branch) {
    if (!branch || branch.isCurrent || store.branchAction?.busy) return
    if (store.branchesState.status !== "ready") return
    const name = String(branch.name || "").trim()
    if (!name || name.startsWith("-")) return
    if (branch.scope === "remote") {
      const targetLocal = String(branch.shortRemoteBranch || "").trim()
      if (!targetLocal || targetLocal.startsWith("-")) return
      const existingLocal = (store.branchesState.local || []).find((b) => b.name === targetLocal)
      if (existingLocal) {
        if (existingLocal.isCurrent) return
        runBranchAction(["switch", targetLocal], {
          onSuccess: () => `Switched to ${targetLocal}.`,
        })
        return
      }
      runBranchAction(["switch", "--track", name], {
        onSuccess: () => `Checked out ${targetLocal} tracking ${name}.`,
      })
      return
    }
    runBranchAction(["switch", name], {
      onSuccess: () => `Switched to ${name}.`,
    })
  }

  function createBranch(rawName) {
    if (store.branchAction?.busy || store.branchesState.status !== "ready") return
    const name = String(rawName !== undefined ? rawName : (branchInput?.Text?.() || "")).trim()
    if (!isValidBranchName(name)) {
      store.branchAction = {
        busy: false,
        error: "Invalid branch name. Avoid spaces, leading '-', '..', '@{', or special characters.",
        message: null,
      }
      changed.Fire()
      return
    }
    const dir = store.branchesState.repoRoot || store.activeDir
    if (!dir) return
    const actionDir = store.activeDir
    store.branchAction = { busy: true, error: null, message: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const checkRes = await runGit(dir, ["check-ref-format", "--branch", name], 10)
        if (store.activeDir !== actionDir) return
        if (!checkRes.ok) {
          store.branchAction = {
            busy: false,
            error: String(checkRes.stderr || `Invalid branch name: "${name}".`).trim().slice(0, 500),
            message: null,
          }
          changed.Fire()
          return
        }
        const switchRes = await runGit(dir, ["switch", "-c", name], 30)
        if (store.activeDir !== actionDir) return
        if (!switchRes.ok) {
          store.branchAction = {
            busy: false,
            error: String(switchRes.stderr || switchRes.stdout || switchRes.error || "Could not create branch.").trim().slice(0, 500),
            message: null,
          }
          changed.Fire()
          return
        }
        try {
          branchInput?.SetText?.("")
        } catch {}
        store.branchAction = { busy: false, error: null, message: `Created and switched to ${name}.` }
        refreshBranches(actionDir, { silent: true })
        if (store.statusState.status !== "idle") {
          refreshStatus(actionDir, { silent: true })
        }
        if (store.gitState.status !== "idle") {
          refreshGit(actionDir, { silent: true })
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.branchAction = {
          busy: false,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
    })
  }

  function deleteBranch(branch) {
    if (!branch || branch.scope !== "local" || branch.isCurrent || store.branchAction?.busy) return
    if (store.branchesState.status !== "ready") return
    const name = String(branch.name || "").trim()
    if (!name || name.startsWith("-")) return
    if (!Dialog?.ConfirmAsync) {
      store.branchAction = {
        busy: false,
        error: "Confirmation dialog is unavailable — delete aborted for safety.",
        message: null,
      }
      changed.Fire()
      return
    }
    const actionDir = store.activeDir
    task.spawn(async () => {
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: "Delete local branch?",
          body: `This will delete local branch "${name}". Unmerged branches will prompt again before force deleting.`,
          confirmLabel: "Delete",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.branchAction?.busy) return
      runBranchAction(["branch", "-d", "--", name], {
        onSuccess: () => `Deleted branch ${name}.`,
        onError: async (detail, errDir) => {
          if (!/not fully merged/i.test(detail)) return false
          let forceConfirmed = false
          try {
            forceConfirmed = Boolean(await Dialog.ConfirmAsync({
              title: "Branch is not fully merged",
              body: `"${name}" has commits that are not merged into the current branch or upstream. Force delete it permanently?`,
              confirmLabel: "Force delete",
              cancelLabel: "Cancel",
              destructive: true,
            }))
          } catch {
            forceConfirmed = false
          }
          if (!forceConfirmed || store.activeDir !== errDir) {
            store.branchAction = { busy: false, error: null, message: null }
            changed.Fire()
            return true
          }
          const forceDir = store.branchesState.repoRoot || errDir
          const forceRes = await runGit(forceDir, ["branch", "-D", "--", name], 30)
          if (store.activeDir !== errDir) return true
          if (!forceRes.ok) {
            store.branchAction = {
              busy: false,
              error: String(forceRes.stderr || forceRes.stdout || forceRes.error || "Could not force delete branch.").trim().slice(0, 500),
              message: null,
            }
            changed.Fire()
            return true
          }
          store.branchAction = { busy: false, error: null, message: `Force deleted branch ${name}.` }
          refreshBranches(errDir, { silent: true })
          if (store.gitState.status !== "idle") {
            refreshGit(errDir, { silent: true })
          }
          changed.Fire()
          return true
        },
      })
    })
  }

  async function loadStashData(dir) {
    const topResult = await runGit(dir, ["rev-parse", "--show-toplevel"])
    if (!topResult.ok) {
      const detail = String(topResult.stderr || topResult.error || "").trim()
      if (/not a git repository/i.test(detail)) {
        throw new Error("Current workspace is not a Git repository.")
      }
      throw new Error(detail || "Could not read Git repository.")
    }
    const repoRoot = topResult.stdout.trim() || dir
    const listRes = await runGit(repoRoot, [
      "--no-optional-locks",
      "stash",
      "list",
      `-n`,
      String(STASH_LIMIT),
      `--format=${GIT_STASH_FORMAT}`,
    ])
    if (!listRes.ok) {
      throw new Error(String(listRes.stderr || listRes.error || "Failed to list stashes.").trim())
    }
    const entries = parseGitStashList(listRes.stdout)
    return {
      status: "ready",
      directory: dir,
      repoRoot,
      entries,
      limited: entries.length === STASH_LIMIT,
    }
  }

  function refreshStash(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      stashReqId += 1
      stashDiffReqId += 1
      stashInFlight = false
      store.stashState = createEmptyStashState("")
      store.expandedStashRef = null
      store.stashDiffState = { ref: null, status: "idle" }
      changed.Fire()
      return
    }
    if (silent && (stashInFlight || store.stashState.status === "loading")) return
    const reqId = ++stashReqId
    stashInFlight = true
    const hadReady = store.stashState.directory === dir && store.stashState.status === "ready"
    const prevSignature = hadReady ? getStashSignature(store.stashState) : ""
    if (!silent || !hadReady) {
      store.stashState = {
        ...(store.stashState.directory === dir ? store.stashState : createEmptyStashState(dir)),
        status: "loading",
        directory: dir,
      }
      changed.Fire()
    }
    task.spawn(async () => {
      let shouldFire = true
      try {
        const next = await loadStashData(dir)
        if (reqId !== stashReqId) return
        stashInFlight = false
        const didChange = !hadReady || getStashSignature(next) !== prevSignature
        store.stashState = next
        if (!didChange && silent) shouldFire = false
        if (store.expandedStashRef) {
          const existing = next.entries.find((e) => e.ref === store.expandedStashRef)
          if (existing) {
            loadStashDiff(existing, next.repoRoot, { silent })
          } else {
            store.expandedStashRef = null
            stashDiffReqId += 1
            store.stashDiffState = { ref: null, status: "idle" }
            shouldFire = true
          }
        }
      } catch (error) {
        if (reqId !== stashReqId) return
        stashInFlight = false
        if (silent && hadReady) {
          shouldFire = false
        } else {
          store.stashState = {
            status: "error",
            directory: dir,
            entries: [],
            message: String(error.message || error).slice(0, 500),
          }
          store.expandedStashRef = null
          stashDiffReqId += 1
          store.stashDiffState = { ref: null, status: "idle" }
        }
      }
      if (shouldFire) changed.Fire()
    })
  }

  function loadStashDiff(entry, repoRoot, options) {
    const silent = Boolean(options?.silent)
    const dir = repoRoot || store.stashState.repoRoot || store.statusState.repoRoot || store.activeDir
    if (!dir || !entry || !STASH_REF_RE.test(entry.ref)) return
    const reqId = ++stashDiffReqId
    const hadReady = store.stashDiffState.ref === entry.ref && store.stashDiffState.status === "ready"
    if (!silent || !hadReady) {
      store.stashDiffState = { ref: entry.ref, status: "loading" }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const res = await runGit(dir, [
          "--no-optional-locks",
          "stash",
          "show",
          "-p",
          "--include-untracked",
          "--no-color",
          "--no-ext-diff",
          entry.ref,
        ], 15)
        if (reqId !== stashDiffReqId) return
        if (!res.ok) {
          throw new Error(String(res.stderr || res.error || "Failed to load stash diff.").trim())
        }
        const preview = parseDiffPreview(res.stdout)
        const nextDiff = {
          ref: entry.ref,
          key: entry.ref,
          status: "ready",
          ...preview,
          note: preview.binary
            ? "Binary file — no text diff available."
            : preview.lines.length === 0
              ? "No textual diff to display."
              : "",
        }
        if (silent && hadReady && getDiffSignature(nextDiff) === getDiffSignature(store.stashDiffState)) {
          return
        }
        store.stashDiffState = nextDiff
      } catch (error) {
        if (reqId !== stashDiffReqId) return
        if (silent && hadReady) return
        store.stashDiffState = {
          ref: entry.ref,
          status: "error",
          message: String(error.message || error).slice(0, 500),
        }
      }
      changed.Fire()
    })
  }

  function toggleStashDiff(entry) {
    if (!entry || !STASH_REF_RE.test(entry.ref)) return
    if (store.expandedStashRef === entry.ref) {
      store.expandedStashRef = null
      stashDiffReqId += 1
      store.stashDiffState = { ref: null, status: "idle" }
      changed.Fire()
      return
    }
    store.expandedStashRef = entry.ref
    loadStashDiff(entry, store.stashState.repoRoot)
  }

  function toggleStashIncludeUntracked() {
    store.stashIncludeUntracked = !store.stashIncludeUntracked
    changed.Fire()
  }

  function runStashAction(args, options) {
    const dir = store.stashState.repoRoot || store.statusState.repoRoot || store.activeDir
    if (!dir || store.stashAction?.busy) return
    const actionDir = store.activeDir
    store.stashAction = { busy: true, error: null, message: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await runGit(dir, args, options?.timeout || 30)
        if (store.activeDir !== actionDir) return
        if (!res.ok) {
          const detail = String(res.stderr || res.stdout || res.error || "Git stash command failed.").trim().slice(0, 500)
          store.stashAction = { busy: false, error: detail, message: null }
          changed.Fire()
          return
        }
        const message = options?.onSuccess ? (options.onSuccess(res) || null) : null
        store.stashAction = { busy: false, error: null, message }
        if (options?.clearInput) {
          try {
            stashInput?.SetText?.("")
          } catch {}
        }
        if (options?.clearExpanded) {
          store.expandedStashRef = null
          stashDiffReqId += 1
          store.stashDiffState = { ref: null, status: "idle" }
        }
        refreshStash(actionDir, { silent: true })
        refreshStatus(actionDir, { silent: true })
        if (store.gitState.status !== "idle") {
          refreshGit(actionDir, { silent: true })
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.stashAction = {
          busy: false,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
    })
  }

  function saveStash(rawMessage) {
    if (store.stashAction?.busy || store.statusState.status !== "ready") return
    const stagedCount = store.statusState.groups?.staged?.length || 0
    const unstagedCount = store.statusState.groups?.unstaged?.length || 0
    const untrackedCount = store.statusState.groups?.untracked?.length || 0
    const stashableCount = store.stashIncludeUntracked
      ? stagedCount + unstagedCount + untrackedCount
      : stagedCount + unstagedCount
    if (stashableCount === 0) {
      store.stashAction = {
        busy: false,
        error: store.stashIncludeUntracked
          ? "No changes to stash."
          : "No tracked changes to stash (enable + Untracked to include untracked files).",
        message: null,
      }
      changed.Fire()
      return
    }
    const msg = String(rawMessage !== undefined ? rawMessage : (stashInput?.Text?.() || "")).trim()
    const args = ["stash", "push"]
    if (store.stashIncludeUntracked) args.push("-u")
    if (msg) args.push("-m", msg)
    runStashAction(args, {
      clearInput: true,
      onSuccess: () => (msg ? `Stashed changes: "${msg}".` : "Stashed changes."),
    })
  }

  function applyStash(entry) {
    if (!entry || !STASH_REF_RE.test(entry.ref) || store.stashAction?.busy) return
    runStashAction(["stash", "apply", entry.ref], {
      onSuccess: () => `Applied ${entry.ref}.`,
    })
  }

  function popStash(entry) {
    if (!entry || !STASH_REF_RE.test(entry.ref) || store.stashAction?.busy) return
    runStashAction(["stash", "pop", entry.ref], {
      clearExpanded: store.expandedStashRef === entry.ref,
      onSuccess: () => `Popped ${entry.ref}.`,
    })
  }

  function dropStash(entry) {
    if (!entry || !STASH_REF_RE.test(entry.ref) || store.stashAction?.busy) return
    if (!Dialog?.ConfirmAsync) {
      store.stashAction = {
        busy: false,
        error: "Confirmation dialog is unavailable — drop aborted for safety.",
        message: null,
      }
      changed.Fire()
      return
    }
    const actionDir = store.activeDir
    task.spawn(async () => {
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: `Drop ${entry.ref}?`,
          body: `This will permanently delete "${entry.subject}". This cannot be undone.`,
          confirmLabel: "Drop",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.stashAction?.busy) return
      runStashAction(["stash", "drop", entry.ref], {
        clearExpanded: store.expandedStashRef === entry.ref,
        onSuccess: () => `Dropped ${entry.ref}.`,
      })
    })
  }

  async function loadCodeData(dir, currentPath) {
    const topResult = await runGit(dir, ["rev-parse", "--show-toplevel"])
    if (!topResult.ok) {
      const detail = String(topResult.stderr || topResult.error || "").trim()
      if (/not a git repository/i.test(detail)) {
        throw new Error("Current workspace is not a Git repository.")
      }
      throw new Error(detail || "Could not read Git repository.")
    }
    const repoRoot = topResult.stdout.trim() || dir
    const path = normalizeCodePath(currentPath)
    const pathArgs = path ? ["--", path] : []
    const [filesRes, deletedRes, branchRes, githubRepoUrl] = await Promise.all([
      runGit(repoRoot, ["--no-optional-locks", "ls-files", "-z", "--cached", "--others", "--exclude-standard", ...pathArgs], 30),
      runGit(repoRoot, ["--no-optional-locks", "ls-files", "-z", "--deleted", ...pathArgs], 30),
      runGit(repoRoot, ["--no-optional-locks", "branch", "--show-current"]),
      resolveRemoteGithubUrl(repoRoot, ""),
    ])
    if (!filesRes.ok) {
      throw new Error(String(filesRes.stderr || filesRes.error || "Failed to list repository files.").trim())
    }
    return {
      status: "ready",
      directory: dir,
      repoRoot,
      currentPath: path,
      entries: parseCodeEntries(filesRes.stdout, deletedRes.ok ? deletedRes.stdout : "", path),
      branch: branchRes.ok ? branchRes.stdout.trim() : "",
      githubRepoUrl,
    }
  }

  function refreshCode(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      codeReqId += 1
      codeFileReqId += 1
      codeInFlight = false
      codeFileInFlight = false
      store.codeState = { ...createEmptyCodeState(""), status: "no-workspace" }
      store.codeFileState = { path: null, status: "idle" }
      changed.Fire()
      return
    }
    const nextPath = options && typeof options.path === "string"
      ? normalizeCodePath(options.path)
      : (store.codeState.directory === dir ? normalizeCodePath(store.codeState.currentPath) : "")
    if (silent && (codeInFlight || store.codeState.status === "loading")) return
    const reqId = ++codeReqId
    codeInFlight = true
    const hadReady = store.codeState.directory === dir &&
      store.codeState.status === "ready" &&
      normalizeCodePath(store.codeState.currentPath) === nextPath
    const directoryChanged = store.codeState.directory !== dir
    if (directoryChanged || normalizeCodePath(store.codeState.currentPath) !== nextPath) {
      codeFileReqId += 1
      codeFileInFlight = false
      store.codeFileState = { path: null, status: "idle" }
    }
    if (!silent || !hadReady) {
      const base = directoryChanged ? createEmptyCodeState(dir) : store.codeState
      store.codeState = {
        ...base,
        status: "loading",
        directory: dir,
        currentPath: nextPath,
        entries: normalizeCodePath(base.currentPath) === nextPath ? base.entries : [],
      }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        const next = await loadCodeData(dir, nextPath)
        if (reqId !== codeReqId) return
        codeInFlight = false
        store.codeState = next
        syncRepoInfo(dir, next.githubRepoUrl)
      } catch (error) {
        if (reqId !== codeReqId) return
        codeInFlight = false
        if (!(silent && hadReady)) {
          store.codeState = {
            status: "error",
            directory: dir,
            repoRoot: store.codeState.repoRoot || "",
            currentPath: nextPath,
            entries: [],
            branch: store.codeState.branch || "",
            githubRepoUrl: store.codeState.githubRepoUrl || null,
            message: String(error.message || error).slice(0, 500),
          }
        }
      }
      changed.Fire()
    })
  }

  function codeRelativePath(targetPath) {
    const activeDir = String(store.activeDir || "").replace(/\\/g, "/").replace(/\/+$/, "")
    const repoRoot = String(store.codeState.repoRoot || "").replace(/\\/g, "/").replace(/\/+$/, "")
    if (!activeDir || !repoRoot) return ""
    if (activeDir === repoRoot) return targetPath
    if (activeDir.startsWith(`${repoRoot}/`)) {
      const depth = activeDir.slice(repoRoot.length + 1).split("/").filter(Boolean).length
      return `${"../".repeat(depth)}${targetPath}`
    }
    if (repoRoot.startsWith(`${activeDir}/`)) {
      return `${repoRoot.slice(activeDir.length + 1)}/${targetPath}`
    }
    return ""
  }

  function loadCodeFile(rawPath, options) {
    const silent = Boolean(options?.silent)
    const path = normalizeCodePath(rawPath)
    if (!path) return
    const activeDir = store.activeDir
    const repoRoot = store.codeState.repoRoot || activeDir
    if (!activeDir) return
    const reqId = ++codeFileReqId
    codeFileInFlight = true
    const hadReady = store.codeFileState?.path === path && store.codeFileState.status === "ready"
    if (!silent || !hadReady) {
      store.codeFileState = { path, status: "loading" }
      changed.Fire()
    }
    task.spawn(async () => {
      try {
        if (!Workspace?.ReadFileAsync) {
          throw new Error("Workspace file reader is unavailable.")
        }
        const relativePath = codeRelativePath(path)
        const absolutePath = `${String(repoRoot || "").replace(/\\/g, "/").replace(/\/+$/, "")}/${path}`
        const candidates = []
        if (relativePath) candidates.push(relativePath)
        if (absolutePath) candidates.push(absolutePath)
        if (!candidates.includes(path)) candidates.push(path)
        let text = null
        let lastError = null
        for (const candidate of candidates) {
          try {
            const res = await Workspace.ReadFileAsync(candidate)
            const value = typeof res === "string" ? res : res?.text
            if (typeof value === "string") {
              text = value
              break
            }
          } catch (error) {
            lastError = error
          }
        }
        if (text === null) {
          throw new Error(String(lastError?.message || lastError || "Could not read file.").trim())
        }
        if (reqId !== codeFileReqId || store.activeDir !== activeDir) return
        const binary = text.includes("\0")
        let lines = []
        let truncated = false
        let lineCount = 0
        if (!binary) {
          let body = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
          if (body.length > CODE_MAX_FILE_CHARS) {
            body = body.slice(0, CODE_MAX_FILE_CHARS)
            truncated = true
          }
          const normalized = body.replace(/\n$/, "")
          const allLines = normalized ? normalized.split("\n") : []
          lineCount = allLines.length
          if (allLines.length > CODE_MAX_LINES) truncated = true
          lines = allLines.slice(0, CODE_MAX_LINES).map((line) => {
            if (line.length > CODE_MAX_LINE_LENGTH) {
              truncated = true
              return `${line.slice(0, CODE_MAX_LINE_LENGTH)}…`
            }
            return line
          })
        }
        codeFileInFlight = false
        store.codeFileState = {
          path,
          status: "ready",
          lines,
          truncated,
          binary,
          lineCount,
          size: text.length,
        }
      } catch (error) {
        if (reqId !== codeFileReqId || store.activeDir !== activeDir) return
        codeFileInFlight = false
        if (!(silent && hadReady)) {
          store.codeFileState = {
            path,
            status: "error",
            message: String(error.message || error).slice(0, 500),
          }
        }
      }
      changed.Fire()
    })
  }

  function openCodeDir(rawPath) {
    if (!store.activeDir) return
    const path = normalizeCodePath(rawPath)
    codeFileReqId += 1
    codeFileInFlight = false
    store.codeFileState = { path: null, status: "idle" }
    store.visible = PAGE_SIZE
    refreshCode(store.activeDir, { path })
  }

  function openCodeFile(rawPath) {
    const path = normalizeCodePath(rawPath)
    if (!path || !store.activeDir) return
    store.codeFileState = { path, status: "loading" }
    changed.Fire()
    loadCodeFile(path)
  }

  function goCodeBack() {
    if (store.codeFileState?.path) {
      codeFileReqId += 1
      codeFileInFlight = false
      store.codeFileState = { path: null, status: "idle" }
      changed.Fire()
      return
    }
    const current = normalizeCodePath(store.codeState.currentPath)
    if (!current) return
    const slash = current.lastIndexOf("/")
    openCodeDir(slash >= 0 ? current.slice(0, slash) : "")
  }

  function refreshActiveSection(options) {
    if (!options?.silent && store.activeDir) {
      refreshRepoInfo(store.activeDir, { force: true })
    }
    if (store.activeSection === "status") {
      refreshStatus(store.activeDir, options)
      refreshStash(store.activeDir, options)
    } else if (store.activeSection === "code") {
      refreshCode(store.activeDir, options)
      if (store.codeFileState?.path) loadCodeFile(store.codeFileState.path, options)
    } else if (store.activeSection === "git") refreshGit(store.activeDir, options)
    else if (store.activeSection === "branches") refreshBranches(store.activeDir, options)
    else if (store.activeSection === "actions") refreshActions(store.activeDir, options)
    else if (store.activeSection === "releases") refreshReleases(store.activeDir, options)
    else if (store.activeSection === "issues") refreshIssues(options)
    else refresh(options)
  }

  return {
    runGit,
    invalidateDirectoryRequests,
    refresh,
    refreshIssues,
    refreshStatus,
    refreshStash,
    refreshCode,
    openCodeDir,
    openCodeFile,
    goCodeBack,
    refreshGit,
    refreshBranches,
    refreshActions,
    refreshReleases,
    refreshRepoInfo,
    refreshActiveSection,
    loadDiff,
    toggleDiff,
    toggleStashDiff,
    toggleStashIncludeUntracked,
    saveStash,
    applyStash,
    popStash,
    dropStash,
    toggleReleaseNotes,
    fetchRemote,
    fetchBranchesRemote,
    checkoutBranch,
    createBranch,
    deleteBranch,
    stageEntry,
    unstageEntry,
    stageAll,
    unstageAll,
    discardEntry,
    discardAll,
    undoLastCommit,
    commitChanges,
    pushChanges,
    releasePlugin,
  }
}

module.exports = {
  createDataServices,
}
