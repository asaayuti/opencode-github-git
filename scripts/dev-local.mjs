#!/usr/bin/env node
// Switch the installed OpenCode plugin source between this local checkout and GitHub.
// Usage: node scripts/dev-local.mjs [status|local|remote]

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")
const configPath = process.env.OPENCODE_CONFIG || path.join(os.homedir(), ".config", "opencode", "opencode.json")
const remoteSpec = "github:asaayuti/opencode-github-git"
const command = process.argv[2] || "status"

function readConfig() {
  if (!fs.existsSync(configPath)) {
    throw new Error(`OpenCode config not found: ${configPath}`)
  }
  const raw = fs.readFileSync(configPath, "utf8")
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`Could not parse ${configPath}: ${error.message}`)
  }
  if (!Array.isArray(parsed.plugins)) parsed.plugins = []
  return { raw, parsed }
}

function currentEntry(parsed) {
  return parsed.plugins.find((entry) =>
    typeof entry === "string" &&
    (entry === remoteSpec || entry.startsWith(`${remoteSpec}#`) || entry === repoRoot),
  ) || null
}

function replaceEntry(raw, parsed, target) {
  const current = currentEntry(parsed)
  if (current === target) {
    return { raw, changed: false, current }
  }
  if (current) {
    const quotedCurrent = JSON.stringify(current)
    const quotedTarget = JSON.stringify(target)
    if (!raw.includes(quotedCurrent)) {
      throw new Error(`Could not find ${quotedCurrent} in ${configPath}`)
    }
    const nextRaw = raw.replace(quotedCurrent, quotedTarget)
    JSON.parse(nextRaw)
    return { raw: nextRaw, changed: true, current: target }
  }
  const next = { ...parsed, plugins: [...parsed.plugins, target] }
  return { raw: `${JSON.stringify(next, null, 2)}\n`, changed: true, current: target }
}

function backup(raw) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
  const backupPath = `${configPath}.bak-${stamp}`
  fs.writeFileSync(backupPath, raw, { mode: 0o600 })
  return backupPath
}

try {
  const { raw, parsed } = readConfig()
  if (command === "status") {
    const entry = currentEntry(parsed)
    if (!entry) {
      console.log(`No opencode-github-git entry found in ${configPath}`)
    } else if (entry === repoRoot) {
      console.log(`LOCAL   ${entry}`)
    } else {
      console.log(`REMOTE  ${entry}`)
    }
    process.exit(0)
  }
  if (command !== "local" && command !== "remote") {
    console.log("Usage: node scripts/dev-local.mjs [status|local|remote]")
    process.exit(command === "help" || command === "--help" ? 0 : 1)
  }
  const target = command === "local" ? repoRoot : remoteSpec
  const result = replaceEntry(raw, parsed, target)
  if (!result.changed) {
    console.log(`Already ${command}: ${target}`)
    process.exit(0)
  }
  const backupPath = backup(raw)
  fs.writeFileSync(configPath, result.raw, "utf8")
  console.log(`Plugin source -> ${target}`)
  console.log(`Config: ${configPath}`)
  console.log(`Backup: ${backupPath}`)
  console.log("Reload plugins in OpenCode (/reload or restart OpenCode Desktop).")
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
