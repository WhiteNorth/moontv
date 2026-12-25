import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getConfig } from '@/lib/config';

export const runtime = 'edge';

export async function GET(request: NextRequest) {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const authInfo = getAuthInfoFromCookie(request);

  if (!authInfo || (storageType !== 'localstorage' && !authInfo.username)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const config = await getConfig();
  if (authInfo.username && config.UserConfig.Users) {
    const user = config.UserConfig.Users.find(
      (u) => u.username === authInfo.username
    );
    if (user && user.banned) {
      return NextResponse.json({ error: '用户已被封禁' }, { status: 401 });
    }
  }

  return NextResponse.json(
    { success: true, data: [] },
    {
      status: 200,
      headers: {
        'Cache-Control': 'private, max-age=300',
      },
    }
  );
}
