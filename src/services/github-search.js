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

function createGithubSearchServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx

  function refresh(options) {
    const silent = Boolean(options?.silent)
    if (silent && (runtime.prInFlight || store.state.status === "loading")) return
    if (!silent && store.state.status === "loading") return
    const reqId = ++runtime.prReqId
    runtime.prInFlight = true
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
        if (reqId !== runtime.prReqId) return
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
        runtime.prInFlight = false
      } catch (error) {
        if (reqId !== runtime.prReqId) return
        runtime.prInFlight = false
        if (!(silent && hadReady)) {
          store.state = { status: "error", message: String(error.message || error).slice(0, 500) }
        }
      }
      changed.Fire()
    })
  }

  function refreshIssues(options) {
    const silent = Boolean(options?.silent)
    if (silent && (runtime.issuesInFlight || store.issueState.status === "loading")) return
    if (!silent && store.issueState.status === "loading") return
    const reqId = ++runtime.issuesReqId
    runtime.issuesInFlight = true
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
        if (reqId !== runtime.issuesReqId) return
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
        runtime.issuesInFlight = false
      } catch (error) {
        if (reqId !== runtime.issuesReqId) return
        runtime.issuesInFlight = false
        if (!(silent && hadReady)) {
          store.issueState = { status: "error", message: String(error.message || error).slice(0, 500) }
        }
      }
      changed.Fire()
    })
  }

  return { refresh, refreshIssues }
}

module.exports = {
  createGithubSearchServices,
}
