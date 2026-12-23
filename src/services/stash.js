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

function createStashServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const runGit = (...args) => services.runGit(...args)
  const refreshStatus = (...args) => services.refreshStatus(...args)
  const refreshGit = (...args) => services.refreshGit(...args)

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
      runtime.stashReqId += 1
      runtime.stashDiffReqId += 1
      runtime.stashInFlight = false
      store.stashState = createEmptyStashState("")
      store.expandedStashRef = null
      store.stashDiffState = { ref: null, status: "idle" }
      changed.Fire()
      return
    }
    if (silent && (runtime.stashInFlight || store.stashState.status === "loading")) return
    const reqId = ++runtime.stashReqId
    runtime.stashInFlight = true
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
        if (reqId !== runtime.stashReqId) return
        runtime.stashInFlight = false
        const didChange = !hadReady || getStashSignature(next) !== prevSignature
        store.stashState = next
        if (!didChange && silent) shouldFire = false
        if (store.expandedStashRef) {
          const existing = next.entries.find((e) => e.ref === store.expandedStashRef)
          if (existing) {
            loadStashDiff(existing, next.repoRoot, { silent })
          } else {
            store.expandedStashRef = null
            runtime.stashDiffReqId += 1
            store.stashDiffState = { ref: null, status: "idle" }
            shouldFire = true
          }
        }
      } catch (error) {
        if (reqId !== runtime.stashReqId) return
        runtime.stashInFlight = false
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
          runtime.stashDiffReqId += 1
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
    const reqId = ++runtime.stashDiffReqId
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
        if (reqId !== runtime.stashDiffReqId) return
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
        if (reqId !== runtime.stashDiffReqId) return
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
      runtime.stashDiffReqId += 1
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
          runtime.stashDiffReqId += 1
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

  return { loadStashData, refreshStash, loadStashDiff, toggleStashDiff, toggleStashIncludeUntracked, runStashAction, saveStash, applyStash, popStash, dropStash }
}

module.exports = {
  createStashServices,
}
