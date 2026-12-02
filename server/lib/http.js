/**
 * HTTP plumbing shared by both entry points: the Vercel functions in api/ (what
 * production runs) and the Express server in server/index.js (local dev, or any
 * long-running host).
 */

import { waitUntil } from '@vercel/functions';
import { allowedOrigins } from './config.js';

/* ------------------------------------------------------------------ CORS --- */

/**
 * Set CORS headers. Returns false (after sending a 403) when the origin isn't
 * allowed.
 *
 * Same-origin requests are always allowed: on Vercel the site calls its own
 * /api, and preview deployments live on their own *.vercel.app hosts, so an
 * ALLOWED_ORIGINS list naming only the production domain must not lock them out.
 */
export function applyCors(req, res, methods = 'POST, OPTIONS') {
    const origin = req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    let sameOrigin = false;
    try {
        sameOrigin = Boolean(origin && host && new URL(origin).host === host);
    } catch {
        // "Origin: null" (sandboxed iframes, file://) is never same-origin
    }
    const origins = allowedOrigins();

    if (!origins) {
        res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (origin && (sameOrigin || origins.includes(origin))) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    } else if (origin) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Origin not allowed' }));
        return false;
    }
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return true;
}

/* ------------------------------------------------------------ rate limit --- */

/** The visitor's IP, behind Vercel's or any other proxy. */
export function clientIp(req) {
    const forwarded = req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip'];
    if (forwarded) return String(forwarded).split(',')[0].trim();
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * In-memory per-IP limits: N per minute and M per day. The endpoints spend an
 * API key, and before limits existed anyone could drain it.
 *
 * On Vercel each running instance keeps its own counts, and instances come and
 * go, so this is a speed bump rather than a hard wall: enough to stop a casual
 * script, which is what a portfolio needs. The model providers' own quotas are
 * the backstop.
 *
 * @returns {(req) => string | null} the error message when over the limit, else null
 */
export function createLimiter(perMinute, perDay) {
    const buckets = new Map();
    return function check(req) {
        const ip = clientIp(req);
        const now = Date.now();
        const bucket = buckets.get(ip) ?? { minute: [], day: [] };
        bucket.minute = bucket.minute.filter((t) => now - t < 60_000);
        bucket.day = bucket.day.filter((t) => now - t < 86_400_000);

        if (bucket.minute.length >= perMinute) return 'Slow down a moment — too many messages.';
        if (bucket.day.length >= perDay) return 'Daily limit reached. Try again tomorrow.';

        bucket.minute.push(now);
        bucket.day.push(now);
        buckets.set(ip, bucket);
        // Bound memory on a long-lived instance.
        if (buckets.size > 5000) {
            for (const [k, v] of buckets) if (v.day.length === 0) buckets.delete(k);
        }
        return null;
    };
}

/** Send a 429 for a limiter result; returns true when the request was rejected. */
export function rejectIfLimited(res, message) {
    if (!message) return false;
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: message }));
    return true;
}

/* ------------------------------------------------------ background work --- */

// On Vercel, a function can be frozen as soon as its response ends, which
// would cut off work that runs after the reply (the unanswered-question report:
// a GitHub issue and a Telegram alert). waitUntil keeps the function alive
// until that promise settles. Outside a Vercel request it has nothing to
// extend, and the promise simply runs on.
export function runAfterResponse(promise) {
    if (!promise || typeof promise.then !== 'function') return;
    const safe = promise.catch((err) => console.warn('[background]', err?.message ?? err));
    try {
        waitUntil(safe);
    } catch {
        // not inside a Vercel request: nothing to extend
    }
}
