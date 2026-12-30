const {
  PAGE_SIZE,
  SEARCH_LIMIT,
  ACTIONS_LIMIT,
  RELEASES_LIMIT,
  GIT_LOG_LIMIT,
  BRANCHES_LIMIT,
  MAIN_BRANCH,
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

function createBranchServices(ctx, services) {
  const { Process, Workspace, Sessions, Server, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const runGit = (...args) => services.runGit(...args)
  const syncRepoInfo = (...args) => services.syncRepoInfo(...args)
  const refreshStatus = (...args) => services.refreshStatus(...args)
  const refreshGit = (...args) => services.refreshGit(...args)
  const refreshCode = (...args) => services.refreshCode(...args)
  const loadCodeFile = (...args) => services.loadCodeFile(...args)

  function refreshCodeAfterBranchChange(dir) {
    if (store.codeState.status === "idle" || store.codeState.status === "no-workspace") return
    refreshCode(dir)
    const openFile = store.codeFileState?.path || null
    if (openFile) loadCodeFile(openFile)
  }

  function refreshAfterSwitchChange(dir) {
    refreshBranches(dir, { silent: true })
    if (store.statusState.status !== "idle") refreshStatus(dir, { silent: true })
    if (store.gitState.status !== "idle") refreshGit(dir, { silent: true })
    refreshCodeAfterBranchChange(dir)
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
      runtime.branchesReqId += 1
      runtime.branchesInFlight = false
      store.branchesState = { status: "no-workspace", directory: "", githubRepoUrl: null, fetching: false, fetchError: null }
      changed.Fire()
      return
    }
    if (silent && (runtime.branchesInFlight || store.branchesState.status === "loading")) return
    const reqId = ++runtime.branchesReqId
    runtime.branchesInFlight = true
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
        if (reqId !== runtime.branchesReqId) return
        runtime.branchesInFlight = false
        store.branchesState = next
        syncRepoInfo(dir, next.githubRepoUrl)
      } catch (error) {
        if (reqId !== runtime.branchesReqId) return
        runtime.branchesInFlight = false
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
    const reqId = ++runtime.branchesReqId
    runtime.branchesInFlight = true
    store.branchesState = { ...store.branchesState, fetching: true, fetchError: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const fetchRes = await runGit(dir, ["fetch", "--prune", remoteName], 30)
        if (reqId !== runtime.branchesReqId) return
        if (!fetchRes.ok) {
          runtime.branchesInFlight = false
          const message = String(fetchRes.stderr || fetchRes.error || "git fetch failed.").trim().slice(0, 500)
          store.branchesState = { ...store.branchesState, fetching: false, fetchError: message }
          changed.Fire()
          return
        }
        const next = await loadBranchesData(store.branchesState.directory || dir)
        if (reqId !== runtime.branchesReqId) return
        runtime.branchesInFlight = false
        store.branchesState = next
        syncRepoInfo(store.branchesState.directory || dir, next.githubRepoUrl)
        if (store.gitState.status !== "idle") {
          refreshGit(store.branchesState.directory || dir, { silent: true })
        }
      } catch (error) {
        if (reqId !== runtime.branchesReqId) return
        runtime.branchesInFlight = false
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
        if (options?.refreshCode) {
          refreshCodeAfterBranchChange(actionDir)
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
          refreshCode: true,
        })
        return
      }
      runBranchAction(["switch", "--track", name], {
        onSuccess: () => `Checked out ${targetLocal} tracking ${name}.`,
        refreshCode: true,
      })
      return
    }
    runBranchAction(["switch", name], {
      onSuccess: () => `Switched to ${name}.`,
      refreshCode: true,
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
        refreshCodeAfterBranchChange(actionDir)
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

  function promptCreateBranch() {
    if (store.branchAction?.busy || store.branchesState.status !== "ready") return
    if (!Dialog?.PromptAsync) {
      store.branchAction = {
        busy: false,
        error: "Branch name prompt is unavailable — use Git → Log → Branches to create a branch.",
        message: null,
      }
      changed.Fire()
      return
    }
    const state = store.branchesState
    const actionDir = store.activeDir
    const source = state.detached ? "detached HEAD" : state.currentBranch ? `"${state.currentBranch}"` : "HEAD"
    task.spawn(async () => {
      let rawName = null
      try {
        rawName = await Dialog.PromptAsync({
          title: "Create new branch",
          body: `Creates a new branch from ${source} and switches to it.`,
          placeholder: "New branch name (from HEAD)",
          confirmLabel: "Create branch",
          cancelLabel: "Cancel",
        })
      } catch {
        rawName = null
      }
      if (rawName === null || rawName === undefined) return
      if (store.activeDir !== actionDir || store.branchAction?.busy) return
      if (store.branchesState.status !== "ready") return
      const name = String(rawName).trim()
      if (!isValidBranchName(name)) {
        store.branchAction = {
          busy: false,
          error: "Invalid branch name. Avoid spaces, leading '-', '..', '@{', or special characters.",
          message: null,
        }
        changed.Fire()
        return
      }
      createBranch(name)
    })
  }

  function setUpstream(branch, targetRef) {
    if (!branch || branch.scope !== "local" || store.branchAction?.busy) return
    if (store.branchesState.status !== "ready") return
    const name = String(branch.name || "").trim()
    const target = String(targetRef || "").trim()
    if (!name || name.startsWith("-")) return
    if (!target || target.startsWith("-") || !target.includes("/")) {
      store.branchAction = {
        busy: false,
        error: `Invalid upstream ref "${target}". Use the form <remote>/<branch>, e.g. origin/main.`,
        message: null,
      }
      changed.Fire()
      return
    }
    runBranchAction(["branch", `--set-upstream-to=${target}`, name], {
      onSuccess: () => `Set upstream of ${name} to ${target}.`,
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

  function deleteActiveBranch() {
    if (store.branchAction?.busy || store.branchesState.status !== "ready") return
    const state = store.branchesState
    const name = String(state.currentBranch || "").trim()
    const dir = state.repoRoot || store.activeDir
    if (!dir || state.detached || !name) {
      store.branchAction = { busy: false, error: "Cannot delete a branch from a detached HEAD.", message: null }
      changed.Fire()
      return
    }
    if (name === MAIN_BRANCH) {
      store.branchAction = { busy: false, error: `Cannot delete the ${MAIN_BRANCH} branch.`, message: null }
      changed.Fire()
      return
    }
    if (!(state.local || []).some((branch) => branch.name === MAIN_BRANCH)) {
      store.branchAction = {
        busy: false,
        error: `Cannot delete active branch: local branch "${MAIN_BRANCH}" was not found.`,
        message: null,
      }
      changed.Fire()
      return
    }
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
          title: "Delete active branch?",
          body: `This will switch to "${MAIN_BRANCH}" (detaching HEAD at "${MAIN_BRANCH}" if it is checked out in another worktree) and delete local branch "${name}". Unmerged branches will prompt again before force deleting.`,
          confirmLabel: "Delete branch",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.branchAction?.busy) return
      store.branchAction = { busy: true, error: null, message: null }
      changed.Fire()
      let switched = false
      let detachedInstead = false
      try {
        const switchRes = await runGit(dir, ["switch", MAIN_BRANCH], 30)
        if (store.activeDir !== actionDir) return
        if (!switchRes.ok) {
          const detail = String(switchRes.stderr || switchRes.stdout || switchRes.error || `Could not switch to ${MAIN_BRANCH}.`).trim()
          if (!/already (?:used by worktree|checked out)/i.test(detail)) {
            store.branchAction = { busy: false, error: detail.slice(0, 500), message: null }
            changed.Fire()
            return
          }
          const detachRes = await runGit(dir, ["switch", "--detach", MAIN_BRANCH], 30)
          if (store.activeDir !== actionDir) return
          if (!detachRes.ok) {
            const detachDetail = String(detachRes.stderr || detachRes.stdout || detachRes.error || `Could not detach HEAD at ${MAIN_BRANCH}.`).trim()
            store.branchAction = { busy: false, error: detachDetail.slice(0, 500), message: null }
            changed.Fire()
            return
          }
          detachedInstead = true
        }
        switched = true
        let deleteRes = await runGit(dir, ["branch", "-d", "--", name], 30)
        if (store.activeDir !== actionDir) return
        let forced = false
        if (!deleteRes.ok) {
          const detail = String(deleteRes.stderr || deleteRes.stdout || deleteRes.error || "Could not delete branch.").trim()
          if (!/not fully merged/i.test(detail)) {
            store.branchAction = { busy: false, error: detail.slice(0, 500), message: null }
            refreshAfterSwitchChange(actionDir)
            changed.Fire()
            return
          }
          let forceConfirmed = false
          try {
            forceConfirmed = Boolean(await Dialog.ConfirmAsync({
              title: "Branch is not fully merged",
              body: `"${name}" has commits that are not merged into "${MAIN_BRANCH}". Force delete it permanently?`,
              confirmLabel: "Force delete",
              cancelLabel: "Cancel",
              destructive: true,
            }))
          } catch {
            forceConfirmed = false
          }
          if (store.activeDir !== actionDir) return
          if (!forceConfirmed) {
            store.branchAction = {
              busy: false,
              error: null,
              message: detachedInstead
                ? `Detached HEAD at ${MAIN_BRANCH} (checked out in another worktree); kept branch ${name} because it is not fully merged.`
                : `Switched to ${MAIN_BRANCH}; kept branch ${name} because it is not fully merged.`,
            }
            refreshAfterSwitchChange(actionDir)
            changed.Fire()
            return
          }
          deleteRes = await runGit(dir, ["branch", "-D", "--", name], 30)
          if (store.activeDir !== actionDir) return
          forced = true
        }
        if (!deleteRes.ok) {
          const detail = String(deleteRes.stderr || deleteRes.stdout || deleteRes.error || "Could not delete branch.").trim()
          store.branchAction = { busy: false, error: detail.slice(0, 500), message: null }
        } else {
          const verb = forced ? "force deleted" : "deleted"
          store.branchAction = {
            busy: false,
            error: null,
            message: detachedInstead
              ? `Detached HEAD at ${MAIN_BRANCH} (checked out in another worktree) and ${verb} branch ${name}.`
              : `Switched to ${MAIN_BRANCH} and ${verb} branch ${name}.`,
          }
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.branchAction = {
          busy: false,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      if (switched) refreshAfterSwitchChange(actionDir)
      changed.Fire()
    })
  }

  function mergeToMaster() {
    if (store.branchAction?.busy) return
    const state = store.branchesState
    if (state.status !== "ready") return
    const dir = state.repoRoot || store.activeDir
    const name = String(state.currentBranch || "").trim()
    if (!dir || state.detached || !name) {
      store.branchAction = { busy: false, error: "Cannot merge from a detached HEAD.", message: null }
      changed.Fire()
      return
    }
    if (name === MAIN_BRANCH) {
      store.branchAction = { busy: false, error: `Already on ${MAIN_BRANCH}.`, message: null }
      changed.Fire()
      return
    }
    if (!Dialog?.ConfirmAsync) {
      store.branchAction = {
        busy: false,
        error: "Confirmation dialog is unavailable — merge aborted for safety.",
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
          title: `Merge ${name} into ${MAIN_BRANCH}?`,
          body: `Checks out "${MAIN_BRANCH}" and runs \`git merge --no-edit "${name}"\`. The working tree must be clean. Conflicts are left for you to resolve; nothing is pushed.`,
          confirmLabel: `Merge into ${MAIN_BRANCH}`,
          cancelLabel: "Cancel",
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.branchAction?.busy) return
      store.branchAction = { busy: true, error: null, message: null }
      changed.Fire()
      try {
        const cleanRes = await runGit(dir, ["status", "--porcelain"], 15)
        if (store.activeDir !== actionDir) return
        if (!cleanRes.ok) {
          store.branchAction = {
            busy: false,
            error: String(cleanRes.stderr || cleanRes.stdout || cleanRes.error || "Could not read working tree status.").trim().slice(0, 500),
            message: null,
          }
          changed.Fire()
          return
        }
        if (String(cleanRes.stdout || "").trim() !== "") {
          store.branchAction = {
            busy: false,
            error: "Commit or stash local changes before merging.",
            message: null,
          }
          changed.Fire()
          return
        }
        const switchRes = await runGit(dir, ["switch", MAIN_BRANCH], 30)
        if (store.activeDir !== actionDir) return
        if (!switchRes.ok) {
          store.branchAction = {
            busy: false,
            error: String(switchRes.stderr || switchRes.stdout || switchRes.error || `Could not switch to ${MAIN_BRANCH}.`).trim().slice(0, 500),
            message: null,
          }
          changed.Fire()
          return
        }
        const mergeRes = await runGit(dir, ["merge", "--no-edit", name], 60)
        if (store.activeDir !== actionDir) return
        if (!mergeRes.ok) {
          const detail = String(mergeRes.stdout || mergeRes.stderr || mergeRes.error || "git merge failed.").trim().slice(0, 500)
          store.branchAction = {
            busy: false,
            error: `Switched to ${MAIN_BRANCH}, but merging ${name} failed: ${detail}`,
            message: null,
          }
          refreshAfterSwitchChange(actionDir)
          changed.Fire()
          return
        }
        store.branchAction = { busy: false, error: null, message: `Merged ${name} into ${MAIN_BRANCH}.` }
        refreshAfterSwitchChange(actionDir)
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

  return { loadBranchesData, refreshBranches, fetchBranchesRemote, runBranchAction, checkoutBranch, createBranch, promptCreateBranch, setUpstream, deleteBranch, deleteActiveBranch, mergeToMaster }
}

module.exports = {
  createBranchServices,
}
