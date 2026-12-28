/** Fail fast if the exact bundled model cannot embed queries and passages. */
import assert from 'node:assert/strict';
import { embed } from '../lib/openrouter.js';
import { EMBED_MODEL } from '../lib/config.js';
import { cosine } from '../lib/vectorstore.js';
import { MODEL_DIM } from '../lib/local-embed.js';
const [q] = await embed('What is TrafficMind?', { inputType: 'query' });
const [relevant, unrelated] = await embed(['TrafficMind is an AI co-pilot for traffic incident command.', 'A recipe for chocolate cake.'], { inputType: 'passage' });
for (const v of [q, relevant, unrelated]) {
    assert.equal(v.length, MODEL_DIM);
    assert(v.every(Number.isFinite));
    assert(Math.abs(Math.hypot(...v) - 1) < 0.001);
}
assert(cosine(q, relevant) > cosine(q, unrelated), 'semantic ranking failed');
console.log(`Local model check passed: ${EMBED_MODEL} · ${MODEL_DIM} dimensions · related-passage cosine ${cosine(q, relevant).toFixed(3)}`);
