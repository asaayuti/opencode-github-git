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

function createGitLogServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const runGit = (...args) => services.runGit(...args)
  const syncRepoInfo = (...args) => services.syncRepoInfo(...args)
  const refreshBranches = (...args) => services.refreshBranches(...args)

  async function loadGitData(dir, options) {
    const requestedBranchRef = String(options?.branchRef || "").trim()
    const branchScope = options?.branchScope === "local" || options?.branchScope === "remote"
      ? options.branchScope
      : ""
    const localFilterRef = branchScope === "local" && requestedBranchRef ? requestedBranchRef : ""
    const remoteFilterRef = branchScope === "remote" && requestedBranchRef ? requestedBranchRef : ""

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

    const logArgs = (refOrFlag) => [
      "log", `--max-count=${GIT_LOG_LIMIT}`, `--format=${GIT_LOG_FORMAT}`, refOrFlag,
    ]
    const remoteDefaultArg = remoteRef ? remoteRef : remoteName ? `--remotes=${remoteName}` : ""
    const localLogPromise = runGit(repoRoot, logArgs(localFilterRef || "HEAD"))
    const remoteLogPromise = remoteFilterRef
      ? runGit(repoRoot, logArgs(remoteFilterRef))
      : remoteDefaultArg
        ? runGit(repoRoot, logArgs(remoteDefaultArg))
        : Promise.resolve({ ok: true, stdout: "", stderr: "" })
    const revListPromise = remoteRef
      ? runGit(repoRoot, ["rev-list", "--left-right", "--count", `HEAD...${remoteRef}`])
      : Promise.resolve({ ok: false, stdout: "" })

    const [localLogRes, remoteLogRes, revListRes] = await Promise.all([
      localLogPromise,
      remoteLogPromise,
      revListPromise,
    ])

    let logBranchRef = ""
    let localCommits = []
    if (localLogRes.ok) {
      localCommits = parseGitLog(localLogRes.stdout)
      if (localFilterRef) logBranchRef = localFilterRef
    } else {
      const localError = String(localLogRes.stderr || "")
      if (localFilterRef) {
        const fallbackRes = await runGit(repoRoot, logArgs("HEAD"))
        if (fallbackRes.ok) {
          localCommits = parseGitLog(fallbackRes.stdout)
        } else if (!/does not have any commits yet|ambiguous argument 'HEAD'/i.test(String(fallbackRes.stderr || ""))) {
          throw new Error(String(fallbackRes.stderr || fallbackRes.error || "Failed to read local git log.").trim())
        }
      } else if (!/does not have any commits yet|ambiguous argument 'HEAD'/i.test(localError)) {
        throw new Error(String(localLogRes.stderr || localLogRes.error || "Failed to read local git log.").trim())
      }
    }

    let remoteCommits = []
    let remoteUsingAllRefs = false
    if (remoteLogRes.ok) {
      remoteCommits = parseGitLog(remoteLogRes.stdout)
      if (remoteFilterRef) logBranchRef = remoteFilterRef
      else if (!remoteRef && remoteName && remoteCommits.length > 0) {
        remoteUsingAllRefs = true
      }
    } else if (remoteFilterRef && remoteDefaultArg) {
      const fallbackRes = await runGit(repoRoot, logArgs(remoteDefaultArg))
      if (fallbackRes.ok) {
        remoteCommits = parseGitLog(fallbackRes.stdout)
        if (!remoteRef && remoteName && remoteCommits.length > 0) {
          remoteUsingAllRefs = true
        }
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
      logBranchRef,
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

  function getRequestedBranchFilter() {
    const branchRef = String(store.gitBranchFilter || "").trim()
    if (branchRef.startsWith("refs/heads/")) return { branchRef, branchScope: "local" }
    if (branchRef.startsWith("refs/remotes/")) return { branchRef, branchScope: "remote" }
    return { branchRef: "", branchScope: "" }
  }

  function reconcileBranchFilter(requestedRef, next) {
    if (!requestedRef) return
    if (store.gitBranchFilter !== requestedRef) return
    if (next.logBranchRef === requestedRef) return
    store.gitBranchFilter = ""
  }

  function refreshGit(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      runtime.gitReqId += 1
      runtime.gitInFlight = false
      store.gitState = { status: "no-workspace", directory: "", fetching: false, fetchError: null }
      changed.Fire()
      return
    }
    if (silent && (runtime.gitInFlight || store.gitState.status === "loading" || store.gitState.fetching)) return
    const reqId = ++runtime.gitReqId
    runtime.gitInFlight = true
    const requestedFilter = getRequestedBranchFilter()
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
        const next = await loadGitData(dir, requestedFilter)
        if (reqId !== runtime.gitReqId) return
        reconcileBranchFilter(requestedFilter.branchRef, next)
        store.gitState = { ...next, fetching: false }
        runtime.gitInFlight = false
        syncRepoInfo(dir, next.githubRepoUrl)
      } catch (error) {
        if (reqId !== runtime.gitReqId) return
        runtime.gitInFlight = false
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
    const reqId = ++runtime.gitReqId
    runtime.gitInFlight = true
    const remoteName = store.gitState.remoteName
    const requestedFilter = getRequestedBranchFilter()
    store.gitState = { ...store.gitState, fetching: true, fetchError: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const fetchRes = await runGit(dir, ["fetch", "--prune", remoteName], 30)
        if (reqId !== runtime.gitReqId) return
        if (!fetchRes.ok) {
          runtime.gitInFlight = false
          const message = String(fetchRes.stderr || fetchRes.error || "git fetch failed.").trim().slice(0, 500)
          store.gitState = { ...store.gitState, fetching: false, fetchError: message }
          changed.Fire()
          return
        }
        const next = await loadGitData(store.gitState.directory || dir, requestedFilter)
        if (reqId !== runtime.gitReqId) return
        reconcileBranchFilter(requestedFilter.branchRef, next)
        runtime.gitInFlight = false
        store.gitState = { ...next, fetching: false, fetchError: null }
        syncRepoInfo(store.gitState.directory || dir, next.githubRepoUrl)
        if (store.branchesState.status !== "idle") {
          refreshBranches(store.gitState.directory || dir, { silent: true })
        }
      } catch (error) {
        if (reqId !== runtime.gitReqId) return
        runtime.gitInFlight = false
        store.gitState = {
          ...store.gitState,
          fetching: false,
          fetchError: String(error.message || error).slice(0, 500),
        }
      }
      changed.Fire()
    })
  }

  return { loadGitData, refreshGit, fetchRemote }
}

module.exports = {
  createGitLogServices,
}
