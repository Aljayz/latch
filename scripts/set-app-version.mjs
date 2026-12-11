#!/usr/bin/env node
// Set the app version in app/app.json and keep versionCode in step.
// Usage: node scripts/set-app-version.mjs 1.2.2
// The leading "v" is optional, so v1.2.2 also works.
// versionCode becomes major * 10000 + minor * 100 + patch, so it always grows.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'app', 'app.json')

const raw = (process.argv[2] ?? '').trim()
const version = raw.replace(/^v/i, '')
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Error: bad version "${raw}". Write it like 1.2.2.`)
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
json.expo.version = version
json.expo.android = { ...json.expo.android, versionCode }
writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`)

console.log(
  `app.json: version ${oldVersion} -> ${version}, versionCode ${oldCode} -> ${versionCode}`
)
