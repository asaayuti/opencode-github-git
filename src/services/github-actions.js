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

function createGithubActionServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const loadRepoInfo = (...args) => services.loadRepoInfo(...args)

  function refreshActions(targetDir, options) {
    const silent = Boolean(options?.silent)
    const dir = resolveDirectory(targetDir)
    store.activeDir = dir
    if (!dir) {
      runtime.actionsReqId += 1
      runtime.actionsInFlight = false
      store.actionsState = { status: "no-workspace", directory: "", githubRepoUrl: null }
      changed.Fire()
      return
    }
    if (silent && (runtime.actionsInFlight || store.actionsState.status === "loading")) return
    const reqId = ++runtime.actionsReqId
    runtime.actionsInFlight = true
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
          if (reqId !== runtime.actionsReqId) return
          runtime.repoReqId += 1
          runtime.repoInFlight = false
          store.repoInfo = info
          githubRepoUrl = info.githubRepoUrl
        }
        const slug = githubRepoUrl ? formatGithubRepoSlug(githubRepoUrl) : ""
        if (!slug) {
          runtime.actionsInFlight = false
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
        if (reqId !== runtime.actionsReqId) return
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
        runtime.actionsInFlight = false
        if (!silent) store.visible = PAGE_SIZE
      } catch (error) {
        if (reqId !== runtime.actionsReqId) return
        runtime.actionsInFlight = false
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

  return { refreshActions }
}

module.exports = {
  createGithubActionServices,
}
