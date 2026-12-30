import net from 'net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') {
    return true;
  }
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  // IPv4-mapped IPv6 addresses: both dotted (::ffff:127.0.0.1) and WHATWG-normalized hex (::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIpv4(mapped);
    const hexParts = mapped.split(':');
    if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(ipv4);
    }
    return true; // Fail closed on malformed ::ffff: forms
  }
  return false;
}

/**
 * Validates an outbound server-side URL against SSRF targets (cloud metadata IPs,
 * loopback, RFC1918 private subnets, IPv4-mapped IPv6, non-HTTPS schemes, and embedded credentials).
 */
export function assertSafeOutboundUrl(
  rawUrl: string,
  options?: { allowHttpInTest?: boolean }
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Outbound URL is malformed.');
  }

  const allowHttp = Boolean(options?.allowHttpInTest && process.env.NODE_ENV !== 'production');
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new Error(`Outbound URL scheme "${parsed.protocol}" is prohibited; HTTPS is required.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Outbound URL must not contain embedded credentials.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error(`Outbound URL host "${hostname}" is blocked by SSRF policy.`);
  }

  const ipType = net.isIP(hostname);
  if (ipType === 4 && isPrivateOrReservedIpv4(hostname)) {
    throw new Error(`Outbound URL IPv4 "${hostname}" is a private or metadata address.`);
  }
  if (ipType === 6 && isPrivateOrReservedIpv6(hostname)) {
    throw new Error(`Outbound URL IPv6 "${hostname}" is a private or loopback address.`);
  }

  return parsed;
}
