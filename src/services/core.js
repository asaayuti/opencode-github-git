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
} = require("../constants")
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
} = require("../utils")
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
} = require("../parsers")

function createCoreServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const refresh = (...args) => services.refresh(...args)
  const refreshIssues = (...args) => services.refreshIssues(...args)
  const refreshStatus = (...args) => services.refreshStatus(...args)
  const refreshGit = (...args) => services.refreshGit(...args)
  const refreshActions = (...args) => services.refreshActions(...args)
  const refreshReleases = (...args) => services.refreshReleases(...args)
  const refreshBranches = (...args) => services.refreshBranches(...args)
  const refreshStash = (...args) => services.refreshStash(...args)
  const refreshCode = (...args) => services.refreshCode(...args)
  const loadCodeFile = (...args) => services.loadCodeFile(...args)

  function runGit(dir, args, timeout = 15) {
    return Process.RunAsync({
      program: "git",
      args,
      cwd: dir,
      env: GIT_ENV,
      timeout,
    })
  }

  const repoForkCache = new Map()
  const REPO_FORK_CACHE_TTL = 5 * 60 * 1000
  const REPO_FORK_FAILURE_TTL = 30 * 1000

  async function loadGithubForkInfo(githubRepoUrl) {
    const slug = formatGithubRepoSlug(githubRepoUrl || "")
    if (!slug) return null
    const now = Date.now()
    const cached = repoForkCache.get(slug)
    if (cached && cached.expiresAt > now) return cached.value
    try {
      const res = await Process.RunAsync({
        program: "gh",
        args: ["repo", "view", slug, "--json", "isFork,parent"],
        env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
        timeout: 15,
      })
      if (!res.ok) {
        repoForkCache.set(slug, { value: null, expiresAt: now + REPO_FORK_FAILURE_TTL })
        return null
      }
      const data = JSON.parse(res.stdout)
      const isFork = Boolean(data?.isFork)
      const parentOwner = data?.parent?.owner?.login || ""
      const parentName = data?.parent?.name || ""
      const parentSlug = isFork && parentOwner && parentName ? `${parentOwner}/${parentName}` : ""
      const value = {
        slug,
        isFork,
        forkParent: parentSlug ? { slug: parentSlug } : null,
      }
      repoForkCache.set(slug, { value, expiresAt: now + REPO_FORK_CACHE_TTL })
      return value
    } catch {
      repoForkCache.set(slug, { value: null, expiresAt: now + REPO_FORK_FAILURE_TTL })
      return null
    }
  }

  async function loadWorkspaceForkInfo(repoRoot, githubRepoUrl) {
    const selectedInfo = githubRepoUrl ? await loadGithubForkInfo(githubRepoUrl) : null
    if (selectedInfo?.isFork || !repoRoot) return selectedInfo
    const remotesRes = await runGit(repoRoot, ["remote"])
    if (!remotesRes.ok) return selectedInfo
    const names = String(remotesRes.stdout || "")
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean)
    if (names.length <= 1) return selectedInfo
    const rank = (name) => (name === "fork" ? 0 : name === "origin" ? 2 : 1)
    const orderedNames = [...names].sort((a, b) => rank(a) - rank(b))
    const selectedSlug = formatGithubRepoSlug(githubRepoUrl || "")
    const seen = new Set(selectedSlug ? [selectedSlug] : [])
    for (const name of orderedNames) {
      const urlRes = await runGit(repoRoot, ["remote", "get-url", name])
      if (!urlRes.ok) continue
      const url = parseGithubRepoUrl(urlRes.stdout)
      const slug = formatGithubRepoSlug(url || "")
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      const info = await loadGithubForkInfo(url)
      if (info?.isFork) return { ...info, remoteName: name }
    }
    return selectedInfo
  }

  function invalidateDirectoryRequests() {
    runtime.gitReqId += 1
    runtime.statusReqId += 1
    runtime.diffReqId += 1
    runtime.repoReqId += 1
    runtime.actionsReqId += 1
    runtime.releasesReqId += 1
    runtime.releaseDetailReqId += 1
    runtime.branchesReqId += 1
    runtime.stashReqId += 1
    runtime.stashDiffReqId += 1
    runtime.codeReqId += 1
    runtime.codeFileReqId += 1
    runtime.statusInFlight = false
    runtime.statusPendingSilent = false
    runtime.gitInFlight = false
    runtime.repoInFlight = false
    runtime.actionsInFlight = false
    runtime.releasesInFlight = false
    runtime.branchesInFlight = false
    runtime.stashInFlight = false
    runtime.codeInFlight = false
    runtime.codeFileInFlight = false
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
    const [github, branchInfo, versionInfo] = await Promise.all([
      (async () => {
        if (!repoRoot) return { url: null, fork: null }
        const upstreamRes = await runGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
        const upstream = upstreamRes.ok ? upstreamRes.stdout.trim() : ""
        const url = await resolveRemoteGithubUrl(repoRoot, upstream)
        const fork = await loadWorkspaceForkInfo(repoRoot, url)
        return { url, fork }
      })(),
      (async () => {
        if (!repoRoot) return { branch: "", detached: false, initial: false }
        const [symbolicRes, headRes] = await Promise.all([
          runGit(repoRoot, ["symbolic-ref", "--short", "-q", "HEAD"]),
          runGit(repoRoot, ["rev-parse", "--verify", "-q", "HEAD"]),
        ])
        const branch = symbolicRes.ok ? symbolicRes.stdout.trim() : ""
        const initial = !headRes.ok
        return { branch, detached: !branch && !initial, initial }
      })(),
      loadProjectVersion(dir, repoRoot),
    ])
    return {
      status: "ready",
      directory: dir,
      githubRepoUrl: github.url,
      ...branchInfo,
      isFork: github.fork ? github.fork.isFork : null,
      forkParent: github.fork ? github.fork.forkParent : null,
      forkRepo: github.fork?.isFork ? { slug: github.fork.slug } : null,
      forkRemoteName: github.fork?.isFork ? (github.fork.remoteName || "") : "",
      versionLoaded: true,
      ...versionInfo,
    }
  }

  function refreshRepoInfo(targetDir, options) {
    const force = Boolean(options?.force)
    const dir = resolveDirectory(targetDir)
    if (!dir) {
      runtime.repoReqId += 1
      runtime.repoInFlight = false
      store.repoInfo = {
        status: "ready",
        directory: "",
        githubRepoUrl: null,
        branch: "",
        detached: false,
        initial: false,
        isFork: null,
        forkParent: null,
        forkRepo: null,
        forkRemoteName: "",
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
    if (runtime.repoInFlight && store.repoInfo?.directory === dir && !force) return
    if (!force && store.repoInfo?.directory === dir && store.repoInfo?.versionLoaded && store.repoInfo?.status === "ready") return
    const reqId = ++runtime.repoReqId
    runtime.repoInFlight = true
    const prev = store.repoInfo?.directory === dir ? store.repoInfo : null
    store.repoInfo = {
      status: "loading",
      directory: dir,
      githubRepoUrl: prev?.githubRepoUrl || null,
      branch: prev?.branch || "",
      detached: Boolean(prev?.detached),
      initial: Boolean(prev?.initial),
      isFork: prev?.isFork ?? null,
      forkParent: prev?.forkParent || null,
      forkRepo: prev?.forkRepo || null,
      forkRemoteName: prev?.forkRemoteName || "",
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
        if (reqId !== runtime.repoReqId) return
        store.repoInfo = next
        runtime.repoInFlight = false
      } catch {
        if (reqId !== runtime.repoReqId) return
        store.repoInfo = {
          status: "ready",
          directory: dir,
          githubRepoUrl: prev?.githubRepoUrl || null,
          branch: prev?.branch || "",
          detached: Boolean(prev?.detached),
          initial: Boolean(prev?.initial),
          isFork: prev?.isFork ?? null,
          forkParent: prev?.forkParent || null,
          forkRepo: prev?.forkRepo || null,
          forkRemoteName: prev?.forkRemoteName || "",
          versionLoaded: true,
          projectVersion: "",
          projectVersionSource: "",
        }
        runtime.repoInFlight = false
      }
      changed.Fire()
    })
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
      const busyMessages = {
        commit: "Sending commit prompt…",
        push: "Sending push prompt…",
        release: "Sending release prompt…",
        init: "Sending git init prompt…",
      }
      store.gitAction = {
        busy: true,
        kind,
        error: null,
        message: busyMessages[kind] || "Sending prompt…",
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

  return { runGit, invalidateDirectoryRequests, syncRepoInfo, resolveRemoteGithubUrl, loadProjectVersion, loadRepoInfo, refreshRepoInfo, sendPromptToSession, refreshActiveSection }
}

module.exports = {
  createCoreServices,
}
