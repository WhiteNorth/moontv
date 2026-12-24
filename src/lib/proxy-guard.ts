/**
 * Proxy target validation, content-type checks, and Douban image mirror helpers.
 */

const DOUBAN_MIRROR_IMAGE_HOSTS = [
  'img.doubanio.cmliussss.com',
  'img.doubanio.cmliussss.net',
];

export function isImageContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  return contentType.trim().toLowerCase().startsWith('image/');
}

function isPrivateIpv4(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true; // local / class A private
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // class B private
  if (a === 192 && b === 168) return true; // class C private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv6 loopback, unspecified, and unique local (fc00::/7)
  if (host === '::1' || host === '::' || /^f[cd][0-9a-f]{2}:/.test(host)) {
    return true;
  }

  // IPv4-mapped IPv6 in dotted form (e.g. ::ffff:127.0.0.1)
  const mappedDotted = host.match(
    /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
  );
  if (mappedDotted) {
    return isPrivateIpv4(Number(mappedDotted[1]), Number(mappedDotted[2]));
  }

  // IPv4-mapped IPv6 in hex form normalized by URL parser (e.g. ::ffff:7f00:1)
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const a = (high >> 8) & 0xff;
    const b = high & 0xff;
    return isPrivateIpv4(a, b);
  }

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;

  return isPrivateIpv4(Number(ipv4[1]), Number(ipv4[2]));
}

/**
 * Validates that an image proxy target uses http(s) and does not point to a
 * private/loopback/link-local host. Returns null if valid, or an error string.
 */
export function checkImageProxyTarget(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return '无效的图片地址';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return '不支持的协议';
  }

  if (isPrivateHostname(parsed.hostname)) {
    return '不允许代理内网地址';
  }

  return null;
}

export function isDoubanImageUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return hostname === 'doubanio.com' || hostname.endsWith('.doubanio.com');
  } catch {
    return false;
  }
}

export function isDoubanRelatedHost(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return (
      hostname === 'doubanio.com' ||
      hostname.endsWith('.doubanio.com') ||
      DOUBAN_MIRROR_IMAGE_HOSTS.includes(hostname)
    );
  } catch {
    return false;
  }
}

export function buildDoubanImageCandidates(rawUrl: string): string[] {
  if (!isDoubanImageUrl(rawUrl)) {
    return [rawUrl];
  }

  const parsed = new URL(rawUrl);
  parsed.protocol = 'https:';
  const normalized = parsed.toString();

  const replaceHost = (host: string) => {
    const candidate = new URL(normalized);
    candidate.hostname = host;
    return candidate.toString();
  };

  return Array.from(
    new Set([
      normalized,
      replaceHost('img1.doubanio.com'),
      ...DOUBAN_MIRROR_IMAGE_HOSTS.map(replaceHost),
    ])
  );
}
