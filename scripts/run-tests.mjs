import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, '.test-dist')

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  return result.status ?? 1
}

rmSync(outDir, { recursive: true, force: true })
let exitCode = 1
try {
  exitCode = run([join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.test.json'])
  if (exitCode === 0) {
    exitCode = run([
      '--test',
      join(outDir, 'tests/pulse-sync.test.js'),
      join(outDir, 'tests/net-guard.test.js'),
      join(outDir, 'tests/share-security.test.js'),
      join(outDir, 'tests/lms-urls.test.js'),
      join(outDir, 'tests/lms-names.test.js'),
      join(outDir, 'tests/lms-hls.test.js'),
      join(outDir, 'tests/lms-classino.test.js'),
      join(outDir, 'tests/lms-accounts.test.js'),
      join(outDir, 'tests/lms-export.test.js'),
      join(outDir, 'tests/lms-engine.test.js'),
      join(outDir, 'tests/lms-manager.test.js'),
      join(outDir, 'tests/lms-custom-sites.test.js'),
      join(outDir, 'tests/lms-capture.test.js'),
      join(outDir, 'tests/mcp-settings.test.js'),
      join(outDir, 'tests/mcp-redact.test.js'),
      join(outDir, 'tests/mcp-format.test.js'),
      join(outDir, 'tests/mcp-tools.test.js'),
      join(outDir, 'tests/mcp-http.test.js'),
      join(outDir, 'tests/mcp-service.test.js'),
      join(outDir, 'tests/mcp-bridge.test.js')
    ])
  }
} finally {
  rmSync(outDir, { recursive: true, force: true })
}
process.exit(exitCode)
