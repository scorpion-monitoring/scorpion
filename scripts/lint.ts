// `pnpm lint [eslint options]`: ESLint over the whole repository, in parts that run one after another.
//
// The type-aware rules load every TypeScript project a file belongs to, and ESLint frees none of them before it ends. In one
// process that came to about 4 GB, the heap limit of a CI runner, and the check failed at random. Each part is a process of its
// own, so the peak is that of the largest part (`modules`, about 2.5 GB), for the same total time and the same rules.
//
// If `modules` comes near the limit, split it here.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

/** Folders that are linted on their own. */
const OWN = ['modules', 'apps'];

/** The ESLint arguments of each part. The last one is "everything else", so a new folder is never left out. */
export const LINT_PARTS: readonly (readonly string[])[] = [
  ...OWN.map((folder) => [folder]),
  ['.', ...OWN.flatMap((folder) => ['--ignore-pattern', `${folder}/**`])],
];

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..');
  let failed = false;
  // Every part runs, also after one that failed: a run shows all the problems there are.
  for (const part of LINT_PARTS) {
    console.log(`eslint ${part.join(' ')}`);
    const { status, error } = spawnSync('eslint', [...part, ...process.argv.slice(2)], {
      cwd: root,
      stdio: 'inherit',
    });
    if (error) throw error;
    // `status` is null when a signal ended it, as when the heap runs out.
    if (status !== 0) failed = true;
  }
  process.exit(failed ? 1 : 0);
}
