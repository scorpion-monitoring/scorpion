// The text the command `osiris-dry-run` prints: the counts of plan §8's "done when" and the problem lines. Pure. It never holds
// the key: the report has none to show.
import type { DryRunReport } from './dry-run.ts';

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

export function formatDryRun(report: DryRunReport & { status: 'ok' }): string[] {
  const s = report.summary;
  const out = [
    `Dry run ${report.runId}: nothing was written to publications or services.`,
    `Services with an identifier of the scheme "${s.scheme}": ${s.services}; OSIRIS lists ${s.infrastructures} infrastructure(s), ${s.unclaimed} of them carried by no service (ignored).`,
    `Found in OSIRIS ${s.found}, not in OSIRIS ${s.notInOsiris}, skipped (activity list not read) ${s.skipped}.`,
    `Activities ${s.activities} (rows of a bad id ${s.badIds}, of a wrong shape ${s.badRows}); id read from _id.$oid (idFallbacks) ${s.idFallbacks}.`,
    `Publications ${s.publications}: with a DOI ${s.withDoi}, without a DOI ${s.withoutDoi}, not shown by OSIRIS ${s.notFound}, failed ${s.detailFailed}; affiliated ${s.affiliated}.`,
    `Details read from OSIRIS ${s.details.fetched}, from the cache ${s.details.cached}.`,
    '',
    `Problems (${report.problems.length})`,
  ];
  if (report.problems.length > 0)
    out.push(
      ...table(
        ['kind', 'service', 'infrastructure', 'activity', 'detail'],
        report.problems.map((line) => [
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
