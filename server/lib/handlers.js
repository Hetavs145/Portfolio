/**
 * Request handlers for the agent API, written against plain Node req/res so the
 * same code serves both entry points:
 *
 *   api/*.js         Vercel functions — what production runs
 *   server/index.js  Express — local development, or any long-running host
 *
 * Each handler does CORS, method check, rate limit and validation, then hands
 * off to lib/respond.js. Requests arrive with req.body already parsed as JSON
 * (Vercel parses it; Express uses express.json()).
 */

import { respondChat, respondFit } from './respond.js';
import { MIN_JD_CHARS, MAX_JD_CHARS } from './fit.js';
import { validateLead, deliverLead } from './leads.js';
import { loadIndex } from './vectorstore.js';
import { retrieve } from './retrieve.js';
import { MAX_MESSAGE_CHARS, MAX_HISTORY_TURNS, RATE_PER_MINUTE, RATE_PER_DAY } from './config.js';
import { applyCors, createLimiter, rejectIfLimited } from './http.js';

const chatLimit = createLimiter(RATE_PER_MINUTE, RATE_PER_DAY);
const fitLimit = createLimiter(3, 15); // each fit check is one larger model call
const leadLimit = createLimiter(2, 5); // a person leaves their email once, not fifty times

function json(res, status, body) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
}

/** CORS + preflight + method check. Returns false when the request is already answered. */
function gate(req, res, method) {
    if (!applyCors(req, res, `${method}, OPTIONS`)) return false;
    if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return false;
    }
    if (req.method !== method) {
        json(res, 405, { error: 'Method not allowed' });
        return false;
    }
    return true;
}

const keysMissing = () => !process.env.NVIDIA_API_KEY && !process.env.OPENROUTER_API_KEY;

/** POST /api/chat — JSON by default; Server-Sent Events when the client asks for a stream. */
export async function handleChat(req, res) {
    if (!gate(req, res, 'POST')) return;
    if (keysMissing()) return json(res, 500, { error: 'NVIDIA_API_KEY or OPENROUTER_API_KEY not configured' });

    const { messages } = req.body ?? {};
    if (!Array.isArray(messages) || messages.length === 0) return json(res, 400, { error: 'messages array required' });
    if (messages.length > MAX_HISTORY_TURNS * 2) return json(res, 400, { error: 'Conversation too long' });
    if (messages.some((m) => typeof m?.content === 'string' && m.content.length > MAX_MESSAGE_CHARS)) {
        return json(res, 400, { error: `Messages must be under ${MAX_MESSAGE_CHARS} characters` });
    }
    // Validate before counting, so a malformed request doesn't use up the visitor's allowance.
    if (rejectIfLimited(res, chatLimit(req))) return;
    return respondChat(req, res, messages);
}

/** POST /api/fit — recruiter mode: job description -> honest fit summary. */
export async function handleFit(req, res) {
    if (!gate(req, res, 'POST')) return;
    if (keysMissing()) return json(res, 500, { error: 'NVIDIA_API_KEY or OPENROUTER_API_KEY not configured' });

    const jd = typeof req.body?.jd === 'string' ? req.body.jd.trim() : '';
    if (jd.length < MIN_JD_CHARS) return json(res, 400, { error: 'Paste the full job description (a few lines at least).' });
    if (jd.length > MAX_JD_CHARS) return json(res, 400, { error: `Job description must be under ${MAX_JD_CHARS} characters.` });
    if (rejectIfLimited(res, fitLimit(req))) return;
    return respondFit(req, res, jd);
}

/** POST /api/lead — recruiter mode: "leave your email" -> Telegram message to Hetav. */
export async function handleLead(req, res) {
    if (!gate(req, res, 'POST')) return;
    const check = validateLead(req.body);
    if (!check.ok) return json(res, 400, { error: check.error });
    if (rejectIfLimited(res, leadLimit(req))) return;
    const delivered = await deliverLead(check.lead);
    if (!delivered) {
        return json(res, 503, { error: "Couldn't send that right now — please email hetavs145@gmail.com directly." });
    }
    return json(res, 200, { ok: true });
}

/** GET /api/health — is the agent up, which provider, which index. */
let embeddingProbe;
export async function handleHealth(req, res) {
    if (!gate(req, res, 'GET')) return;
    const index = loadIndex({ quiet: true });
    // Optional fixed, cached query checks actual packaged inference without a chat key.
    // The normal health check remains cheap and never contacts any provider.
    const probe = req.query?.probe === 'embedding' || new URL(req.url || '/', 'http://localhost').searchParams.get('probe') === 'embedding';
    let embeddingReady;
    if (probe) {
        embeddingProbe ??= retrieve('What is TrafficMind?').then(({ mode, hits }) => ({
            ready: mode.startsWith('hybrid') && hits.some(({ chunk }) => /TrafficMind/i.test(chunk.title)), mode,
        })).catch(() => ({ ready: false, mode: 'unavailable' }));
        embeddingReady = await embeddingProbe;
    }
    return json(res, embeddingReady && !embeddingReady.ready ? 503 : 200, {
        status: embeddingReady && !embeddingReady.ready ? 'degraded' : 'ok',
        ...(probe ? { embeddingProbe: embeddingReady } : {}),
        agent: 'portfolio-rag-agent',
        provider: process.env.NVIDIA_API_KEY ? 'nvidia-nim' : process.env.OPENROUTER_API_KEY ? 'openrouter' : null,
        backupProvider: process.env.NVIDIA_API_KEY && process.env.OPENROUTER_API_KEY ? 'openrouter' : null,
        retrieval: index?.vectorsUsable ? 'vector' : index ? 'lexical (index model mismatch)' : 'lexical (no index)',
        embeddingModel: index?.model ?? null,
        embeddingDimension: index?.dim ?? null,
        chunks: index?.chunks.length ?? 0,
        indexBuiltAt: index?.builtAt ?? null,
    });
}
