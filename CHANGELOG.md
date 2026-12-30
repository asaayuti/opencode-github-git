# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.15.0] - 2026-12-30

### Added
- **Generate message** now reads the staged diff and recent commit style, asks the server's default model via `/api/experimental/generate/text` for a context-aware Conventional Commit message (subject plus an optional body explaining what changed and why, kept as single-line paragraphs so the field wraps them cleanly), and falls back to an improved diff-aware local summary when the model is unavailable; it no longer emits generic `chore: update N files` messages. The commit message field is now multiline so the generated body can be reviewed and edited.
- Improved local commit-message suggestions and placeholder now infer type/scope from changed paths and added code symbols, and list affected files instead of file counts.
- Editable **Commit message** field in **Status** for manual input, with a **Generate message** button that fills the suggested message from staged files; **Commit** requires staged files and a non-empty message (and **Push** requires a message only when it will commit staged changes first), and the field clears after a successful commit.
- **Commit** now only commits staged changes and never auto-stages unstaged tracked files; **Generate message** summarizes staged files only.
- **Rollback** button in **Status**: after destructive confirmation, runs `git reset --hard HEAD` and `git clean -fd` to discard all staged, unstaged, untracked, and conflicted local changes while keeping ignored files; disabled when there are no commits or no local changes.

### Changed
- **Code** moved from the **Git** page to the **GitHub** page as its leftmost section and now browses the active repository's code on GitHub (default branch via `gh api`) instead of the local working tree, with GitHub-backed breadcrumbs/branch label, contextual **Open on GitHub** links, and no local branch-switch refresh coupling.
- **Status** action buttons (**Discard all**, **Stage all**, **Unstage all**, **Commit**, **Undo last commit**, **Rollback**, **Push**, **Release**) now sit together in the commit action row below the message field and stay visible, disabled with a tooltip when unavailable; the **Conflicts** scope filter is always visible as well.
- Panel header is split into two rows: the title, branch picker, and branch actions (New branch, Merge to master, Delete branch) on the first row; Open in, Refresh, and GitHub controls on the second row.
- Header branch actions (**New branch**, **Merge to master**, **Delete branch**) stay visible and are disabled with a tooltip when unavailable instead of hiding.
- **Commit** and **Push** now run directly with the typed commit message (no commit-message dialog), and require a non-empty message before committing. **Commit**, **Push**, **Git init**, **Release**, and **Merge to master** run directly instead of placing or sending prompts. Release suggests a SemVer bump from conventional commits (or uses a manifest version already ahead of the latest tag), confirms the version in a dialog, updates `plugin.toml`/`package.json`/`CHANGELOG.md`, commits `chore(release): vX.Y.Z` when needed, creates an annotated tag, pushes branch/tag, and publishes a GitHub Release via `gh` when a GitHub remote is configured. **Merge to master** confirms, checks for a clean working tree, switches to `master`, and runs `git merge --no-edit <branch>` directly (conflicts are left for manual resolution; nothing is pushed).
- Plugin capabilities updated to `process`, `workspace-write`, `embeds`, and `server-write`; `server-write` is used by **Generate message** to call the local OpenCode server's `/api/experimental/generate/text` endpoint, while Commit, Push, Git init, Release, and Merge to master still run directly without sending prompts to a session.

## [1.14.0] - 2026-12-30

### Added
- add copy action to error messages
- add Set upstream action for local branches

## [1.13.0] - 2026-12-30

### Added
- add generated commit bodies and multiline message field
- move Stash controls to All status scope
- update diffStats and extractAddedSymbols
- open GitHub links in OpenCode browser

## [1.12.0] - 2026-12-26

### Added
- **New branch** button in the panel header next to the branch picker: prompts for a branch name, creates it from HEAD, switches to it, and refreshes branches/status/log/code across tabs.

### Fixed
- **Delete branch** now works in a linked worktree when `master` is already checked out in another worktree: instead of failing on `git switch master`, it detaches HEAD at `master` and then deletes the branch.

## [1.11.0] - 2026-12-25

### Added
- **Merge to master** button next to the branch picker when the active branch is not `master`: places a merge prompt for the current branch into the composer (falling back to a new draft) for review before running.
- **Delete branch** button next to the branch picker to delete the active non-`master` branch after confirmation: switches to `master`, runs `git branch -d`, and asks for a second confirmation before force deleting an unmerged branch.

## [1.10.0] - 2026-12-25

### Added
- Branch management is now part of the **Log** page in a collapsible **Branches** section, with a **Commits** header, branch filter sub-tabs, search, and the existing create/switch/checkout/delete actions.
- Global **branch switcher** in the panel header on every tab: selecting a branch switches the active checkout (or creates a local tracking branch for remote branches) and refreshes **Status**, **Log**, **Code** (including the open file), and **Branches**. Branch switch errors are shown below the header.

### Changed
- Replaced the separate editor selector and **Open in Editor** button with the native **Open in** split button (last-used app, installed apps, and **Copy path**), and bumped the plugin contract to 1.22.

### Removed
- The standalone **Branches** tab from the Git page (now integrated into **Log**).

## [1.9.2] - 2026-12-24

### Fixed
- Long file paths in the Status list are shortened in the middle (keeping the file name) and stay left-aligned, so they no longer overlap the status code or push discard/stage action icons off the row; the full path remains in the tooltip.

## [1.9.1] - 2026-12-23

### Changed
- The **Push** button label is simplified to `Push` / `Push N` (without arrow), and the target remote remains available in the tooltip and push prompt.

## [1.9.0] - 2026-12-23

### Added
- A **Git init** button in Git views when the workspace is not a Git repository yet, sending a `git init` prompt to the active session.
- The panel footer now shows the current Git branch (`HEAD (detached)` when detached) across all tabs.

### Fixed
- The **Push** action now selects the correct remote (`branch.<name>.pushRemote`, `remote.pushDefault`, upstream, detected fork remote, then `origin`) and shows the target remote on the button/help text, avoiding pushes to an unwritable upstream remote when a `fork` remote is configured.

## [1.8.0] - 2026-12-23

### Added
- A **Fork** badge in the panel footer distinguishes fork repositories from non-forks, with the parent/fork remote shown in the tooltip. Additional configured GitHub remotes (such as `fork`) are also checked when the selected remote is not itself a fork.

## [1.7.0] - 2026-12-23

### Added
- Status group headers in the **All** scope (Conflicts, Staged, Changes, Untracked) can now be clicked to minimize or expand their file list.

### Fixed
- The **Undo last commit** button is now disabled (with clear help text) when the last commit is already pushed to a remote branch or when there is no parent commit to reset to.

## [1.6.0] - 2026-12-23

### Added
- **Open in Editor** selector in the panel header (VS Code, Cursor, Antigravity, OpenIDEA, Zed, VSCodium) with a button to open the active workspace folder using the selected editor's CLI command.
- Success and error messages for opening the project in an editor.

### Fixed
- Editor processes are launched detached so long-running editors such as OpenIDEA stay open after launch.

## [1.5.0] - 2026-12-23

### Added
- **Push** now commits staged or tracked changes first (excluding untracked files unless staged) before pushing; the button stays available when up to date if there are committable changes.
- The panel footer now shows the installed plugin version (`Plugin vX.Y.Z`) alongside the project version.

### Changed
- Git page tab order is now **`Status | Log | Code | Branches`**, with **Status** as the default active tab.

## [1.4.5] - 2026-12-23

### Changed
- Refactored `render.js` and `services.js` into focused modules under `src/render/` and `src/services/`.
- Renamed the Git page **Git Log** tab to **Log**.
- CI now syntax-checks nested source modules under `src/*/*.js`.

## [1.4.4] - 2026-12-23

### Changed
- The **Release** button prompt now follows the app-versioning flow: determines the appropriate SemVer bump from changes since the latest tag, creates or updates `CHANGELOG.md`, uses annotated tags, and proceeds without asking for further confirmation after the button is pressed.
- Release button validation now checks that the current version is valid SemVer, with updated help text.

## [1.4.3] - 2026-12-23

### Added
- Top-level **Git | GitHub** page switcher with section tabs per page: **Git** (`Code | Git Log | Status | Branches`) and **GitHub** (`Issues | PR | Actions | Releases`).
- Each page remembers its last active section when switching between Git and GitHub.

## [1.4.2] - 2026-12-23

### Added
- **Code** tab for browsing local repository files from the Git root, with folder navigation, search filtering, breadcrumbs, file previews with line numbers, binary detection, and truncation notices.

## [1.4.1] - 2026-12-23

### Fixed
- **Commit** now includes only Staged and tracked Changes; untracked files are excluded unless explicitly staged.
- The commit prompt no longer stages untracked files automatically.

## [1.4.0] - 2026-12-23

### Added
- **Undo commit** button in **Status** (`git reset --soft HEAD~1`) with confirmation and warnings for already-pushed commits.
