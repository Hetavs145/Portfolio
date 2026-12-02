/**
 * Offline checks for the HTTP layer: calls the Vercel entry points (api/*.js)
 * with mock requests. No API keys or network needed, so it runs on every PR
 * (see .github/workflows/agent-eval.yml) before the model-backed eval.
 *
 *   node server/scripts/check-api.js
 *
 * Covers what the Render → Vercel move depends on: the re-exported handlers
 * load, same-origin requests (production and preview URLs) pass CORS while
 * other sites are refused when ALLOWED_ORIGINS is set, preflight and method
 * checks, validation, the per-IP rate limiter, and the health check finding
 * the committed index.
 */

import assert from 'node:assert/strict';

process.env.ALLOWED_ORIGINS = 'https://portfolio.vaquah.in';
const keys = { NVIDIA_API_KEY: process.env.NVIDIA_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };
delete process.env.NVIDIA_API_KEY;
delete process.env.OPENROUTER_API_KEY;

const chat = (await import('../../api/chat.js')).default;
const health = (await import('../../api/health.js')).default;
const lead = (await import('../../api/lead.js')).default;
const fit = (await import('../../api/fit.js')).default;
const { createLimiter } = await import('../lib/http.js');

function mock({ method = 'POST', origin, host = 'portfolio.vaquah.in', body = {}, ip = '203.0.113.7' } = {}) {
    const headers = { host, 'x-forwarded-for': ip };
    if (origin) headers.origin = origin;
    const res = {
        statusCode: 200,
        headers: {},
        body: '',
        setHeader(k, v) {
            this.headers[k.toLowerCase()] = v;
        },
        end(b = '') {
            this.body = b;
        },
    };
    return { req: { method, headers, body }, res };
}

async function call(handler, opts) {
    const { req, res } = mock(opts);
    await handler(req, res);
    return res;
}

const site = 'https://portfolio.vaquah.in';
const checks = [];
const check = async (name, fn) => {
    await fn();
    checks.push(name);
};

await check('health answers and finds the index', async () => {
    const res = await call(health, { method: 'GET', origin: site });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'ok');
    assert.ok(body.chunks > 0, 'index has chunks');
});
await check('wrong method is 405', async () => {
    assert.equal((await call(health, { method: 'POST' })).statusCode, 405);
});
await check('preflight from the site is 204', async () => {
    const res = await call(chat, { method: 'OPTIONS', origin: site });
    assert.equal(res.statusCode, 204);
    assert.equal(res.headers['access-control-allow-origin'], site);
});
await check('a preview deployment (same origin) passes CORS', async () => {
    const preview = 'portfolio-git-x.vercel.app';
    const res = await call(chat, { origin: `https://${preview}`, host: preview, body: { messages: [{ role: 'user', content: 'hi' }] } });
    assert.notEqual(res.statusCode, 403);
});
await check('another site is refused', async () => {
    assert.equal((await call(chat, { origin: 'https://example.org', body: {} })).statusCode, 403);
});
await check('missing keys are reported, not crashed on', async () => {
    const res = await call(chat, { origin: site, body: { messages: [{ role: 'user', content: 'hi' }] } });
    assert.equal(res.statusCode, 500);
    assert.match(res.body, /not configured/);
});
await check('fit validates input', async () => {
    process.env.OPENROUTER_API_KEY = 'placeholder-for-validation-only';
    const res = await call(fit, { origin: site, body: { jd: 'too short' } });
    delete process.env.OPENROUTER_API_KEY;
    assert.equal(res.statusCode, 400);
});
await check('lead validates input', async () => {
    assert.equal((await call(lead, { origin: site, body: { email: 'not-an-email' } })).statusCode, 400);
});
await check('rate limiter blocks per IP', async () => {
    const limit = createLimiter(3, 100);
    const from = (ip) => mock({ ip }).req;
    const results = [1, 2, 3, 4].map(() => Boolean(limit(from('198.51.100.1'))));
    assert.deepEqual(results, [false, false, false, true]);
    assert.equal(limit(from('198.51.100.2')), null, 'another IP is unaffected');
});

Object.assign(process.env, Object.fromEntries(Object.entries(keys).filter(([, v]) => v)));
console.log(`API checks passed (${checks.length}):\n${checks.map((c) => `  ✓ ${c}`).join('\n')}`);
