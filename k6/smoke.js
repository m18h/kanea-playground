// Quick smoke test: one virtual user walks every endpoint once and reports.
//
//   k6 run k6/smoke.js
//   k6 run -e BASE_URL=https://pg.example.com -e FN_URL=https://fn.example.com k6/smoke.js

import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const FN_URL = (__ENV.FN_URL || '').replace(/\/+$/, '');

function fnUrl(path) {
  return FN_URL ? `${FN_URL}${path}` : `${BASE_URL}/api/fn-proxy${path}`;
}

export const options = {
  vus: 1,
  iterations: 1,
  thresholds: {
    checks: ['rate==1.0'],
    http_req_failed: ['rate==0'],
  },
};

export default function () {
  const results = check(http.get(`${BASE_URL}/healthz`), { 'healthz 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/readyz`), { 'readyz 200': (r) => r.status === 200 });

  const info = http.get(`${BASE_URL}/api/info`);
  check(info, {
    'info 200': (r) => r.status === 200,
    'info hostname': (r) => r.json('hostname') !== undefined,
  });
  console.log(`served by hostname=${info.json('hostname')} pid=${info.json('pid')} node=${info.json('node')}`);

  check(http.get(`${BASE_URL}/api/echo?probe=smoke`), { 'echo 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/api/io?ms=20`), { 'io 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/api/cpu?iters=500000`), { 'cpu 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/api/fib?n=30`), { 'fib 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/api/hash?data=hello`), { 'hash 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/api/stream?chunks=4&size=256&delay=2`), { 'stream 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/metrics`), { 'metrics 200': (r) => r.status === 200 });

  const fn = http.get(fnUrl('/healthz'));
  check(fn, { 'wasm fn reachable': (r) => r.status === 200 });
  if (fn.status !== 200) {
    console.warn(`wasm function not reachable at ${fnUrl('/healthz')} (status ${fn.status}) — set FN_URL or FUNCTION_URL`);
  }

  sleep(0.2);
  return results;
}
