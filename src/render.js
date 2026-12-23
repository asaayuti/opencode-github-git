const { createPrIssueRenderers } = require("./render/prs-issues")
const { createGitRenderers } = require("./render/git")
const { createStatusRenderers } = require("./render/status")
const { createActionRenderers } = require("./render/actions")
const { createReleaseRenderers } = require("./render/releases")
const { createBranchRenderers } = require("./render/branches")
const { createStashRenderers } = require("./render/stash")
const { createCodeRenderers } = require("./render/code")
const { createPanelRenderer } = require("./render/panel")
const { createAboutRenderer } = require("./render/about")

function createRenderer(deps) {
  const ctx = { ...deps }
  const renderers = {
    ...createPrIssueRenderers(ctx),
    ...createGitRenderers(ctx),
    ...createStatusRenderers(ctx),
    ...createActionRenderers(ctx),
    ...createReleaseRenderers(ctx),
    ...createBranchRenderers(ctx),
    ...createStashRenderers(ctx),
    ...createCodeRenderers(ctx),
  }
  const { renderPanel } = createPanelRenderer(ctx, renderers)
  const { renderAboutPage } = createAboutRenderer(ctx)

  return {
    renderPanel,
    renderAboutPage,
  }
}

module.exports = {
  createRenderer,
}
