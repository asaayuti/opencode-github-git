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
  parseProjectVersion,
  parsePluginTomlMeta,
  parseGitBranches,
  parseGitStashList,
} = require("../parsers")

function createGitActionServices(ctx, services) {
  const { Process, Workspace, Composer, Sessions, Server, Layout, Dialog, branchInput, stashInput, store, changed, resolveDirectory, runtime } = ctx
  const runGit = (...args) => services.runGit(...args)
  const sendPromptToSession = (...args) => services.sendPromptToSession(...args)
  const refreshStatus = (...args) => services.refreshStatus(...args)
  const refreshGit = (...args) => services.refreshGit(...args)

  function runGitAction(args, options) {
    const dir = store.statusState.repoRoot || store.activeDir
    if (!dir || store.gitAction?.busy) return
    const actionDir = store.activeDir
    store.gitAction = { busy: true, error: null, message: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        const res = await runGit(dir, args, options?.timeout || 30)
        if (store.activeDir !== actionDir) return
        if (!res.ok) {
          const detail = String(res.stderr || res.stdout || res.error || "Git command failed.").trim().slice(0, 500)
          store.gitAction = { busy: false, error: detail, message: null }
          changed.Fire()
          return
        }
        let message = null
        if (options?.onSuccess) {
          message = options.onSuccess(res) || null
        }
        store.gitAction = { busy: false, error: null, message }
        refreshStatus(actionDir, { silent: true })
        if (options?.refreshGitLog && store.gitState.status !== "idle") {
          refreshGit(actionDir, { silent: true })
        }
      } catch (error) {
        if (store.activeDir !== actionDir) return
        store.gitAction = {
          busy: false,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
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
    if (trackedChanges === 0) {
      store.gitAction = { busy: false, kind: null, error: "No changes to commit.", message: null }
      changed.Fire()
      return
    }
    const useStaged = stagedEntries.length > 0
    const fileLines = (useStaged
      ? stagedEntries.map((entry) => `- ${entry.code} ${entry.origPath ? `${entry.origPath} -> ${entry.path}` : entry.path}`)
      : unstagedEntries.map((entry) => `- ${entry.code} ${entry.path}`)
    ).slice(0, 50)
    const prompt = useStaged
      ? [
          `In ${dir}, review the currently staged Git changes (git diff --cached), write a concise commit message, and run git commit. Do NOT push.`,
          "",
          "Staged files:",
          ...fileLines,
        ].join("\n")
      : [
          `In ${dir}, review the current tracked Git changes (git diff), stage only the listed changed files (do not stage untracked files), write a concise commit message, and run git commit. Do NOT push.`,
          "",
          "Changed files:",
          ...fileLines,
        ].join("\n")
    sendPromptToSession(prompt, "commit", "Commit prompt sent to session.")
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
    const settingUpstream = !statusState.upstream
    const upstreamRemote = statusState.upstream ? statusState.upstream.slice(0, statusState.upstream.indexOf("/")) : ""
    const branch = statusState.branch
    const aheadCount = statusState.aheadBehind?.ahead || 0
    const pushInstruction = settingUpstream
      ? `push branch \`${branch}\` to remote \`${pushRemoteName}\` and set upstream (\`git push -u ${pushRemoteName} ${branch}\`)`
      : pushRemoteName !== upstreamRemote
        ? `push branch \`${branch}\`${aheadCount > 0 ? ` (${aheadCount} ${aheadCount === 1 ? "commit" : "commits"} ahead)` : ""} to remote \`${pushRemoteName}\` (\`git push ${pushRemoteName} ${branch}\`)`
        : `push branch \`${branch}\`${aheadCount > 0 ? ` (${aheadCount} ${aheadCount === 1 ? "commit" : "commits"} ahead)` : ""} to \`${statusState.upstream}\` (\`git push\`)`
    const groups = statusState.groups || {}
    const stagedEntries = groups.staged || []
    const unstagedEntries = groups.unstaged || []
    const trackedChanges = stagedEntries.length + unstagedEntries.length
    let prompt
    if (trackedChanges > 0) {
      const useStaged = stagedEntries.length > 0
      const fileLines = (useStaged
        ? stagedEntries.map((entry) => `- ${entry.code} ${entry.origPath ? `${entry.origPath} -> ${entry.path}` : entry.path}`)
        : unstagedEntries.map((entry) => `- ${entry.code} ${entry.path}`)
      ).slice(0, 50)
      const commitInstruction = useStaged
        ? "review the currently staged Git changes (git diff --cached), write a concise commit message, and run git commit"
        : "review the current tracked Git changes (git diff), stage only the listed changed files (do not stage untracked files), write a concise commit message, and run git commit"
      prompt = [
        `In ${dir}, ${commitInstruction}, then ${pushInstruction}. Report the result clearly.`,
        "",
        useStaged ? "Staged files:" : "Changed files:",
        ...fileLines,
      ].join("\n")
    } else {
      prompt = `In ${dir}, ${pushInstruction}. Report the result clearly.`
    }
    sendPromptToSession(prompt, "push", trackedChanges > 0 ? "Commit & push prompt sent to session." : "Push prompt sent to session.")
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
    const prompt = `In ${dir}, initialize a Git repository (git init) and report the result clearly.`
    sendPromptToSession(prompt, "init", "Git init prompt sent to session.")
  }

  function releasePlugin() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const repoInfo = store.repoInfo?.directory === store.activeDir ? store.repoInfo : null
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    if (!repoInfo?.hasPluginToml) {
      store.gitAction = { busy: false, kind: null, error: "No plugin.toml found in this workspace.", message: null }
      changed.Fire()
      return
    }
    if ((statusState.groups?.conflicts?.length || 0) > 0) {
      store.gitAction = { busy: false, kind: null, error: "Resolve conflicts before releasing.", message: null }
      changed.Fire()
      return
    }
    if (statusState.initial) {
      store.gitAction = { busy: false, kind: null, error: "No commits yet.", message: null }
      changed.Fire()
      return
    }
    if (statusState.detached || !statusState.branch) {
      store.gitAction = { busy: false, kind: null, error: "Cannot release from a detached HEAD.", message: null }
      changed.Fire()
      return
    }
    if (!statusState.remoteName) {
      store.gitAction = { busy: false, kind: null, error: "No Git remote configured.", message: null }
      changed.Fire()
      return
    }
    const groups = statusState.groups || {}
    const hasWorkingChanges = (groups.staged?.length || 0) + (groups.unstaged?.length || 0) + (groups.untracked?.length || 0) > 0
    if (repoInfo.latestTag && repoInfo.commitsSinceTag === 0 && !hasWorkingChanges) {
      store.gitAction = { busy: false, kind: null, error: `No changes since ${repoInfo.latestTag}.`, message: null }
      changed.Fire()
      return
    }
    const currentVersion = repoInfo.pluginVersion || repoInfo.projectVersion
    if (!isSemverVersion(currentVersion)) {
      store.gitAction = { busy: false, kind: null, error: `Could not determine a valid SemVer version from "${currentVersion}".`, message: null }
      changed.Fire()
      return
    }
    const targetManifests = repoInfo.hasPackageJson ? "`plugin.toml` and `package.json`" : "`plugin.toml`"
    const slug = repoInfo.githubRepoUrl ? formatGithubRepoSlug(repoInfo.githubRepoUrl) : ""
    const updateTarget = slug ? `github:${slug}` : repoInfo.pluginId
    const latestTag = repoInfo.latestTag || "none"
    const branchTarget = `${statusState.remoteName}/${statusState.branch}`
    const prompt = [
      `In ${dir}, prepare and publish the next release following the app-versioning rules (SemVer 2.0.0, Keep a Changelog, annotated tags). The user already pressed the Release button, so treat that as explicit approval to proceed without asking for further confirmation:`,
      `Current version: \`${currentVersion}\` in ${targetManifests}; latest tag: \`${latestTag}\`.`,
      "",
      "1. Review changes since the latest tag and the working tree; identify all version sources and whether CHANGELOG.md exists.",
      "2. Determine the appropriate SemVer bump (MAJOR, MINOR, or PATCH) with a reason based on the actual changes. Do not pause for confirmation.",
      `3. Update the version in ${targetManifests} (and rebuild the bundle if the repo has a build/bundle script), update CHANGELOG.md using Keep a Changelog (create it if missing), and run the relevant checks.`,
      `4. Commit and push to \`${branchTarget}\`, wait for GitHub Actions CI to pass, create and push annotated tag \`vX.Y.Z\`, publish GitHub Release \`vX.Y.Z\` with concise release notes, then update the installed plugin (\`opencode plugin update ${updateTarget}\`) and verify the installed version.`,
      "Never delete, move, or overwrite an already published version tag; if a mistake happens after publishing, create a new patch release. Do not ask for confirmation at any step; report each step and result clearly.",
    ].join("\n")
    sendPromptToSession(prompt, "release", "Release prompt sent to session.")
  }

  return { runGitAction, stageEntry, unstageEntry, stageAll, unstageAll, commitChanges, pushChanges, discardEntry, discardAll, undoLastCommit, initRepository, releasePlugin }
}

module.exports = {
  createGitActionServices,
}
