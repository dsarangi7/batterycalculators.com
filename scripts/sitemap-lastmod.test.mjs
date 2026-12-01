import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileToRoute } from '../src/seo/plan.mjs';
import { collectPublishedPaths } from './collect-published-paths.mjs';
import {
  assertDistinctLastmods,
  ensurePageHistory,
  lastmodForUrl,
  loadPageLastmods,
  parseGitNameLog,
  routesFromPageFiles,
} from './sitemap-lastmod.mjs';

test('keeps the newest commit per file and stores UTC ISO dates', () => {
  const log = [
    '2026-03-02T09:00:00+08:00',
    '',
    'src/pages/learn/battery-c-rate-reference.astro',
    '',
    '2026-03-01T09:00:00Z',
    '',
    'src/pages/index.astro',
    'src/pages/learn/battery-c-rate-reference.astro',
    '',
  ].join('\n');
  const dates = parseGitNameLog(log);
  assert.equal(dates.get('src/pages/learn/battery-c-rate-reference.astro'), '2026-03-02T01:00:00.000Z');
  assert.equal(dates.get('src/pages/index.astro'), '2026-03-01T09:00:00.000Z');
});

test('maps page files onto trailing-slash routes', () => {
  const dates = new Map([
    ['src/pages/index.astro', '2026-01-01T00:00:00.000Z'],
    ['src/pages/learn/index.astro', '2026-02-01T00:00:00.000Z'],
    ['src/pages/learn.astro', '2026-04-01T00:00:00.000Z'],
    ['src/pages/zh/tools/runtime-calculator.astro', '2026-03-01T00:00:00.000Z'],
    ['src/pages/[slug].astro', '2026-05-01T00:00:00.000Z'],
  ]);
  const routes = routesFromPageFiles([...dates.keys()], dates);
  assert.equal(routes.get('/'), '2026-01-01T00:00:00.000Z');
  assert.equal(routes.get('/learn/'), '2026-04-01T00:00:00.000Z');
  assert.equal(routes.get('/zh/tools/runtime-calculator/'), '2026-03-01T00:00:00.000Z');
  assert.equal(routes.has('/[slug]/'), false);
});

test('looks up sitemap URLs with or without a trailing slash', () => {
  const routes = new Map([['/learn/', '2026-02-01T00:00:00.000Z']]);
  assert.equal(lastmodForUrl('https://batterycalculators.com/learn/', routes), '2026-02-01T00:00:00.000Z');
  assert.equal(lastmodForUrl('https://batterycalculators.com/learn', routes), '2026-02-01T00:00:00.000Z');
  assert.equal(lastmodForUrl('https://batterycalculators.com/missing/', routes), undefined);
  assert.equal(lastmodForUrl('not a url', routes), undefined);
});

test('every published page uses the last commit that touched its source file', () => {
  const routes = loadPageLastmods();
  const samples = [
    'src/pages/index.astro',
    'src/pages/learn/battery-c-rate-reference.astro',
    'src/pages/zh/tools/runtime-calculator.astro',
    'src/pages/pt/news/battery-industry-weekly-2026-week-29.astro',
  ];
  for (const file of samples) {
    const route = fileToRoute(file);
    const raw = execFileSync('git', ['log', '-1', '--format=%cI', '--', file], { encoding: 'utf8' }).trim();
    assert.ok(route, file);
    assert.ok(raw, file);
    assert.equal(routes.get(route), new Date(raw).toISOString(), file);
  }

  for (const path of collectPublishedPaths()) {
    assert.match(routes.get(path) ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, path);
  }
  assert.ok(new Set(routes.values()).size > 1);
});

test('npm run build checks lastmod before astro can write the sitemap', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const config = readFileSync(new URL('../astro.config.mjs', import.meta.url), 'utf8');
  const guardAt = pkg.scripts.build.indexOf('node scripts/sitemap-lastmod.mjs');
  const astroAt = pkg.scripts.build.indexOf('astro build');
  assert.ok(guardAt !== -1 && astroAt !== -1 && guardAt < astroAt);
  assert.match(config, /loadPageLastmods\(/);
  assert.match(pkg.scripts.test, /sitemap-lastmod\.test\.mjs/);
});

test('sitemap-lastmod script reports more than one distinct date for this repo', () => {
  const output = execFileSync(process.execPath, ['scripts/sitemap-lastmod.mjs'], { encoding: 'utf8' });
  const match = output.match(/sitemap lastmod: (\d+) routes, (\d+) distinct dates/);
  assert.ok(match, output);
  assert.ok(Number(match[1]) > 1);
  assert.ok(Number(match[2]) > 1);
});

test('does not fetch when the checkout is already complete', () => {
  /** @type {string[][]} */
  const calls = [];
  ensurePageHistory('/repo', (args) => {
    calls.push([...args]);
    assert.deepEqual(args, ['rev-parse', '--is-shallow-repository']);
    return 'false\n';
  });
  assert.equal(calls.length, 1);
});

test('fails a shallow checkout when history cannot be fetched and does not reveal tokens', () => {
  /** @type {string[][]} */
  const calls = [];
  assert.throws(
    () =>
      ensurePageHistory('/repo', (args) => {
        calls.push([...args]);
        if (args[0] === 'rev-parse') return 'true\n';
        if (args[0] === 'remote') return 'origin\n';
        const error = new Error(
          'fatal: could not read from remote https://x-access-token:secret-token@github.com/dsarangi7/batterycalculators.com',
        );
        throw error;
      }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /checkout is shallow and full git history/);
      assert.match(error.message, /Refusing to stamp every URL with HEAD/);
      assert.equal(error.message.includes('secret-token'), false);
      assert.equal(error.message.includes('x-access-token:secret-token'), false);
      return true;
    },
  );
  assert.deepEqual(calls.map((args) => args[0]), ['rev-parse', 'remote', 'fetch', 'rev-parse']);
  assert.deepEqual(calls[2], ['fetch', '--unshallow', 'origin']);
});

test('redacts a token that git writes only to stderr', () => {
  const error = new Error('Command failed: git fetch --unshallow origin');
  error.stderr = 'fatal: Authentication failed for https://x-access-token:secret-token@github.com/dsarangi7/batterycalculators.com';
  assert.throws(
    () =>
      ensurePageHistory('/repo', (args) => {
        if (args[0] === 'rev-parse') return 'true\n';
        if (args[0] === 'remote') return 'origin\n';
        throw error;
      }),
    (thrown) => {
      assert.ok(thrown instanceof Error);
      assert.match(thrown.message, /Refusing to stamp every URL with HEAD/);
      assert.equal(thrown.message.includes('secret-token'), false);
      return true;
    },
  );
});

test('fails when the checkout stays shallow after fetch', () => {
  assert.throws(
    () =>
      ensurePageHistory('/repo', (args) => {
        if (args[0] === 'rev-parse') return 'true\n';
        if (args[0] === 'remote') return 'origin\n';
        if (args[0] === 'fetch') return '';
        throw new Error(`unexpected ${args.join(' ')}`);
      }),
    /checkout is shallow and full git history/,
  );
});

test('fails a shallow checkout that has no remote', () => {
  assert.throws(
    () =>
      ensurePageHistory('/repo', (args) => {
        if (args[0] === 'rev-parse') return 'true\n';
        if (args[0] === 'remote') return '\n';
        throw new Error(`unexpected ${args.join(' ')}`);
      }),
    /no git remote/,
  );
});

test('refuses a single distinct lastmod', () => {
  assert.throws(
    () => assertDistinctLastmods(new Map([['/', '2026-12-01T05:05:33.000Z'], ['/about/', '2026-12-01T05:05:33.000Z']])),
    /expected more than one distinct lastmod/,
  );
  assert.doesNotThrow(() =>
    assertDistinctLastmods(
      new Map([
        ['/', '2026-01-01T00:00:00.000Z'],
        ['/about/', '2026-06-01T00:00:00.000Z'],
      ]),
    ),
  );
});

/**
 * @param {string} cwd
 * @param {readonly string[]} args
 * @param {Record<string, string>} [extraEnv]
 */
function git(cwd, args, extraEnv = {}) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Sitemap Test',
      GIT_AUTHOR_EMAIL: 'sitemap-test@example.com',
      GIT_COMMITTER_NAME: 'Sitemap Test',
      GIT_COMMITTER_EMAIL: 'sitemap-test@example.com',
      GIT_TERMINAL_PROMPT: '0',
      ...extraEnv,
    },
  });
}

/**
 * @param {string} origin
 * @param {string} file
 * @param {string} message
 * @param {string} when
 */
function commitPage(origin, file, message, when) {
  mkdirSync(join(origin, 'src/pages', file, '..'), { recursive: true });
  writeFileSync(join(origin, 'src/pages', file), '---\n---\n<p>page</p>\n');
  git(origin, ['add', join('src/pages', file)]);
  git(origin, ['commit', '-m', message], {
    GIT_AUTHOR_DATE: when,
    GIT_COMMITTER_DATE: when,
  });
}

test('unshallows a depth-1 clone and refuses a fetch that cannot get history', () => {
  const root = mkdtempSync(join(tmpdir(), 'sitemap-lastmod-'));
  try {
    const origin = join(root, 'origin');
    mkdirSync(join(origin, 'src/pages'), { recursive: true });
    git(origin, ['init', '-b', 'main']);
    commitPage(origin, 'index.astro', 'home', '2026-01-01T00:00:00Z');
    commitPage(origin, 'learn/runtime.astro', 'learn', '2026-06-01T00:00:00Z');

    const shallow = join(root, 'shallow');
    // A filesystem path ignores --depth. file:// is what actually creates the depth-1 clone.
    git(root, ['clone', '--depth', '1', '--single-branch', '--branch', 'main', `file://${origin}`, shallow]);
    assert.equal(git(shallow, ['rev-parse', '--is-shallow-repository']).trim(), 'true');

    const collapsed = git(shallow, ['-c', 'core.quotepath=false', 'log', '--format=%cI', '--name-only', '--', 'src/pages']);
    const collapsedDates = parseGitNameLog(collapsed);
    assert.equal(new Set(collapsedDates.values()).size, 1);
    assert.equal(collapsedDates.get('src/pages/index.astro'), '2026-06-01T00:00:00.000Z');
    assert.equal(collapsedDates.get('src/pages/learn/runtime.astro'), '2026-06-01T00:00:00.000Z');

    const routes = loadPageLastmods(shallow);
    assert.equal(routes.get('/'), '2026-01-01T00:00:00.000Z');
    assert.equal(routes.get('/learn/runtime/'), '2026-06-01T00:00:00.000Z');
    assert.ok(new Set(routes.values()).size > 1);
    assert.equal(git(shallow, ['rev-parse', '--is-shallow-repository']).trim(), 'false');

    const broken = join(root, 'broken');
    git(root, ['clone', '--depth', '1', '--single-branch', '--branch', 'main', `file://${origin}`, broken]);
    git(broken, ['remote', 'set-url', 'origin', 'file:///tmp/sitemap-lastmod-missing-origin']);
    assert.throws(() => loadPageLastmods(broken), /checkout is shallow and full git history/);
    assert.equal(git(broken, ['rev-parse', '--is-shallow-repository']).trim(), 'true');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a single-commit checkout fails instead of stamping every page with HEAD', () => {
  const root = mkdtempSync(join(tmpdir(), 'sitemap-lastmod-one-'));
  try {
    mkdirSync(join(root, 'src/pages/learn'), { recursive: true });
    git(root, ['init', '-b', 'main']);
    writeFileSync(join(root, 'src/pages/index.astro'), '---\n---\n');
    writeFileSync(join(root, 'src/pages/learn/runtime.astro'), '---\n---\n');
    git(root, ['add', 'src/pages']);
    git(root, ['commit', '-m', 'all pages'], {
      GIT_AUTHOR_DATE: '2026-12-01T05:05:33Z',
      GIT_COMMITTER_DATE: '2026-12-01T05:05:33Z',
    });
    assert.equal(git(root, ['rev-parse', '--is-shallow-repository']).trim(), 'false');
    assert.throws(() => loadPageLastmods(root), /expected more than one distinct lastmod/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing git history fails instead of using the build clock', () => {
  const root = mkdtempSync(join(tmpdir(), 'sitemap-lastmod-nogit-'));
  try {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    writeFileSync(join(root, 'src/pages/index.astro'), '---\n---\n');
    assert.throws(
      () => loadPageLastmods(root),
      /git history for src\/pages is unavailable[\s\S]*Refusing to stamp sitemap URLs from HEAD or the build clock/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
