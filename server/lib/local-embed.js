// Pinned, local CPU embeddings: no API key, quota, or inference-provider calls.
import { fileURLToPath } from 'node:url';

export const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
export const MODEL_REVISION = '751bff37182d3f1213fa05d7196b954e230abad9';
export const MODEL_VERSION = `${MODEL_ID}@${MODEL_REVISION}:q8:mean:normalized`;
export const MODEL_DIM = 384;
export const MODEL_DIR = fileURLToPath(new URL('../models/', import.meta.url));
let extractorPromise;

async function extractor() {
    if (!extractorPromise) {
        extractorPromise = (async () => {
            const { env, pipeline } = await import('@huggingface/transformers');
            env.allowLocalModels = true;
            env.allowRemoteModels = false;
            env.useFSCache = false;
            env.localModelPath = MODEL_DIR;
            return pipeline('feature-extraction', MODEL_ID, {
                dtype: 'q8', device: 'cpu', local_files_only: true,
                session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
            });
        })().catch((err) => { extractorPromise = undefined; throw err; });
    }
    return extractorPromise;
}

// MiniLM is symmetric; query and passage share one encoder and pooling method.
// Keep batches small to bound CPU memory; the tokenizer truncates to the tokenizer's 512-token limit.
export async function embedLocal(texts) {
    const inputs = Array.isArray(texts) ? texts : [texts];
    if (!inputs.length) return [];
    const run = await extractor();
    const vectors = [];
    for (let i = 0; i < inputs.length; i += 8) {
        const batch = inputs.slice(i, i + 8);
        const output = await run(batch, { pooling: 'mean', normalize: true });
        vectors.push(...output.tolist());
    }
    if (vectors.length !== inputs.length || vectors.some((v) => v.length !== MODEL_DIM || !v.every(Number.isFinite))) {
        throw new Error('Local embedding shape or values invalid');
    }
    return vectors;
}
