/** Fetch verified, pinned public model assets at build time only. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MODEL_ID, MODEL_REVISION, MODEL_DIR } from '../lib/local-embed.js';

const checksums = {
    'config.json': '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
    'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
    'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
    'special_tokens_map.json': 'b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3',
    'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
for (const [file, expected] of Object.entries(checksums)) {
    const dest = path.join(MODEL_DIR, MODEL_ID, file);
    const current = await fs.readFile(dest).catch(() => null);
    if (current && hash(current) === expected) continue;
    const res = await fetch(`https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${file}`, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`${file}: download failed (${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (hash(bytes) !== expected) throw new Error(`${file}: SHA-256 mismatch`);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(`${dest}.tmp`, bytes);
    await fs.rename(`${dest}.tmp`, dest);
}
console.log(`Prepared ${MODEL_ID} (${MODEL_REVISION}) for offline CPU inference.`);
