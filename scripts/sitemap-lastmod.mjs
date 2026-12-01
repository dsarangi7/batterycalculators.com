import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureSlash, fileToRoute } from '../src/seo/plan.mjs';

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
 * Last committer date of each page under `src/pages`.
 * One `git log` for the tree; untracked files are left out rather than stamped
 * with the build clock. A shallow checkout is unshallowed first. One distinct
 * date fails the build so a single-commit checkout cannot publish.
 *
 * @param {string} [cwd]
 * @param {(args: readonly string[], cwd: string) => string} [run]
 * @returns {Map<string, string>}
 */
export function loadPageLastmods(cwd = process.cwd(), run = runGit) {
  ensurePageHistory(cwd, run);
  const files = listAstroFiles(join(cwd, PAGE_ROOT)).map((file) => relative(cwd, file).split(sep).join('/'));
  let log = '';
  try {
    log = run(['log', '--format=%cI', '--name-only', '--', PAGE_ROOT], cwd);
  } catch (error) {
    throw new Error(
      `sitemap lastmod: git history for ${PAGE_ROOT} is unavailable (${gitErrorText(error)}). Refusing to stamp sitemap URLs from HEAD or the build clock.`,
    );
  }
  const byRoute = routesFromPageFiles(files, parseGitNameLog(log));
  if (byRoute.size === 0) {
    throw new Error(`sitemap lastmod: git history for ${PAGE_ROOT} did not match any pages`);
  }
  assertDistinctLastmods(byRoute);
  const distinct = new Set(byRoute.values()).size;
  console.log(`sitemap lastmod: ${byRoute.size} routes, ${distinct} distinct dates`);
  return byRoute;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  loadPageLastmods();
}
