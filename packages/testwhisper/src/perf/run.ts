import fs from 'node:fs';
import path from 'node:path';
import { hostAllowed, looksLikeProduction } from '../secure/checks';
import { checkBudgets, measureVisits, show, LIMITS, type Budgets, type Check, type Device, type PageMetrics } from './measure';

export type PerfResult = { path: string; url: string; device: Device; metrics?: PageMetrics; checks: Check[]; error?: string };

export type PerfReport = {
  target: string;
  startedAt: string;
  durationMs: number;
  devices: Device[];
  runs: number;
  results: PerfResult[];
  summary: { pass: number; warn: number; fail: number; errors: number };
  notCovered: string[];
  productionWarning: boolean;
};

export type PerfOptions = {
  baseURL: string;
  paths?: string[];
  allowedHosts?: string[];
  devices?: Device[];
  /** Visits per page and device; the median counts. Default 3 */
  runs?: number;
  budgets?: Budgets;
  headless?: boolean;
  onProgress?: (text: string) => void;
};

export const PERF_NOT_COVERED = [
  'Many users at the same time (a load test). This checks one user; a load test needs a tool like k6.',
  'Real users: their phones and networks differ. These lab numbers are for comparing builds and catching slow pages, not exact user experience.',
  'INP needs real clicks and typing: Total Blocking Time stands in for it here.',
  'Pages behind a login: use measurePage(page, url) in a test after the login steps.',
];

export async function runPerf(options: PerfOptions): Promise<PerfReport> {
  const started = Date.now();
  const base = new URL(options.baseURL);
  if (!/^https?:$/.test(base.protocol)) throw new Error(`baseURL must start with http:// or https://, not ${base.protocol}`);
  const allowed = options.allowedHosts?.length ? options.allowedHosts : [base.host];
  const devices = options.devices?.length ? options.devices : (['desktop', 'mobile'] as Device[]);
  const runs = Math.max(1, Math.min(10, options.runs ?? 3));
  const paths = options.paths?.length ? options.paths : ['/'];
  const budgets = options.budgets ?? {};
  const results: PerfResult[] = [];

  // @playwright/test is CommonJS: depending on how it is loaded, its exports are on the module or on .default
  const playwright: any = await import('@playwright/test');
  const chromium: typeof import('@playwright/test').chromium = playwright.chromium ?? playwright.default?.chromium;
  let browser;
  try {
    browser = await chromium.launch({ headless: options.headless ?? true });
  } catch (error) {
    throw new Error(`Could not start Chromium: ${(error as Error).message.split('\n')[0]}\nInstall it with: npx playwright install chromium`);
  }
  try {
    for (const p of paths) {
      const url = new URL(p, base).toString();
      for (const device of devices) {
        if (!hostAllowed(url, allowed)) {
          results.push({ path: p, url, device, checks: [], error: `${new URL(url).host} is not in allowedHosts, so it was not opened.` });
          continue;
        }
        options.onProgress?.(`${p} · ${device} (${runs} visit${runs > 1 ? 's' : ''})`);
        try {
          const away = await redirectsAway(url, allowed);
          if (away) {
            results.push({ path: p, url, device, checks: [], error: `The page redirects to ${away}, which is not in allowedHosts. Not opened.` });
            continue;
          }
          const metrics = await measureVisits(browser, url, { device, runs, slowRequestMs: budgets.slowRequestMs });
          if (!hostAllowed(metrics.url, allowed)) {
            results.push({ path: p, url, device, checks: [], error: `The page sent the browser to ${new URL(metrics.url).host}, which is not in allowedHosts. Not measured.` });
            continue;
          }
          results.push({ path: p, url, device, metrics, checks: checkBudgets(metrics, budgets, p) });
        } catch (error) {
          results.push({ path: p, url, device, checks: [], error: (error as Error).message.split('\n')[0] });
        }
      }
    }
  } finally {
    await browser.close();
  }

  const summary = { pass: 0, warn: 0, fail: 0, errors: 0 };
  for (const r of results) {
    if (r.error) summary.errors++;
    for (const c of r.checks) summary[c.status]++;
  }
  return {
    target: base.toString(),
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    devices,
    runs,
    results,
    summary,
    notCovered: PERF_NOT_COVERED,
    productionWarning: looksLikeProduction(base.toString()),
  };
}

/** Follows HTTP redirects with plain requests (no browser), and returns the first host that is not allowed. */
async function redirectsAway(url: string, allowed: string[]): Promise<string | undefined> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    let response: Response;
    try {
      response = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    } catch {
      return undefined; // The browser will report the error
    }
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) return undefined;
    current = new URL(location, current).toString();
    if (!hostAllowed(current, allowed)) return new URL(current).host;
  }
  return undefined;
}

// ---------------------------------------------------------------- report

const ICON = { pass: '✅', warn: '⚠️ ', fail: '❌' } as const;
const SHORT: Record<string, string> = { lcp: 'LCP', cls: 'CLS', tbt: 'TBT', fcp: 'FCP', ttfb: 'TTFB', load: 'Load', pageWeightKb: 'Weight', jsWeightKb: 'JS', requests: 'Requests' };

export function printPerf(report: PerfReport, log = console.log) {
  log(`\n⚡ Page speed for ${report.target}  (${report.devices.join(' + ')}, median of ${report.runs} visit${report.runs > 1 ? 's' : ''}, ${(report.durationMs / 1000).toFixed(0)}s)\n`);
  for (const r of report.results) {
    log(`${r.path} · ${r.device}`);
    if (r.error) {
      log(`  ❌ ${r.error}`);
      continue;
    }
    log(`  ${r.checks.map((c) => `${ICON[c.status]} ${SHORT[c.metric]} ${show(c.value, c.unit)}`).join('   ')}`);
    for (const c of r.checks.filter((c) => c.status !== 'pass')) log(`      ${c.detail}`);
    for (const s of r.metrics!.slowRequests.slice(0, 5)) log(`      🐢 ${s.ms} ms  ${s.type}  ${short(s.url)}`);
    if (r.metrics!.failedRequests) log(`      ${r.metrics!.failedRequests} request(s) failed (4xx, 5xx or blocked)`);
  }
  const s = report.summary;
  log(`\n${s.fail} failed, ${s.warn} need work, ${s.pass} good${s.errors ? `, ${s.errors} page(s) could not be measured` : ''}.`);
  log('\nNot covered by these checks:');
  for (const line of report.notCovered) log(`  • ${line}`);
}

const short = (url: string) => (url.length > 90 ? `${url.slice(0, 87)}...` : url);
const esc = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function writePerfReport(report: PerfReport, folder: string): { html: string; json: string } {
  fs.mkdirSync(folder, { recursive: true });
  const json = path.join(folder, 'perf-report.json');
  const html = path.join(folder, 'index.html');
  fs.writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(html, perfHtml(report));
  return { html, json };
}

export function perfHtml(report: PerfReport): string {
  const s = report.summary;
  const blocks = report.results
    .map((r) => {
      if (r.error) return `<section><h2>${esc(r.path)} <span class="dev">${r.device}</span></h2><p class="err">${esc(r.error)}</p></section>`;
      const m = r.metrics!;
      const vitals = r.checks
        .filter((c) => ['lcp', 'cls', 'tbt'].includes(c.metric))
        .map((c) => `<div class="vital ${c.status}"><span>${esc(SHORT[c.metric])}</span><b>${esc(show(c.value, c.unit))}</b><small>${c.rating.replace('-', ' ')}</small></div>`)
        .join('');
      const rows = r.checks.map((c) => `<tr><td><span class="badge ${c.status}">${c.status}</span></td><td>${esc(c.label)}</td><td class="num">${esc(show(c.value, c.unit))}</td><td class="muted">${esc(c.limit)}</td></tr>`).join('');
      const slow = m.slowRequests.length
        ? `<h3>Slow requests</h3><table>${m.slowRequests.map((q) => `<tr><td class="num">${q.ms} ms</td><td class="muted">${esc(q.type)}${q.status ? ` · ${q.status}` : ''}</td><td class="url">${esc(q.url)}</td></tr>`).join('')}</table>`
        : '';
      const big = m.biggest.length ? `<h3>Biggest files</h3><table>${m.biggest.map((q) => `<tr><td class="num">${esc(show(q.bytes / 1024, 'kb'))}</td><td class="muted">${esc(q.type)}</td><td class="url">${esc(q.url)}</td></tr>`).join('')}</table>` : '';
      return `<section><h2>${esc(r.path)} <span class="dev">${r.device}</span></h2>
<div class="vitals">${vitals}</div>
<table><thead><tr><th>Result</th><th>Metric</th><th>Value</th><th>Limit</th></tr></thead><tbody>${rows}</tbody></table>
<p class="muted">${m.requests} requests${m.failedRequests ? `, ${m.failedRequests} failed` : ''} · median of ${m.runs} visit(s) · ${esc(m.url)}</p>
${slow}${big}</section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page speed · ${esc(new URL(report.target).host)}</title>
<style>
  :root { color-scheme: light dark; --fg:#1b1f24; --muted:#5b6470; --bg:#fff; --card:#f5f7fa; --line:#e3e7ec; --fail:#c62828; --warn:#b26a00; --pass:#2e7d32; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8eaed; --muted:#a0a8b3; --bg:#14171a; --card:#1d2125; --line:#2c3238; } }
  * { box-sizing: border-box; } body { margin:0; font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
  main { max-width: 1040px; margin: 0 auto; padding: 32px 20px 64px; } h1 { font-size: 24px; margin: 0 0 4px; } h2 { font-size: 18px; margin: 36px 0 12px; } h3 { font-size: 14px; margin: 18px 0 6px; color: var(--muted); }
  .sub, .muted { color: var(--muted); } .muted { font-size: 13px; }
  .cards, .vitals { display:grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; }
  .card, .vital { background: var(--card); border-radius: 10px; padding: 12px 14px; } .card b, .vital b { display:block; font-size: 26px; } .card span, .vital span, .vital small { color: var(--muted); font-size: 13px; }
  .vital { border-top: 4px solid var(--line); } .vital.pass { border-color: var(--pass); } .vital.warn { border-color: var(--warn); } .vital.fail { border-color: var(--fail); }
  .card.fail b { color: var(--fail); } .card.warn b { color: var(--warn); } .card.pass b { color: var(--pass); }
  .dev { font-size: 12px; font-weight: 600; background: var(--card); border-radius: 99px; padding: 2px 10px; margin-left: 6px; vertical-align: middle; }
  .alert { border-left: 4px solid var(--warn); background: var(--card); padding: 10px 14px; border-radius: 6px; margin: 16px 0; }
  table { width:100%; border-collapse: collapse; margin-top: 10px; } th { text-align:left; font-size:12px; color:var(--muted); font-weight:600; } th, td { padding: 7px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  .num { white-space: nowrap; font-variant-numeric: tabular-nums; } .url { color: var(--muted); font-size: 13px; word-break: break-all; } .err { color: var(--fail); }
  .badge { display:inline-block; min-width: 46px; text-align:center; font-size: 12px; font-weight: 600; border-radius: 99px; padding: 1px 8px; color:#fff; text-transform: uppercase; }
  .badge.fail { background: var(--fail); } .badge.warn { background: var(--warn); } .badge.pass { background: var(--pass); }
  ul.not li { margin: 4px 0; } footer { margin-top: 40px; color: var(--muted); font-size: 13px; }
</style></head>
<body><main>
<h1>Page speed report</h1>
<p class="sub">${esc(report.target)} · ${report.devices.join(' + ')} · median of ${report.runs} visit(s) · ${esc(new Date(report.startedAt).toLocaleString('en-GB'))}</p>
<div class="cards">
  <div class="card fail"><b>${s.fail}</b><span>Poor / over budget</span></div>
  <div class="card warn"><b>${s.warn}</b><span>Need work</span></div>
  <div class="card pass"><b>${s.pass}</b><span>Good</span></div>
  ${s.errors ? `<div class="card fail"><b>${s.errors}</b><span>Not measured</span></div>` : ''}
</div>
${report.productionWarning ? '<div class="alert">This host does not look like a test site. A page speed check is a few normal visits, but measure production only with permission.</div>' : ''}
${blocks}
<h2>Not covered by these checks</h2>
<ul class="not">${report.notCovered.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
<footer>Measured by testwhisper perf in Chromium. Good and poor limits follow Google's Core Web Vitals and Lighthouse${Object.keys(LIMITS).length ? '' : ''}. Mobile = 4x slower CPU on slow 4G.</footer>
</main></body></html>
`;
}
