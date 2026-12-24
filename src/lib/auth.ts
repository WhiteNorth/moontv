import type { NextRequest } from 'next/server';

export const LOCALSTORAGE_AUTH_SUBJECT = 'moontv:localstorage-auth';

export interface ServerAuthInfo {
  username?: string;
  signature?: string;
  timestamp?: number;
  role?: 'owner' | 'admin' | 'user';
}

export interface BrowserAuthInfo {
  username?: string;
  role?: 'owner' | 'admin' | 'user';
}

/**
 * Determine whether the incoming request uses HTTPS, honoring reverse-proxy headers.
 */
export function isSecureRequest(request: NextRequest): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    const primaryProto = forwardedProto.split(',')[0].trim().toLowerCase();
    if (primaryProto === 'https') {
      return true;
    }
  }
  return request.nextUrl.protocol === 'https:';
}

/**
 * Generate a lowercase hex HMAC-SHA256 signature using Web Crypto.
 */
export async function generateAuthSignature(
  data: string,
  secret: string
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));

  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Verify a hex HMAC-SHA256 signature using Web Crypto constant-time verify.
 */
export async function verifyAuthSignature(
  data: string,
  signature: string,
  secret: string
): Promise<boolean> {
  if (
    !signature ||
    !secret ||
    !/^[0-9a-f]+$/i.test(signature) ||
    signature.length % 2 !== 0
  ) {
    return false;
  }

  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const bytes = new Uint8Array(signature.length / 2);
    for (let i = 0; i < signature.length; i += 2) {
      bytes[i / 2] = parseInt(signature.slice(i, i + 2), 16);
    }

    return await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(data));
  } catch {
    return false;
  }
}

// 从cookie获取认证信息 (服务端使用)
export function getAuthInfoFromCookie(
  request: NextRequest
): ServerAuthInfo | null {
  const authCookie = request.cookies.get('auth');

  if (!authCookie) {
    return null;
  }

  try {
    const decoded = decodeURIComponent(authCookie.value);
    const authData = JSON.parse(decoded);
    if (!authData || typeof authData !== 'object') {
      return null;
    }
    return {
      username:
        typeof authData.username === 'string' ? authData.username : undefined,
      signature:
        typeof authData.signature === 'string' ? authData.signature : undefined,
      timestamp:
        typeof authData.timestamp === 'number' ? authData.timestamp : undefined,
      role: authData.role,
    };
  } catch {
    return null;
  }
}

function parseBrowserCookieMap(): Record<string, string> {
  return document.cookie.split(';').reduce((acc, cookie) => {
    const trimmed = cookie.trim();
    const firstEqualIndex = trimmed.indexOf('=');

    if (firstEqualIndex > 0) {
      const key = trimmed.substring(0, firstEqualIndex);
      const value = trimmed.substring(firstEqualIndex + 1);
      if (key && value) {
        acc[key] = value;
      }
    }

    return acc;
  }, {} as Record<string, string>);
}

function parseJsonCookie(rawValue: string): Record<string, unknown> | null {
  try {
    let decoded = decodeURIComponent(rawValue);
    if (decoded.includes('%')) {
      decoded = decodeURIComponent(decoded);
    }
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

// 从cookie获取非敏感用户信息 (客户端使用，不暴露密码或签名)
export function getAuthInfoFromBrowserCookie(): BrowserAuthInfo | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const cookies = parseBrowserCookieMap();
    const userInfoRaw = cookies['user_info'];
    const fallbackAuthRaw = cookies['auth'];
    const rawCookie = userInfoRaw || fallbackAuthRaw;

    if (!rawCookie) {
      return null;
    }

    const parsed = parseJsonCookie(rawCookie);
    if (!parsed) {
      return null;
    }

    const role =
      parsed.role === 'owner' ||
      parsed.role === 'admin' ||
      parsed.role === 'user'
        ? parsed.role
        : undefined;

    return {
      username:
        typeof parsed.username === 'string' ? parsed.username : undefined,
      role,
    };
  } catch {
    return null;
  }
}
