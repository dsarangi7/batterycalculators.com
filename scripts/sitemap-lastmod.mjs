import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectPublishedPaths } from './collect-published-paths.mjs';
import { ensureSlash, fileToRoute } from '../src/seo/plan.mjs';

const MANIFEST_PATH = 'src/data/page-dates.json';
const IGNORE_PATH = 'src/data/date-ignore-commits.txt';
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const PAGE_ROOT = 'src/pages';

/**
 * @param {unknown} error
 * @returns {string}
 */
function gitErrorText(error) {
  let message = error instanceof Error ? error.message : String(error);
  const stderr = error && typeof error === 'object' && 'stderr' in error && error.stderr ? String(error.stderr).trim() : '';
  if (stderr && !message.includes(stderr)) message = `${message}\n${stderr}`;
  return message
    .replace(/https?:\/\/[^/\s@]+@/gi, 'https://')
    .replace(/x-access-token:[^\s@]+/gi, 'x-access-token:redacted')
    .slice(0, 500);
}

/**
 * @param {readonly string[]} args
 * @param {string} cwd
 * @returns {string}
 */
function runGit(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // Keep git's stderr in the thrown error. A failed fetch can echo a
    // credentialed remote URL, and that must not be copied into the build log.
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
    },
  });
}

/**
 * @param {string} cwd
 * @param {(args: readonly string[], cwd: string) => string} run
 */
function readShallow(cwd, run) {
  return run(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true';
}

/**
 * Depth-1 clones have no parent. `git log --name-only` then lists every file
 * under `src/pages` as added by HEAD, and every sitemap URL inherits that one
 * committer time. Fetch the missing history before lastmod is read. If the
 * history cannot be fetched, fail. Never stamp URLs from HEAD or the build clock.
 *
 * @param {string} [cwd]
 * @param {(args: readonly string[], cwd: string) => string} [run]
 */
export function ensurePageHistory(cwd = process.cwd(), run = runGit) {
  let shallow = false;
  try {
    shallow = readShallow(cwd, run);
  } catch (error) {
    throw new Error(
      `sitemap lastmod: git history for ${PAGE_ROOT} is unavailable (${gitErrorText(error)}). Refusing to stamp sitemap URLs from HEAD or the build clock.`,
    );
  }
  if (!shallow) return;

  /** @type {string} */
  let remote = '';
  try {
    const names = run(['remote'], cwd)
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean);
    remote = names.includes('origin') ? 'origin' : names[0] || '';
  } catch (error) {
    throw new Error(
      `sitemap lastmod: checkout is shallow and full git history for ${PAGE_ROOT} could not be fetched (${gitErrorText(error)}). Refusing to stamp every URL with HEAD.`,
    );
  }
  if (!remote) {
    throw new Error(
      `sitemap lastmod: checkout is shallow and has no git remote to fetch full history for ${PAGE_ROOT}. Refusing to stamp every URL with HEAD.`,
    );
  }

  console.log(`sitemap lastmod: shallow checkout; fetching full history for ${PAGE_ROOT} from ${remote}`);
  /** @type {unknown} */
  let fetchError;
  try {
    run(['fetch', '--unshallow', remote], cwd);
  } catch (error) {
    fetchError = error;
  }

  let stillShallow = true;
  try {
    stillShallow = readShallow(cwd, run);
  } catch (error) {
    fetchError = fetchError || error;
    stillShallow = true;
  }
  if (stillShallow) {
    const detail = fetchError ? ` (${gitErrorText(fetchError)})` : '';
    throw new Error(
      `sitemap lastmod: checkout is shallow and full git history for ${PAGE_ROOT} could not be fetched${detail}. Refusing to stamp every URL with HEAD.`,
    );
  }
}

/**
 * A single distinct lastmod means the history does not record per-page commits
 * (a depth-1 checkout, or a repository with only one commit). Publishing that
 * map would stamp every URL with HEAD.
 *
 * @param {ReadonlyMap<string, string>} byRoute
 */
export function assertDistinctLastmods(byRoute) {
  const distinct = new Set(byRoute.values()).size;
  if (distinct > 1) return;
  throw new Error(
    `sitemap lastmod: expected more than one distinct lastmod for ${PAGE_ROOT}, found ${distinct}. A single date means this checkout does not have per-page history. Refusing to publish a sitemap stamped with one commit.`,
  );
}

/**
 * A commit does not change page dates when its subject contains `[no-date]`
 * or its SHA is listed in `src/data/date-ignore-commits.txt`.
 * Prefixes shorter than 7 characters are ignored so a typo cannot match everything.
 * @param {string} sha
 * @param {string} subject
 * @param {ReadonlySet<string>} ignoredShas lowercase SHAs or prefixes
 */
export function isIgnoredCommit(sha, subject, ignoredShas) {
  if (/\[no-date\]/i.test(subject || '')) return true;
  const id = String(sha || '').toLowerCase();
  if (!id || !ignoredShas) return false;
  for (const item of ignoredShas) {
    if (!item) continue;
    if (id === item) return true;
    if (item.length >= 7 && id.startsWith(item)) return true;
  }
  return false;
}

/**
 * @param {string} text
 * @returns {Set<string>}
 */
export function readIgnoredShas(text) {
  /** @type {Set<string>} */
  const shas = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim().toLowerCase();
    if (line) shas.add(line);
  }
  return shas;
}

/**
 * @param {string} value
 * @returns {string}
 */
function toIsoInstant(value) {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return '';
  return new Date(time).toISOString();
}

/**
 * @param {string} day YYYY-MM-DD
 * @returns {string}
 */
function dayToIso(day) {
  return `${day}T00:00:00.000Z`;
}

/**
 * Newest-first `git log --format=%H%x09%cI%x09%s --name-only`.
 * @param {string} text
 * @returns {Array<{ sha: string, date: string, subject: string, files: string[] }>}
 */
export function parseCommitLog(text) {
  /** @type {Array<{ sha: string, date: string, subject: string, files: string[] }>} */
  const commits = [];
  /** @type {{ sha: string, date: string, subject: string, files: string[] } | null} */
  let current = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const first = line.indexOf('\t');
    const second = first === -1 ? -1 : line.indexOf('\t', first + 1);
    if (first > 0 && second > first && /^\d{4}-\d{2}-\d{2}T/.test(line.slice(first + 1, second))) {
      const date = toIsoInstant(line.slice(first + 1, second));
      current = date
        ? { sha: line.slice(0, first), date, subject: line.slice(second + 1), files: [] }
        : null;
      if (current) commits.push(current);
      continue;
    }
    if (!current) continue;
    current.files.push(line.replaceAll('\\', '/'));
  }
  return commits;
}

/**
 * `record.published` is the first non-ignored commit that added the page (when it went live).
 * A news `publishDate` is the edition date in the file, not a substitute for go-live.
 * datePublished is the later of those two. `lastUpdated`, when later than the last
 * content commit, wins over that commit. dateModified is never earlier than datePublished.
 * Neither value is the build clock.
 * @param {{ published: string, modified: string }} record
 * @param {string} fileText
 * @returns {{ published: string, modified: string, raised: boolean }}
 */
export function applyContentDates(record, fileText) {
  const publish = String(fileText || '').match(/const\s+publishDate\s*=\s*["'](\d{4}-\d{2}-\d{2})["']/)?.[1];
  const updated = String(fileText || '').match(/const\s+lastUpdated\s*=\s*["'](\d{4}-\d{2}-\d{2})["']/)?.[1];
  let published = record.published;
  let modified = record.modified;
  const gitModified = modified;
  if (publish && Date.parse(dayToIso(publish)) > Date.parse(published)) published = dayToIso(publish);
  if (updated && Date.parse(dayToIso(updated)) > Date.parse(modified)) modified = dayToIso(updated);
  if (Date.parse(modified) < Date.parse(published)) modified = published;
  return { published, modified, raised: modified !== gitModified };
}

/**
 * Newest-first add commits. The first time a path appears is when the current
 * file went live, including an add that later commits only reformatted.
 * @param {readonly { sha: string, date: string, subject: string, files: string[] }[]} commits
 * @returns {Map<string, string>}
 */
export function firstAddDates(commits) {
  /** @type {Map<string, string>} */
  const added = new Map();
  for (const commit of commits) {
    for (const file of commit.files) {
      if (!added.has(file)) added.set(file, commit.date);
    }
  }
  return added;
}

/**
 * @param {readonly { sha: string, date: string, subject: string, files: string[] }[]} commits newest first
 * @param {readonly string[]} files repo-relative page paths
 * @param {ReadonlySet<string>} ignoredShas
 * @param {ReadonlyMap<string, string>} fileTexts
 * @param {ReadonlyMap<string, string>} [addDates] file → go-live commit
 * @returns {Map<string, { published: string, modified: string }>}
 */
export function pageDatesFromCommits(commits, files, ignoredShas, fileTexts, addDates = new Map()) {
  const wanted = new Set(files.map((file) => file.replaceAll('\\', '/')));
  /** @type {Map<string, { published: string, modified: string }>} */
  const byFile = new Map();
  for (const commit of commits) {
    if (isIgnoredCommit(commit.sha, commit.subject, ignoredShas)) continue;
    for (const file of commit.files) {
      if (!wanted.has(file)) continue;
      const prev = byFile.get(file);
      if (!prev) byFile.set(file, { published: commit.date, modified: commit.date });
      else prev.published = commit.date;
    }
  }

  /** @type {Map<string, { published: string, modified: string }>} */
  const byRoute = new Map();
  for (const [file, rec] of byFile) {
    const route = fileToRoute(file);
    if (!route) continue;
    const dated = applyContentDates(
      { published: addDates.get(file) || rec.published, modified: rec.modified },
      fileTexts.get(file) || '',
    );
    const existing = byRoute.get(route);
    if (!existing) {
      byRoute.set(route, { published: dated.published, modified: dated.modified });
      continue;
    }
    const published = Date.parse(dated.published) < Date.parse(existing.published) ? dated.published : existing.published;
    let modified = Date.parse(dated.modified) > Date.parse(existing.modified) ? dated.modified : existing.modified;
    if (Date.parse(modified) < Date.parse(published)) modified = published;
    byRoute.set(route, { published, modified });
  }
  return byRoute;
}

/**
 * Page source path → newest committer date, as a UTC ISO string.
 * `git log` is newest-first, so the first time a path appears is its lastmod.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseGitNameLog(text) {
  /** @type {Map<string, string>} */
  const dates = new Map();
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^\d{4}-\d{2}-\d{2}T/.test(line)) {
      const time = Date.parse(line);
      current = Number.isNaN(time) ? '' : new Date(time).toISOString();
      continue;
    }
    if (!current) continue;
    const file = line.replaceAll('\\', '/');
    if (dates.has(file)) continue;
    dates.set(file, current);
  }
  return dates;
}

/**
 * @param {readonly string[]} files repo-relative page paths
 * @param {ReadonlyMap<string, string>} dates
 * @returns {Map<string, string>} trailing-slash route → lastmod
 */
export function routesFromPageFiles(files, dates) {
  /** @type {Map<string, string>} */
  const byRoute = new Map();
  for (const file of files) {
    const route = fileToRoute(file);
    if (!route) continue;
    const date = dates.get(file.replaceAll('\\', '/'));
    if (!date) continue;
    const prev = byRoute.get(route);
    if (!prev || Date.parse(date) > Date.parse(prev)) byRoute.set(route, date);
  }
  return byRoute;
}

/**
 * @param {string} url absolute sitemap URL
 * @param {ReadonlyMap<string, string>} byRoute
 * @returns {string | undefined}
 */
export function lastmodForUrl(url, byRoute) {
  try {
    return byRoute.get(ensureSlash(new URL(url).pathname));
  } catch {
    return undefined;
  }
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listAstroFiles(dir) {
  /** @type {string[]} */
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...listAstroFiles(path));
    else if (name.endsWith('.astro')) files.push(path);
  }
  return files;
}

/**
 * @param {string} cwd
 * @returns {Set<string>}
 */
function ignoredShasIn(cwd) {
  const path = join(cwd, IGNORE_PATH);
  if (!existsSync(path)) return new Set();
  return readIgnoredShas(readFileSync(path, 'utf8'));
}

/**
 * Published and modified dates from full git history.
 * `[no-date]` commits and `src/data/date-ignore-commits.txt` are skipped.
 * News datePublished is the later of the first live commit and `publishDate`.
 * A shallow checkout is
 * unshallowed first. This is the local generator. The production build does
 * not call it: Cloudflare's shallow checkout must not be asked for dates.
 *
 * @param {string} [cwd]
 * @param {(args: readonly string[], cwd: string) => string} [run]
 * @returns {Map<string, { published: string, modified: string }>}
 */
export function loadPageDateRecords(cwd = process.cwd(), run = runGit) {
  ensurePageHistory(cwd, run);
  const files = listAstroFiles(join(cwd, PAGE_ROOT)).map((file) => relative(cwd, file).split(sep).join('/'));
  let log = '';
  let addLog = '';
  try {
    log = run(['log', '--format=%H%x09%cI%x09%s', '--name-only', '--', PAGE_ROOT], cwd);
    addLog = run(['log', '--diff-filter=A', '--format=%H%x09%cI%x09%s', '--name-only', '--', PAGE_ROOT], cwd);
  } catch (error) {
    throw new Error(
      `sitemap lastmod: git history for ${PAGE_ROOT} is unavailable (${gitErrorText(error)}). Refusing to stamp sitemap URLs from HEAD or the build clock.`,
    );
  }
  /** @type {Map<string, string>} */
  const fileTexts = new Map();
  for (const file of files) fileTexts.set(file, readFileSync(join(cwd, file), 'utf8'));
  const byRoute = pageDatesFromCommits(
    parseCommitLog(log),
    files,
    ignoredShasIn(cwd),
    fileTexts,
    firstAddDates(parseCommitLog(addLog)),
  );
  if (byRoute.size === 0) {
    throw new Error(`sitemap lastmod: git history for ${PAGE_ROOT} did not match any pages`);
  }
  const missing = files.map((file) => fileToRoute(file)).filter((route) => route && !byRoute.has(route));
  if (missing.length > 0) {
    throw new Error(
      `page dates: no content commit for ${missing.slice(0, 8).join(', ')}. Refusing to stamp dates from HEAD or the build clock.`,
    );
  }
  assertDistinctLastmods(new Map([...byRoute].map(([route, rec]) => [route, rec.modified])));
  return byRoute;
}

/**
 * Last content-commit date of each page. Same rules as {@link loadPageDateRecords}.
 * @param {string} [cwd]
 * @param {(args: readonly string[], cwd: string) => string} [run]
 * @returns {Map<string, string>}
 */
export function loadPageLastmods(cwd = process.cwd(), run = runGit) {
  const records = loadPageDateRecords(cwd, run);
  const byRoute = new Map([...records].map(([route, rec]) => [route, rec.modified]));
  const distinct = new Set(byRoute.values()).size;
  console.log(`sitemap lastmod: ${byRoute.size} routes, ${distinct} distinct dates`);
  return byRoute;
}

/**
 * @param {unknown} value
 * @returns {value is { published: string, modified: string }}
 */
function isDateRecord(value) {
  if (!value || typeof value !== 'object') return false;
  const record = /** @type {{ published?: unknown, modified?: unknown }} */ (value);
  return typeof record.published === 'string' && typeof record.modified === 'string'
    && ISO_INSTANT.test(record.published) && ISO_INSTANT.test(record.modified)
    && !Number.isNaN(Date.parse(record.published)) && !Number.isNaN(Date.parse(record.modified));
}

/**
 * Dates committed in `src/data/page-dates.json`. Does not read git and does not
 * invent a timestamp. A missing file, a bad entry, or `dateModified` earlier
 * than `datePublished` fails the build.
 * @param {string} [cwd]
 * @returns {Map<string, { published: string, modified: string }>}
 */
export function loadCommittedPageDates(cwd = process.cwd()) {
  const path = join(cwd, MANIFEST_PATH);
  if (!existsSync(path)) {
    throw new Error(
      `page dates: ${MANIFEST_PATH} is missing. Refusing to stamp sitemap URLs from HEAD or the build clock.`,
    );
  }
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `page dates: ${MANIFEST_PATH} is not valid JSON (${gitErrorText(error)}). Refusing to stamp sitemap URLs from HEAD or the build clock.`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`page dates: ${MANIFEST_PATH} must be an object of routes. Refusing to use the build clock.`);
  }
  /** @type {Map<string, { published: string, modified: string }>} */
  const byRoute = new Map();
  for (const [route, value] of Object.entries(parsed)) {
    const key = ensureSlash(route);
    if (!isDateRecord(value)) {
      throw new Error(
        `page dates: ${key} has no valid published and modified dates. Refusing to use the build clock.`,
      );
    }
    if (Date.parse(value.modified) < Date.parse(value.published)) {
      throw new Error(`page dates: ${key} dateModified is earlier than datePublished.`);
    }
    byRoute.set(key, { published: value.published, modified: value.modified });
  }
  if (byRoute.size === 0) {
    throw new Error(`page dates: ${MANIFEST_PATH} is empty. Refusing to stamp sitemap URLs from the build clock.`);
  }
  return byRoute;
}

/**
 * @param {Iterable<string>} paths
 * @param {ReadonlyMap<string, { published: string, modified: string }>} records
 */
export function assertManifestCovers(paths, records) {
  const missing = [];
  for (const path of paths) {
    if (!records.has(ensureSlash(path))) missing.push(path);
  }
  if (missing.length === 0) return;
  throw new Error(
    `page dates: ${missing.length} published pages have no manifest entry (${missing.slice(0, 8).join(', ')}). Refusing to omit them silently or stamp the build clock.`,
  );
}

/**
 * @param {ReadonlyMap<string, { published: string, modified: string }>} records
 * @returns {string}
 */
export function serializePageDates(records) {
  /** @type {Record<string, { published: string, modified: string }>} */
  const obj = {};
  for (const route of [...records.keys()].sort()) {
    const rec = records.get(route);
    if (!rec) continue;
    obj[route] = { published: rec.published, modified: rec.modified };
  }
  return `${JSON.stringify(obj, null, 2)}\n`;
}

/**
 * @param {string} [cwd]
 * @param {(args: readonly string[], cwd: string) => string} [run]
 */
export function writePageDateManifest(cwd = process.cwd(), run = runGit) {
  const records = loadPageDateRecords(cwd, run);
  writeFileSync(join(cwd, MANIFEST_PATH), serializePageDates(records));
  const distinct = new Set([...records.values()].map((rec) => rec.modified)).size;
  console.log(`page dates: wrote ${records.size} routes, ${distinct} distinct modified dates`);
  return records;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  if (process.argv.includes('--write')) {
    writePageDateManifest();
  } else {
    const records = loadCommittedPageDates();
    assertManifestCovers(collectPublishedPaths(), records);
    const modified = new Map([...records].map(([route, rec]) => [route, rec.modified]));
    assertDistinctLastmods(modified);
    console.log(`sitemap lastmod: ${records.size} routes, ${new Set(modified.values()).size} distinct dates`);
  }
}
