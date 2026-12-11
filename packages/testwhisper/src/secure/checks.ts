/**
 * Passive security checks for a website under test.
 *
 * "Passive" means: only normal GET requests, about 15 of them, the way a browser or a search engine
 * would ask. Nothing is typed, submitted, deleted or attacked. That makes the checks safe to run on a
 * test site in every pull request. Every result is decided by plain code, never by the AI.
 *
 * Results are grouped by the OWASP Top 10:2025 categories, so a QA report speaks the same language
 * as the security team.
 */

export type Owasp = 'A01' | 'A02' | 'A03' | 'A04' | 'A05' | 'A06' | 'A07' | 'A08' | 'A09' | 'A10';

export const OWASP: Record<Owasp, string> = {
  A01: 'Broken Access Control',
  A02: 'Security Misconfiguration',
  A03: 'Software Supply Chain Failures',
  A04: 'Cryptographic Failures',
  A05: 'Injection',
  A06: 'Insecure Design',
  A07: 'Authentication Failures',
  A08: 'Software or Data Integrity Failures',
  A09: 'Security Logging and Alerting Failures',
  A10: 'Mishandling of Exceptional Conditions',
};

/** fail = a real problem to fix. warn = weak, worth fixing. info = for your notes. pass = good. skip = could not check. */
export type Status = 'pass' | 'fail' | 'warn' | 'info' | 'skip';

export type Finding = {
  check: string;
  title: string;
  owasp: Owasp;
  status: Status;
  /** What was found, in plain words */
  detail: string;
  /** How to fix it, for the bug report */
  fix?: string;
  url: string;
};

export type CheckInfo = { id: string; title: string; owasp: Owasp };

/** Every check, in report order. Tests can make one Playwright test per check from this list. */
export const SECURITY_CHECKS: CheckInfo[] = [
  { id: 'https', title: 'The site uses HTTPS', owasp: 'A04' },
  { id: 'https-redirect', title: 'HTTP redirects to HTTPS', owasp: 'A04' },
  { id: 'hsts', title: 'Strict-Transport-Security header', owasp: 'A04' },
  { id: 'csp', title: 'Content-Security-Policy header', owasp: 'A05' },
  { id: 'nosniff', title: 'X-Content-Type-Options: nosniff', owasp: 'A02' },
  { id: 'clickjacking', title: 'Page cannot be framed by other sites (clickjacking)', owasp: 'A02' },
  { id: 'referrer', title: 'Referrer-Policy header', owasp: 'A02' },
  { id: 'server-leak', title: 'Server does not reveal its software and version', owasp: 'A02' },
  { id: 'cookies', title: 'Cookies use Secure, HttpOnly and SameSite', owasp: 'A07' },
  { id: 'cors', title: 'CORS does not trust any website', owasp: 'A01' },
  { id: 'exposed-files', title: 'Secret files are not public (.env, .git)', owasp: 'A02' },
  { id: 'error-leak', title: 'Error pages do not show stack traces or SQL errors', owasp: 'A10' },
  { id: 'mixed-content', title: 'HTTPS pages load nothing over HTTP', owasp: 'A04' },
  { id: 'forms', title: 'Forms send passwords safely', owasp: 'A04' },
  { id: 'third-party-scripts', title: 'Scripts from other sites are pinned (integrity)', owasp: 'A03' },
  { id: 'old-libraries', title: 'No JavaScript library with known security bugs', owasp: 'A03' },
];

export type SecureOptions = {
  /** The website under test, for example https://staging.example.com */
  baseURL: string;
  /** Pages to check, relative to baseURL. Default: ["/"] */
  paths?: string[];
  /** Hosts the checks may contact. Default: only the host of baseURL. Supports "*.example.com". */
  allowedHosts?: string[];
  /** Seconds to wait for one answer. Default: 20 */
  timeout?: number;
  /** For tests */
  fetch?: typeof fetch;
};

export type SecurityReport = {
  target: string;
  pages: string[];
  startedAt: string;
  durationMs: number;
  requests: number;
  findings: Finding[];
  summary: Record<Status, number>;
  /** What these checks do NOT test, so nobody reads a green report as "secure" */
  notCovered: string[];
  /** The host does not look like a test site */
  productionWarning: boolean;
};

export const NOT_COVERED = [
  'Pages behind a login, and the cookies set after login (A01, A07). Run the generated security test cases for these.',
  'One user opening another user\'s data by changing an ID (IDOR, A01). See the [Security] cases from "npx testwhisper secure cases".',
  'Typing attack text into forms: XSS and SQL injection (A05). Nothing is typed or submitted by these checks.',
  'Business rules such as prices, quantities and coupons (A06).',
  'Vulnerable packages in your own code (A03). Run "npm audit" in the application repository.',
  'This is not a penetration test. A green report means these checks passed, not that the site is secure.',
];

/** Hosts that look like a test site. Anything else gets a warning before checks run. */
const TEST_HOST = /(^|[.-])(localhost|127\.0\.0\.1|\[::1\]|staging|stage|stg|dev|develop|test|testing|qa|uat|preview|sandbox|demo|local)([.-]|$)|\.(test|localhost|local)$/i;

export function looksLikeProduction(url: string): boolean {
  const host = new URL(url).hostname;
  return !TEST_HOST.test(host) && !/^\d+\.\d+\.\d+\.\d+$/.test(host);
}

export function hostAllowed(url: string, allowed: string[]): boolean {
  const { host, hostname } = new URL(url);
  return allowed.some((pattern) => {
    const p = pattern.toLowerCase();
    if (p.startsWith('*.')) return hostname.endsWith(p.slice(1)) || hostname === p.slice(2);
    return p === host.toLowerCase() || p === hostname.toLowerCase();
  });
}

const isLocal = (url: URL) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname) || url.hostname.endsWith('.localhost');

type Page = { url: string; status: number; headers: Headers; cookies: string[]; html: string };

/** Asks only allowed hosts, follows redirects by hand so a redirect can never lead off the allowed hosts. */
class Client {
  requests = 0;
  constructor(
    private allowed: string[],
    private timeoutMs: number,
    private fetcher: typeof fetch,
  ) {}

  async get(url: string, options: { headers?: Record<string, string>; follow?: boolean } = {}): Promise<Page> {
    let current = url;
    for (let hop = 0; hop < 6; hop++) {
      if (!hostAllowed(current, this.allowed)) throw new Error(`${new URL(current).host} is not in allowedHosts, so it was not contacted.`);
      this.requests++;
      const response = await this.fetcher(current, {
        redirect: 'manual',
        headers: { 'user-agent': 'testwhisper-secure (passive security checks)', ...options.headers },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const location = response.headers.get('location');
      if (options.follow !== false && response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        current = new URL(location, current).toString();
        continue;
      }
      const type = response.headers.get('content-type') ?? '';
      // Read text only from text answers, and at most 2 MB, so a big download cannot slow the run
      const html = /text|json|xml|javascript/.test(type) || !type ? (await response.text()).slice(0, 2_000_000) : (await response.body?.cancel().catch(() => undefined), '');
      return { url: current, status: response.status, headers: response.headers, cookies: response.headers.getSetCookie?.() ?? [], html };
    }
    throw new Error('Too many redirects.');
  }
}

export async function runChecks(options: SecureOptions): Promise<SecurityReport> {
  const started = Date.now();
  const base = new URL(options.baseURL);
  if (!/^https?:$/.test(base.protocol)) throw new Error(`baseURL must start with http:// or https://, not ${base.protocol}`);
  const allowed = options.allowedHosts?.length ? options.allowedHosts : [base.host];
  const client = new Client(allowed, (options.timeout ?? 20) * 1000, options.fetch ?? fetch);
  const findings: Finding[] = [];
  const titles = new Map(SECURITY_CHECKS.map((c) => [c.id, c]));
  const add = (check: string, status: Status, detail: string, url: string, fix?: string) => {
    const info = titles.get(check)!;
    findings.push({ check, title: info.title, owasp: info.owasp, status, detail, url, ...(fix && { fix }) });
  };

  const paths = options.paths?.length ? options.paths : ['/'];
  const pages: Page[] = [];
  for (const p of paths) {
    const url = new URL(p, base).toString();
    try {
      pages.push(await client.get(url));
    } catch (error) {
      add('https', 'skip', `Could not open ${url}: ${(error as Error).message}`, url);
    }
  }
  if (!pages.length) return finish();
  const home = pages[0];
  const https = new URL(home.url).protocol === 'https:';
  const local = isLocal(new URL(home.url));

  // ---------------------------------------------------------------- transport
  if (https) add('https', 'pass', 'The site is served over HTTPS.', home.url);
  else if (local) add('https', 'info', 'HTTP on this computer (localhost). Check HTTPS on the test server.', home.url);
  else add('https', 'fail', 'The site is served over plain HTTP: passwords and cookies can be read on the network.', home.url, 'Serve the site over HTTPS only.');

  if (https && !local) {
    const http = new URL(home.url);
    http.protocol = 'http:';
    http.port = '';
    try {
      const first = await client.get(http.toString(), { follow: false });
      const location = first.headers.get('location') ?? '';
      if (first.status >= 300 && first.status < 400 && location.startsWith('https://')) add('https-redirect', 'pass', `HTTP answers ${first.status} and sends visitors to HTTPS.`, http.toString());
      else add('https-redirect', 'fail', `HTTP answers ${first.status} without sending visitors to HTTPS.`, http.toString(), 'Redirect every HTTP request to HTTPS with 301.');
    } catch (error) {
      add('https-redirect', 'pass', 'HTTP is not served at all (connection refused or blocked).', http.toString());
    }
  } else add('https-redirect', 'skip', 'Not checked: the site is not on HTTPS, or runs on this computer.', home.url);

  // ---------------------------------------------------------------- headers (every page)
  for (const page of pages) {
    const h = page.headers;
    if (https) {
      const hsts = h.get('strict-transport-security');
      const age = Number(hsts?.match(/max-age=(\d+)/i)?.[1] ?? 0);
      if (!hsts) add('hsts', 'fail', 'Strict-Transport-Security is missing, so a browser may still use HTTP.', page.url, 'Add: Strict-Transport-Security: max-age=31536000; includeSubDomains');
      else if (age < 15_552_000) add('hsts', 'warn', `max-age is ${age} seconds, less than 180 days.`, page.url, 'Use max-age=31536000 (one year).');
      else add('hsts', 'pass', hsts, page.url);
    } else add('hsts', 'skip', 'Only for HTTPS sites.', page.url);

    const csp = h.get('content-security-policy');
    const reportOnly = h.get('content-security-policy-report-only');
    const scripts = csp?.match(/script-src([^;]*)/i)?.[1] ?? csp?.match(/default-src([^;]*)/i)?.[1] ?? '';
    if (!csp && reportOnly) add('csp', 'warn', 'Only Content-Security-Policy-Report-Only is set: it reports but blocks nothing.', page.url, 'Switch to Content-Security-Policy once the reports are clean.');
    else if (!csp) add('csp', 'fail', 'Content-Security-Policy is missing, so injected scripts (XSS) are not blocked.', page.url, "Add a Content-Security-Policy, for example: default-src 'self'");
    else if (/'unsafe-inline'/.test(scripts) && !/'nonce-|'sha(256|384|512)-|'strict-dynamic'/.test(scripts)) add('csp', 'warn', "script-src allows 'unsafe-inline', which lets injected scripts run.", page.url, "Use nonces or hashes instead of 'unsafe-inline'.");
    else if (/(^|\s)\*(\s|$)|'unsafe-eval'/.test(scripts)) add('csp', 'warn', "The policy allows scripts from anywhere (*) or 'unsafe-eval'.", page.url, 'List the script sources you need.');
    else add('csp', 'pass', csp.length > 160 ? `${csp.slice(0, 157)}...` : csp, page.url);

    const sniff = h.get('x-content-type-options');
    if (sniff?.toLowerCase().trim() === 'nosniff') add('nosniff', 'pass', 'nosniff is set.', page.url);
    else add('nosniff', 'warn', 'X-Content-Type-Options: nosniff is missing.', page.url, 'Add: X-Content-Type-Options: nosniff');

    const frame = h.get('x-frame-options');
    const ancestors = csp?.match(/frame-ancestors([^;]*)/i)?.[1]?.trim();
    if (ancestors && !/(^|\s)\*(\s|$)/.test(ancestors)) add('clickjacking', 'pass', `frame-ancestors ${ancestors}`, page.url);
    else if (frame && /deny|sameorigin/i.test(frame)) add('clickjacking', 'pass', `X-Frame-Options: ${frame}`, page.url);
    else add('clickjacking', 'fail', 'Any website can show this page in a frame and trick users into clicking (clickjacking).', page.url, "Add: Content-Security-Policy: frame-ancestors 'self' (or X-Frame-Options: DENY)");

    const referrer = h.get('referrer-policy');
    if (!referrer) add('referrer', 'warn', 'Referrer-Policy is missing: full addresses, with tokens in them, can be sent to other sites.', page.url, 'Add: Referrer-Policy: strict-origin-when-cross-origin');
    else if (/unsafe-url/i.test(referrer)) add('referrer', 'warn', 'Referrer-Policy is unsafe-url: full addresses are sent to other sites.', page.url, 'Use strict-origin-when-cross-origin.');
    else add('referrer', 'pass', referrer, page.url);

    const leaks = [
      ['server', h.get('server')],
      ['x-powered-by', h.get('x-powered-by')],
      ['x-aspnet-version', h.get('x-aspnet-version')],
      ['x-aspnetmvc-version', h.get('x-aspnetmvc-version')],
      ['x-generator', h.get('x-generator')],
    ].filter(([name, value]) => value && (name !== 'server' || /\d/.test(value)));
    if (leaks.length) add('server-leak', 'warn', `Headers reveal the software: ${leaks.map(([n, v]) => `${n}: ${v}`).join(', ')}. Attackers use versions to find known bugs.`, page.url, 'Remove these headers or their version numbers.');
    else add('server-leak', 'pass', 'No software versions in the headers.', page.url);

    checkCookies(page);
    checkContent(page);
  }

  function checkCookies(page: Page) {
    if (!page.cookies.length) return;
    const session = /sess|sid|token|auth|jwt|login|remember|user/i;
    for (const cookie of page.cookies) {
      const [pair, ...attributes] = cookie.split(';').map((part) => part.trim());
      const name = pair.split('=')[0];
      const has = (attr: string) => attributes.some((a) => a.toLowerCase().startsWith(attr));
      const problems: string[] = [];
      let status: Status = 'pass';
      if (https && !has('secure')) (problems.push('no Secure: it can be sent over HTTP'), (status = 'fail'));
      if (!has('httponly')) {
        problems.push(session.test(name) ? 'no HttpOnly on a login cookie: JavaScript (and XSS) can read it' : 'no HttpOnly');
        if (session.test(name)) status = 'fail';
        else if (status === 'pass') status = 'warn';
      }
      if (!has('samesite')) (problems.push('no SameSite'), status === 'pass' && (status = 'warn'));
      if (/samesite=none/i.test(cookie) && !has('secure')) (problems.push('SameSite=None without Secure is rejected by browsers'), (status = 'fail'));
      add('cookies', status, problems.length ? `Cookie "${name}": ${problems.join('; ')}.` : `Cookie "${name}" is protected.`, page.url, problems.length ? `Set-Cookie: ${name}=...; Secure; HttpOnly; SameSite=Lax` : undefined);
    }
  }

  function checkContent(page: Page) {
    const html = page.html;
    if (!html || !/<html|<script|<form|<link/i.test(html)) return;
    const pageUrl = new URL(page.url);

    if (https) {
      const insecure = [...html.matchAll(/<(script|iframe|img|link|audio|video|source)\b[^>]*\b(?:src|href)\s*=\s*["']?(http:\/\/[^"'\s>]+)/gi)]
        .filter(([tag, name]) => name.toLowerCase() !== 'link' || /rel\s*=\s*["']?(stylesheet|preload|icon)/i.test(tag))
        .map((m) => m[2])
        .filter((src) => !isLocal(new URL(src)));
      if (insecure.length) add('mixed-content', insecure.some((s) => /\.js(\?|$)/i.test(s)) ? 'fail' : 'warn', `Loaded over HTTP: ${unique(insecure).slice(0, 5).join(', ')}`, page.url, 'Load every file over HTTPS.');
      else add('mixed-content', 'pass', 'Everything on the page is loaded over HTTPS.', page.url);
    }

    for (const form of html.match(/<form\b[\s\S]*?<\/form>/gi) ?? []) {
      if (!/type\s*=\s*["']?password/i.test(form)) continue;
      const action = form.match(/\baction\s*=\s*["']([^"']*)/i)?.[1] ?? '';
      const method = form.match(/\bmethod\s*=\s*["']?(\w+)/i)?.[1]?.toLowerCase();
      const target = action ? new URL(action, page.url) : pageUrl;
      if (target.protocol === 'http:' && !isLocal(target)) add('forms', 'fail', `A password form sends to ${target} over HTTP.`, page.url, 'Send the form to an HTTPS address.');
      else if (method === 'get') add('forms', 'warn', 'A password form uses method="get", which puts the password in the address bar, logs and history.', page.url, 'Use method="post" for forms with a password.');
      // No method usually means JavaScript sends the form: the browser run decides, not this page
      else if (!method) add('forms', 'info', 'A password form has no method: JavaScript probably sends it. Check in the browser that the password is not in the address.', page.url);
      else add('forms', 'pass', `The password form sends with ${method.toUpperCase()} to ${target.protocol === 'https:' ? 'HTTPS' : 'this computer'}.`, page.url);
    }

    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)[^>]*>/gi)];
    const external = scripts.filter(([, src]) => {
      try {
        const u = new URL(src, page.url);
        return u.host !== pageUrl.host && !/^(www\.)?(googletagmanager|google-analytics|google)\.com$/.test(u.hostname);
      } catch {
        return false;
      }
    });
    const unpinned = external.filter(([tag]) => !/\bintegrity\s*=/.test(tag)).map(([, src]) => src);
    if (unpinned.length) add('third-party-scripts', 'warn', `Scripts from other sites without integrity: ${unique(unpinned).slice(0, 5).join(', ')}. If that site is hacked, its code runs on your page.`, page.url, 'Add integrity="sha384-..." and crossorigin="anonymous", or host the file yourself.');
    else if (external.length) add('third-party-scripts', 'pass', `${external.length} script(s) from other sites, all pinned.`, page.url);

    const old = scripts.map(([, src]) => oldLibrary(src)).filter(Boolean) as string[];
    if (old.length) add('old-libraries', 'warn', unique(old).join(' '), page.url, 'Update these libraries.');
    else if (scripts.length) add('old-libraries', 'pass', 'No known old library found in script addresses.', page.url);
  }

  // ---------------------------------------------------------------- once per site
  try {
    const origin = 'https://testwhisper.invalid';
    const cors = await client.get(home.url, { headers: { origin } });
    const allowOrigin = cors.headers.get('access-control-allow-origin');
    const credentials = cors.headers.get('access-control-allow-credentials') === 'true';
    if (allowOrigin === origin) add('cors', credentials ? 'fail' : 'warn', `The site trusts any website: it answered Access-Control-Allow-Origin: ${origin}${credentials ? ' with credentials, so another site can read logged-in data' : ''}.`, home.url, 'Allow only your own sites in Access-Control-Allow-Origin.');
    else if (allowOrigin === '*' && credentials) add('cors', 'fail', 'Access-Control-Allow-Origin: * together with credentials.', home.url, 'Allow only your own sites.');
    else if (allowOrigin === '*') add('cors', 'info', 'Access-Control-Allow-Origin: * (fine for public data, not for anything private).', home.url);
    else add('cors', 'pass', allowOrigin ? `Only ${allowOrigin} is trusted.` : 'No other website is trusted.', home.url);
  } catch (error) {
    add('cors', 'skip', (error as Error).message, home.url);
  }

  const exposed: string[] = [];
  for (const [path, looksReal] of SENSITIVE_FILES) {
    const url = new URL(path, home.url).toString();
    try {
      const answer = await client.get(url, { follow: false });
      if (answer.status === 200 && looksReal(answer.html)) exposed.push(path);
    } catch {
      // A timeout on one file is not a finding
    }
  }
  if (exposed.length) add('exposed-files', 'fail', `Anyone can download: ${exposed.join(', ')}. These can hold passwords, keys or the whole source code.`, home.url, 'Block these paths on the web server and change any secret they held.');
  else add('exposed-files', 'pass', `None of ${SENSITIVE_FILES.length} known secret files is public.`, home.url);

  const leaks: string[] = [];
  const probes = [`/testwhisper-missing-${Date.now().toString(36)}`, `/?testwhisper=%27%22%3C`];
  for (const probe of probes) {
    const url = new URL(probe, home.url).toString();
    try {
      const answer = await client.get(url);
      const found = ERROR_SIGNS.find(([, sign]) => sign.test(answer.html));
      if (found) leaks.push(`${probe} shows ${found[0]}`);
      if (probe.startsWith('/testwhisper-missing') && answer.status === 200) add('error-leak', 'info', `A page that does not exist answers 200 instead of 404 ("soft 404").`, url);
    } catch {
      // Not a finding
    }
  }
  if (leaks.length) add('error-leak', 'fail', `${leaks.join('; ')}. This tells attackers how the server works.`, home.url, 'Show a plain error page in this environment and log the details on the server only.');
  else add('error-leak', 'pass', 'Error pages show no stack trace, SQL error or debug page.', home.url);

  return finish();

  function finish(): SecurityReport {
    const summary: Record<Status, number> = { pass: 0, fail: 0, warn: 0, info: 0, skip: 0 };
    for (const f of findings) summary[f.status]++;
    return {
      target: base.toString(),
      pages: paths.map((p) => new URL(p, base).toString()),
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      requests: client.requests,
      findings,
      summary,
      notCovered: NOT_COVERED,
      productionWarning: looksLikeProduction(base.toString()),
    };
  }
}

const unique = (items: string[]) => [...new Set(items)];

/** Files that must never be public. The test on the content avoids false alarms from sites that answer every address with their home page. */
const SENSITIVE_FILES: [string, (text: string) => boolean][] = [
  ['/.env', (t) => /^\s*[A-Z][A-Z0-9_]{2,}\s*=/m.test(t) && !/<html/i.test(t)],
  ['/.git/HEAD', (t) => /^ref: refs\//.test(t.trim())],
  ['/.git/config', (t) => /\[core\]/.test(t) && !/<html/i.test(t)],
  ['/.svn/entries', (t) => /^\d+\s*$/m.test(t.slice(0, 20)) && !/<html/i.test(t)],
  ['/.DS_Store', (t) => t.includes('Bud1')],
  ['/.htpasswd', (t) => /^[\w.-]+:[$\w./]{10,}/m.test(t) && !/<html/i.test(t)],
  ['/phpinfo.php', (t) => /phpinfo\(\)|PHP Version \d/.test(t)],
  ['/server-status', (t) => /Apache Server Status/i.test(t)],
  ['/.aws/credentials', (t) => /aws_access_key_id/i.test(t)],
  ['/config.json', (t) => /"(password|secret|apiKey|api_key|private_key)"\s*:\s*"[^"]{4,}"/i.test(t)],
];

const ERROR_SIGNS: [string, RegExp][] = [
  ['a Python stack trace', /Traceback \(most recent call last\)/],
  ['a Node.js stack trace', /\n\s+at [\w$.<>]+ \((?:\/|[A-Z]:\\|node:)[^)]*:\d+:\d+\)/],
  ['a Java exception', /\b(java|javax|org\.springframework)\.[\w.]+(Exception|Error)\b/],
  ['a .NET error page', /Server Error in '\/' Application|System\.[\w.]+Exception/],
  ['an SQL error', /SQLSTATE\[|You have an error in your SQL syntax|\bORA-\d{5}\b|PG::\w+Error|SqlException|unterminated quoted string/i],
  ['a PHP error', /(Fatal error|Warning|Parse error)<\/b>:.* on line <b>\d+/i],
  ['a debug page', /Werkzeug Debugger|Whoops! There was an error|DEBUG = True|Django Debug|Laravel.*Ignition|Rails\.root:/],
];

/** Library versions with published security bugs (XSS and prototype pollution). */
const OLD_LIBRARIES: [RegExp, string, (v: number[]) => boolean][] = [
  [/jquery[.-]?(\d+)\.(\d+)\.(\d+)/i, 'jQuery', ([a, b]) => a < 3 || (a === 3 && b < 5)],
  [/angular(?:\.min)?[.-]?(1)\.(\d+)\.(\d+)|angular\.js\/(1)\.(\d+)\.(\d+)/i, 'AngularJS 1.x (end of life)', () => true],
  [/bootstrap[.-]?(\d+)\.(\d+)\.(\d+)/i, 'Bootstrap', ([a, b, c]) => a < 3 || (a === 3 && (b < 4 || (b === 4 && c < 1))) || (a === 4 && (b < 3 || (b === 3 && c < 1)))],
  [/lodash[.-]?(\d+)\.(\d+)\.(\d+)/i, 'Lodash', ([a, b, c]) => a < 4 || (a === 4 && (b < 17 || (b === 17 && c < 21)))],
  [/moment[.-]?(\d+)\.(\d+)\.(\d+)/i, 'Moment.js', ([a, b, c]) => a < 2 || (a === 2 && (b < 29 || (b === 29 && c < 4)))],
];

export function oldLibrary(src: string): string | undefined {
  for (const [pattern, name, isOld] of OLD_LIBRARIES) {
    const match = src.match(pattern);
    if (!match) continue;
    const version = match.slice(1).filter(Boolean).map(Number);
    if (isOld(version)) return `${name} ${version.join('.')} has known security bugs.`;
  }
  return undefined;
}
