# GitHub & Git (`opencode-github-git`)

**English** | [Bahasa Indonesia](README.id.md)

[![Release](https://img.shields.io/github/v/release/asaayuti/opencode-github-git)](https://github.com/asaayuti/opencode-github-git/releases/latest)
[![CI](https://github.com/asaayuti/opencode-github-git/actions/workflows/ci.yml/badge.svg)](https://github.com/asaayuti/opencode-github-git/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/asaayuti/opencode-github-git)](LICENSE)

An **OpenCode Desktop** plugin for browsing GitHub repository code, viewing local and remote Git logs, managing branches (switch, create, delete) and workspace status (inline diff previews, stage/unstage, discard, and direct commit/push/release actions), and browsing Issues, Pull Requests, GitHub Actions, and Releases in a single panel.

```bash
opencode plugin add github:asaayuti/opencode-github-git
```

<p align="center">
  <img src="assets/demo.gif" alt="GitHub & Git OpenCode Desktop panel demo (Git Log, Status, Issues, PR, Actions, Releases)" width="420" />
</p>

## Features

The **GitHub & Git** panel has a top switcher **`Git | GitHub`** with section tabs underneath:

- **Git:** **`Status | Log`**
- **GitHub:** **`Code | Issues | PR | Actions | Releases`**

The default active page when the panel first opens is **Git**, with **Status** active; each page remembers its last active section when switching between Git and GitHub.

- **Branch switcher**
  - Global branch picker in the panel header is visible on every tab and switches the active branch (`git switch`, creating a local tracking branch for remote branches).
  - A **`New branch`** button next to the branch picker is always visible; it opens a name prompt and creates a new branch from HEAD, switching to it. It is disabled with a tooltip until branches load and a commit exists.
  - A **`Merge to master`** button next to the branch picker is always visible; when the active branch is not `master`, it merges the active branch into `master` after confirmation (`git switch master`, then `git merge --no-edit <branch>`). It requires a clean working tree, leaves conflicts for manual resolution, does not push, and is disabled with a tooltip when already on `master`, detached, or branches are unavailable.
  - A **`Delete branch`** button next to the branch picker is always visible; it deletes the active branch after confirmation by switching to `master` first (or detaching HEAD at `master` when `master` is checked out in another worktree) and running `git branch -d` (with a second confirmation before force deleting unmerged branches). It is disabled with a tooltip on `master`, detached HEAD, or unavailable branches.
  - **Status**, **Log**, and the **Branches** section refresh to match the newly checked-out branch; switch errors appear below the header.
- **Code** *(GitHub, read-only)*
  - Browses the active workspace's GitHub repository on its default branch via GitHub CLI (`gh api repos/<owner>/<repo>/contents`), not the local working tree.
  - Folders-first alphabetical listing with search filtering, **Show more** pagination, clickable breadcrumb + **Back** navigation, and GitHub default branch indicator.
  - Click a file to open a read-only preview with line numbers (up to 400 lines, 400 characters per line, 256 KiB; binary files are detected and truncated previews show a notice) and an **Open on GitHub** button; the header GitHub icon opens the current folder/file location.
- **Log** (Git Log + Branches)
  - Displays up to 200 recent commits for both **`Local`** and **`Remote`** scopes.
  - Summary bar showing repository name, active branch, remote ref, and sync status (`ahead`/`behind`).
  - Collapsible **`Branches`** section above the commit list: lists up to 200 local and 200 remote branches via `git for-each-ref` (excluding symbolic `*/HEAD` refs), with **`All`**, **`Local`**, and **`Remote`** filter sub-tabs, **`Current`** / **`Remote`** badges, upstream & ahead/behind tracking status, last commit summary, and search.
  - Supports **Switch / Checkout** (creating a local tracking branch for remote branches), **Create** a new branch from `HEAD` (with validation), and **Delete** local branches via destructive confirmation (`git branch -d`, prompting a second confirmation before force deleting unmerged branches with `-D`).
  - Search filters both commits and branches.
  - Manual **`Fetch`** button to run `git fetch --prune` (no auto-fetch).
  - Commit and repository links to GitHub when the remote points to `github.com`.
- **Status**
  - Reads repository status with `git --no-optional-locks status --porcelain=v2 -z --branch`.
  - Groups changes into **`Conflicts`**, **`Staged`**, **`Changes`**, and **`Untracked`**, with scope sub-tabs (`All`, `Staged`, `Changes`, `Untracked`, `Conflicts`, and `Stash`). In the **`All`** scope, click a group header to minimize or expand that section.
  - Supports **Stage / Unstage** per file (with **`Discard all`**, **`Stage all`**, **`Unstage all`**, **`Commit`**, **`Undo last commit`**, **`Rollback`**, **`Push`**, and **`Release`** always visible together in the commit action row below the message field, disabled with a tooltip when unavailable; the **`Conflicts`** scope is always visible too), **Discard** per file (with destructive confirmation via `Dialog.ConfirmAsync`, leaving staged changes and conflicts untouched), **Undo last commit** (`git reset --soft HEAD~1` with a confirmation dialog and a warning when the commit is already on a remote; disabled when the last commit is already pushed to a remote branch or is the first commit; changes return to Staged), **`Rollback`** (destructive confirmation for `git reset --hard HEAD` + `git clean -fd`; permanently discards all staged, unstaged, untracked, and conflicted local changes while keeping ignored files; disabled when there are no commits or no local changes), **`Commit message`** multiline input (type manually or use the **`Generate message`** button to generate a context-aware Conventional Commit message with optional body from the staged diff via the server's default model, with a diff-aware local fallback when unavailable; the placeholder previews a local suggestion), **`Commit`** (requires staged files and a non-empty commit message typed manually or inserted with **`Generate message`**; disabled when nothing is staged or the field is empty; commits only staged changes—never auto-stages unstaged or untracked files—and runs `git commit` directly with no dialog; clears the input on success), **`Push`** (shows ahead count; runs `git push` directly to the selected remote from `branch.<name>.pushRemote`, `remote.pushDefault`, upstream, detected fork remote, or `origin`; when staged changes exist, requires a non-empty commit message to commit them first, otherwise pushes existing commits without committing unstaged changes), and **`Release`** (available in OpenCode plugin repos with `plugin.toml`, shown disabled with a tooltip in other repos; requires a clean working tree; suggests a SemVer bump from conventional commits since the latest tag or uses an already-prepared manifest version, confirms the version in a dialog, updates `plugin.toml`/`package.json`/`CHANGELOG.md`, creates a `chore(release): vX.Y.Z` commit when needed, creates an annotated tag, pushes branch/tag, and publishes a GitHub Release via `gh` when a GitHub remote is configured). No prompt is sent to the active OpenCode session.
  - Click any file row to toggle an **inline diff preview** (up to 200 lines, 400 characters per line; supports renames, untracked files, conflicts, binary detection, and notices for untracked directories).
  - When the workspace is not a Git repository yet, Git views show a **`Git init`** button that runs `git init` directly in the active workspace.
  - **`Stash`** sub-tab lists up to 50 stashes with inline diff previews (`git stash show -p --include-untracked`), **Save stash** (optional message + `+ Untracked` toggle), **Apply**, **Pop**, and **Drop** (with destructive confirmation).
- **Issues**
  - Lists issues authored by `@me` via `gh search issues --author @me --archived=false` (up to 1,000 results).
  - **`Open`** / **`Closed`** toggle, **`Updated`** / **`Newest`** sort order, comment counts, and label chips (up to 5 + `+N`).
  - Search matches title, repository, `#number`, author, and label names.
- **PR**
  - Lists pull requests authored by `@me` via `gh search prs --author @me --archived=false` (up to 1,000 results).
  - **`Open`** / **`Draft`** / **`Closed`** tabs (draft PRs are labeled in **`Open`** and grouped separately in **`Draft`**), **`Updated`** / **`Newest`** sort order, and search by title, repository, `#number`, or `draft`.
- **Actions** *(read-only)*
  - Lists up to 50 recent workflow runs for the active GitHub repository via `gh run list --repo <owner/repo>`.
  - **`All`**, **`Failed`**, **`Running`**, and **`Success`** filter sub-tabs, plus search by workflow, title, branch, event, SHA, or status.
  - Click any run row to open the workflow run on GitHub.
- **Releases** *(read-only)*
  - Lists up to 50 recent releases for the active GitHub repository via `gh release list --repo <owner/repo>`.
  - **`All`**, **`Latest`**, **`Draft`**, and **`Prerelease`** filter sub-tabs, badges, and search by tag, name, or status.
  - Click any release row to toggle inline release notes preview (`gh release view`) with an **`Open on GitHub`** button.
- **Open in**
  - Native split button in the panel header: the main button opens the active workspace in the last chosen app, and the chevron lists installed apps and **Copy path**.
- **Repository link & project version in footer**
  - Displays a quick link to the active workspace's GitHub repository (`owner/repo`) and the current branch (`HEAD (detached)` when detached) on the left, the active project's version (detected from `package.json`, `plugin.toml`, `Cargo.toml`, `pyproject.toml`, or fallback to the latest Git tag), and the installed plugin version (`Plugin vX.Y.Z`) on the right across all tabs.
  - Shows a **Fork** badge when the active GitHub repository is a fork (detected via `gh repo view`), including when another configured GitHub remote such as `fork` points to a fork; the parent/fork remote is shown in the badge tooltip.
- **About page**
  - The plugin version (`vX.Y.Z`), license, requirements, and repository/release/issue links live in **Settings → About → GitHub & Git**.
- **Auto-refresh**
  - Watches `.git`, `.git/logs`, `.git/refs/heads`, `.git/refs/remotes`, and `Workspace.FileChanged` with a 300 ms debounce.
  - Commit and ref changes silently refresh **`Git Log`** (including its **`Branches`** section) and **`Status`** (for sections that have already been loaded).
  - Workspace file edits and `.git/index` changes silently refresh **`Status`** only (including any currently expanded diff), queuing follow-up changes that arrive while a refresh is already in flight.
  - Also refreshes **`Status`** silently on panel focus and every 3 seconds as a lightweight fallback while the **`Status`** tab is active and the window is visible (skipping UI updates when nothing changed).
  - Ignores noise files (`*.lock`, `objects/`, `COMMIT_EDITMSG`).
  - Queues refreshes and pauses fallback checks while the window is hidden (`App.VisibilityChanged`), flushing immediately when it becomes visible again.
  - **`Code`** reloads from GitHub when switching to the tab and via **`Refresh`**; **`PR`**, **`Issues`**, **`Actions`**, and **`Releases`** remain manually refreshed via the **`Refresh`** button.

## Prerequisites

- **OpenCode Desktop** with GUI plugin support (`contract = "1.21"`).
- **`git`** available on `PATH` (for **Git Log** and **Status**).
- **GitHub CLI (`gh`)** available on `PATH` and authenticated (`gh auth login`) for **Code**, **PR**, **Issues**, **Actions**, and **Releases**, and for publishing a GitHub Release from the **Release** button.
- **Node.js** (only required when rebuilding `init.js` from `src/`; zero external npm dependencies).

## File Structure

```text
opencode-github-git/
├── package.json         # Package metadata and ./gui-experimental export for opencode plugin add
├── plugin.toml          # OpenCode plugin manifest (id, name, entry, contract, capabilities)
├── init.js              # Single CommonJS bundle loaded by OpenCode Desktop (do not edit directly)
├── scripts/
│   └── build.mjs        # Zero-dependency pure-Node bundler (ESM)
└── src/
    ├── constants.js     # Constants, section order, status metadata, GitHub URL regexes, and watcher config
    ├── utils.js         # Pure helpers (label colors, GitHub repo URL parser, date & sync formatters)
    ├── parsers.js       # Watcher path classifier and parsers for git log, git status, and diff preview
    ├── release.js       # Pure SemVer bump, changelog section, and manifest update helpers
    ├── watchers.js      # Git/workspace watchers, 300 ms debounce, hidden queue, and cleanup
    ├── services.js      # Orchestrator that wires the service modules below
    ├── services/        # core, status, git-actions, git-release, git-log, github-search, github-actions, releases, branches, stash, code
    ├── render.js        # Orchestrator that wires the render modules below
    ├── render/          # panel, status, git, prs-issues, actions, releases, branches, stash, code, about
    └── main.js          # plugin.defineWindow entrypoint (store, services, watcher, panel, command)
```

## Build

The OpenCode Desktop runtime loads a single CommonJS file (`init.js`). After editing any file under `src/`, rebuild the bundle:

```bash
node scripts/build.mjs
```

To verify that `init.js` is up to date with `src/`:

```bash
node scripts/build.mjs --check
```

To check JavaScript syntax across all source files and the bundle:

```bash
for file in src/*.js src/*/*.js init.js; do
  node --check "$file"
done
```

> **Note:** Do not edit `init.js` directly — it is overwritten every time `node scripts/build.mjs` runs.

## Installation in OpenCode Desktop

Install directly from GitHub with the OpenCode CLI:

```bash
opencode plugin add github:asaayuti/opencode-github-git
```

To follow the `master` branch for automatic updates:

```bash
opencode plugin add github:asaayuti/opencode-github-git#master
```

Then reload plugins (or run `/reload`) in **OpenCode Desktop**, and open the panel from the **GitHub & Git** launcher or via the **`Open GitHub & Git`** command.

### Updating & Removing

```bash
opencode plugin check
opencode plugin update github:asaayuti/opencode-github-git
opencode plugin remove github:asaayuti/opencode-github-git
```

*(If you installed with `#master`, pass `github:asaayuti/opencode-github-git#master` to `remove`.)*

### Local Development

1. Clone this repository locally:

   ```bash
   git clone https://github.com/asaayuti/opencode-github-git.git
   ```

2. Add the absolute path of the cloned folder to the `plugins` array in `~/.config/opencode/opencode.json`:

   ```json
   {
     "plugins": [
       "/path/to/opencode-github-git"
     ]
   }
   ```

   *(Replace `/path/to/opencode-github-git` with the path on your machine.)*

3. Reload plugins (or run `/reload`) in **OpenCode Desktop**.

The pre-built `init.js` is committed to the repository, so you do not need to rebuild unless you modify files in `src/`.

## Permissions & Privacy

This plugin declares `capabilities = ["process", "workspace-write", "embeds", "server-write"]` in `plugin.toml`:

- **`process`**: Runs local `git` and GitHub CLI (`gh`) commands (no shell evaluation, no custom binary downloads).
- **`workspace-write`**: Used only when you click **`Release`** in **Status**, to update the version in `plugin.toml`/`package.json` and update or create `CHANGELOG.md` via `Workspace.WriteFileAsync`.
- **`embeds`**: Used to open GitHub links in OpenCode's embedded browser.
- **`server-write`**: Used only by **Generate message** to call the local OpenCode server's `/api/experimental/generate/text` endpoint for a stateless commit-message suggestion; Commit, Push, Git init, Release, and Merge to master still run directly without sending prompts to a session.
- **No third-party servers**: There is no telemetry, no analytics, and no external HTTP calls — GitHub data comes solely through your authenticated `gh` CLI.
- **Validated external links**: Links opened via `System.OpenExternal` are checked against `https://github.com/...` URL patterns before opening.

## Limitations

- **Discard** in **Status** applies only to unstaged and untracked entries (staged changes must be unstaged first, and conflicts are never discarded automatically). Use **Rollback** in **Status** to discard all local changes (staged, unstaged, untracked, and conflicts) back to `HEAD` with destructive confirmation; ignored files are kept.
- **Actions** is *read-only* (no rerun, cancel, or inline log view) and is limited to the 50 most recent workflow runs.
- **Releases** is *read-only* and is limited to the 50 most recent releases.
- **Release** requires a clean working tree, an existing remote, and (for GitHub Release publishing) a GitHub remote plus authenticated `gh`; it uses conventional commit messages since the latest tag to choose the SemVer bump and stops if the target tag already exists.
- If the active workspace is a subdirectory inside a repository or a *worktree* whose `.git` directory sits outside the workspace root, `.git` watchers may be safely skipped and the manual **`Refresh`** button continues to work.
- **PR** and **Issues** are capped at the 1,000 most recent results from GitHub CLI search, and **Git Log** is capped at the 200 most recent commits.

## License

Released under the [MIT](LICENSE) License.
