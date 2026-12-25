/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-var-requires */

const edgePrimitives = require('next/dist/compiled/@edge-runtime/primitives');
for (const key of [
  'Request',
  'Response',
  'Headers',
  'ReadableStream',
  'TransformStream',
  'WritableStream',
  'TextEncoder',
  'TextDecoder',
  'AbortController',
  'AbortSignal',
  'Blob',
  'File',
  'FormData',
  'Event',
  'EventTarget',
  'fetch',
]) {
  if (typeof (globalThis as Record<string, unknown>)[key] === 'undefined') {
    (globalThis as Record<string, unknown>)[key] = edgePrimitives[key];
  }
}

import type { NextRequest as NextRequestType } from 'next/server';

const { NextRequest } = require('next/server') as typeof import('next/server');

const mockGetConfig = jest.fn();
const mockGetAvailableApiSites = jest.fn();
const mockSearchFromApi = jest.fn();

jest.mock('@/lib/config', () => ({
  getConfig: (...args: unknown[]) => mockGetConfig(...args),
  getAvailableApiSites: (...args: unknown[]) =>
    mockGetAvailableApiSites(...args),
}));

jest.mock('@/lib/downstream', () => {
  const actual = jest.requireActual('@/lib/downstream');
  return {
    ...actual,
    searchFromApi: (...args: unknown[]) => mockSearchFromApi(...args),
  };
});

const { normalizeDoubanId } =
  require('@/lib/downstream') as typeof import('@/lib/downstream');
const { GET: getHealth } =
  require('@/app/api/health/route') as typeof import('@/app/api/health/route');
const { GET: getLiveSources } =
  require('@/app/api/live/sources/route') as typeof import('@/app/api/live/sources/route');
const { GET: getSuggestions } =
  require('@/app/api/search/suggestions/route') as typeof import('@/app/api/search/suggestions/route');
const { GET: getSearchWs } =
  require('@/app/api/search/ws/route') as typeof import('@/app/api/search/ws/route');
const { config: middlewareConfig } =
  require('@/middleware') as typeof import('@/middleware');

function makeAuthedRequest(url: string, username = 'alice'): NextRequestType {
  const payload = JSON.stringify({
    role: 'user',
    username,
    signature: 'deadbeef',
    timestamp: Date.now(),
  });
  // Next.js RequestCookies decodes the raw Cookie header once, then getAuthInfoFromCookie decodes again.
  const doubleEncoded = encodeURIComponent(encodeURIComponent(payload));
  return new NextRequest(url, {
    headers: {
      Cookie: `auth=${doubleEncoded}`,
    },
  });
}

async function parseSseEvents(
  response: Response
): Promise<Array<Record<string, unknown>>> {
  const text = await response.text();
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data: '))
    .map((block) => JSON.parse(block.slice(6)) as Record<string, unknown>);
}

describe('Selene backend compatibility', () => {
  const originalStorageType = process.env.NEXT_PUBLIC_STORAGE_TYPE;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'upstash';
    mockGetConfig.mockResolvedValue({
      SiteConfig: {
        DisableYellowFilter: false,
      },
      UserConfig: {
        Users: [{ username: 'alice', role: 'user', banned: false }],
      },
    });
    mockGetAvailableApiSites.mockResolvedValue([
      { key: 's1', name: 'Source 1', api: 'https://s1.example.com' },
      { key: 's2', name: 'Source 2', api: 'https://s2.example.com' },
    ]);
  });

  afterAll(() => {
    if (originalStorageType === undefined) {
      delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
    } else {
      process.env.NEXT_PUBLIC_STORAGE_TYPE = originalStorageType;
    }
  });

  describe('GET /api/health & middleware matcher', () => {
    it('returns 200 ok with no-store header', async () => {
      const response = await getHealth();
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      await expect(response.json()).resolves.toEqual({ status: 'ok' });
    });

    it('skips /api/health in middleware while protecting new Selene API routes', () => {
      const matcherRegex = new RegExp(`^${middlewareConfig.matcher[0]}$`);
      expect(matcherRegex.test('/api/health')).toBe(false);
      expect(matcherRegex.test('/api/search/ws')).toBe(true);
      expect(matcherRegex.test('/api/search/suggestions')).toBe(true);
      expect(matcherRegex.test('/api/live/sources')).toBe(true);
    });
  });

  describe('normalizeDoubanId', () => {
    it('normalizes valid integer values and numeric strings', () => {
      expect(normalizeDoubanId(1292052)).toBe(1292052);
      expect(normalizeDoubanId(0)).toBe(0);
      expect(normalizeDoubanId('1292052')).toBe(1292052);
      expect(normalizeDoubanId(' 42 ')).toBe(42);
    });

    it('returns undefined for invalid values', () => {
      expect(normalizeDoubanId('')).toBeUndefined();
      expect(normalizeDoubanId('abc')).toBeUndefined();
      expect(normalizeDoubanId('12.34')).toBeUndefined();
      expect(normalizeDoubanId(null)).toBeUndefined();
      expect(normalizeDoubanId(undefined)).toBeUndefined();
      expect(normalizeDoubanId(-5)).toBeUndefined();
      expect(normalizeDoubanId(3.14)).toBeUndefined();
    });
  });

  describe('GET /api/search/ws', () => {
    it('returns 401 when unauthenticated in upstash mode', async () => {
      const request = new NextRequest('http://localhost/api/search/ws?q=test');
      const response = await getSearchWs(request);
      expect(response.status).toBe(401);
    });

    it('returns 400 when query is empty', async () => {
      const request = makeAuthedRequest('http://localhost/api/search/ws?q=   ');
      const response = await getSearchWs(request);
      expect(response.status).toBe(400);
    });

    it('streams start, filtered source_result, and complete events', async () => {
      mockSearchFromApi.mockImplementation(async (site: { key: string }) => {
        if (site.key === 's1') {
          return [
            {
              id: '1',
              title: 'Valid Movie',
              type_name: '剧情片',
              episodes: [],
            },
            {
              id: '2',
              title: 'Filtered Movie',
              type_name: '伦理片',
              episodes: [],
            },
          ];
        }
        return [
          {
            id: '3',
            title: 'Another Movie',
            type_name: '动作片',
            episodes: [],
          },
        ];
      });

      const request = makeAuthedRequest(
        'http://localhost/api/search/ws?q=movie'
      );
      const response = await getSearchWs(request);

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toContain(
        'text/event-stream'
      );
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();

      const events = await parseSseEvents(response);
      expect(events[0]).toMatchObject({
        type: 'start',
        query: 'movie',
        totalSources: 2,
      });

      const sourceEvents = events.filter((e) => e.type === 'source_result');
      expect(sourceEvents).toHaveLength(2);
      const s1Event = sourceEvents.find((e) => e.source === 's1');
      expect(s1Event?.results).toEqual([
        { id: '1', title: 'Valid Movie', type_name: '剧情片', episodes: [] },
      ]);

      expect(events[events.length - 1]).toMatchObject({
        type: 'complete',
        totalResults: 2,
        completedSources: 2,
      });
    });

    it('completes cleanly when no sources are available', async () => {
      mockGetAvailableApiSites.mockResolvedValue([]);

      const request = makeAuthedRequest(
        'http://localhost/api/search/ws?q=movie'
      );
      const response = await getSearchWs(request);

      expect(response.status).toBe(200);
      const events = await parseSseEvents(response);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        type: 'start',
        query: 'movie',
        totalSources: 0,
      });
      expect(events[1]).toMatchObject({
        type: 'complete',
        totalResults: 0,
        completedSources: 0,
      });
    });

    it('emits source_error when a source fails and still completes', async () => {
      mockSearchFromApi.mockImplementation(async (site: { key: string }) => {
        if (site.key === 's1') {
          throw new Error('upstream boom');
        }
        return [
          {
            id: '9',
            title: 'Recovered Movie',
            type_name: '科幻片',
            episodes: [],
          },
        ];
      });

      const request = makeAuthedRequest(
        'http://localhost/api/search/ws?q=movie'
      );
      const response = await getSearchWs(request);

      const events = await parseSseEvents(response);
      expect(events.find((e) => e.type === 'source_error')).toMatchObject({
        type: 'source_error',
        source: 's1',
        sourceName: 'Source 1',
        error: 'upstream boom',
      });
      expect(events.find((e) => e.type === 'source_result')).toMatchObject({
        type: 'source_result',
        source: 's2',
      });
      expect(events[events.length - 1]).toMatchObject({
        type: 'complete',
        totalResults: 1,
        completedSources: 2,
      });
    });
  });

  describe('GET /api/search/suggestions', () => {
    it('returns 401 when unauthenticated', async () => {
      const request = new NextRequest(
        'http://localhost/api/search/suggestions?q=三体'
      );
      const response = await getSuggestions(request);
      expect(response.status).toBe(401);
    });

    it('returns empty list when query is empty', async () => {
      const request = makeAuthedRequest(
        'http://localhost/api/search/suggestions?q='
      );
      const response = await getSuggestions(request);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ suggestions: [] });
    });

    it('returns sorted suggestions matching Selene SearchSuggestion schema', async () => {
      mockSearchFromApi.mockResolvedValue([
        { title: '我的三体之章北海传', type_name: '国产剧' },
        { title: '三体-第一季', type_name: '科幻剧' },
        { title: '三体动画版', type_name: '动漫' },
        { title: '三体 福利', type_name: '福利片' },
      ]);

      const request = makeAuthedRequest(
        `http://localhost/api/search/suggestions?q=${encodeURIComponent(
          '三体'
        )}`
      );
      const response = await getSuggestions(request);

      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe(
        'private, max-age=300'
      );
      const data = (await response.json()) as {
        suggestions: Array<{ text: string; type: string; score: number }>;
      };
      expect(data.suggestions).toEqual([
        { text: '三体', type: 'exact', score: 2.0 },
        { text: '三体动画版', type: 'related', score: 1.8 },
        { text: '我的三体之章北海传', type: 'related', score: 1.5 },
      ]);
    });
  });

  describe('GET /api/live/sources', () => {
    it('returns 401 when unauthenticated', async () => {
      const request = new NextRequest('http://localhost/api/live/sources');
      const response = await getLiveSources(request);
      expect(response.status).toBe(401);
    });

    it('returns 200 with empty data list when authenticated', async () => {
      const request = makeAuthedRequest('http://localhost/api/live/sources');
      const response = await getLiveSources(request);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe(
        'private, max-age=300'
      );
      await expect(response.json()).resolves.toEqual({
        success: true,
        data: [],
      });
    });
  });
});
