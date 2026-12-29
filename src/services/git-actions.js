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
} = require("../constants")
const {
  parseGithubRepoUrl,
  createEmptyGitState,
  createEmptyStatusState,
  createEmptyActionsState,
  createEmptyReleasesState,
  createEmptyBranchesState,
  createEmptyStashState,
  createEmptyCodeState,
  isValidBranchName,
  resolvePushRemoteName,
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
  parseGitBranches,
  parseGitStashList,
} = require("../parsers")
const {
  suggestCommitMessage,
  buildCommitMessagePrompt,
  parseGeneratedCommitMessage,
  MAX_RECENT_COMMITS,
} = require("../commit-message")

function createGitActionServices(ctx, services) {
  const { Workspace, Dialog, Server, commitInput, store, changed, resolveDirectory, runtime } = ctx
  const runGit = (...args) => services.runGit(...args)
  const refreshStatus = (...args) => services.refreshStatus(...args)
  const refreshGit = (...args) => services.refreshGit(...args)
  const refreshBranches = (...args) => services.refreshBranches(...args)
  const refreshRepoInfo = (...args) => services.refreshRepoInfo(...args)

  function runGitAction(args, options) {
    const dir = store.statusState.repoRoot || store.activeDir
    if (!dir || store.gitAction?.busy) return
    const actionDir = store.activeDir
    store.gitAction = { busy: true, kind: options?.kind || null, error: null, message: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await runGit(dir, args, options?.timeout || 30)
        if (store.activeDir !== actionDir) return
        if (!res.ok) {
          const detail = String(res.stderr || res.stdout || res.error || "Git command failed.").trim().slice(0, 500)
          store.gitAction = { busy: false, kind: null, error: detail, message: null }
          changed.Fire()
          return
        }
        let message = null
        if (options?.onSuccess) {
          message = options.onSuccess(res) || null
        }
        store.gitAction = { busy: false, kind: null, error: null, message }
        refreshStatus(actionDir, { silent: true })
        if (options?.refreshGitLog && store.gitState.status !== "idle") {
          refreshGit(actionDir, { silent: true })
        }
        if (options?.refreshBranches && store.branchesState.status !== "idle") {
          refreshBranches(actionDir, { silent: true })
        }
        if (options?.refreshRepoInfo) {
          refreshRepoInfo(actionDir, { force: true })
        }
        changed.Fire()
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.gitAction = {
          busy: false,
          kind: null,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
        changed.Fire()
      }
    })
  }

  function stageEntry(entry) {
    if (!entry || entry.group === "staged") return
    runGitAction(["add", "-A", "--", entry.path])
  }

  function unstageEntry(entry) {
    if (!entry || entry.group !== "staged") return
    const paths = entry.origPath ? [entry.origPath, entry.path] : [entry.path]
    if (store.statusState.initial) {
      runGitAction(["rm", "--cached", "-r", "--", ...paths])
    } else {
      runGitAction(["reset", "-q", "HEAD", "--", ...paths])
    }
  }

  function stageAll() {
    runGitAction(["add", "-A"])
  }

  function unstageAll() {
    if (store.statusState.initial) {
      runGitAction(["rm", "--cached", "-r", "--", "."])
    } else {
      runGitAction(["reset", "-q", "HEAD"])
    }
  }

  async function commitStagedChanges(dir, message) {
    const commitRes = await runGit(dir, ["commit", "-m", message], 60)
    if (!commitRes.ok) {
      return {
        ok: false,
        error: String(commitRes.stderr || commitRes.stdout || commitRes.error || "git commit failed.").trim().slice(0, 500),
      }
    }
    return { ok: true }
  }

  function currentCommitMessage() {
    return String(commitInput?.Text?.() || "").trim()
  }

  function fillCommitMessage() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState?.repoRoot || store.activeDir
    if (!statusState || statusState.status !== "ready" || !dir) return
    if ((statusState.groups?.conflicts?.length || 0) > 0) {
      store.gitAction = { busy: false, kind: null, error: "Resolve conflicts before generating a commit message.", message: null }
      changed.Fire()
      return
    }
    const entries = Array.isArray(statusState.groups?.staged) ? statusState.groups.staged : []
    if (entries.length === 0) {
      store.gitAction = { busy: false, kind: null, error: "No staged changes to summarize.", message: null }
      changed.Fire()
      return
    }
    const actionDir = store.activeDir
    const branch = statusState.branch || ""
    store.gitAction = { busy: true, kind: "generate-message", error: null, message: "Generating commit message…" }
    changed.Fire()
    task.spawn(async () => {
      try {
        let diffText = ""
        let recentSubjects = []
        try {
          const [diffRes, logRes] = await Promise.all([
            runGit(dir, ["--no-optional-locks", "diff", "--cached", "--no-color", "--no-ext-diff", "-M"], 30),
            runGit(dir, ["log", `-${MAX_RECENT_COMMITS}`, "--format=%s"], 15),
          ])
          if (diffRes?.ok) diffText = String(diffRes.stdout || "")
          if (logRes?.ok) {
            recentSubjects = String(logRes.stdout || "")
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
          }
        } catch {}
        let message = ""
        let failureReason = ""
        if (Server && typeof Server.RequestAsync === "function") {
          try {
            const prompt = buildCommitMessagePrompt({ entries, diffText, recentSubjects, branch })
            const res = await Server.RequestAsync(
              "POST",
              "/api/experimental/generate/text",
              { prompt },
              { timeout: 60, directory: dir },
            )
            if (store.activeDir !== actionDir) return
            if (!res?.ok) {
              throw new Error(String(res?.text || res?.error || `Generate request failed (${res?.status || 0}).`).slice(0, 300))
            }
            const raw = res.json?.data?.text ?? res.json?.text ?? ""
            message = parseGeneratedCommitMessage(raw)
            if (!message) throw new Error("Model returned no usable commit message.")
          } catch (error) {
            failureReason = String(error?.message || error).slice(0, 200)
          }
        } else {
          failureReason = "Server service unavailable."
        }
        if (store.activeDir !== actionDir) return
        const usedFallback = !message
        if (usedFallback) message = suggestCommitMessage(statusState, { diffText })
        if (!message) {
          store.gitAction = {
            busy: false,
            kind: null,
            error: failureReason
              ? `Could not generate commit message (${failureReason}).`
              : "No staged changes to summarize.",
            message: null,
          }
          changed.Fire()
          return
        }
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: usedFallback && failureReason
            ? `AI unavailable (${failureReason}) — filled a local summary.`
            : null,
        }
        commitInput?.SetText?.(message)
        changed.Fire()
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.gitAction = {
          busy: false,
          kind: null,
          error: String(error?.message || error).slice(0, 500),
          message: null,
        }
        changed.Fire()
      }
    })
  }

  function commitChanges() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    const groups = statusState.groups || {}
    const stagedEntries = groups.staged || []
    const unstagedEntries = groups.unstaged || []
    const conflictEntries = groups.conflicts || []
    if (conflictEntries.length > 0) {
      store.gitAction = { busy: false, kind: null, error: "Resolve conflicts before committing.", message: null }
      changed.Fire()
      return
    }
    const trackedChanges = stagedEntries.length + unstagedEntries.length
    if (stagedEntries.length === 0) {
      store.gitAction = {
        busy: false,
        kind: null,
        error: trackedChanges > 0 ? "No staged changes to commit. Stage files before committing." : "No staged changes to commit.",
        message: null,
      }
      changed.Fire()
      return
    }
    const commitMessage = currentCommitMessage()
    if (!commitMessage) {
      store.gitAction = { busy: false, kind: null, error: "Enter a commit message or click Generate message.", message: null }
      changed.Fire()
      return
    }
    const actionDir = store.activeDir
    store.gitAction = { busy: true, kind: "commit", error: null, message: "Committing…" }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await commitStagedChanges(dir, commitMessage)
        if (store.activeDir !== actionDir) return
        if (!res.ok) {
          store.gitAction = { busy: false, kind: null, error: res.error, message: null }
          changed.Fire()
          return
        }
        commitInput?.SetText?.("")
        store.gitAction = { busy: false, kind: null, error: null, message: `Committed: ${commitMessage}` }
        refreshStatus(actionDir, { silent: true })
        if (store.branchesState.status !== "idle") refreshBranches(actionDir, { silent: true })
        if (store.gitState.status !== "idle") refreshGit(actionDir, { silent: true })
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
  }

  function pushChanges() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    if (statusState.initial) {
      store.gitAction = { busy: false, kind: null, error: "No commits to push yet.", message: null }
      changed.Fire()
      return
    }
    const repoInfo = store.repoInfo?.directory === store.activeDir ? store.repoInfo : null
    const pushRemoteName = resolvePushRemoteName(statusState, repoInfo)
    if (statusState.detached || !statusState.branch) {
      store.gitAction = { busy: false, kind: null, error: "Cannot push from a detached HEAD.", message: null }
      changed.Fire()
      return
    }
    if (!pushRemoteName) {
      store.gitAction = { busy: false, kind: null, error: "No Git remote configured.", message: null }
      changed.Fire()
      return
    }
    const groups = statusState.groups || {}
    const stagedEntries = groups.staged || []
    const unstagedEntries = groups.unstaged || []
    const conflictEntries = groups.conflicts || []
    if (conflictEntries.length > 0) {
      store.gitAction = { busy: false, kind: null, error: "Resolve conflicts before pushing.", message: null }
      changed.Fire()
      return
    }
    const hasStagedChanges = stagedEntries.length > 0
    const commitMessage = hasStagedChanges ? currentCommitMessage() : ""
    if (hasStagedChanges && !commitMessage) {
      store.gitAction = { busy: false, kind: null, error: "Enter a commit message before committing and pushing staged changes.", message: null }
      changed.Fire()
      return
    }
    const actionDir = store.activeDir
    const branch = statusState.branch
    const settingUpstream = !statusState.upstream
    store.gitAction = {
      busy: true,
      kind: "push",
      error: null,
      message: hasStagedChanges ? "Committing and pushing…" : "Pushing…",
    }
    changed.Fire()
    task.spawn(async () => {
      try {
        let committed = false
        if (hasStagedChanges) {
          const commitRes = await commitStagedChanges(dir, commitMessage)
          if (store.activeDir !== actionDir) return
          if (!commitRes.ok) {
            store.gitAction = { busy: false, kind: null, error: commitRes.error, message: null }
            changed.Fire()
            return
          }
          commitInput?.SetText?.("")
          committed = true
        }
        const pushArgs = ["push", ...(settingUpstream ? ["-u"] : []), pushRemoteName, branch]
        const pushRes = await runGit(dir, pushArgs, 120)
        if (store.activeDir !== actionDir) return
        if (!pushRes.ok) {
          store.gitAction = {
            busy: false,
            kind: null,
            error: String(pushRes.stderr || pushRes.stdout || pushRes.error || "git push failed.").trim().slice(0, 500),
            message: null,
          }
          changed.Fire()
          return
        }
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: committed
            ? `Committed and pushed ${branch} to ${pushRemoteName}.`
            : `Pushed ${branch} to ${pushRemoteName}.`,
        }
        refreshStatus(actionDir, { silent: true })
        if (store.branchesState.status !== "idle") refreshBranches(actionDir, { silent: true })
        if (store.gitState.status !== "idle") refreshGit(actionDir, { silent: true })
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
  }

  function discardEntry(entry) {
    if (!entry || store.gitAction?.busy) return
    if (entry.group !== "unstaged" && entry.group !== "untracked") return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir) return
    if (!Dialog?.ConfirmAsync) {
      store.gitAction = {
        busy: false,
        kind: null,
        error: "Confirmation dialog is unavailable — discard aborted for safety.",
        message: null,
      }
      changed.Fire()
      return
    }
    const isUntracked = entry.group === "untracked"
    const isDir = isUntracked && entry.path.endsWith("/")
    const actionDir = store.activeDir
    task.spawn(async () => {
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: isUntracked
            ? (isDir ? "Delete untracked directory?" : "Delete untracked file?")
            : "Discard changes?",
          body: isUntracked
            ? `This will permanently delete "${entry.path}". This cannot be undone.`
            : `This will permanently discard unstaged changes to "${entry.path}". This cannot be undone.`,
          confirmLabel: isUntracked ? "Delete" : "Discard",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.gitAction?.busy) return
      const args = isUntracked
        ? ["clean", "-fd", "--", entry.path]
        : ["restore", "--worktree", "--", entry.path]
      runGitAction(args, {
        onSuccess: () => (isUntracked ? `Deleted ${entry.path}.` : `Discarded changes to ${entry.path}.`),
      })
    })
  }

  function discardAll() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    const unstagedEntries = statusState.groups?.unstaged || []
    const untrackedEntries = statusState.groups?.untracked || []
    if (unstagedEntries.length === 0 && untrackedEntries.length === 0) return
    if (!Dialog?.ConfirmAsync) {
      store.gitAction = {
        busy: false,
        kind: null,
        error: "Confirmation dialog is unavailable — discard aborted for safety.",
        message: null,
      }
      changed.Fire()
      return
    }
    const parts = []
    if (unstagedEntries.length > 0) {
      parts.push(`restore ${unstagedEntries.length} modified/deleted ${unstagedEntries.length === 1 ? "file" : "files"}`)
    }
    if (untrackedEntries.length > 0) {
      parts.push(`permanently delete ${untrackedEntries.length} untracked ${untrackedEntries.length === 1 ? "entry" : "entries"}`)
    }
    const actionDir = store.activeDir
    task.spawn(async () => {
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: "Discard all unstaged changes?",
          body: `This will ${parts.join(" and ")}. Staged changes and conflicts are not affected. This cannot be undone.`,
          confirmLabel: "Discard all",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.gitAction?.busy) return
      store.gitAction = { busy: true, kind: "discard", error: null, message: null }
      changed.Fire()
      try {
        if (unstagedEntries.length > 0) {
          const restoreRes = await runGit(dir, ["restore", "--worktree", "--", ...unstagedEntries.map((e) => e.path)], 30)
          if (store.activeDir !== actionDir) return
          if (!restoreRes.ok) {
            const detail = String(restoreRes.stderr || restoreRes.stdout || restoreRes.error || "git restore failed.").trim().slice(0, 500)
            store.gitAction = { busy: false, kind: null, error: detail, message: null }
            changed.Fire()
            return
          }
        }
        if (untrackedEntries.length > 0) {
          const cleanRes = await runGit(dir, ["clean", "-fd", "--", ...untrackedEntries.map((e) => e.path)], 30)
          if (store.activeDir !== actionDir) return
          if (!cleanRes.ok) {
            const detail = String(cleanRes.stderr || cleanRes.stdout || cleanRes.error || "git clean failed.").trim().slice(0, 500)
            store.gitAction = { busy: false, kind: null, error: detail, message: null }
            changed.Fire()
            return
          }
        }
        const total = unstagedEntries.length + untrackedEntries.length
        store.gitAction = {
          busy: false,
          kind: null,
          error: null,
          message: `Discarded ${total} ${total === 1 ? "change" : "changes"}.`,
        }
        refreshStatus(actionDir, { silent: true })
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
  }

  function refreshAfterLocalRollback(dir) {
    if (store.activeDir !== dir) return
    refreshStatus(dir, { silent: true })
    if (
      typeof services.refreshCode === "function" &&
      store.codeState?.status !== "idle" &&
      store.codeState?.status !== "no-workspace"
    ) {
      services.refreshCode(dir, { silent: true })
      const openFile = store.codeFileState?.path || null
      if (openFile && typeof services.loadCodeFile === "function") {
        services.loadCodeFile(openFile, { silent: true })
      }
    }
  }

  function rollbackLocalChanges() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    const fail = (error) => {
      store.gitAction = {
        busy: false,
        kind: null,
        error: String(error || "Rollback failed.").trim().slice(0, 500),
        message: null,
      }
      changed.Fire()
    }
    if (statusState.initial) {
      fail("No commits yet — nothing to roll back to.")
      return
    }
    const staged = statusState.groups?.staged?.length || 0
    const unstaged = statusState.groups?.unstaged?.length || 0
    const untracked = statusState.groups?.untracked?.length || 0
    const conflicts = statusState.groups?.conflicts?.length || 0
    const total = staged + unstaged + untracked + conflicts
    if (total === 0) {
      store.gitAction = { busy: false, kind: null, error: null, message: "No local changes to roll back." }
      changed.Fire()
      return
    }
    if (!Dialog?.ConfirmAsync) {
      fail("Confirmation dialog is unavailable — rollback aborted for safety.")
      return
    }
    const parts = []
    if (staged > 0) parts.push(`${staged} staged ${staged === 1 ? "file" : "files"}`)
    if (unstaged > 0) parts.push(`${unstaged} unstaged ${unstaged === 1 ? "file" : "files"}`)
    if (untracked > 0) parts.push(`${untracked} untracked ${untracked === 1 ? "entry" : "entries"}`)
    if (conflicts > 0) parts.push(`${conflicts} ${conflicts === 1 ? "conflict" : "conflicts"}`)
    const actionDir = store.activeDir
    task.spawn(async () => {
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: "Rollback local changes?",
          body: `Runs \`git reset --hard HEAD\` and \`git clean -fd\` to permanently discard ${parts.join(", ")}. Ignored files are kept. This cannot be undone.`,
          confirmLabel: "Rollback",
          cancelLabel: "Cancel",
          destructive: true,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.gitAction?.busy) return
      store.gitAction = { busy: true, kind: "rollback-changes", error: null, message: "Rolling back local changes…" }
      changed.Fire()
      try {
        const resetRes = await runGit(dir, ["reset", "--hard", "HEAD"], 60)
        if (store.activeDir !== actionDir) return
        if (!resetRes.ok) {
          const detail = String(resetRes.stderr || resetRes.stdout || resetRes.error || "git reset failed.").trim().slice(0, 500)
          store.gitAction = { busy: false, kind: null, error: detail, message: null }
          refreshAfterLocalRollback(actionDir)
          changed.Fire()
          return
        }
        const cleanRes = await runGit(dir, ["clean", "-fd"], 60)
        if (store.activeDir !== actionDir) return
        if (!cleanRes.ok) {
          const detail = String(cleanRes.stderr || cleanRes.stdout || cleanRes.error || "git clean failed.").trim().slice(0, 500)
          store.gitAction = { busy: false, kind: null, error: detail, message: null }
          refreshAfterLocalRollback(actionDir)
          changed.Fire()
          return
        }
        commitInput?.SetText?.("")
        store.gitAction = { busy: false, kind: null, error: null, message: "Rolled back local changes to HEAD." }
        refreshAfterLocalRollback(actionDir)
        changed.Fire()
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.gitAction = {
          busy: false,
          kind: null,
          error: String(error?.message || error).slice(0, 500),
          message: null,
        }
        changed.Fire()
      }
    })
  }

  function undoLastCommit() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready" || statusState.initial) return
    if (statusState.groups?.conflicts?.length) return
    const fail = (error) => {
      store.gitAction = { busy: false, kind: null, error, message: null }
      changed.Fire()
    }
    if (!Dialog?.ConfirmAsync) {
      fail("Confirmation dialog is unavailable — undo aborted for safety.")
      return
    }
    const actionDir = store.activeDir
    task.spawn(async () => {
      const headRes = await runGit(dir, ["log", "-1", "--format=%h%x00%s"], 15)
      if (store.activeDir !== actionDir) return
      if (!headRes.ok) {
        fail(String(headRes.stderr || headRes.error || "Could not read the last commit.").trim().slice(0, 500))
        return
      }
      const [shortHash = "", subject = ""] = String(headRes.stdout || "").trim().split("\0")
      const parentRes = await runGit(dir, ["rev-parse", "--verify", "-q", "HEAD~1"], 15)
      if (store.activeDir !== actionDir) return
      if (!parentRes.ok) {
        fail("Cannot undo the first commit of the repository.")
        return
      }
      const remoteRes = await runGit(dir, ["branch", "-r", "--contains", "HEAD"], 15)
      if (store.activeDir !== actionDir) return
      const pushed = remoteRes.ok && String(remoteRes.stdout || "").trim().length > 0
      let confirmed = false
      try {
        confirmed = Boolean(await Dialog.ConfirmAsync({
          title: "Undo last commit?",
          body: `This runs \`git reset --soft HEAD~1\` and removes commit ${shortHash} "${subject}". Its changes stay in Staged; working files are not touched.` +
            (pushed
              ? " Warning: this commit is already on a remote branch. Undoing it will rewrite history and require a force push."
              : ""),
          confirmLabel: "Undo last commit",
          cancelLabel: "Cancel",
          destructive: pushed,
        }))
      } catch {
        confirmed = false
      }
      if (!confirmed || store.activeDir !== actionDir || store.gitAction?.busy) return
      runGitAction(["reset", "--soft", "HEAD~1"], {
        refreshGitLog: true,
        onSuccess: () => `Undid commit ${shortHash} — changes are back in Staged.`,
      })
    })
  }

  function initRepository() {
    if (store.gitAction?.busy) return
    const dir = store.activeDir || resolveDirectory()
    if (!dir) {
      store.gitAction = { busy: false, kind: null, error: "Open a workspace folder first.", message: null }
      changed.Fire()
      return
    }
    if (!store.activeDir) store.activeDir = dir
    runGitAction(["init"], {
      kind: "init",
      timeout: 30,
      refreshGitLog: true,
      refreshBranches: true,
      refreshRepoInfo: true,
      onSuccess: () => "Initialized empty Git repository.",
    })
  }

  return { runGitAction, stageEntry, unstageEntry, stageAll, unstageAll, commitChanges, pushChanges, fillCommitMessage, discardEntry, discardAll, rollbackLocalChanges, undoLastCommit, initRepository }
}

module.exports = {
  createGitActionServices,
}
