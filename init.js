const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const PAGE_SIZE = 30
const SEARCH_LIMIT = 1000
const SEARCH_URL = "https://github.com/pulls/authored"
const TABS = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
]
const SORT_OPTIONS = [
  { value: "updatedAt", label: "Updated" },
  { value: "createdAt", label: "Newest" },
]
const PR_STATUS = {
  open: { label: "Open", color: "#3fb950" },
  merged: { label: "Merged", color: "#a371f7" },
  closed: { label: "Closed", color: "#f85149" },
}

module.exports = plugin.defineWindow((ctx) => {
  const Process = ctx.GetService("Process")
  const Layout = ctx.GetService("Layout")
  const System = ctx.GetService("System")
  const changed = ctx.CreateSignal()
  const search = ctx.CreateEditor("")
  let state = { status: "idle" }
  let selectedTab = "open"
  let sortBy = "updatedAt"
  let visible = PAGE_SIZE

  function resetVisible() {
    visible = PAGE_SIZE
    changed.Fire()
  }

  search.Changed.Connect(resetVisible)

  function refresh() {
    if (state.status === "loading") return
    state = { status: "loading" }
    changed.Fire()
    task.spawn(async () => {
      try {
        const result = await Process.RunAsync({
          program: "gh",
          args: [
            "search", "prs", "--author", "@me", "--archived=false",
            "--sort", "updated", "--order", "desc", "--limit", String(SEARCH_LIMIT),
            "--json", "number,title,url,repository,state,updatedAt,createdAt,author",
          ],
          env: { GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
          timeout: 30,
        })
        if (!result.ok) {
          throw new Error(String(result.stderr || result.error || "GitHub CLI failed.").trim())
        }
        const rows = JSON.parse(result.stdout)
        if (!Array.isArray(rows)) throw new Error("Unexpected response from GitHub CLI.")
        state = {
          status: "ready",
          tabs: {
            open: rows.filter((pr) => pr.state === "open"),
            closed: rows.filter((pr) => pr.state === "closed" || pr.state === "merged"),
          },
          limited: rows.length === SEARCH_LIMIT,
        }
        visible = PAGE_SIZE
      } catch (error) {
        state = { status: "error", message: String(error.message || error).slice(0, 500) }
      }
      changed.Fire()
    })
  }

  function renderRows(view, rows) {
    if (rows.length === 0) {
      return [ui.text(`No matching ${selectedTab} pull requests.`, { px: 10, py: 10 })]
    }
    const entries = rows.slice(0, visible).map((pr) => {
      const status = PR_STATUS[pr.state]
      const id = `${pr.repository.nameWithOwner}#${pr.number}`
      const author = pr.author?.login || "Unknown author"
      return ui.frame({ key: id, gap: 3, px: 10, py: 8, border: "border-weak", borderSides: [1, 0, 0, 0] }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon("review", { size: 15, color: status.color }),
          ui.button({
            text: pr.title,
            label: `${pr.title}, ${id}`,
            help: pr.title,
            minW: 0,
            variant: "ghost",
            onPress: view.Handler(() => {
              if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pr.url)) {
                System.OpenExternal(pr.url)
              }
            }),
          }),
        ]),
        ui.text(`${id} · ${author} · ${status.label} · Updated ${pr.updatedAt.slice(0, 10)}`, {
          pl: 21, size: 12, color: "text-weak", wrap: true,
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
    const query = search.Text().trim().toLowerCase()
    const tabs = state.tabs
    const matching = (tab) => (tabs?.[tab] || []).filter((pr) =>
      `${pr.title} ${pr.repository.nameWithOwner}#${pr.number}`.toLowerCase().includes(query),
    )
    const openRows = matching("open")
    const closedRows = matching("closed")
    let content = [ui.text("Loading pull requests…", { px: 10, py: 10 })]
    if (state.status === "error") {
      content = [
        ui.text("Could not load your pull requests.", { px: 10, pt: 10 }),
        ui.text(state.message, { px: 10, pb: 10, color: "text-weak" }),
      ]
    }
    if (state.status === "ready") {
      const rows = selectedTab === "open" ? openRows : closedRows
      rows.sort((a, b) => b[sortBy].localeCompare(a[sortBy]))
      content = renderRows(view, rows)
    }

    return ui.col({ w: "full", h: "full", gap: 8, px: 12, py: 12 }, [
      ui.row({ gap: 6, align: "center" }, [
        ui.text("Authored by me", { size: 20, weight: "semibold", grow: 1 }),
        ui.button({
          text: "Refresh",
          disabled: state.status === "loading",
          onPress: view.Handler(refresh),
        }),
        ui.iconButton({
          icon: "github",
          label: "View authored PRs on GitHub",
          variant: "ghost",
          onPress: view.Handler(() => System.OpenExternal(SEARCH_URL)),
        }),
      ]),
      ui.field({
        key: "search",
        editor: search,
        w: "full",
        label: "Filter pull requests",
        placeholder: "Filter by title, repository, or #number",
        icon: "magnifying-glass",
        clearable: query !== "",
      }),
      ui.frame({ w: "full", grow: 1, minH: 0, border: "border-weak", borderWidth: 1 }, [
        ui.row({ gap: 4, px: 6, py: 6, align: "center", fill: "surface-1" }, [
          ...TABS.map(({ id, label }) => {
            const count = id === "open" ? openRows.length : closedRows.length
            return ui.button({
              key: id,
              text: tabs ? `${label}  ${count}` : label,
              pressed: selectedTab === id,
              variant: selectedTab === id ? "neutral" : "ghost-muted",
              onPress: view.Handler(() => {
                selectedTab = id
                resetVisible()
              }),
            })
          }),
          ui.spacer({ grow: 1 }),
          ui.select({
            label: "Sort pull requests",
            value: sortBy,
            options: SORT_OPTIONS,
            onChange: view.Handler(({ value }) => {
              if (!SORT_OPTIONS.some((option) => option.value === value)) return
              sortBy = value
              resetVisible()
            }),
          }),
        ]),
        ui.col({ key: selectedTab, w: "full", grow: 1, minH: 0, scrollY: true }, content),
      ]),
      ...(state.limited ? [ui.text("Showing up to 1,000 recent PRs from GitHub search.", { color: "text-weak" })] : []),
    ])
  }

  ctx.AddPanel({
    id: "main",
    title: "Pull Requests",
    description: "Your open, merged, and closed GitHub PRs across repositories",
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
    title: "Open Authored Pull Requests",
    run: () => Layout.OpenPanel("main"),
  })
})
