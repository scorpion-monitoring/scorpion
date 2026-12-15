// The text the command `srp-dry-run` prints: the counts, the tables that fill the first mappings, the name matches and the
// problem lines. Pure. It never holds the key: the report has none to show.
import type { DryRunReport } from './dry-run.ts';
import type { SyncReport } from './sync.ts';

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

/** The problem lines as a table, or nothing. */
function problemTable(problems: ProblemRows): string[] {
  if (problems.length === 0) return [];
  return table(
    ['kind', 'SRP id', 'name', 'detail', 'action'],
    problems.map((line) => [
      line.kind,
      line.srpId ?? '-',
      line.serviceName ?? '-',
      line.detail || '-',
      line.action,
    ]),
  );
}

type ProblemRows = (SyncReport & { status: 'ok' })['problems'];

export function formatSync(report: SyncReport & { status: 'ok' }): string[] {
  return [
    `Sync ${report.runId}: read ${report.seen} records.`,
    `Created ${report.created}, updated ${report.updated}, terminated ${report.terminated}, kept ${report.kept}.`,
    `SRP ids on services: set ${report.identifiers.set}, removed ${report.identifiers.removed}.`,
    `Main KPI sets proposed: ${report.kpis.mainProposed}. Services converted to several KPI sets: ${report.kpis.converted}.`,
    '',
    `Problems (${report.problems.length})`,
    ...problemTable(report.problems),
  ];
}

export function formatDryRun(report: DryRunReport & { status: 'ok' }): string[] {
  const { summary, matchRows, problems } = report;
  const out: string[] = [];
  out.push(`Dry run ${report.runId}: nothing was written to services, organisations or KPI sets.`);
  out.push(
    `Read ${report.seen} records on ${summary.pages} page(s); the SRP counts ${summary.count}. ${summary.invalid} of a wrong shape.`,
  );
  out.push('');
  out.push('Statuses');
  out.push(
    ...table(
      ['status', 'records', 'action'],
      summary.statuses.map((row) => [
        row.status,
        String(row.records),
        row.action ?? '(unknown: reported)',
      ]),
    ),
  );
  out.push('');
  const o = summary.outcomes;
  const d = summary.decisions;
  out.push(
    `Matching: linked ${d.linked}, new ${d.new}, ignored ${d.ignored}, no decision yet ${d.open}.`,
  );
  out.push(
    `What a sync would do now: create ${o.create}, update ${o.update}, terminate ${o.terminate}, wait for the matching ${o.wait}, nothing ${o.keep + o.skip}.`,
  );
  out.push('');
  out.push(
    `Name matches of the ${matchRows.length} records without a decision: exact ${summary.matches.exact}, close ${summary.matches.close}, none ${summary.matches.none}.`,
  );
  if (matchRows.length > 0)
    out.push(
      ...table(
        ['match', 'SRP id', 'SRP name', 'best services of this instance (score)'],
        matchRows.map((row) => [
          row.match,
          row.srpId,
          row.name,
          row.suggestions
            .map((s) => `${s.name} [${s.slug}, ${s.stage}] (${s.score.toFixed(2)})`)
            .join('; ') || '-',
        ]),
      ),
    );
  out.push('');
  out.push(
    `Categories (setting "Categories and KPI sets"). Every mapped category gives the service its KPI set; the first one listed is proposed as the main set of a service that has none of them yet (${summary.severalSets} records have more than one set).`,
  );
  out.push(
    ...table(
      ['id', 'records', 'KPI set', 'name'],
      summary.categories.map((row) => [
        String(row.id),
        String(row.records),
        row.kpiSet ?? '(not mapped)',
        row.name,
      ]),
    ),
  );
  out.push('');
  out.push('Host institutes (setting "Host institutes and providers")');
  out.push(
    ...table(
      ['records', 'provider', 'label'],
      summary.institutes.map((row) => [
        String(row.records),
        row.provider ?? '(not mapped)',
        row.label,
      ]),
    ),
  );
  out.push('');
  out.push('Service centers (setting "Service centers and consortia")');
  out.push(
    ...table(
      ['id', 'records', 'consortium', 'short name'],
      summary.serviceCenters.map((row) => [
        row.id,
        String(row.records),
        row.consortium ?? '(not mapped)',
        row.shortName ?? '',
      ]),
    ),
  );
  out.push('');
  out.push(`Problems (${problems.length})`);
  out.push(...problemTable(problems));
  return out;
}
