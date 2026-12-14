// The only file other modules may import. osiris offers no service to other modules: its runs and its account are commands and
// a job, its report and the held removals are its own routes and pages, and "From OSIRIS" is a contribution to bibliometrics'
// registry `biblio.publicationOrigin`. The route definitions are here for their contract tests in apps/server.
export { API_KEY_SECRET, PERMISSION_ADMIN } from './service/permissions.ts';
export { RUN_FINISHED_EVENT, runFinishedSchema, type RunFinished } from './service/events.ts';
export { IMPORT_JOB } from './service/job.ts';
export {
  dismissHeldRoute,
  heldOutcomeSchema,
  heldSetSchema,
  listHeldRoute,
  listProblemsRoute,
  listRunsRoute,
  problemListSchema,
  releaseHeldRoute,
  runSchema,
} from './routes.ts';
