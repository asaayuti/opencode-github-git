const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const PAGE_SIZE = 30
const SEARCH_LIMIT = 1000
const SEARCH_URL = "https://github.com/pulls/search?q=is%3Apr+is%3Aclosed+author%3A%40me"

module.exports = plugin.defineWindow((ctx) => {
  const Process = ctx.GetService("Process")
  const Layout = ctx.GetService("Layout")
  const System = ctx.GetService("System")
  const changed = ctx.CreateSignal()
  let state = { status: "idle" }
  let visible = PAGE_SIZE

  function refresh() {
    if (state.status === "loading") return
    state = { status: "loading" }
    changed.Fire()
    task.spawn(async () => {
      try {
        const result = await Process.RunAsync({
          program: "gh",
          args: [
            "search", "prs", "--author", "@me", "--state", "closed",
            "--sort", "updated", "--order", "desc", "--limit", String(SEARCH_LIMIT),
            "--json", "number,title,url,repository,state,updatedAt",
          ],
          env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
          timeout: 30,
        })
        if (!result.ok) {
          throw new Error(String(result.stderr || result.error || "GitHub CLI failed.").trim())
        }
        const rows = JSON.parse(result.stdout)
        if (!Array.isArray(rows)) throw new Error("Unexpected response from GitHub CLI.")
        visible = PAGE_SIZE
        state = { status: "ready", rows }
      } catch (error) {
        state = { status: "error", message: String(error.message || error).slice(0, 500) }
      }
      changed.Fire()
    })
  }

  function renderRows(view, rows) {
    if (rows.length === 0) return [ui.text("No closed pull requests found.")]

    const entries = rows.slice(0, visible).map((pr) => {
      const status = pr.state === "merged" ? "Merged" : "Closed"
      const id = `${pr.repository.nameWithOwner}#${pr.number}`
      return ui.col({ key: id, gap: 4, py: 6 }, [
        ui.text(pr.title),
        ui.text(`${id} · ${status} · ${pr.updatedAt.slice(0, 10)}`, { color: "text-weak" }),
        ui.button({
          text: "Open on GitHub",
          variant: "ghost",
          onPress: view.Handler(() => {
            if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pr.url)) {
              System.OpenExternal(pr.url)
            }
          }),
        }),
      ])
    })
    if (visible < rows.length) {
      entries.push(ui.button({
        key: "show-more",
        text: "Show more",
        onPress: view.Handler(() => {
          visible += PAGE_SIZE
          changed.Fire()
        }),
      }))
    }
    return entries
  }

  function renderPanel(view) {
    let content = [ui.text("Loading pull requests…")]
    if (state.status === "error") {
      content = [
        ui.text("Could not load your pull requests."),
        ui.text(state.message, { color: "text-weak" }),
      ]
    }
    if (state.status === "ready") content = renderRows(view, state.rows)

    return ui.col({ w: "full", h: "full", gap: 8, px: 12, py: 12 }, [
      ui.text("My Closed PRs"),
      ui.text("Closed and merged across repositories", { color: "text-weak" }),
      ui.row({ gap: 6 }, [
        ui.button({
          text: "Refresh",
          disabled: state.status === "loading",
          onPress: view.Handler(refresh),
        }),
        ui.button({
          text: "View all on GitHub",
          variant: "ghost",
          onPress: view.Handler(() => System.OpenExternal(SEARCH_URL)),
        }),
      ]),
      ui.col({ key: "results", w: "full", grow: 1, minH: 0, scrollY: true, gap: 6 }, content),
    ])
  }

  ctx.AddPanel({
    id: "main",
    title: "My Closed PRs",
    description: "Your closed and merged GitHub PRs across repositories",
    icon: "github",
    onFocus: () => {
      if (state.status === "idle") refresh()
    },
    render: (view) => {
      if (state.status === "idle") task.spawn(refresh)
      return view.Memo("my-closed-prs", changed.Version(), () => renderPanel(view))
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Open My Closed PRs",
    run: () => Layout.OpenPanel("main"),
  })
})
