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

function createStatusServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const runGit = (...args) => services.runGit(...args)
  const syncRepoInfo = (...args) => services.syncRepoInfo(...args)
  const refreshRepoInfo = (...args) => services.refreshRepoInfo(...args)
  const refreshStash = (...args) => services.refreshStash(...args)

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

    const [statusRes, remotesRes, remoteContainsRes, parentRes] = await Promise.all([
      runGit(repoRoot, ["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch"]),
      runGit(repoRoot, ["remote"]),
      runGit(repoRoot, ["branch", "-r", "--contains", "HEAD"]),
      runGit(repoRoot, ["rev-parse", "--verify", "-q", "HEAD~1"]),
    ])
    if (!statusRes.ok) {
      throw new Error(String(statusRes.stderr || statusRes.error || "Failed to read git status.").trim())
    }

    const parsed = parseGitStatus(statusRes.stdout)
    const remotes = remotesRes.ok
      ? remotesRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : []
    let remoteName = ""
    let upstreamRemote = ""
    if (parsed.upstream) {
      const slash = parsed.upstream.indexOf("/")
      upstreamRemote = slash > 0 ? parsed.upstream.slice(0, slash) : ""
      remoteName = upstreamRemote
    }
    if (!remoteName && remotes.length > 0) {
      remoteName = remotes.includes("origin") ? "origin" : remotes[0]
    }
    const [branchPushRemoteRes, pushDefaultRemoteRes, remoteUrlRes] = await Promise.all([
      parsed.branch
        ? runGit(repoRoot, ["config", "--get", `branch.${parsed.branch}.pushRemote`])
        : Promise.resolve({ ok: false, stdout: "" }),
      runGit(repoRoot, ["config", "--get", "remote.pushDefault"]),
      remoteName
        ? runGit(repoRoot, ["remote", "get-url", remoteName])
        : Promise.resolve({ ok: false, stdout: "" }),
    ])
    const validRemote = (raw) => {
      const name = String(raw || "").trim()
      return name && name !== "." && remotes.includes(name) ? name : ""
    }
    const configuredPushRemote = validRemote(branchPushRemoteRes.ok ? branchPushRemoteRes.stdout : "") ||
      validRemote(pushDefaultRemoteRes.ok ? pushDefaultRemoteRes.stdout : "")
    const pushRemoteName = configuredPushRemote || validRemote(upstreamRemote)
    const githubRepoUrl = remoteUrlRes.ok ? parseGithubRepoUrl(remoteUrlRes.stdout) : null

    const lastCommitPushed = remoteContainsRes.ok && String(remoteContainsRes.stdout || "").trim().length > 0
    const hasParentCommit = parsed.initial ? false : parentRes.ok

    return {
      status: "ready",
      directory: dir,
      repoRoot,
      remoteName,
      remotes,
      pushRemoteName,
      githubRepoUrl,
      lastCommitPushed,
      hasParentCommit,
      ...parsed,
    }
  }

  function loadDiff(entry, repoRoot, options) {
    const silent = Boolean(options?.silent)
    const dir = repoRoot || store.statusState.repoRoot || store.activeDir
    if (!dir || !entry) return
    const reqId = ++runtime.diffReqId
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
        if (reqId !== runtime.diffReqId) return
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
        if (reqId !== runtime.diffReqId) return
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
      runtime.diffReqId += 1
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
      runtime.statusReqId += 1
      runtime.diffReqId += 1
      runtime.statusInFlight = false
      runtime.statusPendingSilent = false
      store.statusState = { status: "no-workspace", directory: "" }
      store.expandedDiffKey = null
      store.diffState = { key: null, status: "idle" }
      changed.Fire()
      return
    }
    if (silent && (runtime.statusInFlight || store.statusState.status === "loading")) {
      runtime.statusPendingSilent = true
      return
    }
    if (!silent) {
      runtime.statusPendingSilent = false
    }
    const reqId = ++runtime.statusReqId
    runtime.statusInFlight = true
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
        if (reqId !== runtime.statusReqId) return
        const nextSignature = getStatusSignature(next)
        const didChange = !hadReady || nextSignature !== prevSignature
        store.statusState = next
        runtime.statusInFlight = false
        if (store.stashState.status === "idle" && !runtime.stashInFlight) {
          refreshStash(dir, { silent: true })
        }
        if (didChange || !silent) {
          syncRepoInfo(dir, next.githubRepoUrl)
          if (store.repoInfo?.directory === dir && store.repoInfo?.hasPluginToml && !runtime.repoInFlight) {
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
            runtime.diffReqId += 1
            store.diffState = { key: null, status: "idle" }
            shouldFire = true
          }
        }
      } catch (error) {
        if (reqId !== runtime.statusReqId) return
        runtime.statusInFlight = false
        if (silent && hadReady) {
          shouldFire = false
        } else {
          store.statusState = {
            status: "error",
            directory: dir,
            message: String(error.message || error).slice(0, 500),
          }
          store.expandedDiffKey = null
          runtime.diffReqId += 1
          store.diffState = { key: null, status: "idle" }
        }
      }
      if (shouldFire) changed.Fire()
      if (runtime.statusPendingSilent && store.activeDir === dir) {
        runtime.statusPendingSilent = false
        refreshStatus(dir, { silent: true })
      }
    })
  }

  return { loadStatusData, loadDiff, toggleDiff, refreshStatus }
}

module.exports = {
  createStatusServices,
}
