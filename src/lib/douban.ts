const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 8000;

function buildDoubanApiCandidates(url: string): string[] {
  try {
    const parsed = new URL(url);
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

    if (mirrorHosts.length === 0) {
      return [url];
    }

    return [
      url,
      ...mirrorHosts.map((host) => {
        const candidate = new URL(url);
        candidate.hostname = host;
        return candidate.toString();
      }),
    ];
  } catch {
    return [url];
  }
}

function isDoubanErrorPayload(data: unknown): boolean {
  if (!data || typeof data !== 'object') {
    return true;
  }

  const record = data as Record<string, unknown>;
  const hasList = Array.isArray(record.items) || Array.isArray(record.subjects);
  return !hasList && typeof record.code === 'number' && record.code !== 200;
}

/**
 * 通用的豆瓣数据获取函数（带镜像源回退）
 * @param url 请求的URL
 * @returns Promise<T> 返回指定类型的数据
 */
export async function fetchDoubanData<T>(url: string): Promise<T> {
  const candidates = buildDoubanApiCandidates(url);
  let lastError: unknown = new Error('获取豆瓣数据失败');

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(candidate, {
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Referer: 'https://movie.douban.com/',
          Accept: 'application/json, text/plain, */*',
          Origin: 'https://movie.douban.com',
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP error! Status: ${response.status}`);
      }

      const text = await response.text();
      const data = JSON.parse(text);

      if (isDoubanErrorPayload(data)) {
        throw new Error(`Douban API error payload from ${candidate}`);
      }

      return data as T;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(String(lastError || '获取豆瓣数据失败'));
}

/**
 * 获取豆瓣 HTML 页面（用于 Top250 解析，带镜像源回退）
 */
export async function fetchDoubanHtml(url: string): Promise<string> {
  const candidates = buildDoubanApiCandidates(url);
  let lastError: unknown = new Error('获取豆瓣页面失败');

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(candidate, {
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Referer: 'https://movie.douban.com/',
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP error! Status: ${response.status}`);
      }

      const html = await response.text();
      if (!html.includes('class="item"')) {
        throw new Error(`Invalid Douban HTML payload from ${candidate}`);
      }

      return html;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(String(lastError || '获取豆瓣页面失败'));
}
