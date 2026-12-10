import { createHash } from 'node:crypto';

export interface NewsItem {
  id: string;
  title: string;
  ts: number;
  source: string;
  url?: string;
}

const decode = (text: string): string =>
  text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();

const tag = (block: string, name: string): string => {
  const match = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return match?.[1] ? decode(match[1]) : '';
};

export function parseRss(xml: string, source: string, _now = Date.now()): NewsItem[] {
  const items: NewsItem[] = [];
  for (const match of xml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1] ?? '';
    const title = tag(block, 'title');
    if (!title) continue;
    // Never invent a timestamp: an undated headline must not create a fake ±15m risk window.
    const ts = Date.parse(tag(block, 'pubDate'));
    if (!Number.isFinite(ts)) continue;
    const url = tag(block, 'link') || undefined;
    const id = createHash('sha256').update(`${title}|${ts}`).digest('hex').slice(0, 24);
    items.push({ id, title, ts, source, url });
  }
  return items.sort((a, b) => b.ts - a.ts);
}

export async function fetchNews(
  url: string,
  source: string,
  fetchImpl: typeof fetch = fetch,
  now = Date.now()
): Promise<NewsItem[]> {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`news HTTP ${response.status}`);
  return parseRss(await response.text(), source, now);
}

export class NewsCalendar {
  private items: NewsItem[] = [];

  add(item: NewsItem): void {
    if (!this.items.some((existing) => existing.id === item.id)) this.items.push(item);
    this.items.sort((a, b) => b.ts - a.ts);
  }

  addMany(items: NewsItem[]): void {
    for (const item of items) this.add(item);
  }

  /** True when a timestamp falls inside ±windowMin of any headline. */
  isRisk(ts: number, windowMin = 15): boolean {
    const windowMs = windowMin * 60_000;
    return this.items.some((item) => Math.abs(ts - item.ts) <= windowMs);
  }

  prune(now = Date.now(), keepMs = 86_400_000): void {
    this.items = this.items.filter((item) => now - item.ts <= keepMs);
  }

  list(): NewsItem[] {
    return [...this.items];
  }
}

export type NewsStatus = 'ok' | 'unavailable' | 'unknown';

export interface NewsSource {
  isRisk(ts: number, windowMin?: number): boolean;
  snapshot(): NewsItem[];
  status(): NewsStatus;
}

export interface NewsServiceOptions {
  url: string;
  source?: string;
  refreshMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * A-01: fail-safe news source.
 *
 * If we have never fetched, or the last fetch failed with no cache, `isRisk()` returns
 * true: "we do not know" must block entry instead of pretending there is no news.
 */
export class NewsService implements NewsSource {
  private readonly calendar = new NewsCalendar();
  private lastStatus: NewsStatus = 'unknown';
  private lastFetchAt = 0;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly source: string;
  private readonly url: string;

  constructor(options: NewsServiceOptions) {
    this.url = options.url.trim();
    this.source = options.source ?? 'rss';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async refresh(): Promise<NewsStatus> {
    if (!this.url) {
      this.lastStatus = 'unknown';
      this.lastFetchAt = this.now();
      return this.lastStatus;
    }
    try {
      const items = await fetchNews(this.url, this.source, this.fetchImpl, this.now());
      this.calendar.addMany(items);
      this.calendar.prune(this.now());
      this.lastStatus = 'ok';
    } catch {
      // No cache means "unknown"; cached headlines are stale but still a known risk set.
      this.lastStatus = this.calendar.list().length > 0 ? 'unavailable' : 'unknown';
    }
    this.lastFetchAt = this.now();
    return this.lastStatus;
  }

  isRisk(ts: number, windowMin = 15): boolean {
    if (this.lastStatus !== 'ok') return true;
    return this.calendar.isRisk(ts, windowMin);
  }

  snapshot(): NewsItem[] {
    return this.calendar.list();
  }

  status(): NewsStatus {
    return this.lastStatus;
  }

  lastFetch(): number {
    return this.lastFetchAt;
  }
}
