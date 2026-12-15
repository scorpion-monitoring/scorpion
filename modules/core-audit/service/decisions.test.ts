// Plan risk table: "a test fails when a declared event has no audit decision (logged or explicitly
// skipped)". It reads the events of the modules this one depends on from a real composition, so a new
// event in any of them fails here until somebody decides.
import { describe, expect, it } from 'vitest';
import { EVENT_DECISIONS } from './decisions.ts';
import { useAudit } from '../test/harness.ts';

const audit = useAudit();

describe('the audit decision for every declared event', () => {
  it('has one for every event of the loaded modules, and none for an event that does not exist', async () => {
    const s = await audit.startShared();
    const declared = [...s.kernel.composition.events.values()].map((event) => event.name).sort();
    expect(declared.length).toBeGreaterThan(20);
    const undecided = declared.filter((name) => !(name in EVENT_DECISIONS));
    expect(
      undecided,
      `declared events with no audit decision: add each to EVENT_DECISIONS in core-audit/service/decisions.ts as logged, or skipped with a reason: ${undecided.join(', ')}`,
    ).toEqual([]);
    const stale = Object.keys(EVENT_DECISIONS).filter((name) => !declared.includes(name));
    expect(stale, `decisions for events no loaded module declares: ${stale.join(', ')}`).toEqual(
      [],
    );
  });

  it('gives every skipped event a reason that says something, and subscribes to every logged one', async () => {
    const s = await audit.startShared();
    for (const [name, decision] of Object.entries(EVENT_DECISIONS)) {
      if (decision.decision === 'skip') expect(decision.reason.length, name).toBeGreaterThan(30);
    }
    const subscribed = new Set(Object.keys(s.manifest.events?.on ?? {}));
    for (const [name, decision] of Object.entries(EVENT_DECISIONS)) {
      expect(subscribed.has(name), name).toBe(decision.decision === 'log');
    }
  });

  it('marks as critical the events of role, approval, token, settings and secret changes', () => {
    const critical = Object.entries(EVENT_DECISIONS)
      .filter(([, d]) => d.decision === 'log' && d.critical === true)
      .map(([name]) => name);
    for (const name of [
      'authz.role.assigned@1',
      'authz.role.removed@1',
      'authz.role.permissions.changed@1',
      'identity.user.approved@1',
      'identity.user.rejected@1',
      'identity.user.deactivated@1',
      'identity.token.created@1',
      'identity.token.revoked@1',
      'identity.token.rotated@1',
      'settings.changed@1',
      'settings.secret.changed@1',
      'registry.membership.decided@1',
      'registry.membership.roleChanged@1',
    ]) {
      expect(critical, name).toContain(name);
    }
  });

  it('marks an edit of an organisation as critical when a manager made it, not when an Admin did (Decision 19)', () => {
    const updated = EVENT_DECISIONS['registry.organisation.updated@1'];
    expect(updated?.decision).toBe('log');
    const critical = (updated as { critical: (payload: Record<string, unknown>) => boolean })
      .critical;
    expect(critical({ by: 'manager' })).toBe(true);
    expect(critical({ by: 'admin' })).toBe(false);
    for (const name of ['registry.organisation.created@1', 'registry.organisation.deleted@1']) {
      expect((EVENT_DECISIONS[name] as { critical: unknown }).critical, name).toBe(false);
    }
  });

  it('logs the creation of a service as an ordinary admin event, with the service as its subject', () => {
    const created = EVENT_DECISIONS['registry.service.created@1'];
    expect(created?.decision).toBe('log');
    const logged = created as {
      critical: boolean;
      actor: (payload: Record<string, unknown>) => unknown;
      subject: (payload: Record<string, unknown>) => unknown;
    };
    expect(logged.critical).toBe(false);
    const payload = { serviceId: 'svc-1', by: 'admin', actorId: 'user-1' };
    expect(logged.actor(payload)).toEqual({ kind: 'user', userId: 'user-1' });
    expect(logged.subject(payload)).toEqual({ type: 'service', id: 'svc-1' });
  });

  it('marks a new slug, a publication and an unpublication of a service as critical, an update as an ordinary admin event', () => {
    const logged = (name: string) =>
      EVENT_DECISIONS[name] as {
        decision: string;
        critical: boolean;
        actor: (payload: Record<string, unknown>) => unknown;
        subject: (payload: Record<string, unknown>) => unknown;
      };
    for (const name of [
      'registry.service.slugChanged@1',
      'registry.service.published@1',
      'registry.service.unpublished@1',
    ]) {
      expect(logged(name).decision, name).toBe('log');
      expect(logged(name).critical, name).toBe(true);
      expect(logged(name).actor({ serviceId: 'svc-1', actorId: 'user-1' }), name).toEqual({
        kind: 'user',
        userId: 'user-1',
      });
      expect(logged(name).subject({ serviceId: 'svc-1', actorId: 'user-1' }), name).toEqual({
        type: 'service',
        id: 'svc-1',
      });
    }
    // The three groups (`by: admin | manager | member`) follow `channels.admin` alike: the payload says who.
    const updated = logged('registry.service.updated@1');
    expect(updated.decision).toBe('log');
    expect(updated.critical).toBe(false);
    expect(
      updated.subject({ serviceId: 'svc-1', fields: ['name'], by: 'member', actorId: 'u' }),
    ).toEqual({ type: 'service', id: 'svc-1' });
  });

  it('logs a change of an indicator or a KPI set as an ordinary admin event, with the id as its subject', () => {
    const logged = (name: string) =>
      EVENT_DECISIONS[name] as {
        decision: string;
        critical: boolean;
        actor: (payload: Record<string, unknown>) => unknown;
        subject: (payload: Record<string, unknown>) => unknown;
      };
    const indicator = logged('kpi.indicator.changed@1');
    expect(indicator.decision).toBe('log');
    expect(indicator.critical).toBe(false);
    const payload = {
      indicatorId: 'ind-1',
      change: 'updated',
      fields: ['unit'],
      actorId: 'user-1',
    };
    expect(indicator.actor(payload)).toEqual({ kind: 'user', userId: 'user-1' });
    expect(indicator.subject(payload)).toEqual({ type: 'indicator', id: 'ind-1' });
    const set = logged('kpi.set.changed@1');
    expect(set.decision).toBe('log');
    expect(set.critical).toBe(false);
    expect(set.subject({ setId: 'set-1', change: 'created', fields: [], actorId: null })).toEqual({
      type: 'kpi-set',
      id: 'set-1',
    });
    const kpis = logged('kpi.serviceSet.changed@1');
    expect(kpis.decision).toBe('log');
    expect(kpis.critical).toBe(false);
    const change = { serviceId: 'svc-1', setId: 'set-1', fields: ['set'], actorId: 'user-1' };
    expect(kpis.actor(change)).toEqual({ kind: 'user', userId: 'user-1' });
    expect(kpis.subject(change)).toEqual({ type: 'service', id: 'svc-1' });
    // A confirmation of the main set changes no KPI: this event is the only trace of it, so it is logged like any other (M16d, D4).
    const confirmed = { ...change, fields: ['main'] };
    expect(kpis.actor(confirmed)).toEqual({ kind: 'user', userId: 'user-1' });
    expect(kpis.subject(confirmed)).toEqual({ type: 'service', id: 'svc-1' });
  });

  it('marks a membership that ends as critical when an Admin or a manager ended it, not when the person left', () => {
    const left = EVENT_DECISIONS['registry.membership.left@1'];
    expect(left?.decision).toBe('log');
    const critical = (left as { critical: (payload: Record<string, unknown>) => boolean }).critical;
    expect(critical({ by: 'admin' })).toBe(true);
    expect(critical({ by: 'manager' })).toBe(true);
    expect(critical({ by: 'member' })).toBe(false);
    expect(critical({ by: 'system' })).toBe(false);
  });
});

describe('no declared event schema carries a secret', () => {
  const SECRET_WORDS =
    /(password|passwd|secret|token(?!id)|apikey|api_key|authorization|credential|hash|salt|private|cookie|session(?!id))/i;
  // A field that only names or points at a secret is allowed: `settings.secret.changed@1` has `name`.
  const ALLOWED = new Set(['tokenId', 'previousTokenId']);

  it('has no field named like a password, token, secret, key or credential', async () => {
    const s = await audit.startShared();
    const offenders: string[] = [];
    for (const event of s.kernel.composition.events.values()) {
      const shape = (event.schema as unknown as { shape?: Record<string, unknown> }).shape;
      expect(shape, `${event.name} is not an object schema`).toBeDefined();
      for (const field of Object.keys(shape!)) {
        if (!ALLOWED.has(field) && SECRET_WORDS.test(field))
          offenders.push(`${event.name}.${field}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('is strict: an event schema refuses a field it does not declare, so a secret cannot ride along', async () => {
    const s = await audit.startShared();
    for (const event of s.kernel.composition.events.values()) {
      const def = (event.schema as unknown as { def: { catchall?: { def: { type: string } } } })
        .def;
      expect(def.catchall?.def.type, `${event.name} lets unknown fields through`).toBe('never');
    }
  });
});
