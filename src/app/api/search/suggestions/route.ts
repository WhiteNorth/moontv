import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'edge';

const KEYWORD_SPLIT_PATTERN = /[\s:：·、-]+/;

const TYPE_PRIORITY = {
  exact: 3,
  related: 2,
  suggestion: 1,
} as const;

export async function GET(request: NextRequest) {
  try {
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
      return NextResponse.json({ suggestions: [] }, { status: 200 });
    }

    const apiSites = await getAvailableApiSites();
    if (apiSites.length === 0) {
      return NextResponse.json({ suggestions: [] }, { status: 200 });
    }

    const results = await searchFromApi(apiSites[0], query);
    const filteredResults = config.SiteConfig.DisableYellowFilter
      ? results
      : results.filter((result) => {
          const typeName = result.type_name || '';
          return !yellowWords.some((word: string) => typeName.includes(word));
        });

    const queryLower = query.toLowerCase();
    const queryWords = queryLower.split(KEYWORD_SPLIT_PATTERN).filter(Boolean);

    const keywords = Array.from(
      new Set(
        filteredResults
          .map((item) => item.title)
          .filter(Boolean)
          .flatMap((title) => title.split(KEYWORD_SPLIT_PATTERN))
          .filter(
            (word) => word.length > 1 && word.toLowerCase().includes(queryLower)
          )
      )
    ).slice(0, 8);

    const suggestions = keywords
      .map((word) => {
        const wordLower = word.toLowerCase();
        let score = 1.0;
        let type: 'exact' | 'related' | 'suggestion' = 'suggestion';

        if (wordLower === queryLower) {
          score = 2.0;
          type = 'exact';
        } else if (
          wordLower.startsWith(queryLower) ||
          wordLower.endsWith(queryLower)
        ) {
          score = 1.8;
          type = 'related';
        } else if (queryWords.some((qw) => wordLower.includes(qw))) {
          score = 1.5;
          type = 'related';
        }

        return {
          text: word,
          type,
          score,
        };
      })
      .sort((a, b) => {
        if (a.score !== b.score) {
          return b.score - a.score;
        }
        return TYPE_PRIORITY[b.type] - TYPE_PRIORITY[a.type];
      });

    return NextResponse.json(
      { suggestions },
      {
        status: 200,
        headers: {
          'Cache-Control': 'private, max-age=300',
        },
      }
    );
  } catch {
    return NextResponse.json({ error: '获取搜索建议失败' }, { status: 500 });
  }
}
