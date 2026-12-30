function renderCopyableError(ui, view, System, message, options = {}) {
  const text = String(message || "").trim()
  if (!text) return []
  const key = options.key || "error"
  const rowProps = {
    w: "full",
    gap: 6,
    align: "center",
    wrap: true,
  }
  if (options.px !== undefined) rowProps.px = options.px
  if (options.pt !== undefined) rowProps.pt = options.pt
  if (options.pb !== undefined) rowProps.pb = options.pb
  if (options.py !== undefined) rowProps.py = options.py
  return [
    ui.row(rowProps, [
      ui.text(text, {
        key: `${key}-text`,
        size: options.size || 11,
        color: options.color || "#f85149",
        wrap: true,
        selectable: true,
        grow: 1,
        minW: 0,
      }),
      ui.button({
        key: `${key}-copy`,
        text: "Copy error",
        icon: "copy",
        label: "Copy error message",
        size: "small",
        variant: "ghost",
        help: "Copy this error message to the clipboard",
        onPress: view.Handler(() => {
          try {
            System?.CopyText?.(text)
          } catch {}
        }),
      }),
    ]),
  ]
}

module.exports = {
  renderCopyableError,
}
