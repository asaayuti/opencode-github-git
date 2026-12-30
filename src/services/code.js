const {
  PAGE_SIZE,
  CODE_MAX_LINES,
  CODE_MAX_LINE_LENGTH,
  CODE_MAX_FILE_CHARS,
} = require("../constants")
const {
  formatGithubRepoSlug,
  createEmptyCodeState,
} = require("../utils")
const {
  normalizeCodePath,
  parseGithubCodeEntries,
} = require("../parsers")

const GH_ENV = { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" }

function ghError(res, fallback) {
  return String(res?.stderr || res?.error || fallback || "GitHub CLI failed.").trim().slice(0, 500)
}

function encodeCodePath(path) {
  return String(path || "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/")
}

function decodeBase64(raw) {
  const cleaned = String(raw || "").replace(/\s+/g, "")
  if (typeof Buffer !== "undefined") return Buffer.from(cleaned, "base64")
  if (typeof atob === "function") {
    const binary = atob(cleaned)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
  }
  throw new Error("Base64 decoder is unavailable.")
}

function bufferToText(bytes) {
  if (bytes && typeof bytes.toString === "function") return bytes.toString("utf8")
  if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes)
  return ""
}

function bufferHasNull(bytes) {
  if (!bytes) return false
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0) return true
  }
  return false
}

function createCodeServices(ctx, services) {
  const { Process, store, changed, resolveDirectory, runtime } = ctx
  const loadRepoInfo = (...args) => services.loadRepoInfo(...args)
  const syncRepoInfo = (...args) => services.syncRepoInfo(...args)

  function runGh(args, timeout = 30) {
    return Process.RunAsync({
      program: "gh",
      args,
      env: GH_ENV,
      timeout,
    })
  }

  async function resolveCodeRepo(dir) {
    if (store.repoInfo?.directory === dir && store.repoInfo?.status === "ready") {
      return store.repoInfo
    }
    const info = await loadRepoInfo(dir)
    runtime.repoReqId += 1
    runtime.repoInFlight = false
    store.repoInfo = info
    return info
  }

  async function loadGithubBranch(slug) {
    const res = await runGh(["repo", "view", slug, "--json", "defaultBranchRef"], 15)
    if (!res.ok) throw new Error(ghError(res, "Could not read GitHub repository."))
    const data = JSON.parse(String(res.stdout || "{}"))
    return String(data?.defaultBranchRef?.name || "").trim()
  }

  async function loadGithubContents(slug, path, ref) {
    const encodedPath = encodeCodePath(path)
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : ""
    const endpoint = `repos/${slug}/contents${encodedPath ? `/${encodedPath}` : ""}${query}`
    const res = await runGh(["api", endpoint], 30)
    if (!res.ok) throw new Error(ghError(res, "Could not read GitHub repository contents."))
    try {
      return JSON.parse(String(res.stdout || "null"))
    } catch {
      throw new Error("Unexpected response from GitHub CLI.")
    }
  }

  function buildGithubFileUrl(slug, ref, path, kind = "blob") {
    const encodedPath = encodeCodePath(path)
    return `https://github.com/${slug}/${kind}/${encodeURIComponent(ref)}${encodedPath ? `/${encodedPath}` : ""}`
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
        const info = await resolveCodeRepo(dir)
        if (reqId !== runtime.codeReqId) return
        const githubRepoUrl = info.githubRepoUrl || null
        const slug = githubRepoUrl ? formatGithubRepoSlug(githubRepoUrl) : ""
        if (!slug) {
          runtime.codeInFlight = false
          store.codeState = {
            ...createEmptyCodeState(dir),
            status: "no-github-repo",
            currentPath: nextPath,
            githubRepoUrl: null,
          }
          store.codeFileState = { path: null, status: "idle" }
          changed.Fire()
          return
        }
        const branch = await loadGithubBranch(slug)
        if (reqId !== runtime.codeReqId) return
        let items = []
        if (branch) {
          const contents = await loadGithubContents(slug, nextPath, branch)
          if (!Array.isArray(contents)) {
            throw new Error(`Not a directory: ${nextPath || "/"}`)
          }
          items = contents
        }
        if (reqId !== runtime.codeReqId) return
        runtime.codeInFlight = false
        store.codeState = {
          status: "ready",
          directory: dir,
          githubRepoUrl,
          slug,
          branch,
          ref: branch,
          currentPath: nextPath,
          entries: parseGithubCodeEntries(items, nextPath),
        }
        syncRepoInfo(dir, githubRepoUrl)
      } catch (error) {
        if (reqId !== runtime.codeReqId) return
        runtime.codeInFlight = false
        if (!(silent && hadReady)) {
          store.codeState = {
            status: "error",
            directory: dir,
            currentPath: nextPath,
            entries: [],
            slug: store.codeState.slug || "",
            ref: store.codeState.ref || "",
            branch: store.codeState.branch || "",
            githubRepoUrl: store.codeState.githubRepoUrl || (store.repoInfo?.directory === dir ? store.repoInfo.githubRepoUrl : null),
            message: String(error.message || error).slice(0, 500),
          }
        }
      }
      changed.Fire()
    })
  }

  function loadCodeFile(rawPath, options) {
    const silent = Boolean(options?.silent)
    const path = normalizeCodePath(rawPath)
    if (!path) return
    const activeDir = store.activeDir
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
        const codeState = store.codeState
        const slug = codeState?.slug || (codeState?.githubRepoUrl ? formatGithubRepoSlug(codeState.githubRepoUrl) : "")
        const ref = codeState?.ref || codeState?.branch || ""
        if (!slug) throw new Error("No GitHub repository is available for this workspace.")
        const data = await loadGithubContents(slug, path, ref)
        if (reqId !== runtime.codeFileReqId || store.activeDir !== activeDir) return
        if (!data || Array.isArray(data) || data.type !== "file") {
          throw new Error("Not a file.")
        }
        const size = Number(data.size) || 0
        let bytes
        if (typeof data.content === "string" && data.content.length > 0) {
          bytes = decodeBase64(data.content)
        } else if (size === 0) {
          bytes = decodeBase64("")
        } else if (data.encoding === "base64" || data.encoding === undefined) {
          throw new Error("File content was not returned by GitHub.")
        } else {
          throw new Error("File is too large to preview from GitHub.")
        }
        const binary = bufferHasNull(bytes)
        let lines = []
        let truncated = false
        let lineCount = 0
        const text = binary ? "" : bufferToText(bytes)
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
          size,
          htmlUrl: data.html_url || buildGithubFileUrl(slug, ref, path, "blob"),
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

  return { refreshCode, loadCodeFile, openCodeDir, openCodeFile, goCodeBack }
}

module.exports = {
  createCodeServices,
}
