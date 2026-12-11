import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { resolveConfig } from '../dist/config';
import { lintCases } from '../dist/cases/write';
import { fromText } from '../dist/cases/load';
import { runChecks, hostAllowed, looksLikeProduction, oldLibrary, ruleCases, parseAiCases, formatCases, writeSecurityCases, reportHtml, type SecurityReport } from '../dist/secure/index';
import { startFakeAi } from './fake-ai';

const CLI = path.join(__dirname, '../dist/cli.js');

/** A site with the usual mistakes. */
const BAD_HOME = `<!doctype html><html><head>
<script src="https://cdn.example.org/jquery-1.12.4.min.js"></script>
<script src="http://cdn.example.org/app.js"></script>
</head><body><form method="get" action="/login"><input name="u"><input type="password" name="p"></form></body></html>`;

/** A site that does things right, and answers every address with its home page (like a single-page app). */
const GOOD_HOME = `<!doctype html><html><head>
<script src="/app.js"></script>
<script src="https://cdn.example.org/lib-2.0.0.js" integrity="sha384-abc" crossorigin="anonymous"></script>
</head><body><form method="post" action="/login"><input name="u"><input type="password" name="p"></form></body></html>`;

function startSite(kind: 'good' | 'bad') {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const proto = req.headers['x-test-proto'];
    if (kind === 'good' && proto === 'http') return res.writeHead(301, { location: `https://staging.shop.test${url.pathname}` }).end();
    if (kind === 'bad') {
      if (req.headers.origin) res.setHeader('access-control-allow-origin', req.headers.origin), res.setHeader('access-control-allow-credentials', 'true');
      res.setHeader('x-powered-by', 'Express 4.17.1');
      if (url.pathname === '/.env') return res.writeHead(200, { 'content-type': 'text/plain' }).end('DB_PASSWORD=hunter2\nAPI_KEY=abc\n');
      if (url.pathname === '/.git/HEAD') return res.writeHead(200, { 'content-type': 'text/plain' }).end('ref: refs/heads/main\n');
      if (url.pathname !== '/') {
        return res
          .writeHead(500, { 'content-type': 'text/html' })
          .end('<pre>TypeError: Cannot read properties of undefined\n    at handler (/srv/app/routes.js:42:13)\n    at Layer.handle (/srv/app/node_modules/express/lib/router/layer.js:95:5)</pre>');
      }
      return res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['session_id=abc123; Path=/', 'theme=dark; Path=/'] }).end(BAD_HOME);
    }
    res.writeHead(200, {
      'content-type': 'text/html',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'content-security-policy': "default-src 'self'; script-src 'self' https://cdn.example.org; frame-ancestors 'self'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      server: 'nginx',
      'set-cookie': 'session_id=abc123; Path=/; Secure; HttpOnly; SameSite=Lax',
    });
    res.end(GOOD_HOME);
  });
  return new Promise<{ fetcher: typeof fetch; stop: () => Promise<unknown> }>((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      // The checks ask https://staging.shop.test; the answers come from this local server
      const fetcher = ((input: string, init: RequestInit = {}) => {
        const url = new URL(input);
        return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...init, headers: { ...(init.headers as Record<string, string>), 'x-test-proto': url.protocol.slice(0, -1) } });
      }) as typeof fetch;
      resolve({ fetcher, stop: () => new Promise((done) => server.close(done)) });
    }),
  );
}

const statusOf = (report: SecurityReport, check: string) => report.findings.filter((f) => f.check === check).map((f) => f.status);

test('finds the usual mistakes on a badly configured site', async () => {
  const site = await startSite('bad');
  try {
    const report = await runChecks({ baseURL: 'https://staging.shop.test', fetch: site.fetcher });
    expect(statusOf(report, 'https-redirect')).toEqual(['fail']);
    expect(statusOf(report, 'hsts')).toEqual(['fail']);
    expect(statusOf(report, 'csp')).toEqual(['fail']);
    expect(statusOf(report, 'clickjacking')).toEqual(['fail']);
    expect(statusOf(report, 'nosniff')).toEqual(['warn']);
    expect(statusOf(report, 'server-leak')).toEqual(['warn']);
    // On HTTPS both cookies fail (no Secure); the login cookie also misses HttpOnly
    expect(statusOf(report, 'cookies').sort()).toEqual(['fail', 'fail']);
    expect(report.findings.find((f) => f.check === 'cookies' && f.detail.includes('session_id'))!.detail).toContain('HttpOnly');
    expect(statusOf(report, 'cors')).toEqual(['fail']);
    const exposed = report.findings.find((f) => f.check === 'exposed-files')!;
    expect(exposed.status).toBe('fail');
    expect(exposed.detail).toContain('/.env');
    expect(exposed.detail).toContain('/.git/HEAD');
    expect(exposed.detail).not.toContain('hunter2');
    expect(report.findings.find((f) => f.check === 'error-leak')!.detail).toContain('Node.js stack trace');
    expect(statusOf(report, 'mixed-content')).toEqual(['fail']);
    expect(statusOf(report, 'forms')).toEqual(['warn']);
    expect(statusOf(report, 'third-party-scripts')).toEqual(['warn']);
    expect(report.findings.find((f) => f.check === 'old-libraries')!.detail).toContain('jQuery 1.12.4');
    expect(report.summary.fail).toBeGreaterThanOrEqual(10);
    expect(report.findings.every((f) => f.owasp && f.title)).toBe(true);
  } finally {
    await site.stop();
  }
});

test('passes a well configured site, without false alarms from a single-page app', async () => {
  const site = await startSite('good');
  try {
    const report = await runChecks({ baseURL: 'https://staging.shop.test', paths: ['/', '/account'], fetch: site.fetcher });
    const problems = report.findings.filter((f) => f.status === 'fail' || f.status === 'warn');
    expect(problems, JSON.stringify(problems, null, 2)).toEqual([]);
    expect(statusOf(report, 'https-redirect')).toEqual(['pass']);
    expect(statusOf(report, 'exposed-files')).toEqual(['pass']);
    expect(statusOf(report, 'hsts')).toEqual(['pass', 'pass']);
    expect(report.pages).toHaveLength(2);
    expect(report.productionWarning).toBe(false);
  } finally {
    await site.stop();
  }
});

test('never contacts a host outside allowedHosts, even after a redirect', async () => {
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    asked.push(new URL(url).host);
    return new Response(null, { status: 302, headers: { location: 'https://evil.example.org/' } });
  }) as typeof fetch;
  const report = await runChecks({ baseURL: 'https://staging.shop.test', fetch: fetcher });
  expect(asked.every((host) => host === 'staging.shop.test')).toBe(true);
  expect(report.findings[0].status).toBe('skip');
  expect(report.findings[0].detail).toContain('not in allowedHosts');
});

test('small helpers', () => {
  expect(hostAllowed('https://a.shop.test/x', ['*.shop.test'])).toBe(true);
  expect(hostAllowed('https://shop.test.evil.org/', ['*.shop.test'])).toBe(false);
  expect(hostAllowed('http://localhost:3000/', ['localhost:3000'])).toBe(true);
  expect(looksLikeProduction('https://www.shop.com')).toBe(true);
  for (const url of ['https://staging.shop.com', 'https://shop-qa.example.com', 'http://localhost:3000', 'https://preview.app.dev']) expect(looksLikeProduction(url), url).toBe(false);
  expect(oldLibrary('/js/jquery-3.4.1.min.js')).toContain('jQuery 3.4.1');
  expect(oldLibrary('/js/jquery-3.7.1.min.js')).toBeUndefined();
  expect(oldLibrary('https://cdn/lodash-4.17.21.js')).toBeUndefined();
});

test('the HTML report escapes what the site sent', () => {
  const report: SecurityReport = {
    target: 'https://staging.shop.test/',
    pages: ['https://staging.shop.test/'],
    startedAt: new Date().toISOString(),
    durationMs: 10,
    requests: 1,
    findings: [{ check: 'server-leak', title: 'Server', owasp: 'A02', status: 'warn', detail: 'x-powered-by: <script>alert(1)</script>', url: 'https://staging.shop.test/' }],
    summary: { pass: 0, fail: 0, warn: 1, info: 0, skip: 0 },
    notCovered: ['Logins'],
    productionWarning: false,
  };
  const html = reportHtml(report);
  expect(html).not.toContain('<script>alert(1)</script>');
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('A02 · Security Misconfiguration');
});

// ---------------------------------------------------------------- security test cases

const LOGIN = `---
baseURL: https://staging.shop.test
---
# Log in with a good password
1. Open /login
2. Type "demo" in Username
3. Type the secret TEST_PASSWORD in Password
4. Click "Sign in"
5. Check that "Welcome, demo" appears

# Search for a product
1. Open /shop
2. Type "shoes" in Search
3. Click "Search"
4. Check that results appear

# View my order
1. Open /orders/1042
2. Check that the order total appears
`;

test('rules turn functional cases into security cases in the normal format', () => {
  const cases = ruleCases(fromText(LOGIN, 'login.md'));
  const titles = cases.map((c) => `${c.owasp} ${c.title}`);
  expect(titles).toContain('A07 Wrong password many times is slowed down or blocked');
  expect(titles).toContain('A05 SQL injection in the login fields is rejected');
  expect(titles).toContain("A01 One user cannot open another user's data by changing the ID");
  expect(titles.some((t) => t.startsWith('A05 Script text in Search'))).toBe(true);
  // Field and button names come from the functional case
  expect(cases.find((c) => c.title.startsWith('Wrong password'))!.steps.join('\n')).toContain('click "Sign in"');
  // No repeats
  expect(new Set(titles).size).toBe(titles.length);

  const text = formatCases(cases, 'tests/cases/login.md', '---\nbaseURL: https://staging.shop.test\n---\n');
  expect(text.startsWith('---\nbaseURL')).toBe(true);
  expect(lintCases(text).filter((issue) => issue.level === 'error')).toEqual([]);
  const parsed = fromText(text, 'login.security.md');
  expect(parsed).toHaveLength(cases.length);
  expect(parsed.every((c) => c.title.includes('@security') && /@A\d\d/.test(c.title))).toBe(true);
});

test('AI cases are checked: bad category, no steps and repeats are dropped', () => {
  const existing = ruleCases(fromText(LOGIN, 'login.md'));
  const reply = `Here you go:\n\`\`\`json\n${JSON.stringify([
    { title: 'Session ends after 30 minutes without activity', owasp: 'A07', steps: ['Log in', 'Wait 31 minutes', 'Click "Orders"', 'Check that a login page appears'], from: 'Log in with a good password' },
    { title: 'Made-up category', owasp: 'A99', steps: ['Open /', 'Check that x'] },
    { title: 'No steps at all here', owasp: 'A01', steps: [] },
    { title: 'Wrong password many times is slowed down or blocked', owasp: 'A07', steps: ['Open /login', 'Check that x'] },
    { title: 'Search results do not show hidden products', owasp: 'a01', steps: ['Open /shop', 'Type "hidden" in Search'] },
  ])}\n\`\`\``;
  const parsed = parseAiCases(reply, existing);
  expect(parsed.map((c) => c.title)).toEqual(['Session ends after 30 minutes without activity', 'Search results do not show hidden products']);
  expect(parsed[1].owasp).toBe('A01');
  // A case without a check gets one, so it can pass or fail
  expect(parsed[1].steps.at(-1)).toMatch(/^Check that/);
  expect(parseAiCases('I cannot help with that.', existing)).toEqual([]);
});

test('secure cases writes the file with rules and AI, and keeps the rules when the AI fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secure-cases-'));
  const source = path.join(dir, 'tests/cases/login.md');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, LOGIN);
  const ai = await startFakeAi([JSON.stringify([{ title: 'Session ends after 30 minutes without activity', owasp: 'A07', steps: ['Log in', 'Wait 31 minutes', 'Check that a login page appears'], from: 'Log in with a good password' }])]);
  try {
    const config = resolveConfig({ baseURL: 'https://staging.shop.test', provider: 'ollama', model: 'test' });
    const result = await writeSecurityCases({ source, projectDir: dir, config, useAi: true });
    expect(path.relative(dir, result.file).replace(/\\/g, '/')).toBe('tests/security/login.security.md');
    const text = fs.readFileSync(result.file, 'utf8');
    expect(text).toContain('# [Security] Session ends after 30 minutes without activity @security @A07 @ai');
    expect(ai.requests[0].messages[1].content).toContain('Log in with a good password');
  } finally {
    await ai.stop();
  }
  // The AI is down: the rules still give a full file
  process.env.OLLAMA_HOST = '127.0.0.1:1';
  const config = resolveConfig({ baseURL: 'https://staging.shop.test', provider: 'ollama', model: 'test', replyTimeout: 5 });
  const offline = await writeSecurityCases({ source, projectDir: dir, config, useAi: true });
  expect(offline.aiError).toBeTruthy();
  expect(offline.cases.length).toBeGreaterThan(8);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- command line

test('secure init adds a spec, npm scripts and ignores the report; check fails on problems', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secure-init-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'playwright test' } }, null, 2));
  fs.writeFileSync(path.join(dir, 'playwright.config.ts'), 'export default {};');
  const run = (...args: string[]) => spawnSync('node', [CLI, ...args], { cwd: dir, encoding: 'utf8' });

  const init = run('secure', 'init');
  expect(init.status, init.stderr).toBe(0);
  expect(fs.readFileSync(path.join(dir, 'tests/security/security.spec.ts'), 'utf8')).toContain("from 'testwhisper/security'");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  expect(pkg.scripts).toMatchObject({ test: 'playwright test', secure: 'testwhisper secure check', 'test:security': 'playwright test --grep @security' });
  expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toContain('security-report/');
  // Running it again changes nothing
  expect(run('secure', 'init').stdout).toContain('already exists');

  // A real local site, checked from the command line
  const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'auth_token=1' }).end('<html><body>Hi</body></html>'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    // Not spawnSync: the server in this process must keep answering while the command runs
    const check = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn('node', [CLI, 'secure', 'check', '--url', `http://127.0.0.1:${port}`], { cwd: dir });
      let stdout = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.on('close', (status) => resolve({ status, stdout }));
    });
    expect(check.stdout).toContain('A02 Security Misconfiguration');
    expect(check.stdout).toContain('auth_token');
    expect(check.stdout).toContain('Not covered');
    expect(check.status).toBe(1);
    expect(fs.existsSync(path.join(dir, 'security-report/index.html'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'security-report/security-report.json'), 'utf8')).summary.fail).toBeGreaterThan(0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
