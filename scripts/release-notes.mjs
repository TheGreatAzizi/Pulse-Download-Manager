import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (relativePath) => readFileSync(join(root, relativePath), 'utf8')

const downloadTable = read('README.md').match(/^<table>[\s\S]*?^<\/table>/m)?.[0]
if (!downloadTable) {
  console.error('Could not find the download table in README.md')
  process.exit(1)
}

const notes = read('RELEASE_NOTES.md')
  .replace(/^\s*<!--\s*release-version:[\s\S]*?-->\s*/, '')
  .trim()
if (!notes) {
  console.error('RELEASE_NOTES.md is empty')
  process.exit(1)
}

process.stdout.write(`${notes}\n\n## Download\n\n${downloadTable}\n`)
