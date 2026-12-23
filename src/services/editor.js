const { EDITOR_OPTIONS } = require("../constants")

function createEditorServices(ctx) {
  const { Process, store, changed, resolveDirectory } = ctx

  function openProjectInEditor(editorId) {
    if (store.editorAction?.busy) return
    const editor = EDITOR_OPTIONS.find((option) => option.value === editorId) || EDITOR_OPTIONS[0]
    const dir = store.activeDir || resolveDirectory()
    if (!dir) {
      store.editorAction = { busy: false, error: "Open a workspace folder first.", message: null }
      changed.Fire()
      return
    }
    store.editorAction = { busy: true, error: null, message: null }
    changed.Fire()
    task.spawn(async () => {
      try {
        if (typeof Process.Spawn === "function") {
          const handle = Process.Spawn({
            program: editor.command,
            args: [dir],
            detached: true,
          })
          store.editorAction = { busy: false, error: null, message: `Opened project in ${editor.label}.` }
          changed.Fire()
          handle?.Exited?.Connect?.((exit) => {
            if (!exit?.error) return
            store.editorAction = {
              busy: false,
              error: String(exit.error).trim().slice(0, 500),
              message: null,
            }
            changed.Fire()
          })
          return
        }
        const res = await Process.RunAsync({
          program: editor.command,
          args: [dir],
          timeout: 15,
        })
        if (!res.ok) {
          const detail = String(res.stderr || res.error || `Could not open project in ${editor.label}.`).trim().slice(0, 500)
          store.editorAction = { busy: false, error: detail, message: null }
        } else {
          store.editorAction = { busy: false, error: null, message: `Opened project in ${editor.label}.` }
        }
      } catch (error) {
        store.editorAction = {
          busy: false,
          error: String(error.message || error).slice(0, 500),
          message: null,
        }
      }
      changed.Fire()
    })
  }

  return { openProjectInEditor }
}

module.exports = {
  createEditorServices,
}
