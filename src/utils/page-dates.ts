import pageDates from '../data/page-dates.json';
import { ensureSlash } from '../seo/plan.mjs';
import type { Locale } from './i18n';

export interface PageDateRecord {
  published: string;
  modified: string;
}

const dates = pageDates as Record<string, PageDateRecord>;

export type ArticleKind = 'NewsArticle' | 'Article';

export function pageDatesFor(pathname: string): PageDateRecord | undefined {
  const record = dates[ensureSlash(pathname)];
  if (!record?.published || !record?.modified) return undefined;
  return record;
}

export function articleKindFor(pathname: string): ArticleKind | null {
  const path = ensureSlash(pathname);
  if (/\/news\/[^/]+\/$/.test(path)) return 'NewsArticle';
  if (/\/(?:learn|reference|troubleshooting)\/[^/]+\/$/.test(path)) return 'Article';
  return null;
}

export function inLanguageFor(locale: Locale): string {
  if (locale === 'zh') return 'zh-CN';
  return locale;
}

export function formatPageDate(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const tag = locale === 'zh' ? 'zh-CN' : locale === 'pt' ? 'pt-PT' : 'en-US';
  return new Intl.DateTimeFormat(tag, {
    day: 'numeric',
    month: locale === 'en' ? 'short' : 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}
