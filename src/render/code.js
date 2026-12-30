const {
  PLUGIN_VERSION,
  PLUGIN_REPO_URL,
  PLUGIN_RELEASES_URL,
  PLUGIN_ISSUES_URL,
  PAGE_SIZE,
  ACTIONS_LIMIT,
  RELEASES_LIMIT,
  GIT_LOG_LIMIT,
  BRANCHES_LIMIT,
  STASH_LIMIT,
  MAX_DIFF_LINES,
  MAX_ISSUE_LABELS,
  SEARCH_URL,
  ISSUES_SEARCH_URL,
  PAGES,
  ACTIONS_SCOPES,
  RELEASES_SCOPES,
  BRANCHES_SCOPES,
  STATE_TABS,
  PR_STATE_TABS,
  STATUS_SCOPES,
  STATUS_GROUPS,
  GIT_SCOPES,
  SORT_OPTIONS,
  PR_STATUS,
  ISSUE_STATUS,
  COMMIT_SCOPE_COLOR,
  GITHUB_PR_URL,
  GITHUB_ISSUE_URL,
  GITHUB_REPO_URL,
  GITHUB_ACTIONS_URL,
  GITHUB_ACTION_RUN_URL,
  GITHUB_RELEASES_URL,
  GITHUB_RELEASE_URL,
  GITHUB_COMMIT_URL,
} = require("../constants")
const {
  normalizeIssueLabelColor,
  formatCommitDate,
  formatSyncSummary,
  formatStatusSyncSummary,
  formatGithubRepoSlug,
  formatVersionLabel,
  isSemverVersion,
  shortDirName,
  formatBranchTrack,
  isValidBranchName,
  getActionRunMeta,
  getStatusCodeMeta,
} = require("../utils")
const { classifyDiffLine } = require("../parsers")
const { renderCopyableError } = require("./error")

function createCodeRenderers(ctx) {
  const { ui, System, openUrl, search, branchInput, stashInput, changed, store, services, resolveDirectory, resetVisible, onSectionChange } = ctx

  function clearCodeSearch() {
    try {
      search.SetText?.("")
    } catch {}
  }

  function renderCodeNavBar(view) {
    const codeState = store.codeState
    const filePath = store.codeFileState?.path || ""
    const isReady = codeState.status === "ready"
    const currentPath = filePath || codeState.currentPath || ""
    const parts = currentPath.split("/").filter(Boolean)
    const repoName = codeState.slug || formatGithubRepoSlug(codeState.githubRepoUrl || "") || "Repository"
    const canGoBack = Boolean(filePath || codeState.currentPath)
    const crumbs = [
      ui.button({
        key: "code-crumb-root",
        text: repoName,
        label: `Open repository root ${repoName}`,
        help: codeState.githubRepoUrl || "GitHub repository root",
        size: "small",
        variant: currentPath ? "ghost" : "neutral",
        disabled: !isReady || !canGoBack,
        onPress: view.Handler(() => {
          clearCodeSearch()
          services.openCodeDir("")
        }),
      }),
    ]
    parts.forEach((part, index) => {
      const subPath = parts.slice(0, index + 1).join("/")
      const isFile = Boolean(filePath) && index === parts.length - 1
      crumbs.push(ui.text("/", { size: 12, color: "text-weak", noWrap: true }))
      if (isFile) {
        crumbs.push(ui.text(part, {
          size: 12,
          weight: "semibold",
          noWrap: true,
          selectable: true,
          help: subPath,
        }))
      } else {
        const isCurrent = !filePath && index === parts.length - 1
        crumbs.push(ui.button({
          key: `code-crumb-${index}-${subPath}`,
          text: part,
          label: `Open folder ${subPath}`,
          help: subPath,
          size: "small",
          variant: isCurrent ? "neutral" : "ghost",
          minW: 0,
          disabled: !isReady,
          onPress: view.Handler(() => {
            clearCodeSearch()
            services.openCodeDir(subPath)
          }),
        }))
      }
    })
    return ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1", wrap: true }, [
      ui.button({
        key: "code-back",
        text: "Back",
        icon: "chevron-left",
        size: "small",
        variant: "ghost",
        disabled: !isReady || !canGoBack,
        help: filePath ? "Back to folder" : "Go to parent folder",
        onPress: view.Handler(() => {
          clearCodeSearch()
          services.goCodeBack()
        }),
      }),
      ...crumbs,
      ...(codeState.branch
        ? [
            ui.spacer({ grow: 1 }),
            ui.icon("branch", { size: 13, color: "text-weak" }),
            ui.text(codeState.branch, {
              size: 11,
              mono: true,
              color: "text-weak",
              noWrap: true,
              help: "Default branch on GitHub",
            }),
          ]
        : []),
    ])
  }

  function renderCodeRows(view, entries) {
    if (entries.length === 0) {
      const hasQuery = Boolean(search.Text().trim())
      return [ui.text(hasQuery ? "No matching files or folders." : "This folder is empty.", {
        px: 10,
        py: 10,
        color: "text-weak",
      })]
    }
    const rows = entries.slice(0, store.visible).map((entry) => {
      const isDir = entry.type === "dir"
      return ui.frame({
        key: entry.key,
        px: 10,
        py: 6,
        border: "border-weak",
        borderSides: [1, 0, 0, 0],
      }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon(isDir ? "folder" : "file", { size: 14, color: "text-weak" }),
          ui.button({
            key: `code-entry-${entry.key}`,
            text: entry.name,
            label: `${isDir ? "Folder" : "File"}: ${entry.path}`,
            help: isDir ? `Open folder ${entry.path}` : `Open file ${entry.path}`,
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => {
              clearCodeSearch()
              if (isDir) services.openCodeDir(entry.path)
              else services.openCodeFile(entry.path)
            }),
          }),
        ]),
      ])
    })
    if (store.visible < entries.length) {
      rows.push(ui.button({
        key: "show-more-code",
        text: "Show more",
        onPress: view.Handler(() => {
          store.visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return rows
  }

  function renderCodeFile(view) {
    const fileState = store.codeFileState
    if (!fileState?.path) return []
    if (fileState.status === "loading" || fileState.status === "idle") {
      return [ui.text("Loading file…", { px: 10, py: 10 })]
    }
    if (fileState.status === "error") {
      return [
        ui.text(`Could not open ${fileState.path}.`, { px: 10, pt: 10 }),
        ...renderCopyableError(ui, view, System, fileState.message, { key: "code-file-error", px: 10, pb: 10 }),
      ]
    }
    const metaParts = [fileState.path]
    if (fileState.binary) metaParts.push("Binary")
    else if (fileState.lineCount > 0) metaParts.push(`${fileState.lineCount} ${fileState.lineCount === 1 ? "line" : "lines"}`)
    else metaParts.push("Empty file")
    return [
      ui.frame({
        key: `code-file-${fileState.path}`,
        w: "full",
        gap: 6,
        px: 10,
        py: 8,
      }, [
        ui.row({ gap: 6, align: "center", wrap: true }, [
          ui.icon("file", { size: 14, color: "text-weak" }),
          ui.text(metaParts.join(" · "), {
            size: 12,
            mono: true,
            color: "text-weak",
            wrap: true,
          }),
          ...(fileState.htmlUrl
            ? [
                ui.button({
                  key: "code-file-open-github",
                  text: "Open on GitHub",
                  icon: "github",
                  size: "small",
                  variant: "ghost",
                  help: fileState.htmlUrl,
                  onPress: view.Handler(() => openUrl(fileState.htmlUrl)),
                }),
              ]
            : []),
        ]),
        ...(fileState.binary
          ? [ui.text("Binary file — preview not available.", { size: 12, color: "text-weak", wrap: true })]
          : fileState.lines.length === 0
            ? [ui.text("Empty file.", { size: 12, color: "text-weak" })]
            : [
                ui.col({ w: "full", scrollX: true, shrink: true, minW: 0 }, [
                  ui.col({ gap: 1 }, fileState.lines.map((line, index) => {
                    const lineNo = String(index + 1).padStart(4, " ")
                    return ui.text(`${lineNo}  ${line || " "}`, {
                      key: `code-line-${index}`,
                      size: 11,
                      mono: true,
                      noWrap: true,
                      selectable: true,
                    })
                  })),
                ]),
                ...(fileState.truncated
                  ? [ui.text("… File preview truncated.", { pt: 4, size: 11, color: "text-weak" })]
                  : []),
              ]),
      ]),
    ]
  }

  return { clearCodeSearch, renderCodeNavBar, renderCodeRows, renderCodeFile }
}

module.exports = {
  createCodeRenderers,
}
