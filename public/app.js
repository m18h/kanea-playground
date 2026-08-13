'use strict';

const $ = (sel) => document.querySelector(sel);
const page = document.body.dataset.page;

async function getJSON(url, opts) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  return data;
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MiB`;
  return `${(n / 1073741824).toFixed(2)} GiB`;
}

function kv(pairs) {
  return pairs
    .map(([k, v, cls]) => `<div class="k">${k}</div><div class="v ${cls || ''}">${v}</div>`)
    .join('');
}

function card(title, pairs) {
  return `<div class="card"><h2>${title}</h2><div class="kv">${kv(pairs)}</div></div>`;
}

if (page === 'dashboard') {
  const ENDPOINTS = [
    ['GET', '/healthz', 'liveness probe'],
    ['GET', '/readyz', 'readiness probe'],
    ['GET', '/api/info', 'instance identity: hostname, pid, versions, memory'],
    ['GET', '/api/stats', 'request counters and latency percentiles'],
    ['GET', '/metrics', 'prometheus scrape target'],
    ['GET', '/api/echo', 'request echo: headers, query, peer address'],
    ['POST', '/api/echo', 'echo with body'],
    ['GET', '/api/io?ms=200', 'async wait — concurrency without blocking'],
    ['GET', '/api/cpu?iters=5000000', 'cpu burn (wasm engine by default, ?engine=js to compare)'],
    ['GET', '/api/fib?n=30', 'wasm compute (i64)'],
    ['GET', '/api/hash?data=x', 'wasm fnv1a over input (POST for bodies)'],
    ['GET', '/api/stream?chunks=20&size=1024&delay=20', 'chunked streaming response'],
    ['GET', '/api/error?rate=1', 'synthetic 500s (?rate=0..1)'],
    ['GET', '/api/alloc?mb=16&hold=1', 'memory pressure (hold=1 keeps it; DELETE frees)'],
    ['GET', '/api/fn-proxy/fib?n=30', 'proxy call to the kanea wasm function (FUNCTION_URL)'],
  ];

  $('#endpoint-rows').innerHTML = ENDPOINTS
    .map(([m, p, d]) => `<tr><td>${m}</td><td><a href="${p}" target="_blank">${p}</a></td><td class="muted">${d}</td></tr>`)
    .join('');

  let lastTotal = null;
  let lastT = null;

  async function pollInfo() {
    try {
      const info = await getJSON('/api/info');
      $('#hostname').textContent = info.hostname;
      $('#nodever').textContent = info.node;
      $('#badges').innerHTML = [
        ['instance', info.instanceId.slice(0, 8)],
        ['pid', info.pid],
        ['node', info.node],
        ['platform', info.platform],
        ['cpus', info.cpus],
        ['uptime', `${info.uptime_s}s`],
        ['wasm', info.wasm.loaded ? 'loaded' : 'missing'],
        ['function', info.functionUrl ? 'configured' : 'not set'],
      ].map(([k, v]) => `<span class="badge">${k} <b>${v}</b></span>`).join('');

      $('#info-grid').innerHTML = [
        card('process', [
          ['started', info.startedAt],
          ['pid', info.pid],
          ['rss', `${info.memory.rss_mb} MiB`],
          ['heap', `${info.memory.heap_used_mb} / ${info.memory.heap_total_mb} MiB`],
        ]),
        card('host', [
          ['hostname', info.hostname],
          ['cpus', `${info.cpus} × ${info.cpuModel || '?'}`],
          ['loadavg', info.loadavg.join(' ')],
          ['system mem', `${info.memory.system_free_mb} / ${info.memory.system_total_mb} MiB free`],
        ]),
        card('wasm module', info.wasm.loaded
          ? [['status', 'loaded', 'ok'], ['size', fmtBytes(info.wasm.bytes)], ['exports', info.wasm.exports.join(', ')]]
          : [['status', 'not loaded — run make wasm', 'bad']]),
        card('environment', Object.entries(info.env).length
          ? Object.entries(info.env)
          : [['visible vars', 'none (PORT/NODE_ENV/KANEA_*/… only)']]),
      ].join('');
    } catch (err) {
      $('#hostname').textContent = `unreachable: ${err.message}`;
    }
  }

  async function pollStats() {
    try {
      const s = await getJSON('/api/stats');
      const now = performance.now();
      let rps = s.requests_per_s;
      if (lastTotal !== null) {
        const dt = (now - lastT) / 1000;
        if (dt > 0) rps = ((s.requests_total - lastTotal) / dt).toFixed(1);
      }
      lastTotal = s.requests_total;
      lastT = now;

      const lat = s.latency_ms;
      const statuses = Object.entries(s.by_status).map(([k, v]) => `${k}: ${v}`).join(' · ') || '—';
      const routes = Object.entries(s.by_route)
        .slice(0, 8)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n');

      $('#traffic').innerHTML = [
        card('totals', [
          ['requests', s.requests_total],
          ['req/s', rps, 'ok'],
          ['in flight', s.inflight],
          ['sent', fmtBytes(s.bytes_out)],
        ]),
        card('latency (recent window)', [
          ['p50', `${lat.p50} ms`],
          ['p95', `${lat.p95} ms`],
          ['p99', `${lat.p99} ms`],
          ['max', `${lat.max} ms`],
        ]),
        card('statuses / routes', [
          ['by status', statuses],
          ['top routes', `<pre style="margin:0;background:none;border:none;padding:0">${routes}</pre>`],
        ]),
      ].join('');
    } catch { /* server restarting */ }
  }

  pollInfo();
  pollStats();
  setInterval(pollStats, 1000);
  setInterval(pollInfo, 5000);
}

if (page === 'echo') {
  $('#echo-send').addEventListener('click', async () => {
    const method = $('#echo-method').value;
    const q = $('#echo-query').value;
    const url = `/api/echo${q ? `?${q}` : ''}`;
    const out = $('#echo-out');
    out.textContent = `→ ${method} ${url} …`;
    try {
      const t0 = performance.now();
      const opts = method === 'POST'
        ? { method, headers: { 'content-type': 'text/plain' }, body: $('#echo-body').value }
        : {};
      const data = await getJSON(url, opts);
      const rtt = (performance.now() - t0).toFixed(1);
      out.textContent = `← ${method} ${url} (${rtt} ms client-side)\n\n` + JSON.stringify(data, null, 2);
    } catch (err) {
      out.textContent = `error: ${err.message}`;
    }
  });
}

if (page === 'latency') {
  $('#io-run').addEventListener('click', async () => {
    const ms = Number($('#io-ms').value);
    const conc = Number($('#io-conc').value);
    const out = $('#io-out');
    out.textContent = `firing ${conc} parallel requests, each waiting ${ms} ms …`;
    const t0 = performance.now();
    const results = await Promise.allSettled(
      Array.from({ length: conc }, () => getJSON(`/api/io?ms=${ms}`)),
    );
    const wall = performance.now() - t0;
    const ok = results.filter((r) => r.status === 'fulfilled');
    const waits = ok.map((r) => r.value.waited_ms).sort((a, b) => a - b);
    const serial = ms * conc;
    out.textContent = [
      `concurrency:    ${conc}`,
      `server wait:    ${ms} ms each`,
      `wall clock:     ${wall.toFixed(0)} ms`,
      `if serial:      ${serial} ms`,
      `speedup:        ${(serial / Math.max(wall, 1)).toFixed(1)}×`,
      `succeeded:      ${ok.length}/${conc}`,
      waits.length ? `server waited:  min ${waits[0]} / median ${waits[Math.floor(waits.length / 2)]} / max ${waits[waits.length - 1]} ms` : '',
    ].filter(Boolean).join('\n');
  });
}

if (page === 'stream') {
  $('#st-run').addEventListener('click', async () => {
    const chunks = Number($('#st-chunks').value);
    const size = Number($('#st-size').value);
    const delay = Number($('#st-delay').value);
    const bar = $('#st-bar');
    const stats = $('#st-stats');
    bar.style.width = '0%';
    stats.innerHTML = '';
    const t0 = performance.now();
    let received = 0;
    let seen = 0;
    const arrivals = [];
    try {
      const res = await fetch(`/api/stream?chunks=${chunks}&size=${size}&delay=${delay}`);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        arrivals.push(performance.now() - t0);
        const text = new TextDecoder().decode(value);
        const matches = text.match(/# chunk (\d+)\/(\d+)/g) || [];
        if (matches.length) {
          const last = matches[matches.length - 1].match(/(\d+)\/(\d+)/);
          seen = Number(last[1]);
          bar.style.width = `${(seen / Number(last[2])) * 100}%`;
        }
      }
      const wall = performance.now() - t0;
      bar.style.width = '100%';
      stats.innerHTML = kv([
        ['chunks seen', seen],
        ['bytes received', fmtBytes(received)],
        ['wall clock', `${wall.toFixed(0)} ms`],
        ['throughput', `${(received / 1024 / (wall / 1000)).toFixed(1)} KiB/s`],
        ['first byte', `${arrivals.length ? arrivals[0].toFixed(0) : '?'} ms`],
        ['steady stream?', arrivals.length > 2 && arrivals[arrivals.length - 1] - arrivals[0] > delay * 2 ? 'yes — chunks arrived over time' : 'buffered or too fast to tell'],
      ]);
    } catch (err) {
      stats.innerHTML = kv([['error', err.message, 'bad']]);
    }
  });
}

if (page === 'wasm') {
  const inputFor = { fib: '30', busy: '5000000', hash: 'hello kanea' };
  $('#fn-name').addEventListener('change', (e) => {
    $('#fn-input').value = inputFor[e.target.value];
  });

  function buildUrl(name, input) {
    if (name === 'fib') return `/api/fib?n=${encodeURIComponent(input)}`;
    if (name === 'busy') return `/api/cpu?iters=${encodeURIComponent(input)}`;
    return `/api/hash?data=${encodeURIComponent(input)}`;
  }

  $('#fn-run').addEventListener('click', async () => {
    const name = $('#fn-name').value;
    const url = buildUrl(name, $('#fn-input').value);
    const out = $('#fn-out');
    out.textContent = `→ GET ${url} …`;
    try {
      const data = await getJSON(url);
      out.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
      out.textContent = `error: ${err.message}`;
    }
  });

  $('#fn-burst-run').addEventListener('click', async () => {
    const name = $('#fn-name').value;
    const n = Number($('#fn-burst').value);
    const url = buildUrl(name, $('#fn-input').value);
    const out = $('#fn-out');
    out.textContent = `burst: ${n} × GET ${url} …`;
    const t0 = performance.now();
    const results = await Promise.allSettled(Array.from({ length: n }, () => getJSON(url)));
    const wall = performance.now() - t0;
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    out.textContent = [
      `requests:  ${n} (${ok} ok)`,
      `wall:      ${wall.toFixed(0)} ms`,
      `client rps ${(n / (wall / 1000)).toFixed(0)}`,
      `last:      ${results[results.length - 1].status === 'fulfilled' ? JSON.stringify(results[results.length - 1].value) : results[results.length - 1].reason}`,
    ].join('\n');
  });

  $('#kfn-run').addEventListener('click', async () => {
    const path = $('#kfn-path').value;
    const out = $('#kfn-out');
    out.textContent = `→ /api/fn-proxy${path} …`;
    try {
      const data = await getJSON(`/api/fn-proxy${path}`);
      out.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
      out.textContent = `error: ${err.message}`;
    }
  });

  getJSON('/api/info')
    .then((info) => {
      if (info.functionUrl) {
        $('#kfn-note').innerHTML = `FUNCTION_URL is configured: <code>${info.functionUrl}</code>`;
      } else {
        $('#kfn-note').innerHTML = 'FUNCTION_URL is not set on this deployment — the proxy will return 503. Set it to the kanea function URL, e.g. <code>https://playground-fn.playground.fn.example.internal</code>.';
      }
    })
    .catch(() => {});
}
