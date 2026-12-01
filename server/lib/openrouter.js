/**
 * Client for LLM and Embeddings — supports NVIDIA NIM (https://integrate.api.nvidia.com/v1)
 * and OpenRouter (https://openrouter.ai/api/v1).
 *
 * Primary provider: NVIDIA NIM (direct fast inference)
 * Backup provider:  OpenRouter (used automatically as fallback if NVIDIA NIM keys get rate-limited)
 */

import {
    NVIDIA_BASE,
    OPENROUTER_BASE,
    NVIDIA_EMBED_MODEL,
    OPENROUTER_EMBED_MODEL,
    NVIDIA_CHAT_MODELS,
    OPENROUTER_CHAT_MODELS,
    nvidiaChatKey,
    nvidiaEmbedKey,
    openrouterChatKey,
    openrouterEmbedKey,
    REFERER,
    TITLE,
    EMBED_BATCH,
    MAX_TOKENS,
    TEMPERATURE,
    REQUEST_TIMEOUT_MS,
} from "./config.js";

function headers(key) {
    return {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        "HTTP-Referer": REFERER,
        "X-Title": TITLE,
    };
}

async function fetchWithTimeout(url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function withRetry(fn, { attempts = 3, baseDelayMs = 1200 } = {}) {
    let lastErr;
    for (let i = 0; i < attempts; i++) {
        try {
            return await fn();
        } catch (err) {
            lastErr = err;
            if (!err.retryable || i === attempts - 1) throw err;
            await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** i));
        }
    }
    throw lastErr;
}

function apiError(status, body, provider = "API") {
    const err = new Error(provider + " " + status + ": " + String(body).slice(0, 300));
    err.status = status;
    err.retryable = status === 429 || status >= 500;
    return err;
}

/**
 * nemotron-3.5-embed is asymmetric: NVIDIA requires `input_type` ("query" for
 * a visitor's question, "passage" for the indexed documents) and embeds the two
 * differently, which is what makes retrieval work. It's sent to OpenRouter too,
 * so a fallback query lands in the same space as the indexed passages.
 */
async function embedWithProvider(texts, { baseUrl, key, model, providerName, inputType = 'query' }) {
    const inputs = Array.isArray(texts) ? texts : [texts];
    if (inputs.length === 0) return [];

    const out = [];
    for (let i = 0; i < inputs.length; i += EMBED_BATCH) {
        const batch = inputs.slice(i, i + EMBED_BATCH);
        const vectors = await withRetry(async () => {
            const res = await fetchWithTimeout(baseUrl + "/embeddings", {
                method: "POST",
                headers: headers(key),
                body: JSON.stringify({
                    model,
                    input: batch,
                    encoding_format: "float",
                    input_type: inputType,
                }),
            });

            if (!res.ok) throw apiError(res.status, await res.text(), providerName);

            const json = await res.json();
            if (!Array.isArray(json.data)) {
                throw new Error(providerName + " embeddings: unexpected response shape");
            }
            return json.data
                .slice()
                .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
                .map((d) => d.embedding);
        });
        out.push(...vectors);
    }
    if (out.length !== inputs.length) {
        throw new Error("Embedding count mismatch: got " + out.length + ", expected " + inputs.length);
    }
    return out;
}

/**
 * @param {string|string[]} texts
 * @param {{inputType?: 'query'|'passage'}} [options] "passage" for documents
 *   being indexed, "query" (default) for a question being searched.
 */
export async function embed(texts, { inputType = 'query' } = {}) {
    const nvKey = nvidiaEmbedKey();
    const orKey = openrouterEmbedKey();

    if (!nvKey && !orKey) {
        throw new Error("Neither NVIDIA_EMBED_KEY/NVIDIA_API_KEY nor OPENROUTER_API_KEY is set");
    }

    // 1. Primary: NVIDIA NIM embeddings
    if (nvKey) {
        try {
            return await embedWithProvider(texts, {
                baseUrl: NVIDIA_BASE,
                key: nvKey,
                model: NVIDIA_EMBED_MODEL.replace(/:free$/, ""),
                providerName: "NVIDIA",
                inputType,
            });
        } catch (err) {
            if (!orKey) throw err;
            console.warn(
                `[embed] NVIDIA NIM embeddings failed (${err.status || err.message}), falling back to backup OpenRouter key...`
            );
        }
    }

    // 2. Backup: OpenRouter embeddings
    if (orKey) {
        return await embedWithProvider(texts, {
            baseUrl: OPENROUTER_BASE,
            key: orKey,
            model: OPENROUTER_EMBED_MODEL,
            providerName: "OpenRouter",
            inputType,
        });
    }
}

/**
 * Try each configured embedding provider on its own and report what happened,
 * for server/scripts/check-embed.js. embed() hides a dead primary behind the
 * fallback, which is how the retirement of nemotron-3-embed-1b (410 from both
 * providers on 2026-11-23) went unnoticed until the nightly rebuild had failed
 * for a week.
 * @returns {Promise<{provider: string, model: string, ok: boolean, dim?: number, vector?: number[], error?: string}[]>}
 */
export async function probeEmbeddings(text = 'What did Hetav build for Aetrix 2026?') {
    const providers = [];
    if (nvidiaEmbedKey()) {
        providers.push({ provider: 'NVIDIA', baseUrl: NVIDIA_BASE, key: nvidiaEmbedKey(), model: NVIDIA_EMBED_MODEL.replace(/:free$/, '') });
    }
    if (openrouterEmbedKey()) {
        providers.push({ provider: 'OpenRouter', baseUrl: OPENROUTER_BASE, key: openrouterEmbedKey(), model: OPENROUTER_EMBED_MODEL });
    }
    const results = [];
    for (const p of providers) {
        try {
            const [vec] = await embedWithProvider([text], { ...p, providerName: p.provider, inputType: 'query' });
            results.push({ provider: p.provider, model: p.model, ok: true, dim: vec.length, vector: vec });
        } catch (err) {
            results.push({ provider: p.provider, model: p.model, ok: false, error: String(err.message).slice(0, 200) });
        }
    }
    return results;
}

export async function embedOne(text) {
    const [vec] = await embed([text]);
    return vec;
}

export function stripMarkdown(text) {
    return text
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/(^|\s)\*([^\*\n]+)\*/g, "$1$2")
        .replace(/(^|\s)_([^_\n]+)_/g, "$1$2")
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/^\s*[-*+]\s+/gm, "")
        .replace(/‑/g, "-")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

const REASONING_REQUIRED = /reasoning is mandatory|cannot be disabled/i;

async function completeWith(model, messages, key, maxTokens, temperature, { disableReasoning, baseUrl, providerName }) {
    const actualModel = providerName === "NVIDIA" ? model.replace(/:free$/, "") : model;

    const body = {
        model: actualModel,
        messages,
        max_tokens: maxTokens,
        temperature,
        top_p: 0.9,
    };
    if (disableReasoning) body.reasoning = { enabled: false };

    const res = await fetchWithTimeout(baseUrl + "/chat/completions", {
        method: "POST",
        headers: headers(key),
        body: JSON.stringify(body),
    });

    if (!res.ok) {
        const text = await res.text();
        if (res.status === 400 && disableReasoning && REASONING_REQUIRED.test(text)) {
            const err = new Error(actualModel + " requires reasoning");
            err.needsReasoning = true;
            throw err;
        }
        throw apiError(res.status, text, providerName);
    }

    const json = await res.json();
    const msg = json.choices?.[0]?.message ?? {};
    const content = msg.content || "";

    if (!content.trim()) {
        const err = new Error(providerName + " chat (" + actualModel + "): empty completion");
        err.emptyCompletion = true;
        err.status = 502;
        throw err;
    }
    return stripMarkdown(content);
}

/**
 * Streaming variant of completeWith. Calls `onToken` with raw content deltas as
 * they arrive and resolves with the full text. Reasoning deltas are ignored.
 *
 * Nothing is forwarded until the first content token, so a model that fails or
 * only reasons is still free to fall through to the next one in the chain; once
 * tokens have gone out, a mid-stream failure is final.
 */
async function streamWith(model, messages, key, maxTokens, temperature, { disableReasoning, baseUrl, providerName, onToken }) {
    const actualModel = providerName === "NVIDIA" ? model.replace(/:free$/, "") : model;

    const body = {
        model: actualModel,
        messages,
        max_tokens: maxTokens,
        temperature,
        top_p: 0.9,
        stream: true,
    };
    if (disableReasoning) body.reasoning = { enabled: false };

    const res = await fetchWithTimeout(baseUrl + "/chat/completions", {
        method: "POST",
        headers: headers(key),
        body: JSON.stringify(body),
    }, REQUEST_TIMEOUT_MS * 2);

    if (!res.ok) {
        const text = await res.text();
        if (res.status === 400 && disableReasoning && REASONING_REQUIRED.test(text)) {
            const err = new Error(actualModel + " requires reasoning");
            err.needsReasoning = true;
            throw err;
        }
        throw apiError(res.status, text, providerName);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let full = "";

    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop();
        for (const line of lines) {
            const trimmed = line.trim();
            // Blank lines separate events; ":" lines are keep-alive comments.
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (data === "[DONE]") continue;
            let json;
            try {
                json = JSON.parse(data);
            } catch {
                continue;
            }
            if (json.error) throw apiError(json.error.code || 502, json.error.message || "stream error", providerName);
            const delta = json.choices?.[0]?.delta?.content;
            if (delta) {
                full += delta;
                onToken(delta);
            }
        }
    }

    if (!full.trim()) {
        const err = new Error(providerName + " stream (" + actualModel + "): empty completion");
        err.emptyCompletion = true;
        err.status = 502;
        throw err;
    }
    return full;
}

async function tryChatChain({ providerName, baseUrl, key, models, messages, maxTokens, temperature, onToken }) {
    let lastErr;
    // Once any token has reached the caller, falling back to another model would
    // splice two different answers together — so after that, errors are final.
    let emitted = false;
    const forward = onToken ? (t) => { emitted = true; onToken(t); } : null;

    for (const model of models) {
        for (const attempt of [
            { disableReasoning: true, tokens: maxTokens },
            { disableReasoning: false, tokens: maxTokens * 4 },
        ]) {
            try {
                const opts = { disableReasoning: attempt.disableReasoning, baseUrl, providerName };
                const text = forward
                    ? await streamWith(model, messages, key, attempt.tokens, temperature, { ...opts, onToken: forward })
                    : await completeWith(model, messages, key, attempt.tokens, temperature, opts);
                return {
                    text,
                    model: providerName === "NVIDIA" ? model.replace(/:free$/, "") : model,
                    provider: providerName,
                };
            } catch (err) {
                lastErr = err;
                if (emitted) {
                    err.partial = true;
                    throw err;
                }
                if (attempt.disableReasoning && (err.needsReasoning || err.emptyCompletion)) {
                    console.warn(`[${providerName.toLowerCase()}] ${model}: retrying with reasoning enabled`);
                    continue;
                }
                if (err.status === 429 || err.status === 403 || err.status === 404 || err.status >= 500) {
                    console.warn(`[${providerName.toLowerCase()}] ${model} unavailable (${err.status}), trying next`);
                    break;
                }
                throw err;
            }
        }
    }
    throw lastErr;
}

/**
 * Chat completion with provider and model fallback.
 * Pass `onToken` to stream: raw deltas are forwarded as they arrive and the
 * resolved `text` is the unprocessed full completion (callers strip it).
 */
export async function chat(messages, { maxTokens = MAX_TOKENS, temperature = TEMPERATURE, onToken } = {}) {
    const nvKey = nvidiaChatKey();
    const orKey = openrouterChatKey();

    if (!nvKey && !orKey) {
        throw new Error("Neither NVIDIA_API_KEY nor OPENROUTER_API_KEY is set");
    }

    let lastErr;

    // 1. Primary: NVIDIA NIM
    if (nvKey) {
        try {
            return await tryChatChain({
                providerName: "NVIDIA",
                baseUrl: NVIDIA_BASE,
                key: nvKey,
                models: NVIDIA_CHAT_MODELS,
                messages,
                maxTokens,
                temperature,
                onToken,
            });
        } catch (err) {
            lastErr = err;
            if (!orKey || err.partial) throw err;
            console.warn(
                `[chat] NVIDIA NIM models unavailable or rate-limited (${err.status || err.message}). Falling back to backup OpenRouter key...`
            );
        }
    }

    // 2. Backup / Fallback: OpenRouter
    if (orKey) {
        try {
            return await tryChatChain({
                providerName: "OpenRouter",
                baseUrl: OPENROUTER_BASE,
                key: orKey,
                models: OPENROUTER_CHAT_MODELS,
                messages,
                maxTokens,
                temperature,
                onToken,
            });
        } catch (err) {
            lastErr = err;
            throw err;
        }
    }

    throw lastErr;
}
