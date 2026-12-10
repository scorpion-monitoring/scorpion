// Spec §3, table-driven: every status action with a linked and an unlinked record, with and without `autoCreate`.
import { describe, expect, it } from 'vitest';
import { DEFAULT_STATUS_ACTIONS, type StatusAction } from '../settings-schema.ts';
import { decide, statusAction, type Decision } from './status.ts';

describe('statusAction', () => {
  it.each([
    ['approved', 'update'],
    ['submitted', 'hold'],
    ['under_review', 'hold'],
    ['draft', 'hold'],
    ['rejected', 'report'],
    ['deprecated', 'terminate'],
    [' Approved ', 'update'],
    ['archived', undefined],
    ['', undefined],
  ])('maps %j to %j with the defaults', (status, action) => {
    expect(statusAction(DEFAULT_STATUS_ACTIONS, status)).toBe(action);
  });

  it('follows the settings, not a built-in list', () => {
    expect(statusAction([{ status: 'archived', action: 'terminate' }], 'archived')).toBe(
      'terminate',
    );
    expect(statusAction([{ status: 'archived', action: 'terminate' }], 'approved')).toBeUndefined();
  });
});

describe('decide', () => {
  it.each<[StatusAction | undefined, boolean, boolean, Decision]>([
    ['update', true, false, { outcome: 'update' }],
    ['update', true, true, { outcome: 'update' }],
    ['update', false, false, { outcome: 'wait', problem: 'waiting-for-matching' }],
    ['update', false, true, { outcome: 'create' }],
    ['hold', true, true, { outcome: 'keep' }],
    ['hold', false, true, { outcome: 'skip' }],
    ['report', true, false, { outcome: 'keep', problem: 'status-reported' }],
    ['report', false, true, { outcome: 'skip' }],
    ['terminate', true, false, { outcome: 'terminate' }],
    ['terminate', false, true, { outcome: 'skip' }],
    [undefined, true, true, { outcome: 'keep', problem: 'unknown-status' }],
    [undefined, false, true, { outcome: 'skip', problem: 'unknown-status' }],
  ])('%s, linked %s, autoCreate %s → %j', (action, linked, autoCreate, expected) => {
    expect(decide(action, linked, autoCreate)).toEqual(expected);
  });

  it('never creates, updates or terminates for an unknown status', () => {
    for (const linked of [true, false])
      for (const autoCreate of [true, false])
        expect(['keep', 'skip']).toContain(decide(undefined, linked, autoCreate).outcome);
  });
});
