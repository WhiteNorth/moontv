/* eslint-disable no-console */
import { NextRequest, NextResponse } from 'next/server';

import {
  generateAuthSignature,
  isSecureRequest,
  LOCALSTORAGE_AUTH_SUBJECT,
} from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { db } from '@/lib/db';

export const runtime = 'edge';

// 读取存储类型环境变量，默认 localstorage
const STORAGE_TYPE =
  (process.env.NEXT_PUBLIC_STORAGE_TYPE as
    | 'localstorage'
    | 'redis'
    | 'd1'
    | 'upstash'
    | undefined) || 'localstorage';

async function setSessionCookies(
  response: NextResponse,
  options: {
    secure: boolean;
    role: 'owner' | 'admin' | 'user';
    username?: string;
    signingSubject: string;
    signingSecret: string;
  }
): Promise<void> {
  const { secure, role, username, signingSubject, signingSecret } = options;
  const expires = new Date();
  expires.setDate(expires.getDate() + 7);

  const signature = await generateAuthSignature(signingSubject, signingSecret);
  const authPayload: Record<string, string | number> = {
    role,
    signature,
    timestamp: Date.now(),
  };
  const userInfoPayload: Record<string, string> = { role };

  if (username) {
    authPayload.username = username;
    userInfoPayload.username = username;
  }

  response.cookies.set(
    'auth',
    encodeURIComponent(JSON.stringify(authPayload)),
    {
      path: '/',
      expires,
      sameSite: 'lax',
      httpOnly: true,
      secure,
    }
  );

  response.cookies.set(
    'user_info',
    encodeURIComponent(JSON.stringify(userInfoPayload)),
    {
      path: '/',
      expires,
      sameSite: 'lax',
      httpOnly: false,
      secure,
    }
  );
}

export async function POST(req: NextRequest) {
  const secure = isSecureRequest(req);

  try {
    // 本地 / localStorage 模式——仅校验固定密码，Cookie 中不存储明文密码
    if (STORAGE_TYPE === 'localstorage') {
      const envPassword = process.env.PASSWORD;

      // 未配置 PASSWORD 时清除已有 Cookie 并放行
      if (!envPassword) {
        const response = NextResponse.json({ ok: true });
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
        return response;
      }

      const { password } = await req.json();
      if (typeof password !== 'string') {
        return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
      }

      if (password !== envPassword) {
        return NextResponse.json(
          { ok: false, error: '密码错误' },
          { status: 401 }
        );
      }

      const response = NextResponse.json({ ok: true });
      await setSessionCookies(response, {
        secure,
        role: 'user',
        signingSubject: LOCALSTORAGE_AUTH_SUBJECT,
        signingSecret: envPassword,
      });
      return response;
    }

    // 数据库 / redis 模式——校验用户名并尝试连接数据库
    const { username, password } = await req.json();

    if (!username || typeof username !== 'string') {
      return NextResponse.json({ error: '用户名不能为空' }, { status: 400 });
    }
    if (!password || typeof password !== 'string') {
      return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
    }

    const signingSecret = process.env.PASSWORD || '';

    // 可能是站长，直接读环境变量
    if (
      username === process.env.USERNAME &&
      password === process.env.PASSWORD
    ) {
      const response = NextResponse.json({ ok: true });
      await setSessionCookies(response, {
        secure,
        role: 'owner',
        username,
        signingSubject: username,
        signingSecret,
      });
      return response;
    } else if (username === process.env.USERNAME) {
      return NextResponse.json({ error: '用户名或密码错误' }, { status: 401 });
    }

    const config = await getConfig();
    const user = config.UserConfig.Users.find((u) => u.username === username);
    if (user && user.banned) {
      return NextResponse.json({ error: '用户被封禁' }, { status: 401 });
    }

    // 校验用户密码
    try {
      const pass = await db.verifyUser(username, password);
      if (!pass) {
        return NextResponse.json(
          { error: '用户名或密码错误' },
          { status: 401 }
        );
      }

      const response = NextResponse.json({ ok: true });
      await setSessionCookies(response, {
        secure,
        role: user?.role || 'user',
        username,
        signingSubject: username,
        signingSecret,
      });
      return response;
    } catch (err) {
      console.error('数据库验证失败', err);
      return NextResponse.json({ error: '数据库错误' }, { status: 500 });
    }
  } catch (error) {
    console.error('登录接口异常', error);
    return NextResponse.json({ error: '服务器错误' }, { status: 500 });
  }
}
