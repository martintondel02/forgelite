/**
 * Write-time validation for repository webhook URLs (SSRF first layer).
 *
 * The BFF never delivers webhooks: it stores a URL on a Forgejo hook and Forgejo
 * performs the outbound HTTP request. Forgejo has its own URL validation, but a
 * user-controlled URL that points at loopback, private, link-local or metadata
 * endpoints would still make Forgejo's host the request origin, so the BFF
 * applies a strict default-deny policy *before* forwarding the URL upstream:
 *
 *  - absolute `http:`/`https:` URLs only;
 *  - no userinfo (`user:pass@`), no fragments, no control characters or spaces;
 *  - bounded length;
 *  - loopback/private/link-local/CGNAT/metadata IPv4 and IPv6 literals rejected;
 *  - single-label hostnames (compose service names such as `db`, `forgejo`,
 *    `caddy`), `*.local`/`*.localhost`/`*.internal` and known metadata hosts
 *    rejected.
 *
 * This is deliberately synchronous: the BFF does not resolve DNS here, so a
 * public hostname that resolves to a private address is only caught by the
 * deployment's network egress policy. **Forgejo's egress policy is the final
 * layer**: the Forgejo container should be denied access to loopback, private,
 * link-local and metadata networks at the network level. Operators can opt in
 * to private targets (e.g. an internal CI receiver) with
 * `WEBHOOK_ALLOW_PRIVATE_TARGETS=true`; the structural checks above still apply.
 */

import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import { ApiError } from '../errors.js'

export interface WebhookUrlPolicy {
  /** Allow loopback/private/link-local targets (explicit operator opt-in). */
  allowPrivateTargets: boolean
  /** Allow cleartext http targets (explicit operator opt-in). */
  allowInsecureHttp: boolean
  /** Resolve the hostname and reject private addresses (production default). */
  dnsCheck: boolean
}

const MAX_WEBHOOK_URL_LENGTH = 2048

/** Control characters and spaces are never valid in a URL we accept. */
const ILLEGAL_URL_CHARS = /[\u0000-\u0020\u007f]/

/** Host suffixes that are internal/local by definition (mDNS, container DNS). */
const BLOCKED_HOST_SUFFIXES = [
  '.local',
  '.localhost',
  '.localdomain',
  '.internal',
  '.home.arpa',
  '.lan',
] as const

/**
 * Hostnames that are never a legitimate public webhook receiver. Single-label
 * hostnames are rejected anyway; this set documents the highest-risk names.
 */
const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'host.docker.internal',
  'gateway.docker.internal',
  'docker.for.mac.host.internal',
  'kubernetes.default',
  'kubernetes.default.svc',
  'forgejo',
  'forgejo-api',
  'caddy',
])

/**
 * Validate and normalize a webhook URL. Throws a 400 `ApiError` (with a
 * `fieldErrors.url` message) for structural problems and a 400
 * `webhook_target_blocked` for default-denied private targets. Returns the
 * WHATWG-normalized URL string that should be sent to Forgejo.
 */
export function assertSafeWebhookUrl(raw: unknown, policy: WebhookUrlPolicy): string {
  if (typeof raw !== 'string') {
    throw invalidUrlError('The webhook URL must be a string.')
  }
  const value = raw.trim()
  if (value.length === 0) {
    throw invalidUrlError('A webhook URL is required.')
  }
  if (value.length > MAX_WEBHOOK_URL_LENGTH) {
    throw invalidUrlError(`The webhook URL must be at most ${MAX_WEBHOOK_URL_LENGTH} characters.`)
  }
  if (ILLEGAL_URL_CHARS.test(value)) {
    throw invalidUrlError('The webhook URL contains characters that are not allowed.')
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw invalidUrlError('The webhook URL must be an absolute http(s) URL.')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidUrlError('The webhook URL must use the http or https scheme.')
  }
  if (url.protocol === 'http:' && !policy.allowInsecureHttp) {
    throw invalidUrlError('The webhook URL must use HTTPS. Ask the operator to opt in to insecure webhook targets only if you control the network.')
  }
  // Credentials in the URL would be stored and sent by Forgejo; never accept
  // them (the signing secret is the only supported credential).
  if (url.username.length > 0 || url.password.length > 0) {
    throw invalidUrlError('The webhook URL must not contain a username or password.')
  }
  if (url.hash.length > 0) {
    throw invalidUrlError('The webhook URL must not contain a fragment.')
  }

  const hostname = normalizeHostname(url.hostname)
  if (hostname.length === 0) {
    throw invalidUrlError('The webhook URL must include a hostname.')
  }

  if (!policy.allowPrivateTargets && isPrivateWebhookTarget(hostname)) {
    throw new ApiError(
      400,
      'webhook_target_blocked',
      'The webhook URL points at a local or private network target. Use a public http(s) endpoint, or ask the operator to enable private webhook targets.',
      { url: 'This host is blocked by the webhook target policy.' },
    )
  }

  return url.toString()
}

/**
 * Full write-time SSRF check: structural validation plus DNS resolution when
 * enabled. A public hostname that resolves to a private address is rejected
 * here; DNS rebinding after this check remains a residual risk that must be
 * covered by Forgejo/Docker egress policy at delivery time.
 */
export async function assertSafeWebhookTarget(
  raw: unknown,
  policy: WebhookUrlPolicy,
): Promise<string> {
  const normalized = assertSafeWebhookUrl(raw, policy)
  if (!policy.dnsCheck || policy.allowPrivateTargets) return normalized
  const hostname = normalizeHostname(new URL(normalized).hostname)
  if (isIP(hostname) !== 0) return normalized
  let addresses: Array<{ address: string }>
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true })
  } catch {
    throw new ApiError(
      400,
      'webhook_target_unresolvable',
      'The webhook hostname could not be resolved. Use a public endpoint that resolves from this server.',
      { url: 'This hostname could not be resolved.' },
    )
  }
  if (addresses.length === 0 || addresses.some((entry) => isPrivateWebhookTarget(entry.address))) {
    throw new ApiError(
      400,
      'webhook_target_blocked',
      'The webhook URL resolves to a local or private network target. Use a public endpoint, or ask the operator to enable private webhook targets.',
      { url: 'This host resolves to a blocked address.' },
    )
  }
  return normalized
}

/** True when a (normalized) hostname is internal/private and default-denied. */
export function isPrivateWebhookTarget(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  if (host.length === 0) return true

  const ipVersion = isIP(host)
  if (ipVersion === 4) return isPrivateIpv4(host)
  if (ipVersion === 6) return isPrivateIpv6(host)

  if (BLOCKED_HOSTNAMES.has(host)) return true
  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (host.endsWith(suffix)) return true
  }
  // Single-label names are compose services/intranet shorthand, never a public
  // webhook receiver that needs to be allowed implicitly.
  if (!host.includes('.')) return true
  // Defensive: numeric-looking hosts that did not parse as an IP above.
  if (/^[0-9.]+$/.test(host) || /^[0-9a-f:]+$/.test(host)) return true
  return false
}

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
}

function isPrivateIpv4(host: string): boolean {
  const octets = host.split('.').map(Number)
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return true
  }
  const [a, b, c] = octets as [number, number, number, number]
  if (a === 0) return true // "this network"
  if (a === 10) return true // RFC 1918
  if (a === 127) return true // loopback
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64/10
  if (a === 169 && b === 254) return true // link-local (incl. metadata 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true // RFC 1918
  if (a === 192 && b === 168) return true // RFC 1918
  if (a === 192 && b === 0 && c === 0) return true // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a >= 224) return true // multicast (224/4) + reserved (240/4) + broadcast
  return false
}

function isPrivateIpv6(host: string): boolean {
  const value = host.toLowerCase()
  if (value === '::' || value === '::1') return true // unspecified / loopback
  if (value.startsWith('fc') || value.startsWith('fd')) return true // unique local fc00::/7
  if (/^fe[89ab]/.test(value)) return true // link-local fe80::/10
  if (value.startsWith('ff')) return true // multicast ff00::/8
  // IPv4-mapped/embedded addresses are rejected conservatively: the URL parser
  // normalizes them to hex form, which makes range checks error-prone.
  if (value.startsWith('::ffff:')) return true
  if (value.startsWith('64:ff9b:')) return true // NAT64
  if (value.startsWith('2001:db8')) return true // documentation range
  return false
}

function invalidUrlError(message: string): ApiError {
  return new ApiError(400, 'invalid_webhook_url', message, { url: message })
}
