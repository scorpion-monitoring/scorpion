// The three decisions of the matching (spec §4). Stored as text in `denbi_srp_link.decision`, checked by a constraint; this
// list is the one place that names them.
export const LINK_DECISIONS = ['linked', 'new', 'ignored'] as const;
export type LinkDecision = (typeof LINK_DECISIONS)[number];

/** The kinds of EDAM terms the sync stores (`denbi_srp_edam_term.kind`). */
export const EDAM_KINDS = ['topic', 'operation'] as const;
export type EdamKind = (typeof EDAM_KINDS)[number];

/**
 * The service a decision gives a record: the one it is `linked` to, or the one the sync created for a `new` record; `null`
 * for `ignored`, for a `new` record not yet created and for an open record.
 */
export const linkedServiceOf = (
  link: { decision: LinkDecision; serviceId: string | null } | undefined,
): string | null => (link === undefined || link.decision === 'ignored' ? null : link.serviceId);
