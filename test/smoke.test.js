'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const { createApp } = require('../server');

let server;
let base;

test.before(async () => {
  server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function json(path, opts) {
  const res = await fetch(`${base}${path}`, opts);
  return { status: res.status, body: await res.json(), headers: res.headers };
}

test('healthz returns ok', async () => {
  const { status, body } = await json('/healthz');
  assert.equal(status, 200);
  assert.deepEqual(body, { status: 'ok' });
});

test('info exposes the real hostname and loaded wasm', async () => {
  const { status, body } = await json('/api/info');
  assert.equal(status, 200);
  assert.equal(body.hostname, os.hostname());
  assert.ok(body.instanceId);
  assert.equal(body.wasm.loaded, true);
  assert.ok(body.wasm.exports.includes('fib'));
});

test('dashboard html is served', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /kanea/);
});

test('echo round-trips query and headers', async () => {
  const { status, body } = await json('/api/echo?probe=1&x=y');
  assert.equal(status, 200);
  assert.equal(body.query.probe, '1');
  assert.equal(body.query.x, 'y');
  assert.ok(body.headers['user-agent']);
});

test('echo POST returns the body', async () => {
  const { status, body } = await json('/api/echo', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'hello-playground',
  });
  assert.equal(status, 200);
  assert.equal(body.bodyBytes, 'hello-playground'.length);
  assert.equal(body.body, 'hello-playground');
});

test('io waits at least the requested time', async () => {
  const t0 = Date.now();
  const { status, body } = await json('/api/io?ms=60');
  const elapsed = Date.now() - t0;
  assert.equal(status, 200);
  assert.equal(body.requested_ms, 60);
  assert.ok(elapsed >= 55, `expected >=55ms, got ${elapsed}ms`);
});

test('cpu burn runs on the wasm engine', async () => {
  const { status, body } = await json('/api/cpu?iters=100000');
  assert.equal(status, 200);
  assert.equal(body.engine, 'wasm');
  assert.equal(typeof body.result, 'number');
});

test('cpu burn can be forced onto the js engine', async () => {
  const { status, body } = await json('/api/cpu?iters=100000&engine=js');
  assert.equal(status, 200);
  assert.equal(body.engine, 'js');
});

test('wasm fib matches reference values', async () => {
  const a = await json('/api/fib?n=10');
  assert.equal(a.body.value, '55');
  const b = await json('/api/fib?n=90');
  assert.equal(b.body.value, '2880067194370816120');
});

test('wasm fnv1a hash matches known vector', async () => {
  const { status, body } = await json('/api/hash?data=hello');
  assert.equal(status, 200);
  assert.equal(body.fnv1a32, '4f9f2cab');
});

test('stream emits the requested number of chunks', async () => {
  const res = await fetch(`${base}/api/stream?chunks=5&size=64&delay=1`);
  assert.equal(res.status, 200);
  const text = await res.text();
  const chunks = text.match(/# chunk \d+\/5/g) || [];
  assert.equal(chunks.length, 5);
  assert.match(text, /# done chunks=5/);
});

test('error endpoint returns 500', async () => {
  const res = await fetch(`${base}/api/error?rate=1`);
  assert.equal(res.status, 500);
});

test('alloc holds and frees memory', async () => {
  const alloc = await json('/api/alloc?mb=2&hold=1');
  assert.equal(alloc.status, 200);
  assert.equal(alloc.body.allocated_mb, 2);
  assert.equal(alloc.body.held, true);
  const free = await json('/api/alloc', { method: 'DELETE' });
  assert.equal(free.status, 200);
  assert.ok(free.body.freed_buffers >= 1);
});

test('metrics are scrapeable', async () => {
  const res = await fetch(`${base}/metrics`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /playground_http_requests_total/);
  assert.match(text, /playground_wasm_loaded 1/);
});

test('fn-proxy reports when FUNCTION_URL is unset', async () => {
  const { status } = await json('/api/fn-proxy/');
  assert.equal(status, 503);
});

test('unknown route returns 404', async () => {
  const res = await fetch(`${base}/definitely-not-here`);
  assert.equal(res.status, 404);
});
