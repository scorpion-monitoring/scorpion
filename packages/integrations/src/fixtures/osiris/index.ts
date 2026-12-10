// An INVENTED snapshot of the OSIRIS Portfolio API, for the tests of the OSIRIS adapter and of the module `osiris`. It is not data
// of a real OSIRIS instance: no real snapshot was at hand in sprint 2 (docs/osiris-publications-plan.md §3, still owed), so the
// shapes follow the Portfolio API's documentation (https://wiki.osiris-app.de/api/portfolio/, read 2026-12-10) and §1 of the plan.
// Every name, title and DOI is invented (DOI prefix 10.5555, the test prefix); no person and no ORCID is real.
//
// It covers: three infrastructures, one of which (`example-lab`) no service carries; activity rows with only `_id.$oid` (as the
// current OSIRIS release answers), one with both `id` and `_id` (the `id` wins), one with neither (a bad id); a publication with
// a DOI, one without, one whose DOI is a doi.org link in upper case, one shared by two infrastructures, one listed but hidden
// from the detail (body `status: 404`), and activities that are no publication (a lecture, a workshop).
import type { OsirisFixture } from '../../osiris.ts';
import aligner from './activities-aligner.json' with { type: 'json' };
import browser from './activities-browser.json' with { type: 'json' };
import details from './details.json' with { type: 'json' };
import infrastructures from './infrastructures.json' with { type: 'json' };

/** The infrastructure ids of the snapshot: the SRP ids of two invented services, and one no service carries. */
export const OSIRIS_FIXTURE_IDS = {
  aligner: 'a0000000-0000-4000-8000-000000000001',
  browser: 'a0000000-0000-4000-8000-000000000002',
  unclaimed: 'example-lab',
} as const;

export const OSIRIS_FIXTURE: OsirisFixture = {
  infrastructures,
  activities: {
    [OSIRIS_FIXTURE_IDS.aligner]: aligner,
    [OSIRIS_FIXTURE_IDS.browser]: browser,
  },
  details,
};
