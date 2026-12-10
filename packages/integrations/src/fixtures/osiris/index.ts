// Two snapshots of the OSIRIS Portfolio API, for the tests of the OSIRIS adapter and of the module `osiris`.
//
// `OSIRIS_REAL_SNAPSHOT` (`real/`) is the answer of the de.NBI OSIRIS instance on 2026-12-10 (docs/osiris-publications-plan.md
// §1): its five public infrastructures, the activities of one (19 publications, every row with only `_id.$oid`) and of one
// without any, and the details of the 19. What names a person is replaced by "(removed: names people)": the authors, the
// rendered `html`, `print` and `search`, `bibtex`, `ris`, the values of `fields`, an image's uploader; a logo, an image and the
// descriptions are cut short. Titles, DOIs, journals and departments are kept: they are public bibliographic data.
//
// `OSIRIS_FIXTURE` is INVENTED, for the cases the real snapshot does not hold (a row with `id`, a row without any id, a
// publication hidden from the detail, a DOI link in upper case, activities that are no publication, an activity two
// infrastructures share). Its shapes follow the Portfolio API's documentation (https://wiki.osiris-app.de/api/portfolio/) and
// agree with the real snapshot. Every name, title and DOI in it is invented (DOI prefix 10.5555, the test prefix); no person and
// no ORCID is real.
//
// It covers: three infrastructures, one of which (`example-lab`) no service carries; activity rows with only `_id.$oid` (as the
// current OSIRIS release answers), one with both `id` and `_id` (the `id` wins), one with neither (a bad id); a publication with
// a DOI, one without, one whose DOI is a doi.org link in upper case, one shared by two infrastructures, one listed but hidden
// from the detail (body `status: 404`), and activities that are no publication (a lecture, a workshop).
import { readFileSync } from 'node:fs';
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

/** Infrastructure ids of the real snapshot: SRP ids of approved de.NBI services, one with publications and one without. */
export const OSIRIS_REAL_IDS = {
  cats: '74658f92-cd74-48f5-addb-b56349169171',
  aceseq: '8b0024a4-a0b0-4054-a324-5a9787eadede',
} as const;

// Read at run time, not imported: an imported JSON file becomes a literal type in every TypeScript program that reaches it
// (the type check and the typed lint), and these answers are large.
const real = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(`./real/${file}`, import.meta.url), 'utf8'));

export const OSIRIS_REAL_SNAPSHOT: OsirisFixture = {
  infrastructures: real('infrastructures.json'),
  activities: {
    [OSIRIS_REAL_IDS.cats]: real('activities-cats.json'),
    [OSIRIS_REAL_IDS.aceseq]: real('activities-empty.json'),
  },
  details: real('details.json') as Record<string, unknown>,
};
