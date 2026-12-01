/**
 * Portfolio RAG agent — Express server for local development (npm run server)
 * or any long-running Node host.
 *
 * Production runs the same handlers as Vercel functions (api/*.js). All logic
 * lives in ./lib/handlers.js, so the two entry points can't drift apart the way
 * the old duplicated files did.
 */

import express from 'express';

import { handleChat, handleFit, handleLead, handleHealth } from './lib/handlers.js';
import { loadIndex } from './lib/vectorstore.js';
import { allowedOrigins } from './lib/config.js';

const app = express();
const PORT = process.env.PORT || 3001;

// Behind a proxy, the visitor's IP is in X-Forwarded-For (read by lib/http.js).
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

app.get('/', handleHealth);
app.all('/api/health', handleHealth);
app.all('/api/chat', handleChat);
app.all('/api/fit', handleFit);
app.all('/api/lead', handleLead);

// Malformed JSON and other errors: a clean response rather than a stack trace.
app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error('[server]', err?.message);
    return res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
    const index = loadIndex();
    const origins = allowedOrigins();
    console.log(`Portfolio Agent Server on :${PORT}`);
    console.log(`  retrieval: ${index?.vectorsUsable ? 'vector' : 'lexical fallback'}`);
    console.log(`  origins:   ${origins ? origins.join(', ') : 'ALL (ALLOWED_ORIGINS unset)'}`);
});
