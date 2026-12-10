// A fixed snapshot of the SRP's `/api/v1/submissions/` in two pages, for the tests of the SRP adapter and of the module
// `denbi.srp`. Every name, address and id in it is invented (example.org only); it is not data of the real SRP. It covers
// several categories and the category Toolbox, each status and one unknown (`archived`), an unknown host institute label and
// an unknown service center, several licences, a website Scorpion refuses (`ftp:`) and a record of a wrong shape.
import page1 from './submissions-page-1.json' with { type: 'json' };
import page2 from './submissions-page-2.json' with { type: 'json' };

export const SRP_FIXTURE_PAGES: readonly unknown[] = [page1, page2];
