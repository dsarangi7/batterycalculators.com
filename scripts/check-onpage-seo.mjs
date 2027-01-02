#!/usr/bin/env node
/**
 * Fail if any built HTML page has on-page SEO issues:
 * - EN/PT <title> longer than 60 characters
 * - meta description longer than 160 characters
 * - more or fewer than one H1
 * - skipped heading levels (for example H2 followed by H4)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist/client');
const LAYOUT_DEFAULT_DESCRIPTION =
  'Free online calculators for battery system sizing, runtime, C-rate, DC cable loss, voltage drop, BESS ROI, and state of health estimation.';

function walkHtml(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walkHtml(path, files);
    else if (name.endsWith('.html')) files.push(path);
  }
  return files;
}

function decode(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function pageUrl(file) {
  const rel = '/' + relative(DIST, file).replaceAll('\\', '/');
  if (rel.endsWith('/index.html')) {
    const url = rel.slice(0, -'index.html'.length);
    return url === '//' ? '/' : url;
  }
  return rel;
}

function localeFor(url) {
  if (url === '/zh' || url.startsWith('/zh/')) return 'zh';
  if (url === '/pt' || url.startsWith('/pt/')) return 'pt';
  return 'en';
}

function attrValue(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  if (!match) return '';
  return decode(match[1] ?? match[2] ?? '');
}

function extractTitle(html) {
  const match = html.match(/<title>([\s\S]*?)<\/title>/i);
  return match ? decode(match[1].replace(/\s+/g, ' ').trim()) : '';
}

function extractMeta(html, predicate) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    if (predicate(tag)) return attrValue(tag, 'content').trim();
  }
  return '';
}

function extractDescription(html) {
  return extractMeta(html, (tag) => attrValue(tag, 'name').toLowerCase() === 'description');
}

function extractHeadings(html) {
  const withoutScripts = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');
  const headings = [];
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let match;
  while ((match = re.exec(withoutScripts))) {
    const text = decode(match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    headings.push({ level: Number(match[1]), text });
  }
  return headings;
}

export function auditBuiltPages(distDir = DIST) {
  const files = walkHtml(distDir);
  const issues = [];

  for (const file of files) {
    const url = pageUrl(file);
    const html = readFileSync(file, 'utf8');
    const locale = localeFor(url);
    const title = extractTitle(html);
    const description = extractDescription(html);
    const headings = extractHeadings(html);

    if (!title) issues.push({ url, rule: 'missing-title', detail: 'Page has no <title>' });
    if (!description) issues.push({ url, rule: 'missing-description', detail: 'Page has no meta description' });
    if (description === LAYOUT_DEFAULT_DESCRIPTION) {
      issues.push({
        url,
        rule: 'default-description',
        detail: 'Page fell back to the Layout default meta description',
      });
    }

    if ((locale === 'en' || locale === 'pt') && title.length > 60) {
      issues.push({
        url,
        rule: 'title-length',
        detail: `Title is ${title.length} characters (limit 60): ${title}`,
      });
    }

    if (description.length > 160) {
      issues.push({
        url,
        rule: 'description-length',
        detail: `Meta description is ${description.length} characters (limit 160)`,
      });
    }

    const h1s = headings.filter((heading) => heading.level === 1);
    if (h1s.length !== 1) {
      issues.push({
        url,
        rule: 'h1-count',
        detail: `Expected exactly one H1, found ${h1s.length}`,
      });
    }

    let previous = 0;
    for (const heading of headings) {
      if (previous && heading.level > previous + 1) {
        issues.push({
          url,
          rule: 'heading-skip',
          detail: `H${previous} jumps to H${heading.level} (${heading.text || 'untitled'})`,
        });
      }
      previous = heading.level;
    }
  }

  return { pages: files.length, issues };
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  try {
    statSync(DIST);
  } catch {
    console.error('dist/client is missing. Run npm run build before the on-page SEO check.');
    process.exit(1);
  }
  const { pages, issues } = auditBuiltPages();
  if (issues.length) {
    console.error(`On-page SEO check failed for ${issues.length} issue(s) across ${pages} pages:`);
    for (const issue of issues) {
      console.error(`- ${issue.url} [${issue.rule}] ${issue.detail}`);
    }
    process.exit(1);
  }
  console.log(`On-page SEO check passed for ${pages} built pages.`);
}
