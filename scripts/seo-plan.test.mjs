import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { collectPublishedPaths } from './collect-published-paths.mjs';
import {
  fileToRoute,
  hrefFor,
  plan,
  redirectRules,
  switcherHref,
} from '../src/seo/plan.mjs';

const published = new Set([
  '/',
  '/learn/',
  '/learn/battery-c-rate-reference/',
  '/pt/learn/',
  '/pt/learn/battery-c-rate-reference/',
  '/zh/',
  '/tools/runtime-calculator/',
  '/zh/tools/runtime-calculator/',
  '/pt/404/',
  '/pt/500/',
  '/404/',
  '/500/',
  '/zh/404/',
  '/zh/500/',
  '/cookies/',
  '/reference/awg-wire-size-chart/',
  '/troubleshooting/battery-dies-fast/',
]);

test('maps page files to trailing-slash routes', () => {
  assert.equal(fileToRoute('src/pages/index.astro'), '/');
  assert.equal(fileToRoute('/workspace/src/pages/learn/index.astro'), '/learn/');
  assert.equal(fileToRoute('src/pages/learn/battery-c-rate-reference.astro'), '/learn/battery-c-rate-reference/');
  assert.equal(fileToRoute('src/pages/zh/tools/runtime-calculator.astro'), '/zh/tools/runtime-calculator/');
  assert.equal(fileToRoute('src/pages/pt/404.astro'), '/pt/404/');
  assert.equal(fileToRoute('src/pages/[slug].astro'), null);
});

test('slashless HTML routes 301 to the trailing-slash URL', () => {
  const decision = plan({ hostname: 'batterycalculators.com', pathname: '/learn' }, published);
  assert.deepEqual(decision, { action: 'redirect', status: 301, pathname: '/learn/', search: '' });
});

test('canonical trailing-slash URLs are served', () => {
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/learn/' }, published).action, 'asset');
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/zh/tools/runtime-calculator/' }, published).action,
    'asset',
  );
});

test('index aliases 301 to the directory URL', () => {
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/learn/battery-c-rate-reference/index.html' }, published).pathname,
    '/learn/battery-c-rate-reference/',
  );
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/learn/index' }, published).pathname,
    '/learn/',
  );
});

test('missing Chinese learn, reference, and troubleshooting URLs 301 to English', () => {
  // This fixture intentionally omits /zh/learn/. The published hub is covered below.
  for (const pathname of [
    '/zh/learn',
    '/zh/learn/',
    '/zh/learn/battery-c-rate-reference',
    '/zh/learn/battery-c-rate-reference/',
    '/zh/reference/awg-wire-size-chart/',
    '/zh/troubleshooting/battery-dies-fast',
  ]) {
    const decision = plan({ hostname: 'batterycalculators.com', pathname }, published);
    assert.equal(decision.action, 'redirect', pathname);
    assert.equal(decision.status, 301, pathname);
  }
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/zh/learn/battery-c-rate-reference/' }, published).pathname,
    '/learn/battery-c-rate-reference/',
  );
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/zh/learn/' }, published).pathname, '/learn/');
});

test('published Chinese learn hub stays in Chinese', () => {
  const live = new Set(collectPublishedPaths());
  const zhGuides = [
    '/zh/learn/how-long-will-a-100ah-battery-last/',
    '/zh/learn/how-long-will-a-battery-run-a-diesel-heater/',
    '/zh/learn/how-to-calculate-battery-runtime/',
    '/zh/learn/lead-acid-voltage-chart/',
    '/zh/learn/lifepo4-soc-chart/',
    '/zh/learn/lifepo4-voltage-chart/',
    '/zh/learn/what-is-battery-c-rate/',
  ];
  const zhLearn = [...live].filter((path) => path.startsWith('/zh/learn')).sort();
  assert.deepEqual(zhLearn, ['/zh/learn/', ...zhGuides].sort());

  for (const path of ['/zh/learn/', ...zhGuides]) {
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: path }, live).action, 'asset', path);
    assert.deepEqual(plan({ hostname: 'batterycalculators.com', pathname: path.slice(0, -1) }, live), {
      action: 'redirect',
      status: 301,
      pathname: path,
      search: '',
    }, path);
  }
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/zh/learn/index' }, live).pathname,
    '/zh/learn/',
  );
  for (const pathname of [
    '/zh/learn/battery-c-rate-reference/',
    '/zh/learn/how-to-calculate-runtime-of-a-battery/',
    '/zh/learn/how-long-will-a-200ah-battery-last/',
    '/zh/learn/how-long-will-a-battery-last/',
    '/zh/learn/camper-battery-runtime-guide/',
    '/zh/learn/rv-battery-sizing-guide/',
  ]) {
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname }, live).pathname, pathname.replace('/zh', ''), pathname);
  }
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/zh/reference/awg-wire-size-chart/' }, live).pathname,
    '/reference/awg-wire-size-chart/',
  );
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/learn/' }, live).action, 'asset');
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/pt/learn/' }, live).action, 'asset');
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/pt/learn/battery-c-rate-reference/' }, live).action,
    'asset',
  );

  assert.equal(hrefFor('/learn/', 'zh', live), '/zh/learn/');
  assert.equal(hrefFor('/learn/battery-c-rate-reference/', 'zh', live), '/learn/battery-c-rate-reference/');
  assert.equal(hrefFor('/learn/how-to-calculate-runtime-of-a-battery/', 'zh', live), '/learn/how-to-calculate-runtime-of-a-battery/');
  for (const path of zhGuides) {
    const english = path.replace('/zh', '');
    assert.equal(hrefFor(english, 'zh', live), path);
    assert.equal(switcherHref(english, 'zh', live), path);
    assert.equal(switcherHref(path, 'en', live), english);
  }
  assert.equal(switcherHref('/learn/', 'zh', live), '/zh/learn/');
  assert.equal(switcherHref('/zh/learn/', 'en', live), '/learn/');
  assert.equal(switcherHref('/zh/learn/', 'pt', live), '/pt/learn/');

  const rules = redirectRules(live);
  assert.equal(rules.includes('/zh/learn/ /learn/ 301'), false);
  assert.equal(rules.includes('/zh/learn /learn/ 301'), false);
  assert.ok(rules.includes('/zh/learn /zh/learn/ 301'));
  for (const path of zhGuides) {
    assert.equal(rules.includes(`${path} ${path.replace('/zh', '')} 301`), false);
    assert.ok(rules.includes(`${path.slice(0, -1)} ${path} 301`));
  }
  assert.ok(rules.includes('/zh/learn/battery-c-rate-reference/ /learn/battery-c-rate-reference/ 301'));
  assert.ok(rules.includes('/zh/learn/how-to-calculate-runtime-of-a-battery/ /learn/how-to-calculate-runtime-of-a-battery/ 301'));
  assert.equal(rules.some((rule) => rule.startsWith('/learn/ ')), false);
  assert.equal(rules.some((rule) => rule.startsWith('/pt/learn/ ')), false);
});

test('unknown localized URLs are not redirected onto a 404', () => {
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: '/zh/learn/not-a-real-guide/' }, published).action,
    'asset',
  );
});

test('published Chinese pages keep their own slash canonical', () => {
  const decision = plan(
    { hostname: 'batterycalculators.com', pathname: '/zh/tools/runtime-calculator', search: '?q=1' },
    published,
  );
  assert.deepEqual(decision, {
    action: 'redirect',
    status: 301,
    pathname: '/zh/tools/runtime-calculator/',
    search: '?q=1',
  });
});

test('www canonicalizes to the apex in one hop', () => {
  const decision = plan(
    { hostname: 'www.batterycalculators.com', pathname: '/learn', search: '?q=1' },
    published,
  );
  assert.deepEqual(decision, { action: 'redirect', status: 301, pathname: '/learn/', search: '?q=1' });
});

test('extension assets and unknown paths are not redirected', () => {
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/robots.txt' }, published).action, 'asset');
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/sitemap-0.xml' }, published).action, 'asset');
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/missing/' }, published).action, 'asset');
});

test('error documents are not 200 and are not slash-redirected first', () => {
  for (const pathname of ['/404', '/404/', '/404.html', '/500/', '/pt/404/', '/pt/500', '/zh/404/', '/zh/500.html']) {
    const decision = plan({ hostname: 'batterycalculators.com', pathname }, published);
    assert.equal(decision.action, 'error', pathname);
    assert.equal(decision.status, pathname.includes('500') ? 500 : 404, pathname);
  }
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: '/pt/404/' }, published).assetPath, '/pt/404/');
});

test('internal links avoid unpublished Chinese learn URLs', () => {
  assert.equal(hrefFor('/learn/', 'zh', published), '/learn/');
  assert.equal(hrefFor('/learn/battery-c-rate-reference/', 'pt', published), '/pt/learn/battery-c-rate-reference/');
  assert.equal(hrefFor('/tools/runtime-calculator/', 'zh', published), '/zh/tools/runtime-calculator/');
  assert.equal(switcherHref('/learn/battery-c-rate-reference/', 'zh', published), '/zh/');
  assert.equal(switcherHref('/learn/battery-c-rate-reference/', 'pt', published), '/pt/learn/battery-c-rate-reference/');
  assert.equal(switcherHref('/zh/tools/runtime-calculator/', 'en', published), '/tools/runtime-calculator/');
});

test('redirect file stays within the Workers static rule limit', () => {
  const rules = redirectRules(published);
  assert.ok(rules.length < 2000);
  assert.ok(rules.includes('/learn /learn/ 301'));
  assert.ok(rules.includes('/zh/learn/ /learn/ 301'));
  assert.ok(rules.includes('/zh/learn/battery-c-rate-reference/ /learn/battery-c-rate-reference/ 301'));
  assert.equal(rules.some((rule) => rule.startsWith('/zh/tools/runtime-calculator/ ')), false);
});

test('CPAP runtime guide is English-only and slash-canonical', () => {
  const live = new Set(collectPublishedPaths());
  const path = '/learn/how-long-will-a-battery-run-a-cpap/';
  assert.equal(live.has(path), true);
  assert.equal(live.has('/pt/learn/how-long-will-a-battery-run-a-cpap/'), false);
  assert.equal(live.has('/zh/learn/how-long-will-a-battery-run-a-cpap/'), false);

  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: path }, live).action, 'asset');
  assert.deepEqual(plan({ hostname: 'batterycalculators.com', pathname: path.slice(0, -1) }, live), {
    action: 'redirect',
    status: 301,
    pathname: path,
    search: '',
  });
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: `${path}index` }, live).pathname,
    path,
  );
  assert.equal(
    plan({ hostname: 'batterycalculators.com', pathname: `${path}index.html` }, live).pathname,
    path,
  );

  for (const locale of ['pt', 'zh']) {
    const twin = `/${locale}${path}`;
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: twin }, live).action, 'redirect', twin);
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: twin }, live).status, 301, twin);
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: twin }, live).pathname, path, twin);
    assert.equal(hrefFor(path, locale, live), path, locale);
    assert.equal(switcherHref(path, locale, live), `/${locale}/`, locale);
  }
  assert.equal(hrefFor(path, 'en', live), path);
  assert.equal(switcherHref(path, 'en', live), path);

  const rules = redirectRules(live);
  assert.ok(rules.includes(`${path.slice(0, -1)} ${path} 301`));
  assert.ok(rules.includes(`${path}index ${path} 301`));
  assert.ok(rules.includes(`${path}index.html ${path} 301`));
  assert.ok(rules.includes(`/pt${path} ${path} 301`));
  assert.ok(rules.includes(`/zh${path} ${path} 301`));
  assert.equal(rules.includes(`${path} /pt${path} 301`), false);
  assert.equal(rules.includes(`${path} /zh${path} 301`), false);
});

test('weeks 48, 49, and 50 publish PT and ZH editions at trailing-slash URLs', () => {
  const live = new Set(collectPublishedPaths());
  for (const week of [48, 49, 50]) {
    const english = `/news/battery-industry-weekly-2026-week-${week}/`;
    assert.equal(live.has(english), true, english);
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: english }, live).action, 'asset');
    for (const locale of ['pt', 'zh']) {
      const path = `/${locale}${english}`;
      assert.equal(live.has(path), true, path);
      assert.equal(plan({ hostname: 'batterycalculators.com', pathname: path }, live).action, 'asset', path);
      assert.deepEqual(plan({ hostname: 'batterycalculators.com', pathname: path.slice(0, -1) }, live), {
        action: 'redirect',
        status: 301,
        pathname: path,
        search: '',
      }, path);
      assert.equal(plan({ hostname: 'batterycalculators.com', pathname: `${path}index` }, live).pathname, path);
      assert.equal(plan({ hostname: 'batterycalculators.com', pathname: `${path}index.html` }, live).pathname, path);
      assert.equal(hrefFor(english, locale, live), path, locale);
      assert.equal(switcherHref(english, locale, live), path, locale);
      assert.equal(switcherHref(path, 'en', live), english, locale);
    }
    const rules = redirectRules(live);
    assert.equal(rules.includes(`/pt${english} ${english} 301`), false);
    assert.equal(rules.includes(`/zh${english} ${english} 301`), false);
    assert.ok(rules.includes(`/pt${english.slice(0, -1)} /pt${english} 301`));
    assert.ok(rules.includes(`/zh${english.slice(0, -1)} /zh${english} 301`));
  }
});

test('week 51 is English-only until PT and ZH translations exist', () => {
  const live = new Set(collectPublishedPaths());
  const path = '/news/battery-industry-weekly-2026-week-51/';
  assert.equal(live.has(path), true);
  assert.equal(live.has(`/pt${path}`), false);
  assert.equal(live.has(`/zh${path}`), false);

  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: path }, live).action, 'asset');
  assert.deepEqual(plan({ hostname: 'batterycalculators.com', pathname: path.slice(0, -1) }, live), {
    action: 'redirect',
    status: 301,
    pathname: path,
    search: '',
  });
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: `${path}index` }, live).pathname, path);
  assert.equal(plan({ hostname: 'batterycalculators.com', pathname: `${path}index.html` }, live).pathname, path);

  for (const locale of ['pt', 'zh']) {
    const twin = `/${locale}${path}`;
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: twin }, live).action, 'redirect', twin);
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: twin }, live).status, 301, twin);
    assert.equal(plan({ hostname: 'batterycalculators.com', pathname: twin }, live).pathname, path, twin);
    assert.equal(hrefFor(path, locale, live), path, locale);
    assert.equal(switcherHref(path, locale, live), `/${locale}/`, locale);
  }
  assert.equal(hrefFor(path, 'en', live), path);
  assert.equal(switcherHref(path, 'en', live), path);

  const rules = redirectRules(live);
  assert.ok(rules.includes(`${path.slice(0, -1)} ${path} 301`));
  assert.ok(rules.includes(`${path}index ${path} 301`));
  assert.ok(rules.includes(`${path}index.html ${path} 301`));
  assert.ok(rules.includes(`/pt${path} ${path} 301`));
  assert.ok(rules.includes(`/zh${path} ${path} 301`));
  assert.equal(rules.includes(`${path} /pt${path} 301`), false);
  assert.equal(rules.includes(`${path} /zh${path} 301`), false);
});

test('checked-in published paths match the page tree', () => {
  const committed = JSON.parse(readFileSync(new URL('../src/seo/published-paths.json', import.meta.url), 'utf8'));
  assert.deepEqual(committed, collectPublishedPaths());
});
