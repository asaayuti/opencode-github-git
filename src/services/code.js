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

function createCodeServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const runGit = (...args) => services.runGit(...args)
  const syncRepoInfo = (...args) => services.syncRepoInfo(...args)
  const resolveRemoteGithubUrl = (...args) => services.resolveRemoteGithubUrl(...args)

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
      runtime.codeReqId += 1
      runtime.codeFileReqId += 1
      runtime.codeInFlight = false
      runtime.codeFileInFlight = false
      store.codeState = { ...createEmptyCodeState(""), status: "no-workspace" }
      store.codeFileState = { path: null, status: "idle" }
      changed.Fire()
      return
    }
    const nextPath = options && typeof options.path === "string"
      ? normalizeCodePath(options.path)
      : (store.codeState.directory === dir ? normalizeCodePath(store.codeState.currentPath) : "")
    if (silent && (runtime.codeInFlight || store.codeState.status === "loading")) return
    const reqId = ++runtime.codeReqId
    runtime.codeInFlight = true
    const hadReady = store.codeState.directory === dir &&
      store.codeState.status === "ready" &&
      normalizeCodePath(store.codeState.currentPath) === nextPath
    const directoryChanged = store.codeState.directory !== dir
    if (directoryChanged || normalizeCodePath(store.codeState.currentPath) !== nextPath) {
      runtime.codeFileReqId += 1
      runtime.codeFileInFlight = false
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
        if (reqId !== runtime.codeReqId) return
        runtime.codeInFlight = false
        store.codeState = next
        syncRepoInfo(dir, next.githubRepoUrl)
      } catch (error) {
        if (reqId !== runtime.codeReqId) return
        runtime.codeInFlight = false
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
    const reqId = ++runtime.codeFileReqId
    runtime.codeFileInFlight = true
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
        if (reqId !== runtime.codeFileReqId || store.activeDir !== activeDir) return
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
        runtime.codeFileInFlight = false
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
        if (reqId !== runtime.codeFileReqId || store.activeDir !== activeDir) return
        runtime.codeFileInFlight = false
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
    runtime.codeFileReqId += 1
    runtime.codeFileInFlight = false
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
      runtime.codeFileReqId += 1
      runtime.codeFileInFlight = false
      store.codeFileState = { path: null, status: "idle" }
      changed.Fire()
      return
    }
    const current = normalizeCodePath(store.codeState.currentPath)
    if (!current) return
    const slash = current.lastIndexOf("/")
    openCodeDir(slash >= 0 ? current.slice(0, slash) : "")
  }

  return { loadCodeData, refreshCode, codeRelativePath, loadCodeFile, openCodeDir, openCodeFile, goCodeBack }
}

module.exports = {
  createCodeServices,
}
