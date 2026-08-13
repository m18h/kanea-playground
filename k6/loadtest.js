// kanea-playground load test.
//
// Run against the deployed Node app (and optionally the deployed wasm function):
//
//   k6 run k6/loadtest.js                                   # default mixed load
//   k6 run --scenario throughput k6/loadtest.js             # one scenario only
//   k6 run -e BASE_URL=https://pg.example.com k6/loadtest.js
//   k6 run -e FN_URL=https://fn.playground.example.com k6/loadtest.js
//   k6 run -e SCENARIO=stress -e DURATION=2m k6/loadtest.js
//
// Env:
//   BASE_URL   base URL of the Node playground app   (default http://localhost:8080)
//   FN_URL     direct URL of the kanea wasm function (optional; falls back to /api/fn-proxy)
//   SCENARIO   smoke|load|throughput|concurrency|cpu|wasm|stress  (default load)
//   DURATION   override per-scenario duration, e.g. 30s / 2m
//   RATE       arrival rate (req/s) for throughput scenario (default 200)

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const FN_URL = (__ENV.FN_URL || '').replace(/\/+$/, '');
const SCENARIO = (__ENV.SCENARIO || 'load').toLowerCase();
const DURATION = __ENV.DURATION || '';
const RATE = parseInt(__ENV.RATE || '200', 10);

// Custom metrics so the wasm/FaaS path is easy to read in the summary.
const wasmErrors = new Rate('wasm_errors');
const wasmDuration = new Trend('wasm_duration', true);
const wasmInvocations = new Counter('wasm_invocations');
const appErrors = new Rate('app_errors');

function fnUrl(path) {
  if (FN_URL) return `${FN_URL}${path}`;
  return `${BASE_URL}/api/fn-proxy${path}`;
}

function isOk(res) {
  // The synthetic /api/error endpoint is *supposed* to 500; everything else must be 2xx/3xx.
  return res.status > 0 && res.status < 400;
}

function tag(name) {
  return { tags: { name } };
}

// --- request primitives -----------------------------------------------------

export function hitHealth() {
  const res = http.get(`${BASE_URL}/healthz`, tag('healthz'));
  appErrors.add(!isOk(res));
  check(res, { 'healthz is 200': (r) => r.status === 200 });
}

export function hitInfo() {
  const res = http.get(`${BASE_URL}/api/info`, tag('info'));
  appErrors.add(!isOk(res));
  check(res, {
    'info is 200': (r) => r.status === 200,
    'info has hostname': (r) => r.json('hostname') !== undefined,
  });
  return res;
}

export function hitEcho() {
  const res = http.get(`${BASE_URL}/api/echo?probe=k6`, tag('echo'));
  appErrors.add(!isOk(res));
  check(res, { 'echo is 200': (r) => r.status === 200 });
}

export function hitIo() {
  const ms = 20 + Math.floor(Math.random() * 80);
  const res = http.get(`${BASE_URL}/api/io?ms=${ms}`, tag('io'));
  appErrors.add(!isOk(res));
  check(res, { 'io is 200': (r) => r.status === 200 });
}

export function hitCpu() {
  const iters = 1_000_000 + Math.floor(Math.random() * 3_000_000);
  const res = http.get(`${BASE_URL}/api/cpu?iters=${iters}`, tag('cpu'));
  appErrors.add(!isOk(res));
  check(res, {
    'cpu is 200': (r) => r.status === 200,
    'cpu used wasm': (r) => r.json('engine') === 'wasm',
  });
}

export function hitFib() {
  const n = 20 + Math.floor(Math.random() * 20);
  const res = http.get(`${BASE_URL}/api/fib?n=${n}`, tag('fib'));
  appErrors.add(!isOk(res));
  check(res, { 'fib is 200': (r) => r.status === 200 });
}

export function hitStream() {
  const res = http.get(`${BASE_URL}/api/stream?chunks=8&size=512&delay=5`, tag('stream'));
  appErrors.add(!isOk(res));
  check(res, { 'stream is 200': (r) => r.status === 200 });
}

// The standalone kanea wasm function (FaaS path).
export function hitWasmFn() {
  const n = 20 + Math.floor(Math.random() * 20);
  const res = http.get(fnUrl(`/fib?n=${n}`), tag('wasm_fn'));
  const ok = isOk(res);
  wasmErrors.add(!ok);
  wasmInvocations.add(1);
  if (ok) wasmDuration.add(res.timings.duration);
  check(res, {
    'wasm fn is 200': (r) => r.status === 200,
    'wasm fn answered': (r) => String(r.body).includes('kanea-playground-fn'),
  });
}

export function hitWasmFnRoot() {
  const res = http.get(fnUrl('/'), tag('wasm_fn_root'));
  const ok = isOk(res);
  wasmErrors.add(!ok);
  wasmInvocations.add(1);
  if (ok) wasmDuration.add(res.timings.duration);
  check(res, { 'wasm fn root is 200': (r) => r.status === 200 });
}

// --- scenario entry points --------------------------------------------------

// Light, cheap requests: measures raw request throughput of the datapath + app.
export function throughputWorker() {
  const r = Math.random();
  if (r < 0.5) hitHealth();
  else if (r < 0.8) hitInfo();
  else hitEcho();
}

// Mixed realistic traffic, including slow IO, to exercise concurrency.
export function concurrencyWorker() {
  const r = Math.random();
  if (r < 0.3) hitInfo();
  else if (r < 0.5) hitEcho();
  else if (r < 0.75) hitIo();
  else hitStream();
}

// CPU-bound work inside the app (wasm busy loop): drives CPU pressure / autoscaling.
export function cpuWorker() {
  hitCpu();
}

// FaaS path: call the wasm function.
export function wasmWorker() {
  const r = Math.random();
  if (r < 0.7) hitWasmFn();
  else hitWasmFnRoot();
}

// Everything at once.
export function mixedWorker() {
  const r = Math.random();
  if (r < 0.2) hitHealth();
  else if (r < 0.35) hitInfo();
  else if (r < 0.5) hitEcho();
  else if (r < 0.65) hitIo();
  else if (r < 0.8) hitCpu();
  else if (r < 0.9) hitFib();
  else hitWasmFn();
}

export function stressWorker() {
  const r = Math.random();
  if (r < 0.4) hitInfo();
  else if (r < 0.7) hitCpu();
  else hitWasmFn();
}

// Default entry point (used if no scenario exec is matched).
export default function () {
  mixedWorker();
  sleep(0.1);
}

// --- scenario definitions ---------------------------------------------------

const dur = (fallback) => DURATION || fallback;

const SCENARIOS = {
  smoke: {
    mixed: {
      executor: 'constant-vus',
      vus: 1,
      duration: dur('15s'),
      exec: 'mixedWorker',
    },
  },

  // Sustained open-model load: constant arrival rate. This is the throughput test.
  throughput: {
    throughput: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: dur('60s'),
      preAllocatedVUs: 20,
      maxVUs: 150,
      exec: 'throughputWorker',
    },
  },

  // Closed-model load: ramp VUs up and hold. This is the concurrency test.
  concurrency: {
    concurrency: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: dur('20s'), target: 25 },
        { duration: dur('40s'), target: 75 },
        { duration: dur('20s'), target: 0 },
      ],
      exec: 'concurrencyWorker',
    },
  },

  // CPU-bound: sustained wasm CPU work to trigger kanea autoscaling.
  cpu: {
    cpu: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: dur('30s'), target: 20 },
        { duration: dur('60s'), target: 40 },
        { duration: dur('20s'), target: 0 },
      ],
      exec: 'cpuWorker',
    },
  },

  // FaaS: hit the wasm function.
  wasm: {
    wasm: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: dur('20s'), target: 10 },
        { duration: dur('40s'), target: 30 },
        { duration: dur('20s'), target: 0 },
      ],
      exec: 'wasmWorker',
    },
  },

  // Combined realistic load (default).
  load: {
    throughput: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: dur('60s'),
      preAllocatedVUs: 20,
      maxVUs: 150,
      exec: 'throughputWorker',
    },
    concurrency: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: dur('20s'), target: 20 },
        { duration: dur('40s'), target: 50 },
        { duration: dur('20s'), target: 0 },
      ],
      exec: 'concurrencyWorker',
    },
    cpu: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: dur('30s'), target: 10 },
        { duration: dur('40s'), target: 20 },
        { duration: dur('10s'), target: 0 },
      ],
      exec: 'cpuWorker',
    },
  },

  // Push until it hurts.
  stress: {
    stress: {
      executor: 'ramping-arrival-rate',
      startRate: 50,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      maxVUs: 400,
      stages: [
        { duration: dur('30s'), target: 100 },
        { duration: dur('60s'), target: 300 },
        { duration: dur('60s'), target: 600 },
        { duration: dur('30s'), target: 600 },
      ],
      exec: 'stressWorker',
    },
  },
};

const scenarios = SCENARIOS[SCENARIO] || SCENARIOS.load;

export const options = {
  scenarios,
  thresholds: {
    http_req_failed: ['rate<0.05'],
    app_errors: ['rate<0.05'],
    wasm_errors: ['rate<0.05'],
    http_req_duration: ['p(95)<800'],
    wasm_duration: ['p(95)<1000'],
  },
};
