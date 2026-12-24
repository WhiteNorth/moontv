import { NextResponse } from 'next/server';

import {
  buildDoubanImageCandidates,
  checkImageProxyTarget,
  isDoubanRelatedHost,
  isImageContentType,
} from '@/lib/proxy-guard';

export const runtime = 'nodejs';

const IMAGE_ACCEPT_HEADER =
  'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 8000;

async function fetchImageCandidate(url: string): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: IMAGE_ACCEPT_HEADER,
  };
  if (isDoubanRelatedHost(url)) {
    headers.Referer = 'https://movie.douban.com/';
  }

  try {
    return await fetch(url, {
      headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

// OrionTV 兼容接口
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const imageUrl = searchParams.get('url');

  if (!imageUrl) {
    return NextResponse.json({ error: 'Missing image URL' }, { status: 400 });
  }

  const invalidReason = checkImageProxyTarget(imageUrl);
  if (invalidReason) {
    return NextResponse.json({ error: invalidReason }, { status: 400 });
  }

  const candidates = buildDoubanImageCandidates(imageUrl);

  for (const candidate of candidates) {
    try {
      const imageResponse = await fetchImageCandidate(candidate);
      const contentType = imageResponse.headers.get('content-type');

      if (
        !imageResponse.ok ||
        !isImageContentType(contentType) ||
        !imageResponse.body
      ) {
        imageResponse.body?.cancel().catch(() => undefined);
        continue;
      }

      const headers = new Headers();
      if (contentType) {
        headers.set('Content-Type', contentType);
      }
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set(
        'Cache-Control',
        'public, max-age=15720000, s-maxage=15720000'
      ); // 缓存半年
      headers.set('CDN-Cache-Control', 'public, s-maxage=15720000');
      headers.set('Vercel-CDN-Cache-Control', 'public, s-maxage=15720000');

      return new Response(imageResponse.body, {
        status: 200,
        headers,
      });
    } catch {
      // 尝试下一个镜像源
      continue;
    }
  }

  return NextResponse.json(
    { error: 'Error fetching image' },
    {
      status: 502,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
