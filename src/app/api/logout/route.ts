import { NextRequest, NextResponse } from 'next/server';

import { isSecureRequest } from '@/lib/auth';

export const runtime = 'edge';

export async function POST(req: NextRequest) {
  const secure = isSecureRequest(req);
  const response = NextResponse.json({ ok: true });

  // 清除认证 cookie 与客户端用户信息 cookie（保留 localStorage 中的本地记录和偏好）
  response.cookies.set('auth', '', {
    path: '/',
    expires: new Date(0),
    sameSite: 'lax',
    httpOnly: true,
    secure,
  });

  response.cookies.set('user_info', '', {
    path: '/',
    expires: new Date(0),
    sameSite: 'lax',
    httpOnly: false,
    secure,
  });

  response.headers.set('Clear-Site-Data', '"cookies", "cache"');

  return response;
}
