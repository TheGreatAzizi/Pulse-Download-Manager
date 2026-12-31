import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const upstreamOutDir = join(root, '.test-dist')
const multinetOutDir = mkdtempSync(join(tmpdir(), 'pulse-multinet-test-'))

const UPSTREAM_TESTS = [
  'tests/pulse-sync.test.js',
  'tests/net-guard.test.js',
  'tests/share-security.test.js',
  'tests/lms-urls.test.js',
  'tests/lms-names.test.js',
  'tests/lms-hls.test.js',
  'tests/lms-accounts.test.js',
  'tests/lms-export.test.js',
  'tests/lms-engine.test.js',
  'tests/lms-manager.test.js',
  'tests/lms-custom-sites.test.js',
  'tests/lms-capture.test.js',
  'tests/mcp-settings.test.js',
  'tests/mcp-redact.test.js',
  'tests/mcp-format.test.js',
  'tests/mcp-tools.test.js',
  'tests/mcp-http.test.js',
  'tests/mcp-service.test.js',
  'tests/mcp-bridge.test.js'
]

const MULTINET_TESTS = [
  'tests/deviceBinding.test.js',
  'tests/vpnDetector.test.js',
  'tests/laneQuota.test.js',
  'tests/usageStore.test.js',
  'tests/settings-durability.test.js',
  'tests/networkProxy.test.js',
  'tests/httpEngine.test.js',
  'tests/schedulers.test.js',
  'tests/usageAndUiLogic.test.js'
]

function run(args, env = process.env) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env })
  return result.status ?? 1
}

rmSync(upstreamOutDir, { recursive: true, force: true })
let exitCode = 1
try {
  // 1) Upstream NodeNext test suite (Pulse Sync, net-guard, share-security, LMS, MCP)
  exitCode = run([join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.test.json'])
  if (exitCode === 0) {
    exitCode = run(['--test', ...UPSTREAM_TESTS.map((rel) => join(upstreamOutDir, rel))])
  }

  // 2) Multi-Network CommonJS test suite (isolated temp outDir + module alias shim)
  if (exitCode === 0 && existsSync(join(root, 'tsconfig.multinet-test.json'))) {
    exitCode = run([
      join(root, 'node_modules/typescript/bin/tsc'),
      '-p',
      'tsconfig.multinet-test.json',
      '--outDir',
      multinetOutDir
    ])
    if (exitCode === 0) {
      const files = MULTINET_TESTS
        .map((rel) => join(multinetOutDir, rel))
        .filter((file) => existsSync(file))
      if (files.length === 0) {
        console.error('No compiled Multi-Network test files found in', multinetOutDir)
        exitCode = 1
      } else {
        exitCode = run(
          ['--require', join(root, 'scripts/register-test-aliases.cjs'), '--test', ...files],
          { ...process.env, TEST_DIST_ROOT: multinetOutDir, NODE_PATH: join(root, 'node_modules') }
        )
      }
    }
  }
} finally {
  rmSync(upstreamOutDir, { recursive: true, force: true })
  rmSync(multinetOutDir, { recursive: true, force: true })
}
process.exit(exitCode)
