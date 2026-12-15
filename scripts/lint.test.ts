import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { LINT_PARTS } from './lint.ts';

const root = resolve(import.meta.dirname, '..');

/** Whether a part lints this file: it is below the part's folder and no `--ignore-pattern` of the part names it. */
async function lints(part: readonly string[], file: string) {
  const [folder, ...options] = part;
  if (folder !== '.' && !file.startsWith(`${folder}/`)) return false;
  const ignorePatterns = options.filter((option) => option !== '--ignore-pattern');
  return !(await new ESLint({ cwd: root, ignorePatterns }).isPathIgnored(resolve(root, file)));
}

describe('the parts of `pnpm lint`', () => {
  it('name folders that exist', () => {
    const folders = readdirSync(root);
    for (const [folder] of LINT_PARTS) if (folder !== '.') expect(folders).toContain(folder);
  });

  it.each([
    'modules/kpi-framework/module.ts',
    'apps/server/src/cli.ts',
    'apps/web/vite.config.ts',
    'packages/kernel/src/index.ts',
    // A folder called `modules` that is not the one at the root.
    'packages/kernel/test/fixtures/modules/any/module.ts',
    'scripts/lint.ts',
    'vitest.config.ts',
    'a-new-folder/file.ts',
  ])('lint %s exactly once', async (file) => {
    const hits = await Promise.all(LINT_PARTS.map((part) => lints(part, file)));
    expect(hits.filter(Boolean)).toHaveLength(1);
  });
});
