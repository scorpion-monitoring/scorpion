// The names of osiris that other code needs.

/**
 * Decide the removals an import held (release or dismiss them), and (sprint 4) read the run reports. Held by Admin only: no role
 * gets it by default. Checked by the held removals' methods and, from sprint 4, by their routes.
 */
export const PERMISSION_ADMIN = 'osiris.admin';

/** The secret that holds the OSIRIS Portfolio API key (`pnpm scorpion set-secret osiris.api-key`). */
export const API_KEY_SECRET = 'osiris.api-key';
