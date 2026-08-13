import { componentize } from '@bytecodealliance/componentize-js';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

const { component, imports } = await componentize({
  sourcePath: join(here, 'index.js'),
  witPath: join(here, 'wit'),
  worldName: 'proxy',
});

await mkdir(join(root, 'pkg'), { recursive: true });
await writeFile(join(root, 'pkg', 'http-fn.wasm'), component);
console.log(
  `[wasm] pkg/http-fn.wasm (${component.length} bytes, ${imports.length} imports)`,
);
