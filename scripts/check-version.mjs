import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (relativePath) => readFileSync(join(root, relativePath), 'utf8')

const packageVersion = JSON.parse(read('package.json')).version
const packageLock = JSON.parse(read('package-lock.json'))
const releaseNotesVersion =
  read('RELEASE_NOTES.md').match(/<!--\s*release-version:\s*([^\s]+)\s*-->/)?.[1] ?? '(missing)'
const versions = [
  ['package.json', packageVersion],
  ['package-lock.json', packageLock.version ?? '(missing)'],
  ['package-lock.json packages[""]', packageLock.packages?.['']?.version ?? '(missing)'],
  ['extension/manifest.json', JSON.parse(read('extension/manifest.json')).version],
  ['extension/manifest.firefox.json', JSON.parse(read('extension/manifest.firefox.json')).version],
  [
    'android/app/build.gradle.kts',
    read('android/app/build.gradle.kts').match(
      /val\s+appVersionName\s*:\s*String\s*=\s*[^\n]*?\?:\s*"([^"]+)"/
    )?.[1] ?? '(missing)'
  ],
  ['RELEASE_NOTES.md', releaseNotesVersion]
]

const mismatches = versions.filter(([, version]) => version !== packageVersion)

// Release workflow runs on v* tags; the tag must match the manifests.
const refName = process.env.GITHUB_REF_NAME?.trim() ?? ''
const refType = process.env.GITHUB_REF_TYPE?.trim() ?? ''
const isTag = refType === 'tag' || (refType === '' && refName.startsWith('v'))
if (isTag) {
  const tagVersion = refName.startsWith('v') ? refName.slice(1) : ''
  if (!tagVersion || tagVersion !== packageVersion) {
    mismatches.push([`tag ${refName || '(missing)'}`, tagVersion || '(missing)'])
  }
}

if (mismatches.length > 0) {
  console.error(`Version mismatch: expected ${packageVersion}`)
  for (const [source, version] of mismatches) {
    console.error(`- ${source}: ${version}`)
  }
  process.exit(1)
}

console.log(`All versions match ${packageVersion}`)
