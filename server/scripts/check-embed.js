/**
 * Does the configured embedding model actually work, on each provider?
 *
 *   node server/scripts/check-embed.js
 *
 * Runs in CI (agent-eval on PRs, refresh-kb before it rebuilds the index).
 * Fails when no provider can embed, or when the providers return vectors of
 * different sizes (the fallback would then be useless against the index).
 * A failing primary with a working fallback is reported but not fatal.
 */

import { probeEmbeddings } from '../lib/openrouter.js';

const results = await probeEmbeddings();
if (!results.length) {
    console.log('No embedding keys set: skipping the embedding check.');
    process.exit(0);
}
for (const r of results) {
    console.log(r.ok ? `✓ ${r.provider} ${r.model}: ${r.dim} dims` : `✗ ${r.provider} ${r.model}: ${r.error}`);
}
const ok = results.filter((r) => r.ok);
if (!ok.length) {
    console.error('\nNo embedding provider works with the configured model. Pick a current model in server/lib/config.js.');
    process.exit(1);
}
if (new Set(ok.map((r) => r.dim)).size > 1) {
    console.error('\nProviders return different vector sizes: the fallback cannot search the index. Use the same model on both.');
    process.exit(1);
}
// Same size isn't enough: the fallback must put the same text in the same
// place, or its queries can't find passages the primary indexed.
if (ok.length === 2) {
    const [a, b] = ok.map((r) => r.vector);
    const dot = a.reduce((s, x, i) => s + x * b[i], 0);
    const cos = dot / (Math.hypot(...a) * Math.hypot(...b));
    console.log(`Same question on both providers: cosine ${cos.toFixed(4)}`);
    if (cos < 0.95) {
        console.error('Providers embed the same text differently: the fallback would search the index blind.');
        process.exit(1);
    }
}
if (ok.length < results.length) console.warn('\nWarning: a provider failed; answers rely on the fallback.');
