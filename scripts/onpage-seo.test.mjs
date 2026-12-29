import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditBuiltPages } from './check-onpage-seo.mjs';

const dist = join(fileURLToPath(new URL('..', import.meta.url)), 'dist/client');

test('built pages keep titles, descriptions, and headings within SEO limits', () => {
  try {
    statSync(dist);
  } catch {
    assert.fail('dist/client is missing. Run npm run build before npm test.');
  }

  const { pages, issues } = auditBuiltPages(dist);
  assert.ok(pages > 0, 'expected built HTML pages in dist/client');
  assert.equal(
    issues.length,
    0,
    issues.map((issue) => `${issue.url} [${issue.rule}] ${issue.detail}`).join('\n'),
  );
});
