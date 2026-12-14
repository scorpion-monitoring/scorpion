// The text the commands `osiris-dry-run` and `osiris-import` print: the counts and the problem lines. Pure. It never holds the
// key: the reports have none to show.
import type { DryRunReport, DryRunSummary } from './dry-run.ts';
import type { ImportReport } from './import.ts';
import type { ProblemLine } from './kinds.ts';

const pad = (text: string, width: number) =>
  text.length >= width ? text : text + ' '.repeat(width - text.length);

/** A plain table: a header row and rows, columns padded to their widest cell. */
function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((cell, i) =>
    Math.max(cell.length, ...rows.map((row) => (row[i] ?? '').length)),
  );
  const line = (row: string[]) =>
    row
      .map((cell, i) => (i === row.length - 1 ? cell : pad(cell, widths[i]!)))
      .join('  ')
      .trimEnd();
  return [line(header), ...rows.map(line)].map((text) => `  ${text}`);
}

/** The counts of what was read, as both commands print them. */
function readLines(s: DryRunSummary): string[] {
  return [
    `Services with an identifier of the scheme "${s.scheme}": ${s.services}; OSIRIS lists ${s.infrastructures} infrastructure(s), ${s.unclaimed} of them carried by no service (ignored).`,
    `Found in OSIRIS ${s.found}, not in OSIRIS ${s.notInOsiris}, skipped (activity list not read) ${s.skipped}.`,
    `Activities ${s.activities} (rows of a bad id ${s.badIds}, of a wrong shape ${s.badRows}); id read from _id.$oid (idFallbacks) ${s.idFallbacks}.`,
    `Publications ${s.publications}: with a DOI ${s.withDoi}, without a DOI ${s.withoutDoi}, not shown by OSIRIS ${s.notFound}, failed ${s.detailFailed}; affiliated ${s.affiliated}.`,
    `Details read from OSIRIS ${s.details.fetched}, from the cache ${s.details.cached}.`,
  ];
}

function problemLines(problems: readonly ProblemLine[]): string[] {
  const out = ['', `Problems (${problems.length})`];
  if (problems.length > 0)
    out.push(
      ...table(
        ['kind', 'service', 'infrastructure', 'activity', 'detail'],
        problems.map((line) => [
          line.kind,
          line.serviceId ?? '-',
          line.infrastructureId ?? '-',
          line.activityId ?? '-',
          line.detail || '-',
        ]),
      ),
    );
  return out;
}

export function formatDryRun(report: DryRunReport & { status: 'ok' }): string[] {
  return [
    `Dry run ${report.runId}: nothing was written to publications or services.`,
    ...readLines(report.summary),
    ...problemLines(report.problems),
  ];
}

export function formatImport(report: ImportReport & { status: 'ok' }): string[] {
  const s = report.summary;
  return [
    `Import ${report.runId}.`,
    ...readLines(s),
    `Written: added ${s.added}, linked to a publication the service listed already ${s.linked}, removed ${s.removed}; held for an admin ${s.held}; failed writes ${s.writeFailed}; services whose removals were stopped ${s.blocked}.`,
    ...problemLines(report.problems),
  ];
}
