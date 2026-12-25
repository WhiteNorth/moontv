import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'edge';

const SOURCE_TIMEOUT_MS = 12000;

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

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q')?.trim();

  if (!query) {
    return NextResponse.json({ error: '搜索关键词不能为空' }, { status: 400 });
  }

  const apiSites = await getAvailableApiSites();
  let streamClosed = false;

  request.signal.addEventListener(
    'abort',
    () => {
      streamClosed = true;
    },
    { once: true }
  );

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();

      const safeEnqueue = (payload: Record<string, unknown>): boolean => {
        if (streamClosed) {
          return false;
        }
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
          );
          return true;
        } catch {
          streamClosed = true;
          return false;
        }
      };

      if (
        !safeEnqueue({
          type: 'start',
          query,
          totalSources: apiSites.length,
          timestamp: Date.now(),
        })
      ) {
        return;
      }

      let completedSources = 0;
      let totalResults = 0;

      const searchPromises = apiSites.map(async (site) => {
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutId = setTimeout(
              () => reject(new Error(`${site.name} timeout`)),
              SOURCE_TIMEOUT_MS
            );
          });

          const results = await Promise.race([
            searchFromApi(site, query),
            timeoutPromise,
          ]);

          const filteredResults = config.SiteConfig.DisableYellowFilter
            ? results
            : results.filter((result) => {
                const typeName = result.type_name || '';
                return !yellowWords.some((word: string) =>
                  typeName.includes(word)
                );
              });

          completedSources++;
          totalResults += filteredResults.length;

          if (!streamClosed) {
            safeEnqueue({
              type: 'source_result',
              source: site.key,
              sourceName: site.name,
              results: filteredResults,
              timestamp: Date.now(),
            });
          }
        } catch (error) {
          completedSources++;

          if (!streamClosed) {
            safeEnqueue({
              type: 'source_error',
              source: site.key,
              sourceName: site.name,
              error: error instanceof Error ? error.message : '搜索失败',
              timestamp: Date.now(),
            });
          }
        } finally {
          if (timeoutId !== undefined) {
            clearTimeout(timeoutId);
          }
        }
      });

      await Promise.allSettled(searchPromises);

      if (!streamClosed) {
        const sent = safeEnqueue({
          type: 'complete',
          totalResults,
          completedSources,
          timestamp: Date.now(),
        });
        if (sent) {
          try {
            controller.close();
          } catch {
            streamClosed = true;
          }
        }
      }
    },

    cancel() {
      streamClosed = true;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
