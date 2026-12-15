import { MAX_ADDITIONAL_SETS } from '../service/limits.ts';

// What the list of a service's KPIs knows of an indicator that the person added or that the service stores.
export interface Known {
  indicatorId: string;
  name: string;
  unit: string | null;
}

/**
 * The KPIs of a service as a person edits them: the main KPI set (or none), the additional sets and the ids of the extras.
 * The wizard sends it as the value of its field. It has no `mainProposed`: what a person chooses is their choice.
 */
export interface KpisValue {
  setId: string | null;
  additionalSetIds: string[];
  extras: string[];
}

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];

/** Reads the form's value for the field, which may be absent or (in the JSON console) anything. */
export function kpisValue(value: unknown): KpisValue {
  if (typeof value !== 'object' || value === null)
    return { setId: null, additionalSetIds: [], extras: [] };
  const { setId, additionalSetIds, extras } = value as Record<string, unknown>;
  return {
    setId: typeof setId === 'string' ? setId : null,
    additionalSetIds: ids(additionalSetIds),
    extras: ids(extras),
  };
}

// The changes of the editor, pure: each takes the whole value and gives a whole one, so none of them can lose a part.

/**
 * Another main set. One that was an additional set changes places with the old main set, as a confirmation does, so no KPI is
 * lost by it; any other one replaces the old main set. Without a main set there are no additional ones (the server refuses them).
 */
export function chooseMain(value: KpisValue, setId: string | null): KpisValue {
  if (setId === null) return { ...value, setId, additionalSetIds: [] };
  const old = value.setId;
  const additionalSetIds = value.additionalSetIds.flatMap((id) =>
    id !== setId ? [id] : old !== null && old !== setId ? [old] : [],
  );
  return { ...value, setId, additionalSetIds };
}

/** Whether one more additional set may be chosen: there is a main set, and the limit of the server is not reached. */
export const canAddSet = (value: KpisValue): boolean =>
  value.setId !== null && value.additionalSetIds.length < MAX_ADDITIONAL_SETS;

/** Adds an additional set or takes it away. The main set is never one, and nothing is added where `canAddSet` says no. */
export function toggleAdditional(value: KpisValue, setId: string, chosen: boolean): KpisValue {
  const others = value.additionalSetIds.filter((id) => id !== setId);
  if (!chosen) return { ...value, additionalSetIds: others };
  if (setId === value.setId || value.additionalSetIds.includes(setId) || !canAddSet(value))
    return value;
  return { ...value, additionalSetIds: [...others, setId] };
}

export const addExtra = (value: KpisValue, indicatorId: string): KpisValue =>
  value.extras.includes(indicatorId) ? value : { ...value, extras: [...value.extras, indicatorId] };

export const removeExtra = (value: KpisValue, indicatorId: string): KpisValue => ({
  ...value,
  extras: value.extras.filter((id) => id !== indicatorId),
});
