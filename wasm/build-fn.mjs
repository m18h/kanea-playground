import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const wabt = await require('wabt')();
const source = await readFile(join(here, 'fn.wat'), 'utf8');
const module = wabt.parseWat('fn.wat', source, { features: { mutableGlobals: true } });
module.validate();
const { buffer } = module.toBinary({});

await mkdir(join(root, 'pkg'), { recursive: true });
await writeFile(join(root, 'pkg', 'fn.wasm'), buffer);
console.log(`[wasm] pkg/fn.wasm (${buffer.length} bytes)`);
