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

function createReleaseServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const loadRepoInfo = (...args) => services.loadRepoInfo(...args)

  function refreshReleases(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      runtime.releasesReqId += 1
      runtime.releaseDetailReqId += 1
      runtime.releasesInFlight = false
      store.releasesState = { status: "no-workspace", directory: "", githubRepoUrl: null }
      store.expandedReleaseTag = null
      store.releaseDetails = {}
      changed.Fire()
      return
    }
    if (silent && (runtime.releasesInFlight || store.releasesState.status === "loading")) return
    const reqId = ++runtime.releasesReqId
    runtime.releasesInFlight = true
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
          if (reqId !== runtime.releasesReqId) return
          runtime.repoReqId += 1
          runtime.repoInFlight = false
          store.repoInfo = info
          githubRepoUrl = info.githubRepoUrl
        }
        const slug = githubRepoUrl ? formatGithubRepoSlug(githubRepoUrl) : ""
        if (!slug) {
          runtime.releasesInFlight = false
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
        if (reqId !== runtime.releasesReqId) return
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
        runtime.releasesInFlight = false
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
        if (reqId !== runtime.releasesReqId) return
        runtime.releasesInFlight = false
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
    const reqId = ++runtime.releaseDetailReqId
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
        if (reqId !== runtime.releaseDetailReqId || store.activeDir !== dir) return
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
        if (reqId !== runtime.releaseDetailReqId || store.activeDir !== dir) return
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

  return { refreshReleases, loadReleaseDetail, toggleReleaseNotes }
}

module.exports = {
  createReleaseServices,
}
