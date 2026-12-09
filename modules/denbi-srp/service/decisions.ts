// The three decisions of the matching (spec §4). Stored as text in `denbi_srp_link.decision`, checked by a constraint; this
// list is the one place that names them.
export const LINK_DECISIONS = ['linked', 'new', 'ignored'] as const;
export type LinkDecision = (typeof LINK_DECISIONS)[number];
