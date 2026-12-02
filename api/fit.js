/**
 * Vercel function: Recruiter mode: job description -> fit summary.
 *
 * All logic lives in server/lib (handlers.js) and is shared with the Express
 * server used for local development, so the two can't drift apart.
 */
export { handleFit as default } from '../server/lib/handlers.js';
