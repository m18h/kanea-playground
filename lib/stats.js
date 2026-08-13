'use strict';

class Stats {
  constructor(windowSize = 8192) {
    this.windowSize = windowSize;
    this.durations = new Float64Array(windowSize);
    this.dIdx = 0;
    this.dCount = 0;
    this.total = 0;
    this.bytesOut = 0;
    this.inflight = 0;
    this.byRoute = new Map();
    this.byStatus = new Map();
    this.startedAt = Date.now();
  }

  record(route, status, ms, bytes) {
    this.total += 1;
    this.bytesOut += bytes;
    this.durations[this.dIdx] = ms;
    this.dIdx = (this.dIdx + 1) % this.windowSize;
    this.dCount = Math.min(this.dCount + 1, this.windowSize);
    this.byRoute.set(route, (this.byRoute.get(route) || 0) + 1);
    const cls = `${Math.floor(status / 100)}xx`;
    this.byStatus.set(cls, (this.byStatus.get(cls) || 0) + 1);
  }

  percentile(p) {
    if (this.dCount === 0) return 0;
    const arr = Array.from(this.durations.subarray(0, this.dCount)).sort((a, b) => a - b);
    const idx = Math.min(arr.length - 1, Math.floor((p / 100) * arr.length));
    return arr[idx];
  }

  snapshot() {
    const uptimeS = (Date.now() - this.startedAt) / 1000;
    const routes = [...this.byRoute.entries()].sort((a, b) => b[1] - a[1]);
    return {
      uptime_s: Math.round(uptimeS),
      requests_total: this.total,
      requests_per_s: +(this.total / Math.max(uptimeS, 0.001)).toFixed(2),
      inflight: this.inflight,
      bytes_out: this.bytesOut,
      latency_ms: {
        p50: +this.percentile(50).toFixed(2),
        p95: +this.percentile(95).toFixed(2),
        p99: +this.percentile(99).toFixed(2),
        max: +this.percentile(100).toFixed(2),
      },
      by_status: Object.fromEntries([...this.byStatus.entries()].sort()),
      by_route: Object.fromEntries(routes),
    };
  }

  prometheus(wasmLoaded) {
    const lines = [];
    lines.push('# HELP playground_http_requests_total Total HTTP requests served.');
    lines.push('# TYPE playground_http_requests_total counter');
    for (const [route, count] of this.byRoute) {
      lines.push(`playground_http_requests_total{route="${route}"} ${count}`);
    }
    lines.push('# HELP playground_http_requests_by_status_total Requests by status class.');
    lines.push('# TYPE playground_http_requests_by_status_total counter');
    for (const [cls, count] of [...this.byStatus.entries()].sort()) {
      lines.push(`playground_http_requests_by_status_total{status="${cls}"} ${count}`);
    }
    lines.push('# HELP playground_http_inflight_requests Requests currently being handled.');
    lines.push('# TYPE playground_http_inflight_requests gauge');
    lines.push(`playground_http_inflight_requests ${this.inflight}`);
    lines.push('# HELP playground_http_request_duration_ms Request duration in ms over the recent window.');
    lines.push('# TYPE playground_http_request_duration_ms summary');
    lines.push(`playground_http_request_duration_ms{quantile="0.5"} ${this.percentile(50).toFixed(3)}`);
    lines.push(`playground_http_request_duration_ms{quantile="0.95"} ${this.percentile(95).toFixed(3)}`);
    lines.push(`playground_http_request_duration_ms{quantile="0.99"} ${this.percentile(99).toFixed(3)}`);
    lines.push('# HELP playground_http_bytes_out_total Response bytes sent.');
    lines.push('# TYPE playground_http_bytes_out_total counter');
    lines.push(`playground_http_bytes_out_total ${this.bytesOut}`);
    lines.push('# HELP playground_process_uptime_seconds Process uptime.');
    lines.push('# TYPE playground_process_uptime_seconds gauge');
    lines.push(`playground_process_uptime_seconds ${process.uptime().toFixed(1)}`);
    lines.push('# HELP playground_process_rss_bytes Resident set size.');
    lines.push('# TYPE playground_process_rss_bytes gauge');
    lines.push(`playground_process_rss_bytes ${process.memoryUsage().rss}`);
    lines.push('# HELP playground_wasm_loaded Whether the wasm compute module is loaded.');
    lines.push('# TYPE playground_wasm_loaded gauge');
    lines.push(`playground_wasm_loaded ${wasmLoaded ? 1 : 0}`);
    return lines.join('\n') + '\n';
  }
}

module.exports = { Stats };
