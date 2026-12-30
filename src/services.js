const { createCoreServices } = require("./services/core")
const { createGithubSearchServices } = require("./services/github-search")
const { createStatusServices } = require("./services/status")
const { createGitActionServices } = require("./services/git-actions")
const { createGitReleaseServices } = require("./services/git-release")
const { createGitLogServices } = require("./services/git-log")
const { createGithubActionServices } = require("./services/github-actions")
const { createReleaseServices } = require("./services/releases")
const { createBranchServices } = require("./services/branches")
const { createStashServices } = require("./services/stash")
const { createCodeServices } = require("./services/code")

function createDataServices(deps) {
  const runtime = {
    prReqId: 0,
    issuesReqId: 0,
    statusReqId: 0,
    diffReqId: 0,
    gitReqId: 0,
    repoReqId: 0,
    actionsReqId: 0,
    releasesReqId: 0,
    releaseDetailReqId: 0,
    branchesReqId: 0,
    stashReqId: 0,
    stashDiffReqId: 0,
    codeReqId: 0,
    codeFileReqId: 0,
    prInFlight: false,
    issuesInFlight: false,
    statusInFlight: false,
    statusPendingSilent: false,
    gitInFlight: false,
    repoInFlight: false,
    actionsInFlight: false,
    releasesInFlight: false,
    branchesInFlight: false,
    stashInFlight: false,
    codeInFlight: false,
    codeFileInFlight: false,
  }
  const services = {}
  const ctx = { ...deps, runtime, services }
  const modules = [
  createCoreServices(ctx, services),
  createGithubSearchServices(ctx, services),
  createStatusServices(ctx, services),
  createGitActionServices(ctx, services),
  createGitReleaseServices(ctx, services),
  createGitLogServices(ctx, services),
  createGithubActionServices(ctx, services),
  createReleaseServices(ctx, services),
  createBranchServices(ctx, services),
  createStashServices(ctx, services),
  createCodeServices(ctx, services),
  ]
  for (const mod of modules) Object.assign(services, mod)

  return {
    runGit: services.runGit,
    invalidateDirectoryRequests: services.invalidateDirectoryRequests,
    refresh: services.refresh,
    refreshIssues: services.refreshIssues,
    refreshStatus: services.refreshStatus,
    refreshStash: services.refreshStash,
    refreshCode: services.refreshCode,
    openCodeDir: services.openCodeDir,
    openCodeFile: services.openCodeFile,
    goCodeBack: services.goCodeBack,
    refreshGit: services.refreshGit,
    refreshBranches: services.refreshBranches,
    refreshActions: services.refreshActions,
    refreshReleases: services.refreshReleases,
    refreshRepoInfo: services.refreshRepoInfo,
    refreshActiveSection: services.refreshActiveSection,
    loadDiff: services.loadDiff,
    toggleDiff: services.toggleDiff,
    toggleStashDiff: services.toggleStashDiff,
    toggleStashIncludeUntracked: services.toggleStashIncludeUntracked,
    saveStash: services.saveStash,
    applyStash: services.applyStash,
    popStash: services.popStash,
    dropStash: services.dropStash,
    toggleReleaseNotes: services.toggleReleaseNotes,
    fetchRemote: services.fetchRemote,
    fetchBranchesRemote: services.fetchBranchesRemote,
    checkoutBranch: services.checkoutBranch,
    createBranch: services.createBranch,
    promptCreateBranch: services.promptCreateBranch,
    setUpstream: services.setUpstream,
    deleteBranch: services.deleteBranch,
    deleteActiveBranch: services.deleteActiveBranch,
    mergeToMaster: services.mergeToMaster,
    stageEntry: services.stageEntry,
    unstageEntry: services.unstageEntry,
    stageAll: services.stageAll,
    unstageAll: services.unstageAll,
    discardEntry: services.discardEntry,
    discardAll: services.discardAll,
    rollbackLocalChanges: services.rollbackLocalChanges,
    undoLastCommit: services.undoLastCommit,
    commitChanges: services.commitChanges,
    pushChanges: services.pushChanges,
    fillCommitMessage: services.fillCommitMessage,
    initRepository: services.initRepository,
    releasePlugin: services.releasePlugin,
  }
}

module.exports = {
  createDataServices,
}
