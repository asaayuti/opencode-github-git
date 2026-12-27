const { parseGithubRepoUrl, formatGithubRepoSlug, resolvePushRemoteName, isSemverVersion } = require("../utils")
const { parsePluginTomlMeta } = require("../parsers")
const { planRelease, parseCommitLog, formatLocalDate, normalizeVersion } = require("../release")

const GH_ENV = { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" }

function createGitReleaseServices(ctx, services) {
  const { Process, Workspace, Dialog, store, changed } = ctx
  const runGit = (...args) => services.runGit(...args)
  const refreshStatus = (...args) => services.refreshStatus(...args)
  const refreshGit = (...args) => services.refreshGit(...args)
  const refreshBranches = (...args) => services.refreshBranches(...args)
  const refreshRepoInfo = (...args) => services.refreshRepoInfo(...args)

  function setAction(action) {
    store.gitAction = action
    changed.Fire()
  }

  function fail(message) {
    setAction({
      busy: false,
      kind: null,
      error: String(message || "Release failed.").trim().slice(0, 500),
      message: null,
    })
  }

  function done(message) {
    setAction({ busy: false, kind: null, error: null, message })
  }

  function gitDetail(res, fallback) {
    return String(res?.stderr || res?.stdout || res?.error || fallback || "Git command failed.").trim().slice(0, 500)
  }

  async function readOptionalText(fileName) {
    if (!Workspace?.ReadFileAsync) {
      throw new Error("Workspace file access is unavailable.")
    }
    try {
      const res = await Workspace.ReadFileAsync(fileName)
      if (typeof res?.text === "string") return { exists: true, text: res.text }
      return { exists: false, text: "" }
    } catch {
      return { exists: false, text: "" }
    }
  }

  async function writeText(fileName, content) {
    if (!Workspace?.WriteFileAsync) {
      throw new Error("Workspace file writes are unavailable.")
    }
    const res = await Workspace.WriteFileAsync(fileName, content)
    if (!res?.ok) {
      throw new Error(String(res?.error || `Could not write ${fileName}.`).trim())
    }
  }

  async function restoreFiles(dir, updates, existed) {
    const names = updates.map((update) => update.fileName)
    if (names.length > 0) {
      await runGit(dir, ["reset", "-q", "--", ...names], 15)
    }
    for (const update of updates) {
      if (existed[update.fileName]) {
        try {
          await writeText(update.fileName, update.original)
        } catch {}
      } else if (Workspace?.DeleteFileAsync) {
        try {
          await Workspace.DeleteFileAsync(update.fileName)
        } catch {}
      }
    }
  }

  function refreshAfterRelease(dir) {
    if (store.activeDir !== dir) return
    refreshStatus(dir, { silent: true })
    if (store.branchesState.status !== "idle") refreshBranches(dir, { silent: true })
    if (store.gitState.status !== "idle") refreshGit(dir, { silent: true })
    refreshRepoInfo(dir, { force: true })
  }

  function releasePlugin() {
    if (store.gitAction?.busy) return
    const statusState = store.statusState
    const repoInfo = store.repoInfo?.directory === store.activeDir ? store.repoInfo : null
    const dir = statusState.repoRoot || store.activeDir
    if (!dir || statusState.status !== "ready") return
    if (!repoInfo?.hasPluginToml) {
      fail("No plugin.toml found in this workspace.")
      return
    }
    if ((statusState.groups?.conflicts?.length || 0) > 0) {
      fail("Resolve conflicts before releasing.")
      return
    }
    if (statusState.initial) {
      fail("No commits yet.")
      return
    }
    if (statusState.detached || !statusState.branch) {
      fail("Cannot release from a detached HEAD.")
      return
    }
    if (!statusState.remoteName) {
      fail("No Git remote configured.")
      return
    }
    const currentVersion = repoInfo.pluginVersion || repoInfo.projectVersion
    if (!isSemverVersion(currentVersion)) {
      fail(`Could not determine a valid SemVer version from "${currentVersion}".`)
      return
    }
    const groups = statusState.groups || {}
    const hasWorkingChanges = (groups.staged?.length || 0) + (groups.unstaged?.length || 0) + (groups.untracked?.length || 0) > 0
    if (hasWorkingChanges) {
      fail("Commit or stash local changes before releasing.")
      return
    }
    if (repoInfo.latestTag && repoInfo.commitsSinceTag === 0 && !hasWorkingChanges) {
      fail(`No changes since ${repoInfo.latestTag}.`)
      return
    }
    const pushRemoteName = resolvePushRemoteName(statusState, repoInfo)
    if (!pushRemoteName) {
      fail("No Git remote configured.")
      return
    }
    if (!Dialog?.PromptAsync) {
      fail("Version dialog is unavailable.")
      return
    }
    if (!Workspace?.WriteFileAsync) {
      fail("Workspace file writes are unavailable.")
      return
    }
    const actionDir = store.activeDir
    const branch = statusState.branch
    const settingUpstream = !statusState.upstream
    setAction({ busy: true, kind: "release", error: null, message: "Preparing release…" })

    task.spawn(async () => {
      try {
        const cleanRes = await runGit(dir, ["status", "--porcelain"], 15)
        if (store.activeDir !== actionDir) return
        if (!cleanRes.ok) {
          fail(gitDetail(cleanRes, "Could not read working tree status."))
          return
        }
        if (String(cleanRes.stdout || "").trim() !== "") {
          fail("Commit or stash local changes before releasing.")
          return
        }

        const [pluginToml, packageJson, changelog] = await Promise.all([
          readOptionalText("plugin.toml"),
          readOptionalText("package.json"),
          readOptionalText("CHANGELOG.md"),
        ])
        if (store.activeDir !== actionDir) return
        if (!pluginToml.exists) {
          fail("plugin.toml not found in this workspace.")
          return
        }
        const pluginMeta = parsePluginTomlMeta(pluginToml.text)
        const freshVersion = pluginMeta?.version || repoInfo.pluginVersion || repoInfo.projectVersion

        const tagRes = await runGit(dir, ["describe", "--tags", "--abbrev=0"], 15)
        if (store.activeDir !== actionDir) return
        const latestTag = tagRes.ok
          ? String(tagRes.stdout || "").trim().split(/\r?\n/)[0]
          : repoInfo.latestTag || ""
        const range = latestTag ? `${latestTag}..HEAD` : "HEAD"
        const logRes = await runGit(dir, ["log", "--max-count=100", `--format=%s%x1f%b%x1e`, range], 15)
        if (store.activeDir !== actionDir) return
        const commits = logRes.ok ? parseCommitLog(logRes.stdout) : []
        const baseInput = {
          currentVersion: freshVersion,
          latestTag,
          commits,
          today: formatLocalDate(new Date()),
          pluginTomlText: pluginToml.text,
          packageJsonText: packageJson.text,
          changelogText: changelog.text,
        }
        const draft = planRelease(baseInput)
        if (!draft.ok) {
          fail(draft.error)
          return
        }

        let typed = null
        try {
          typed = await Dialog.PromptAsync({
            title: `Release v${draft.suggestedVersion}`,
            body: [
              `Current: v${normalizeVersion(freshVersion)}${latestTag ? ` · latest tag: ${latestTag}` : ""}`,
              `Suggested: v${draft.suggestedVersion} (${draft.level} — ${draft.reason}).`,
              "",
              "Edit the version if needed. This will update plugin.toml/package.json/CHANGELOG.md, commit, create an annotated tag, push branch and tag, and publish a GitHub Release when available.",
            ].join("\n"),
            initial: draft.suggestedVersion,
            placeholder: draft.suggestedVersion,
            confirmLabel: "Release",
            cancelLabel: "Cancel",
          })
        } catch {
          typed = null
        }
        if (store.activeDir !== actionDir) return
        if (typed === null || typed === undefined) {
          setAction({ busy: false, kind: null, error: null, message: null })
          return
        }
        const chosen = String(typed).trim()
        if (!chosen) {
          fail("Enter a version to release.")
          return
        }
        const plan = planRelease({ ...baseInput, explicitVersion: chosen })
        if (!plan.ok) {
          fail(plan.error)
          return
        }
        const tagName = `v${plan.version}`
        const existingTag = await runGit(dir, ["rev-parse", "--verify", "-q", `refs/tags/${tagName}`], 15)
        if (store.activeDir !== actionDir) return
        if (existingTag.ok) {
          fail(`Tag ${tagName} already exists.`)
          return
        }

        let slug = formatGithubRepoSlug(repoInfo.githubRepoUrl || statusState.githubRepoUrl || "")
        const pushUrlRes = await runGit(dir, ["remote", "get-url", pushRemoteName], 15)
        if (store.activeDir !== actionDir) return
        if (pushUrlRes.ok) {
          const pushGithubUrl = parseGithubRepoUrl(pushUrlRes.stdout)
          const pushSlug = formatGithubRepoSlug(pushGithubUrl || "")
          if (pushSlug) slug = pushSlug
        }
        if (slug) {
          const ghPreflight = await Process.RunAsync({
            program: "gh",
            args: ["repo", "view", slug, "--json", "nameWithOwner"],
            env: GH_ENV,
            timeout: 15,
          })
          if (store.activeDir !== actionDir) return
          if (!ghPreflight.ok) {
            fail(`Cannot publish GitHub Release for ${slug}: ${gitDetail(ghPreflight, "GitHub CLI check failed.")}`)
            return
          }
        }

        const existed = {
          "plugin.toml": pluginToml.exists,
          "package.json": packageJson.exists,
          "CHANGELOG.md": changelog.exists,
        }
        const updates = plan.updates
        const written = []
        try {
          for (const update of updates) {
            await writeText(update.fileName, update.content)
            written.push(update)
          }
        } catch (error) {
          await restoreFiles(dir, written, existed)
          fail(String(error.message || error))
          return
        }
        if (store.activeDir !== actionDir) return

        let commitCreated = false
        let tagCreated = false
        if (updates.length > 0) {
          const names = updates.map((update) => update.fileName)
          const addRes = await runGit(dir, ["add", "--", ...names], 30)
          if (store.activeDir !== actionDir) return
          if (!addRes.ok) {
            await restoreFiles(dir, updates, existed)
            fail(gitDetail(addRes, "git add failed."))
            return
          }
          const commitRes = await runGit(dir, ["commit", "-m", `chore(release): ${tagName}`], 60)
          if (store.activeDir !== actionDir) return
          if (!commitRes.ok) {
            await restoreFiles(dir, updates, existed)
            fail(gitDetail(commitRes, "git commit failed."))
            return
          }
          commitCreated = true
        }

        const tagCreateRes = await runGit(dir, ["tag", "-a", tagName, "-m", `Release ${tagName}`], 30)
        if (store.activeDir !== actionDir) return
        if (!tagCreateRes.ok) {
          if (commitCreated) await runGit(dir, ["reset", "--soft", "HEAD~1"], 15)
          await restoreFiles(dir, updates, existed)
          fail(gitDetail(tagCreateRes, "git tag failed."))
          return
        }
        tagCreated = true

        const pushBranchArgs = ["push", ...(settingUpstream ? ["-u"] : []), pushRemoteName, branch]
        const pushBranchRes = await runGit(dir, pushBranchArgs, 120)
        if (store.activeDir !== actionDir) return
        if (!pushBranchRes.ok) {
          if (tagCreated) await runGit(dir, ["tag", "-d", tagName], 15)
          if (commitCreated) await runGit(dir, ["reset", "--soft", "HEAD~1"], 15)
          await restoreFiles(dir, updates, existed)
          fail(gitDetail(pushBranchRes, "git push failed."))
          return
        }

        const pushTagRes = await runGit(dir, ["push", pushRemoteName, `refs/tags/${tagName}`], 120)
        if (store.activeDir !== actionDir) return
        if (!pushTagRes.ok) {
          refreshAfterRelease(actionDir)
          fail(`Branch pushed, but pushing tag ${tagName} failed: ${gitDetail(pushTagRes, "git push tag failed.")}. The tag exists locally; run: git push ${pushRemoteName} ${tagName}`)
          return
        }

        let githubPublished = false
        if (slug) {
          const ghRes = await Process.RunAsync({
            program: "gh",
            args: [
              "release",
              "create",
              tagName,
              "--repo",
              slug,
              "--title",
              tagName,
              "--notes",
              plan.notes,
              "--verify-tag",
              "--latest",
            ],
            env: GH_ENV,
            timeout: 60,
          })
          if (store.activeDir !== actionDir) return
          if (!ghRes.ok) {
            refreshAfterRelease(actionDir)
            fail(`Release ${tagName} pushed, but GitHub Release creation failed: ${gitDetail(ghRes, "gh release create failed.")}`)
            return
          }
          githubPublished = true
        }

        const parts = [`Released ${tagName}`]
        if (updates.length > 0) parts.push("release commit created")
        parts.push(`tagged and pushed to ${pushRemoteName}`)
        if (slug && githubPublished) parts.push("GitHub Release published")
        if (!slug) parts.push("GitHub Release skipped (no GitHub remote)")
        done(`${parts.join("; ")}.`)
        refreshAfterRelease(actionDir)
      } catch (error) {
        if (store.activeDir !== actionDir) return
        fail(String(error?.message || error))
      }
    })
  }

  return { releasePlugin }
}

module.exports = {
  createGitReleaseServices,
}
