'use strict';

const fs = require('node:fs');

function loadFn(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  const mod = new WebAssembly.Module(buf);
  const importObj = {};
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind === 'memory') {
      importObj[imp.module] = importObj[imp.module] || {};
      importObj[imp.module][imp.name] = new WebAssembly.Memory({ initial: 2, maximum: 512 });
    }
  }
  const inst = new WebAssembly.Instance(mod, importObj);
  const memory = inst.exports.memory || (importObj.env && importObj.env.memory) || null;
  const fns = {};
  for (const [name, exp] of Object.entries(inst.exports)) {
    if (typeof exp === 'function') fns[name] = exp;
  }

  return {
    file,
    bytes: buf.length,
    exports: Object.keys(fns),
    memory,
    fib(n) {
      const r = inst.exports.fib(BigInt(n));
      return typeof r === 'bigint' ? r.toString() : String(r);
    },
    busy(iters) {
      return inst.exports.busy(iters) >>> 0;
    },
    hash(input) {
      if (!inst.exports.alloc || !inst.exports.fnv1a || !memory) {
        throw new Error('module does not export alloc/fnv1a');
      }
      if (input.length === 0) return 0x811c9dc5;
      const ptr = inst.exports.alloc(input.length) >>> 0;
      const need = ptr + input.length;
      if (need > memory.buffer.byteLength) {
        const pages = Math.ceil((need - memory.buffer.byteLength) / 65536);
        if (memory.grow(pages) < 0) throw new Error('wasm memory grow failed');
      }
      new Uint8Array(memory.buffer, ptr, input.length).set(input);
      return inst.exports.fnv1a(ptr, input.length) >>> 0;
    },
  };
}

module.exports = { loadFn };
