// kanea-playground FaaS function.
//
// A wasi-http proxy written in plain JavaScript. componentize-js embeds it in a
// SpiderMonkey engine and produces a WebAssembly Component that kanea runs as a
// function on its wasmtime shim. The `fetch` event is invoked by the host for
// every incoming HTTP request (see wasm/wasi-http/build.mjs).

let invocations = 0;
const held = [];

addEventListener('fetch', (event) => {
  event.respondWith(handle(event.request));
});

async function handle(request) {
  invocations += 1;
  const invocation = invocations;
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/healthz') {
    return json({ status: 'ok' });
  }

  if (path === '/fib') {
    const n = clampInt(url.searchParams.get('n'), 30, 0, 93);
    return json({
      source: 'kanea-playground-fn',
      ok: true,
      runtime: 'js/componentize-js',
      n,
      value: fib(n).toString(),
      invocation,
    });
  }

  if (path === '/hog') {
    const raw = url.searchParams.get('mb');
    hog(raw === null ? null : parseInt(raw, 10));
    return json({
      source: 'kanea-playground-fn',
      ok: true,
      runtime: 'js/componentize-js',
      held_mb: heldMb(),
      invocation,
    });
  }

  const headers = {};
  for (const [k, v] of request.headers) headers[k] = v;
  const query = {};
  for (const [k, v] of url.searchParams) query[k] = v;

  return json({
    source: 'kanea-playground-fn',
    ok: true,
    runtime: 'js/componentize-js',
    method: request.method,
    path,
    query,
    headers,
    invocation,
  });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function clampInt(v, def, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}

function fib(n) {
  let a = 0n;
  let b = 1n;
  for (let i = 0; i < n; i++) {
    const t = a + b;
    a = b;
    b = t;
  }
  return a;
}

// Allocate (and hold) memory to pressure the cgroup. With no `mb`, allocate
// without bound until the host OOM-kills the instance — the memory-cap check.
function hog(mb) {
  if (mb === null || Number.isNaN(mb)) {
    for (;;) pushMb();
  }
  for (let i = 0; i < mb; i++) pushMb();
}

function pushMb() {
  const chunk = new Uint8Array(1024 * 1024);
  chunk.fill(0xab);
  held.push(chunk);
}

function heldMb() {
  return held.reduce((sum, b) => sum + b.length, 0) / (1024 * 1024);
}
