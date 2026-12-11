import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { reportFolder, reportsIgnored } from '../dist/init-files';
import { measurePage, checkBudgets, clsFromShifts, tbtFromTasks, median, runPerf, perfHtml, type PageMetrics } from '../dist/perf/index';

const CLI = path.join(__dirname, '../dist/cli.js');

/** A fast page, a slow one (late first byte, a 900 ms script after the first paint, a late banner that pushes the page down, a slow API call)
 *  and one whose script blocks before anything is shown. */
function startSite() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    if (url.pathname === '/api/slow') return setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'), 1300);
    if (url.pathname === '/blank-first') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><body><script>const t = Date.now(); while (Date.now() - t < 900) {}</script><h1>Shown late</h1></body></html>');
    if (url.pathname === '/away') return res.writeHead(302, { location: 'http://127.0.0.2:9/' }).end();
    if (url.pathname === '/slow') {
      return setTimeout(
        () =>
          res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html><body>
<h1>Slow page</h1><p>Main text that is the largest content on this page.</p>
<script>setTimeout(() => { const t = Date.now(); while (Date.now() - t < 900) {} fetch('/api/slow'); }, 300);
setTimeout(() => { const b = document.createElement('div'); b.style.height = '400px'; b.textContent = 'Late banner'; document.body.prepend(b); }, 700);</script>
</body></html>`),
        1500,
      );
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><body><h1>Fast page</h1><p>Hello</p></body></html>');
  });
  return new Promise<{ url: string; stop: () => Promise<unknown> }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise((done) => server.close(done)) })),
  );
}

const statusOf = (metrics: PageMetrics, metric: string, budgets = {}) => checkBudgets(metrics, budgets).find((c) => c.metric === metric)!.status;

test('measures a fast page as good and catches what makes a page slow', async ({ page }) => {
  const site = await startSite();
  try {
    const fast = await measurePage(page, `${site.url}/`);
    expect(checkBudgets(fast).filter((c) => c.status !== 'pass')).toEqual([]);
    expect(fast.requests).toBe(1);
    expect(fast.lcp).toBeGreaterThan(0);

    const slow = await measurePage(page, `${site.url}/slow`);
    expect(slow.ttfb).toBeGreaterThanOrEqual(1400);
    expect(statusOf(slow, 'ttfb')).toBe('warn');
    // The 900 ms script blocks the page: poor
    expect(slow.tbt).toBeGreaterThan(600);
    expect(statusOf(slow, 'tbt')).toBe('fail');
    // The late banner pushes the text down
    expect(slow.cls).toBeGreaterThan(0.05);
    // Blocking before anything is shown makes the first paint late (as in Lighthouse), not the blocking time
    const blank = await measurePage(page, `${site.url}/blank-first`);
    expect(blank.fcp).toBeGreaterThan(850);
    expect(blank.tbt).toBeLessThan(200);
    expect(slow.slowRequests.map((r) => new URL(r.url).pathname)).toEqual(expect.arrayContaining(['/slow', '/api/slow']));
  } finally {
    await site.stop();
  }
});

test('the rules behind the numbers', () => {
  // CLS: the biggest burst counts, not the total
  expect(clsFromShifts([[100, 0.05], [400, 0.05], [3000, 0.02]])).toBe(0.1);
  expect(clsFromShifts([[100, 0.05], [7000, 0.08]])).toBe(0.08);
  // TBT: time over 50 ms after the first paint; a task that spans the paint counts for its part after it
  expect(tbtFromTasks([[2000, 300], [2500, 40]], 1000)).toBe(250);
  expect(tbtFromTasks([[500, 300]], 1000)).toBe(0);
  expect(tbtFromTasks([[900, 400]], 1000)).toBe(300);

  const visit = (lcp: number): PageMetrics => ({ url: 'x', device: 'desktop', lcp, cls: 0, tbt: 0, fcp: 100, ttfb: 50, domContentLoaded: 0, load: 0, pageWeight: 2048, jsWeight: 0, requests: 3, failedRequests: 0, slowRequests: [], biggest: [], runs: 1 });
  const m = median([visit(1000), visit(9000), visit(1200)]);
  expect(m.lcp).toBe(1200);
  expect(m.runs).toBe(3);

  // Google's limits: good passes, needs work warns, poor fails
  expect(statusOf(visit(2400), 'lcp')).toBe('pass');
  expect(statusOf(visit(3000), 'lcp')).toBe('warn');
  expect(statusOf(visit(4100), 'lcp')).toBe('fail');
  // A budget you set wins: over it fails, under it passes
  expect(statusOf(visit(2400), 'lcp', { lcp: 2000 })).toBe('fail');
  expect(statusOf(visit(3000), 'lcp', { lcp: 3500 })).toBe('pass');
  // A page budget wins over the site budget
  expect(checkBudgets(visit(2800), { lcp: 2000, pages: { '/checkout': { lcp: 3000 } } }, '/checkout').find((c) => c.metric === 'lcp')!.status).toBe('pass');
  expect(checkBudgets(visit(1000)).find((c) => c.metric === 'pageWeightKb')!.value).toBe(2);
});

test('runPerf: desktop and mobile, median, host guard and an escaped HTML report', async () => {
  const site = await startSite();
  try {
    const report = await runPerf({ baseURL: site.url, paths: ['/', '/away', 'http://example.com/'], runs: 1, devices: ['desktop', 'mobile'] });
    const home = report.results.filter((r) => r.path === '/');
    expect(home.map((r) => r.device)).toEqual(['desktop', 'mobile']);
    // Mobile is a slow phone on 4G: its first byte comes later than on desktop
    expect(home[1].metrics!.ttfb).toBeGreaterThan(home[0].metrics!.ttfb);
    expect(report.results.find((r) => r.path === '/away')!.error).toContain('not in allowedHosts');
    expect(report.results.find((r) => r.path.startsWith('http://example.com'))!.error).toContain('not in allowedHosts');
    expect(report.summary.errors).toBe(4);
    const html = perfHtml({ ...report, results: [{ ...home[0], path: '/<script>x</script>' }] });
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('Page speed report');
  } finally {
    await site.stop();
  }
});

const run = (cwd: string, ...args: string[]) =>
  new Promise<{ status: number | null; stdout: string }>((resolve) => {
    const child = spawn('node', [CLI, ...args], { cwd });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stdout += chunk));
    child.on('close', (status) => resolve({ status, stdout }));
  });

test('perf check from the command line, and perf init in a project made by create-testwhisper', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-cli-'));
  fs.mkdirSync(path.join(dir, 'tests', 'ui'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'playwright test' } }, null, 2));
  fs.writeFileSync(path.join(dir, 'playwright.config.ts'), 'export default {};');
  const site = await startSite();
  try {
    const check = await run(dir, 'perf', 'check', '/slow', '--url', site.url, '--desktop', '--runs', '1');
    expect(check.stdout).toContain('/slow · desktop');
    expect(check.stdout).toContain('Total Blocking Time');
    expect(check.stdout).toContain('Not covered');
    expect(check.status).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'perf-report/perf-report.json'), 'utf8')).results[0].metrics.tbt).toBeGreaterThan(600);

    const init = await run(dir, 'perf', 'init');
    expect(init.status, init.stdout).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'tests/ui/performance.spec.ts'), 'utf8')).toContain("from 'testwhisper/performance'");
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'perf.budget.json'), 'utf8')).pages).toEqual({});
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts).toMatchObject({ perf: 'testwhisper perf check', 'test:perf': 'playwright test --grep @performance' });
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toContain('perf-report/');
  } finally {
    await site.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('secure init moves the 0.4 spec into tests/ui, where Playwright runs it, and fixes its script', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secure-move-'));
  fs.mkdirSync(path.join(dir, 'tests', 'ui'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests', 'security'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests/security/security.spec.ts'), '// my edited spec');
  fs.writeFileSync(path.join(dir, 'tests/security/login.security.md'), '# [Security] x');
  fs.writeFileSync(path.join(dir, 'playwright.config.ts'), 'export default {};');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { secure: 'testwhisper secure check', 'test:security': 'playwright test tests/security' } }, null, 2));
  try {
    const init = await run(dir, 'secure', 'init');
    expect(init.status, init.stdout).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'tests/ui/security.spec.ts'), 'utf8')).toBe('// my edited spec');
    expect(fs.existsSync(path.join(dir, 'tests/security/security.spec.ts'))).toBe(false);
    // The security test cases stay where they are
    expect(fs.existsSync(path.join(dir, 'tests/security/login.security.md'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts['test:security']).toBe('playwright test --grep @security');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reports go to reports/ in new projects, and keep their old folders in older ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reports-'));
  try {
    fs.writeFileSync(path.join(dir, 'playwright.config.ts'), "export default { outputDir: 'test-results' };");
    expect(reportFolder(dir, 'perf')).toBe('perf-report');
    expect(reportFolder(dir, 'security')).toBe('security-report');
    fs.writeFileSync(path.join(dir, 'playwright.config.ts'), "export default { outputDir: 'reports/test-results' };");
    expect(reportFolder(dir, 'perf')).toBe(path.join('reports', 'perf'));
    expect(reportFolder(dir, 'security')).toBe(path.join('reports', 'security'));
    expect(reportsIgnored(dir)).toBe(false);
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\nreports/\n');
    expect(reportsIgnored(dir)).toBe(true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
