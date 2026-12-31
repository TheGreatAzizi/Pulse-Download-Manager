import type { NetworkBindingMode, VpnMultiNetworkPolicy } from './types'

const IPV4_PART_RE = /^(0|[1-9]\d{0,2})$/
const IPV6_HEXTET_RE = /^[0-9a-f]{1,4}$/i

/** Parse a strict canonical dotted-decimal IPv4 literal into 4 octets. */
export function parseIpv4Bytes(raw: string): [number, number, number, number] | null {
  const parts = raw.split('.')
  if (parts.length !== 4) return null
  const out: number[] = []
  for (const part of parts) {
    if (!IPV4_PART_RE.test(part)) return null
    const n = Number(part)
    if (n < 0 || n > 255) return null
    out.push(n)
  }
  return [out[0], out[1], out[2], out[3]]
}

/** Parse a strict RFC 4291 IPv6 literal (without brackets or zone ID) into 8 16-bit hextets. */
export function parseIpv6Hextets(raw: string): number[] | null {
  if (!raw || !raw.includes(':') || raw.includes('%') || raw.includes('[') || raw.includes(']')) {
    return null
  }
  const halves = raw.split('::')
  if (halves.length > 2) return null

  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (side === '') return []
    const tokens = side.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (!tok) return null
      if (tok.includes('.')) {
        if (!allowIpv4Tail || i !== tokens.length - 1) return null
        const v4 = parseIpv4Bytes(tok)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!IPV6_HEXTET_RE.test(tok)) return null
        out.push(parseInt(tok, 16))
      }
    }
    return out
  }

  if (halves.length === 1) {
    const full = parseSide(halves[0], true)
    return full && full.length === 8 ? full : null
  }

  const left = parseSide(halves[0], false)
  const right = parseSide(halves[1], true)
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

/** True when the host is `localhost`, IPv4 127.0.0.0/8, IPv6 ::1, or IPv4-mapped IPv6 loopback. */
export function isLoopbackHost(rawHost: string | null | undefined): boolean {
  if (!rawHost) return false
  let host = rawHost.trim().toLowerCase()
  if (!host) return false
  const bracketed = host.startsWith('[') || host.endsWith(']')
  if (bracketed) {
    if (!(host.startsWith('[') && host.endsWith(']'))) return false
    const inner = host.slice(1, -1)
    if (!inner || inner.includes('[') || inner.includes(']')) return false
    const v6 = parseIpv6Hextets(inner)
    if (!v6) return false
    return isLoopbackHextets(v6)
  }
  if (host === 'localhost') return true
  const v4 = parseIpv4Bytes(host)
  if (v4) return v4[0] === 127
  const v6 = parseIpv6Hextets(host)
  return v6 ? isLoopbackHextets(v6) : false
}

function isLoopbackHextets(v6: number[]): boolean {
  const isV6Loopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 1
  if (isV6Loopback) return true
  const isV4MappedLoopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0xffff &&
    (v6[6] >>> 8) === 127
  return isV4MappedLoopback
}

export function normalizeVpnPolicy(raw: unknown): VpnMultiNetworkPolicy {
  if (raw === 'allow-direct-bypass') return 'allow-direct-bypass'
  if (raw === 'strict-vpn') return 'strict-vpn'
  return 'respect-vpn'
}

export function normalizeBindingMode(raw: unknown): NetworkBindingMode {
  return raw === 'source-ip' ? 'source-ip' : 'strict'
}
