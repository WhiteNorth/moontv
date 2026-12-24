/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { DoubanItem, DoubanResult } from './types';
import { getDoubanProxyUrl } from './utils';

interface DoubanCategoriesParams {
  kind: 'tv' | 'movie';
  category: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}

interface DoubanCategoryApiResponse {
  total: number;
  items?: Array<{
    id: string;
    title: string;
    card_subtitle?: string;
    pic?: {
      large?: string;
      normal?: string;
    };
    rating?: {
      value?: number;
    };
  }>;
}

interface DoubanListApiResponse {
  total: number;
  subjects?: Array<{
    id: string;
    title: string;
    card_subtitle?: string;
    cover?: string;
    rate?: string;
  }>;
}

interface DoubanRecommandApiResponse {
  total: number;
  items?: Array<{
    id: string;
    title: string;
    year: string;
    type: string;
    pic?: {
      large?: string;
      normal?: string;
    };
    rating?: {
      value?: number;
    };
  }>;
}

const REQUEST_TIMEOUT_MS = 10000;

function normalizePosterUrl(url?: string): string {
  return (url || '').replace(/^http:/i, 'https:');
}

function buildClientFallbackUrls(doubanUrl: string): string[] {
  try {
    const parsed = new URL(doubanUrl);
    const hostname = parsed.hostname.toLowerCase();

    let mirrorHosts: string[] = [];
    if (hostname === 'm.douban.com') {
      mirrorHosts = ['m.douban.cmliussss.com', 'm.douban.cmliussss.net'];
    } else if (hostname === 'movie.douban.com') {
      mirrorHosts = [
        'movie.douban.cmliussss.com',
        'movie.douban.cmliussss.net',
      ];
    }

    return mirrorHosts.map((host) => {
      const candidate = new URL(doubanUrl);
      candidate.hostname = host;
      return candidate.toString();
    });
  } catch {
    return [];
  }
}

function emitDoubanError(message: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('globalError', {
        detail: { message },
      })
    );
  }
}

/**
 * 浏览器端带超时的 fetch 请求（不发送禁止修改的请求头以确保 CORS 正常）
 */
async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
      },
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchJsonWithCandidates<T>(urls: string[]): Promise<T> {
  let lastError: unknown = new Error('获取豆瓣数据失败');

  for (const url of urls) {
    try {
      const response = await fetchWithTimeout(url);
      if (!response.ok) {
        throw new Error(`HTTP error! Status: ${response.status}`);
      }
      const data = await response.json();
      if (!data || typeof data !== 'object') {
        throw new Error('Invalid JSON response');
      }
      return data as T;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(String(lastError || '获取豆瓣数据失败'));
}

async function fetchServerDoubanApi(apiUrl: string): Promise<DoubanResult> {
  const response = await fetchWithTimeout(apiUrl);
  if (!response.ok) {
    throw new Error(`HTTP error! Status: ${response.status}`);
  }
  const data = (await response.json()) as DoubanResult;
  if (!data || data.code !== 200 || !Array.isArray(data.list)) {
    throw new Error(data?.message || '服务端返回异常');
  }
  return data;
}

/**
 * 检查是否应该使用客户端自定义代理获取豆瓣数据
 */
export function shouldUseDoubanClient(): boolean {
  return getDoubanProxyUrl() !== null;
}

function buildCategoriesTarget(params: DoubanCategoriesParams): string {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;
  const query = new URLSearchParams({
    start: String(pageStart),
    limit: String(pageLimit),
    category,
    type,
  });
  return `https://m.douban.com/rexxar/api/v2/subject/recent_hot/${kind}?${query.toString()}`;
}

function mapCategoriesResponse(
  doubanData: DoubanCategoryApiResponse
): DoubanResult {
  const list: DoubanItem[] = (doubanData.items || []).map((item) => ({
    id: item.id,
    title: item.title,
    poster: normalizePosterUrl(item.pic?.normal || item.pic?.large),
    rate: item.rating?.value ? Number(item.rating.value).toFixed(1) : '',
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
  }));

  return {
    code: 200,
    message: '获取成功',
    list,
  };
}

/**
 * 浏览器端豆瓣分类数据获取函数
 */
export async function fetchDoubanCategories(
  params: DoubanCategoriesParams,
  useMirrorFallback = false
): Promise<DoubanResult> {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;

  if (!['tv', 'movie'].includes(kind)) {
    throw new Error('kind 参数必须是 tv 或 movie');
  }

  if (!category || !type) {
    throw new Error('category 和 type 参数不能为空');
  }

  if (pageLimit < 1 || pageLimit > 100) {
    throw new Error('pageLimit 必须在 1-100 之间');
  }

  if (pageStart < 0) {
    throw new Error('pageStart 不能小于 0');
  }

  const target = buildCategoriesTarget(params);
  const proxyUrl = useMirrorFallback ? null : getDoubanProxyUrl();
  const candidates = proxyUrl
    ? [`${proxyUrl}${encodeURIComponent(target)}`]
    : buildClientFallbackUrls(target);

  const doubanData = await fetchJsonWithCandidates<DoubanCategoryApiResponse>(
    candidates
  );
  return mapCategoriesResponse(doubanData);
}

/**
 * 统一的豆瓣分类数据获取函数
 * 自定义代理开启时：自定义代理 -> 服务端 API -> 镜像 CDN
 * 默认情况：服务端 API -> 镜像 CDN
 */
export async function getDoubanCategories(
  params: DoubanCategoriesParams
): Promise<DoubanResult> {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;
  const apiQuery = new URLSearchParams({
    kind,
    category,
    type,
    limit: String(pageLimit),
    start: String(pageStart),
  });
  const apiUrl = `/api/douban/categories?${apiQuery.toString()}`;

  try {
    if (shouldUseDoubanClient()) {
      try {
        return await fetchDoubanCategories(params, false);
      } catch (proxyError) {
        console.warn('自定义豆瓣代理失败，尝试服务端接口:', proxyError);
      }
    }

    try {
      return await fetchServerDoubanApi(apiUrl);
    } catch (serverError) {
      console.warn('服务端豆瓣分类接口失败，切换镜像 CDN:', serverError);
      return await fetchDoubanCategories(params, true);
    }
  } catch (error) {
    emitDoubanError('获取豆瓣分类数据失败');
    throw new Error(`获取豆瓣分类数据失败: ${(error as Error).message}`);
  }
}

interface DoubanListParams {
  tag: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}

function buildListTarget(params: DoubanListParams): string {
  const { tag, type, pageLimit = 20, pageStart = 0 } = params;
  const query = new URLSearchParams({
    type,
    tag,
    sort: 'recommend',
    page_limit: String(pageLimit),
    page_start: String(pageStart),
  });
  return `https://movie.douban.com/j/search_subjects?${query.toString()}`;
}

function mapListResponse(doubanData: DoubanListApiResponse): DoubanResult {
  const list: DoubanItem[] = (doubanData.subjects || []).map((item) => ({
    id: item.id,
    title: item.title,
    poster: normalizePosterUrl(item.cover),
    rate: item.rate || '',
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
  }));

  return {
    code: 200,
    message: '获取成功',
    list,
  };
}

export async function getDoubanList(
  params: DoubanListParams
): Promise<DoubanResult> {
  const { tag, type, pageLimit = 20, pageStart = 0 } = params;
  const apiQuery = new URLSearchParams({
    tag,
    type,
    pageSize: String(pageLimit),
    pageStart: String(pageStart),
  });
  const apiUrl = `/api/douban?${apiQuery.toString()}`;

  try {
    if (shouldUseDoubanClient()) {
      try {
        return await fetchDoubanList(params, false);
      } catch (proxyError) {
        console.warn('自定义豆瓣代理失败，尝试服务端接口:', proxyError);
      }
    }

    try {
      return await fetchServerDoubanApi(apiUrl);
    } catch (serverError) {
      console.warn('服务端豆瓣列表接口失败，切换镜像 CDN:', serverError);
      return await fetchDoubanList(params, true);
    }
  } catch (error) {
    emitDoubanError('获取豆瓣列表数据失败');
    throw new Error(`获取豆瓣列表数据失败: ${(error as Error).message}`);
  }
}

export async function fetchDoubanList(
  params: DoubanListParams,
  useMirrorFallback = false
): Promise<DoubanResult> {
  const { tag, type, pageLimit = 20, pageStart = 0 } = params;

  if (!tag || !type) {
    throw new Error('tag 和 type 参数不能为空');
  }

  if (!['tv', 'movie'].includes(type)) {
    throw new Error('type 参数必须是 tv 或 movie');
  }

  if (pageLimit < 1 || pageLimit > 100) {
    throw new Error('pageLimit 必须在 1-100 之间');
  }

  if (pageStart < 0) {
    throw new Error('pageStart 不能小于 0');
  }

  const target = buildListTarget(params);
  const proxyUrl = useMirrorFallback ? null : getDoubanProxyUrl();
  const candidates = proxyUrl
    ? [`${proxyUrl}${encodeURIComponent(target)}`]
    : buildClientFallbackUrls(target);

  const doubanData = await fetchJsonWithCandidates<DoubanListApiResponse>(
    candidates
  );
  return mapListResponse(doubanData);
}

interface DoubanRecommandsParams {
  kind: 'tv' | 'movie';
  pageLimit?: number;
  pageStart?: number;
  category?: string;
  format?: string;
  region?: string;
  year?: string;
  platform?: string;
  sort?: string;
}

export async function getDoubanRecommands(
  params: DoubanRecommandsParams
): Promise<DoubanResult> {
  const {
    kind,
    pageLimit = 20,
    pageStart = 0,
    category,
    format,
    region,
    year,
    platform,
    sort,
  } = params;

  const apiQuery = new URLSearchParams({
    kind,
    limit: String(pageLimit),
    start: String(pageStart),
  });
  if (category) apiQuery.set('category', category);
  if (format) apiQuery.set('format', format);
  if (region) apiQuery.set('region', region);
  if (year) apiQuery.set('year', year);
  if (platform) apiQuery.set('platform', platform);
  if (sort) apiQuery.set('sort', sort);

  const apiUrl = `/api/douban/recommands?${apiQuery.toString()}`;

  try {
    if (shouldUseDoubanClient()) {
      try {
        return await fetchDoubanRecommands(params, false);
      } catch (proxyError) {
        console.warn('自定义豆瓣代理失败，尝试服务端接口:', proxyError);
      }
    }

    try {
      return await fetchServerDoubanApi(apiUrl);
    } catch (serverError) {
      console.warn('服务端豆瓣推荐接口失败，切换镜像 CDN:', serverError);
      return await fetchDoubanRecommands(params, true);
    }
  } catch (error) {
    emitDoubanError('获取豆瓣推荐数据失败');
    throw new Error(`获取豆瓣推荐数据失败: ${(error as Error).message}`);
  }
}

async function fetchDoubanRecommands(
  params: DoubanRecommandsParams,
  useMirrorFallback = false
): Promise<DoubanResult> {
  const { kind, pageLimit = 20, pageStart = 0 } = params;
  let { category, format, region, year, platform, sort } = params;
  if (!category || category === 'all') category = '';
  if (!format || format === 'all') format = '';
  if (!region || region === 'all') region = '';
  if (!year || year === 'all') year = '';
  if (!platform || platform === 'all') platform = '';
  if (!sort || sort === 'T') sort = '';

  const selectedCategories = { 类型: category } as any;
  if (format) {
    selectedCategories['形式'] = format;
  }
  if (region) {
    selectedCategories['地区'] = region;
  }

  const tags = [] as Array<string>;
  if (category) {
    tags.push(category);
  }
  if (!category && format) {
    tags.push(format);
  }
  if (region) {
    tags.push(region);
  }
  if (year) {
    tags.push(year);
  }
  if (platform) {
    tags.push(platform);
  }

  const baseUrl = `https://m.douban.com/rexxar/api/v2/${kind}/recommend`;
  const reqParams = new URLSearchParams();
  reqParams.append('refresh', '0');
  reqParams.append('start', pageStart.toString());
  reqParams.append('count', pageLimit.toString());
  reqParams.append('selected_categories', JSON.stringify(selectedCategories));
  reqParams.append('uncollect', 'false');
  reqParams.append('score_range', '0,10');
  reqParams.append('tags', tags.join(','));
  if (sort) {
    reqParams.append('sort', sort);
  }

  const target = `${baseUrl}?${reqParams.toString()}`;
  const proxyUrl = useMirrorFallback ? null : getDoubanProxyUrl();
  const candidates = proxyUrl
    ? [`${proxyUrl}${encodeURIComponent(target)}`]
    : buildClientFallbackUrls(target);

  const doubanData = await fetchJsonWithCandidates<DoubanRecommandApiResponse>(
    candidates
  );
  const list: DoubanItem[] = (doubanData.items || [])
    .filter((item) => item.type == 'movie' || item.type == 'tv')
    .map((item) => ({
      id: item.id,
      title: item.title,
      poster: normalizePosterUrl(item.pic?.normal || item.pic?.large),
      rate: item.rating?.value ? Number(item.rating.value).toFixed(1) : '',
      year: item.year,
    }));

  return {
    code: 200,
    message: '获取成功',
    list,
  };
}
