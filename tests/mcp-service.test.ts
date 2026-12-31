import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { join } from 'node:path'
import { mcpEndpoint } from '../src/shared/mcp.js'
import type { Settings } from '../src/shared/types.js'
import {
  buildMcpClientConfigs,
  resolveMcpBridgePath
} from '../src/main/mcp/config.js'
import { McpService } from '../src/main/mcp/service.js'
import { FakeMcpManager, makeSettings } from './mcp-helpers.js'

function settingsWith(overrides: Partial<Settings>): Settings {
  return makeSettings({
    mcpEnabled: false,
    mcpPort: 47831,
    ...overrides
  })
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('No TCP port was assigned'))
        return
      }
      const port = address.port
      server.close((error) => {
        if (error) reject(error)
        else resolve(port)
      })
    })
  })
}

function listenOn(port: number): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      socket.end()
    })
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

function closeNetServer(server: net.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

async function assertPortFree(port: number): Promise<void> {
  const probe = await listenOn(port)
  await closeNetServer(probe)
}

function postToolsList(
  endpoint: string,
  token: string
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint)
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {}
    })
    const req = http.request(
      {
        host: url.hostname,
        port: Number(url.port),
        path: url.pathname,
        method: 'POST',
        headers: {
          Host: url.host,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Connection: 'close'
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8')
          })
        })
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

interface Harness {
  manager: FakeMcpManager
  service: McpService
  apply(settings: Settings): Promise<void>
  errors: string[]
}

function createHarness(
  initial: Settings,
  paths: { executable?: string; bridge?: string } = {}
): Harness {
  const manager = new FakeMcpManager({ settingsValue: initial })
  let current = initial
  const executable = paths.executable ?? 'C:/Program Files/Pulse/Pulse.exe'
  const bridge =
    paths.bridge ?? 'C:/Program Files/Pulse/resources/mcp/pulse-mcp.cjs'
  const errors: string[] = []
  const service = new McpService({
    manager,
    getSettings: () => current,
    appInfo: { name: 'Pulse', version: '1.0.84', platform: 'win32' },
    browserStatus: () => ({ enabled: true, running: false }),
    getExecutablePath: () => executable,
    getBridgePath: () => bridge,
    onError: (message) => errors.push(message)
  })
  const apply = async (settings: Settings): Promise<void> => {
    current = settings
    manager.settingsValue = settings
    await service.onSettings(settings)
  }
  return { manager, service, apply, errors }
}

test('buildMcpClientConfigs builds HTTP and stdio samples with explicit paths', () => {
  const endpoint = 'http://127.0.0.1:51234/mcp'
  const token = 'T'.repeat(43)
  const executable = 'C:/Program Files/Pulse/Pulse.exe'
  const bridge = 'C:/Program Files/Pulse/resources/mcp/pulse-mcp.cjs'

  const configs = buildMcpClientConfigs(endpoint, token, executable, bridge)
  const httpConfig = JSON.parse(configs.http)
  assert.deepEqual(Object.keys(httpConfig), ['mcpServers'])
  assert.deepEqual(Object.keys(httpConfig.mcpServers), ['pulse'])
  assert.deepEqual(httpConfig.mcpServers.pulse, {
    type: 'http',
    url: endpoint,
    headers: { Authorization: `Bearer ${token}` }
  })

  const stdioConfig = JSON.parse(configs.stdio)
  assert.deepEqual(Object.keys(stdioConfig), ['mcpServers'])
  assert.deepEqual(Object.keys(stdioConfig.mcpServers), ['pulse'])
  assert.deepEqual(stdioConfig.mcpServers.pulse, {
    command: executable,
    args: [bridge],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      PULSE_MCP_URL: endpoint,
      PULSE_MCP_TOKEN: token
    }
  })
})

test('resolveMcpBridgePath chooses packaged and development resources paths', () => {
  assert.equal(
    resolveMcpBridgePath(true, '/opt/Pulse/resources', '/opt/Pulse/app'),
    join('/opt/Pulse/resources', 'mcp', 'pulse-mcp.cjs')
  )
  assert.equal(
    resolveMcpBridgePath(false, '/opt/Pulse/resources', '/opt/Pulse/app'),
    join('/opt/Pulse/app', 'resources', 'mcp', 'pulse-mcp.cjs')
  )
})

test('McpService stays stopped when disabled and still reports its endpoint', async (t) => {
  const port = await getFreePort()
  const token = 'A'.repeat(43)
  const settings = settingsWith({ mcpEnabled: false, mcpPort: port, mcpToken: token })
  const harness = createHarness(settings)
  t.after(() => harness.service.stop())

  await harness.apply(settings)
  const status = harness.service.status()
  assert.equal(status.enabled, false)
  assert.equal(status.running, false)
  assert.equal(status.port, port)
  assert.equal(status.endpoint, mcpEndpoint(port))
  assert.equal(status.error, undefined)

  const probe = await listenOn(port)
  await closeNetServer(probe)
})

test('McpService enabling a free port reports running and serves an authorized request', async (t) => {
  const port = await getFreePort()
  const token = 'A'.repeat(43)
  const settings = settingsWith({ mcpEnabled: true, mcpPort: port, mcpToken: token })
  const harness = createHarness(settings)
  t.after(() => harness.service.stop())

  await harness.apply(settings)
  const status = harness.service.status()
  assert.equal(status.enabled, true)
  assert.equal(status.running, true)
  assert.equal(status.port, port)
  assert.equal(status.endpoint, mcpEndpoint(port))
  assert.equal(status.error, undefined)

  const allowed = await postToolsList(status.endpoint, token)
  assert.equal(allowed.status, 200)
  assert.match(allowed.body, /pulse_get_status/)
  const denied = await postToolsList(status.endpoint, 'B'.repeat(43))
  assert.equal(denied.status, 401)
})

test('McpService reports a port in use without rejecting and recovers after release', async (t) => {
  const port = await getFreePort()
  const token = 'A'.repeat(43)
  const settings = settingsWith({ mcpEnabled: true, mcpPort: port, mcpToken: token })
  const harness = createHarness(settings)
  t.after(() => harness.service.stop())

  const blocker = await listenOn(port)
  try {
    await harness.apply(settings)
    const status = harness.service.status()
    assert.equal(status.enabled, true)
    assert.equal(status.running, false)
    assert.equal(status.port, port)
    assert.equal(status.endpoint, mcpEndpoint(port))
    assert.equal(status.error, `Port ${port} is already in use.`)
    assert.equal(status.error?.includes(' at '), false)
  } finally {
    await closeNetServer(blocker)
  }

  await harness.apply(settings)
  const recovered = harness.service.status()
  assert.equal(recovered.running, true)
  assert.equal(recovered.error, undefined)
  const allowed = await postToolsList(recovered.endpoint, token)
  assert.equal(allowed.status, 200)
})

test('McpService disabling stops the listener and releases the port', async (t) => {
  const port = await getFreePort()
  const token = 'A'.repeat(43)
  const enabled = settingsWith({ mcpEnabled: true, mcpPort: port, mcpToken: token })
  const disabled = settingsWith({ mcpEnabled: false, mcpPort: port, mcpToken: token })
  const harness = createHarness(enabled)
  t.after(() => harness.service.stop())

  await harness.apply(enabled)
  assert.equal(harness.service.status().running, true)
  await harness.apply(disabled)
  const status = harness.service.status()
  assert.equal(status.enabled, false)
  assert.equal(status.running, false)
  assert.equal(status.port, port)
  assert.equal(status.endpoint, mcpEndpoint(port))
  assert.equal(status.error, undefined)
  await assertPortFree(port)
})

test('McpService moving to another port while enabled releases the old listener', async (t) => {
  const portA = await getFreePort()
  let portB = await getFreePort()
  while (portB === portA) portB = await getFreePort()
  const token = 'A'.repeat(43)
  const first = settingsWith({ mcpEnabled: true, mcpPort: portA, mcpToken: token })
  const second = settingsWith({ mcpEnabled: true, mcpPort: portB, mcpToken: token })
  const harness = createHarness(first)
  t.after(() => harness.service.stop())

  await harness.apply(first)
  const initial = await postToolsList(mcpEndpoint(portA), token)
  assert.equal(initial.status, 200)

  await harness.apply(second)
  const status = harness.service.status()
  assert.equal(status.enabled, true)
  assert.equal(status.running, true)
  assert.equal(status.port, portB)
  assert.equal(status.endpoint, mcpEndpoint(portB))
  assert.equal(status.error, undefined)
  await assertPortFree(portA)
  const moved = await postToolsList(status.endpoint, token)
  assert.equal(moved.status, 200)
})

test('McpService rotating the token keeps the port and rejects the old token', async (t) => {
  const port = await getFreePort()
  const oldToken = 'A'.repeat(43)
  const newToken = 'B'.repeat(43)
  const first = settingsWith({ mcpEnabled: true, mcpPort: port, mcpToken: oldToken })
  const second = settingsWith({ mcpEnabled: true, mcpPort: port, mcpToken: newToken })
  const harness = createHarness(first)
  t.after(() => harness.service.stop())

  await harness.apply(first)
  assert.equal((await postToolsList(mcpEndpoint(port), oldToken)).status, 200)

  await harness.apply(second)
  const status = harness.service.status()
  assert.equal(status.enabled, true)
  assert.equal(status.running, true)
  assert.equal(status.port, port)
  assert.equal(status.error, undefined)
  assert.equal((await postToolsList(mcpEndpoint(port), oldToken)).status, 401)
  assert.equal((await postToolsList(mcpEndpoint(port), newToken)).status, 200)
})

test('McpService serializes concurrent settings updates in call order', async (t) => {
  const portA = await getFreePort()
  let portB = await getFreePort()
  while (portB === portA) portB = await getFreePort()
  const token = 'A'.repeat(43)
  const initial = settingsWith({ mcpEnabled: false, mcpPort: portA, mcpToken: token })
  const harness = createHarness(initial)
  t.after(() => harness.service.stop())

  const enableA = settingsWith({ mcpEnabled: true, mcpPort: portA, mcpToken: token })
  const moveB = settingsWith({ mcpEnabled: true, mcpPort: portB, mcpToken: token })
  const disable = settingsWith({ mcpEnabled: false, mcpPort: portB, mcpToken: token })
  await Promise.all([
    harness.apply(enableA),
    harness.apply(moveB),
    harness.apply(disable)
  ])

  const status = harness.service.status()
  assert.equal(status.enabled, false)
  assert.equal(status.running, false)
  assert.equal(status.port, portB)
  assert.equal(status.endpoint, mcpEndpoint(portB))
  assert.equal(status.error, undefined)
  await assertPortFree(portA)
  await assertPortFree(portB)
})

test('McpService configs reflect the latest applied settings and injected paths', async (t) => {
  const portA = await getFreePort()
  let portB = await getFreePort()
  while (portB === portA) portB = await getFreePort()
  const tokenA = 'A'.repeat(43)
  const tokenB = 'B'.repeat(43)
  const executable = 'C:/Injected/Pulse.exe'
  const bridge = 'C:/Injected/resources/mcp/pulse-mcp.cjs'
  const initial = settingsWith({ mcpEnabled: false, mcpPort: portA, mcpToken: tokenA })
  const harness = createHarness(initial, { executable, bridge })
  t.after(() => harness.service.stop())

  await harness.apply(initial)
  const first = harness.service.configs()
  const firstHttp = JSON.parse(first.http)
  const firstStdio = JSON.parse(first.stdio)
  assert.equal(firstHttp.mcpServers.pulse.url, mcpEndpoint(portA))
  assert.equal(
    firstHttp.mcpServers.pulse.headers.Authorization,
    `Bearer ${tokenA}`
  )
  assert.equal(firstStdio.mcpServers.pulse.command, executable)
  assert.deepEqual(firstStdio.mcpServers.pulse.args, [bridge])
  assert.equal(firstStdio.mcpServers.pulse.env.PULSE_MCP_URL, mcpEndpoint(portA))
  assert.equal(firstStdio.mcpServers.pulse.env.PULSE_MCP_TOKEN, tokenA)

  const next = settingsWith({ mcpEnabled: true, mcpPort: portB, mcpToken: tokenB })
  await harness.apply(next)
  const second = harness.service.configs()
  const secondHttp = JSON.parse(second.http)
  const secondStdio = JSON.parse(second.stdio)
  assert.equal(secondHttp.mcpServers.pulse.url, mcpEndpoint(portB))
  assert.equal(
    secondHttp.mcpServers.pulse.headers.Authorization,
    `Bearer ${tokenB}`
  )
  assert.equal(secondStdio.mcpServers.pulse.command, executable)
  assert.deepEqual(secondStdio.mcpServers.pulse.args, [bridge])
  assert.equal(secondStdio.mcpServers.pulse.env.PULSE_MCP_URL, mcpEndpoint(portB))
  assert.equal(secondStdio.mcpServers.pulse.env.PULSE_MCP_TOKEN, tokenB)
})

test('McpService stop releases the port and leaves the server stopped', async () => {
  const port = await getFreePort()
  const token = 'A'.repeat(43)
  const settings = settingsWith({ mcpEnabled: true, mcpPort: port, mcpToken: token })
  const harness = createHarness(settings)

  await harness.apply(settings)
  assert.equal(harness.service.status().running, true)
  await harness.service.stop()
  const status = harness.service.status()
  assert.equal(status.enabled, true)
  assert.equal(status.running, false)
  assert.equal(status.port, port)
  assert.equal(status.endpoint, mcpEndpoint(port))
  await assertPortFree(port)
  await harness.service.stop()
})
