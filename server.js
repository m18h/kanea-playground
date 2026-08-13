'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const { Stats } = require('./lib/stats');
const { loadFn } = require('./lib/wasm');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const WASM_PATH = process.env.WASM_PATH || path.join(__dirname, 'pkg', 'fn.wasm');
const FUNCTION_URL = (process.env.FUNCTION_URL || '').replace(/\/$/, '');

const INSTANCE_ID = crypto.randomUUID();
const STARTED = new Date();

const stats = new Stats();
const wasm = loadFn(WASM_PATH);
if (wasm) {
  console.log(`[wasm] loaded ${wasm.file} (${wasm.bytes} bytes) exports=${wasm.exports.join(',')}`);
} else {
  console.warn(`[wasm] module not found at ${WASM_PATH} — /api/fib and wasm-engine /api/cpu disabled`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

const PAGES = {
  '/': 'index.html',
  '/echo': 'echo.html',
  '/latency': 'latency.html',
  '/stream': 'stream.html',
  '/wasm': 'wasm.html',
};

function clampInt(v, def, min, max) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function jsBusy(iters) {
  let x = 0x9e3779b9 >>> 0;
  for (let i = 0; i < iters; i++) {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    x = (x + i) >>> 0;
  }
  return x >>> 0;
}

function instanceInfo() {
  const mem = process.memoryUsage();
  const cpus = os.cpus();
  return {
    hostname: os.hostname(),
    instanceId: INSTANCE_ID,
    pid: process.pid,
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    cpus: cpus.length,
    cpuModel: cpus[0] ? cpus[0].model.trim() : null,
    loadavg: os.loadavg().map((x) => +x.toFixed(2)),
    memory: {
      rss_mb: +(mem.rss / 1048576).toFixed(1),
      heap_used_mb: +(mem.heapUsed / 1048576).toFixed(1),
      heap_total_mb: +(mem.heapTotal / 1048576).toFixed(1),
      system_total_mb: Math.round(os.totalmem() / 1048576),
      system_free_mb: Math.round(os.freemem() / 1048576),
    },
    uptime_s: Math.round(process.uptime()),
    startedAt: STARTED.toISOString(),
    wasm: wasm
      ? { loaded: true, bytes: wasm.bytes, exports: wasm.exports }
      : { loaded: false },
    functionUrl: FUNCTION_URL || null,
    env: Object.fromEntries(
      Object.entries(process.env)
        .filter(([k]) => /^(PORT|HOST|NODE_ENV|KANEA|FUNCTION_URL|VERSION|GIT_)/.test(k))
        .sort(),
    ),
  };
}

const heldBuffers = [];

const routes = {
  'GET /healthz': (req, res) => sendJSON(res, 200, { status: 'ok' }),

  'GET /readyz': (req, res) =>
    sendJSON(res, wasm ? 200 : 200, { ready: true, wasm: !!wasm }),

  'GET /api/info': (req, res) => sendJSON(res, 200, instanceInfo()),

  'GET /api/stats': (req, res) => sendJSON(res, 200, stats.snapshot()),

  'GET /metrics': (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
    res.end(stats.prometheus(!!wasm));
  },

  'GET /api/echo': async (req, res, url) => {
    sendJSON(res, 200, {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      remoteAddress: req.socket.remoteAddress,
    });
  },

  'POST /api/echo': async (req, res, url) => {
    const body = await readBody(req);
    sendJSON(res, 200, {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      remoteAddress: req.socket.remoteAddress,
      bodyBytes: body.length,
      body: body.toString('utf8').slice(0, 4096),
    });
  },

  'GET /api/io': async (req, res, url) => {
    const ms = clampInt(url.searchParams.get('ms'), 100, 0, 60000);
    const t0 = process.hrtime.bigint();
    await new Promise((r) => setTimeout(r, ms));
    const waited = Number(process.hrtime.bigint() - t0) / 1e6;
    sendJSON(res, 200, { requested_ms: ms, waited_ms: +waited.toFixed(2), hostname: os.hostname() });
  },

  'GET /api/cpu': (req, res, url) => {
    const iters = clampInt(url.searchParams.get('iters'), 5_000_000, 1, 200_000_000);
    const want = url.searchParams.get('engine');
    const engine = want === 'js' || !wasm ? 'js' : 'wasm';
    const t0 = process.hrtime.bigint();
    const result = engine === 'wasm' ? wasm.busy(iters) : jsBusy(iters);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    sendJSON(res, 200, {
      engine, iters, result, duration_ms: +ms.toFixed(3), hostname: os.hostname(),
    });
  },

  'GET /api/fib': (req, res, url) => {
    if (!wasm) return sendJSON(res, 503, { error: 'wasm module not loaded' });
    const n = clampInt(url.searchParams.get('n'), 30, 0, 93);
    const t0 = process.hrtime.bigint();
    const value = wasm.fib(n);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    sendJSON(res, 200, { n, value, duration_ms: +ms.toFixed(4), engine: 'wasm', hostname: os.hostname() });
  },

  'GET /api/hash': (req, res, url) => {
    if (!wasm) return sendJSON(res, 503, { error: 'wasm module not loaded' });
    const data = Buffer.from(url.searchParams.get('data') || '', 'utf8');
    const h = wasm.hash(data);
    sendJSON(res, 200, { bytes: data.length, fnv1a32: h.toString(16).padStart(8, '0'), engine: 'wasm' });
  },

  'POST /api/hash': async (req, res) => {
    if (!wasm) return sendJSON(res, 503, { error: 'wasm module not loaded' });
    const body = await readBody(req, 4 * 1024 * 1024);
    const h = wasm.hash(body);
    sendJSON(res, 200, { bytes: body.length, fnv1a32: h.toString(16).padStart(8, '0'), engine: 'wasm' });
  },

  'GET /api/stream': async (req, res, url) => {
    const chunks = clampInt(url.searchParams.get('chunks'), 20, 1, 1000);
    const size = clampInt(url.searchParams.get('size'), 1024, 1, 65536);
    const delay = clampInt(url.searchParams.get('delay'), 20, 0, 5000);
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    for (let i = 1; i <= chunks; i++) {
      const header = `# chunk ${i}/${chunks} `;
      res.write(header + 'x'.repeat(Math.max(0, size - header.length - 1)) + '\n');
      if (delay > 0 && i < chunks) await new Promise((r) => setTimeout(r, delay));
    }
    res.end(`# done chunks=${chunks} size=${size} delay=${delay}\n`);
  },

  'GET /api/error': (req, res, url) => {
    const rate = Math.max(0, Math.min(1, Number(url.searchParams.get('rate') ?? 1)));
    if (Math.random() < rate) {
      return sendJSON(res, 500, { error: 'synthetic failure', hostname: os.hostname() });
    }
    sendJSON(res, 200, { ok: true, hostname: os.hostname() });
  },

  'GET /api/alloc': (req, res, url) => {
    const mb = clampInt(url.searchParams.get('mb'), 8, 1, 256);
    const hold = url.searchParams.get('hold') === '1';
    const buf = Buffer.alloc(mb * 1024 * 1024);
    for (let i = 0; i < buf.length; i += 4096) buf[i] = 1;
    if (hold) {
      heldBuffers.push(buf);
      if (heldBuffers.length > 32) heldBuffers.shift();
    }
    sendJSON(res, 200, {
      allocated_mb: mb,
      held: hold,
      held_buffers: heldBuffers.length,
      held_mb: heldBuffers.length * mb,
      rss_mb: +(process.memoryUsage().rss / 1048576).toFixed(1),
      hostname: os.hostname(),
    });
  },

  'DELETE /api/alloc': (req, res) => {
    const freed = heldBuffers.length;
    heldBuffers.length = 0;
    sendJSON(res, 200, { freed_buffers: freed, rss_mb: +(process.memoryUsage().rss / 1048576).toFixed(1) });
  },

  'GET /api/fn-proxy': async (req, res) => {
    if (!FUNCTION_URL) return sendJSON(res, 503, { error: 'FUNCTION_URL not configured on this deployment' });
    const prefix = '/api/fn-proxy';
    const rest = req.url.slice(prefix.length) || '/';
    const target = FUNCTION_URL + (rest.startsWith('/') ? rest : '/' + rest);
    const t0 = process.hrtime.bigint();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const upstream = await fetch(target, { signal: ctrl.signal });
      const text = await upstream.text();
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      sendJSON(res, 200, {
        target,
        status: upstream.status,
        duration_ms: +ms.toFixed(2),
        headers: Object.fromEntries(upstream.headers),
        body: text.slice(0, 4096),
      });
    } catch (err) {
      sendJSON(res, 502, { target, error: String((err && err.cause) || err) });
    } finally {
      clearTimeout(timer);
    }
  },
};

function serveStatic(req, res, pathname) {
  const page = PAGES[pathname];
  let file;
  if (page) {
    file = path.join(PUBLIC_DIR, page);
  } else {
    const resolved = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
      return sendJSON(res, 403, { error: 'forbidden' });
    }
    file = resolved;
  }
  fs.readFile(file, (err, data) => {
    if (err) return sendJSON(res, 404, { error: 'not found', path: pathname });
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(data);
  });
}

function createApp() {
  return http.createServer(async (req, res) => {
    stats.inflight += 1;
    let bytes = 0;
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = (chunk, ...args) => {
      if (chunk) bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      return origWrite(chunk, ...args);
    };
    res.end = (chunk, ...args) => {
      if (chunk && typeof chunk !== 'function') {
        bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      }
      return origEnd(chunk, ...args);
    };

    const t0 = process.hrtime.bigint();
    let route = 'other';
    try {
      const url = new URL(req.url, 'http://internal');
      const handler =
        routes[`${req.method} ${url.pathname}`] ||
        (url.pathname.startsWith('/api/fn-proxy') && req.method === 'GET'
          ? routes['GET /api/fn-proxy']
          : null);
      if (handler) {
        route = url.pathname;
        await handler(req, res, url);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        route = 'static';
        serveStatic(req, res, url.pathname);
      } else {
        sendJSON(res, 405, { error: 'method not allowed' });
      }
    } catch (err) {
      if (!res.headersSent) sendJSON(res, 500, { error: String((err && err.message) || err) });
      else origEnd.call(res);
    } finally {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      stats.inflight -= 1;
      stats.record(route, res.statusCode, ms, bytes);
      if (process.env.LOG === '1') {
        console.log(JSON.stringify({ method: req.method, url: req.url, status: res.statusCode, ms: +ms.toFixed(2) }));
      }
    }
  });
}

if (require.main === module) {
  const server = createApp();
  server.listen(PORT, HOST, () => {
    console.log(JSON.stringify({
      event: 'listening',
      hostname: os.hostname(),
      instance: INSTANCE_ID,
      address: server.address(),
      wasm: !!wasm,
    }));
  });
}

module.exports = { createApp, instanceInfo };
