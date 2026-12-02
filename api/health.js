/**
 * Vercel function: Health check: provider, retrieval mode and index status.
 *
 * All logic lives in server/lib (handlers.js) and is shared with the Express
 * server used for local development, so the two can't drift apart.
 */
export { handleHealth as default } from '../server/lib/handlers.js';
