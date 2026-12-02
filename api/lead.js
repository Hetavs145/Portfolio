/**
 * Vercel function: Recruiter mode: lead capture -> Telegram.
 *
 * All logic lives in server/lib (handlers.js) and is shared with the Express
 * server used for local development, so the two can't drift apart.
 */
export { handleLead as default } from '../server/lib/handlers.js';
