/**
 * Vercel function: Chat with the portfolio agent (JSON, or Server-Sent Events when asked).
 *
 * All logic lives in server/lib (handlers.js) and is shared with the Express
 * server used for local development, so the two can't drift apart.
 */
export { handleChat as default } from '../server/lib/handlers.js';
