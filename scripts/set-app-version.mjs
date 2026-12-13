#!/usr/bin/env node
// Set the app version and channel in mobile/app.json, and keep versionCode in step.
// Usage: node scripts/set-app-version.mjs 1.2.2 [--channel beta|stable]
// The leading "v" is optional, so v1.2.2 also works.
// versionCode becomes major * 10000 + minor * 100 + patch, so it always grows.
// The channel is not part of the version: "beta" marks a local build that does
// not listen for official releases.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'mobile', 'app.json')
// The host daemon reports this same version in /health. It has no app.json, so
// keep a plain text copy beside its code. This script is the only writer.
const hostVersionFile = join(root, 'host', 'VERSION')

let raw = ''
let channel = ''
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === '--channel') {
    channel = (args[i + 1] ?? '').trim()
    i += 1
  } else if (arg.startsWith('--channel=')) {
    channel = arg.slice('--channel='.length).trim()
  } else {
    raw = arg
  }
}

const version = raw.trim().replace(/^v/i, '')
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Error: bad version "${raw}". Write it like 1.2.2.`)
  process.exit(2)
}
if (channel && channel !== 'beta' && channel !== 'stable') {
  console.error(`Error: bad channel "${channel}". Use beta or stable.`)
  process.exit(2)
}

const [major, minor, patch] = version.split('.').map(Number)
if (major > 99 || minor > 99 || patch > 99) {
  console.error('Error: each part of the version must be 99 or less.')
  process.exit(2)
}
const versionCode = major * 10000 + minor * 100 + patch

const json = JSON.parse(readFileSync(file, 'utf8'))
const oldVersion = json.expo.version
const oldCode = json.expo.android?.versionCode
const oldChannel = json.expo.extra?.channel
json.expo.version = version
json.expo.android = { ...json.expo.android, versionCode }
if (channel) {
  json.expo.extra = { ...json.expo.extra, channel }
}
writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`)
writeFileSync(hostVersionFile, `${version}\n`)

console.log(
  `app.json: version ${oldVersion} -> ${version}, versionCode ${oldCode} -> ${versionCode}` +
    (channel ? `, channel ${oldChannel ?? 'none'} -> ${channel}` : '')
)
