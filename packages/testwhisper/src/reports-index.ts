import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { reportsIgnored } from './init-files';

/**
 * One place for every run: reports/index.html, and a page with all the details of each run in reports/runs/.
 * The test reporter, "secure check", "perf check" and "fix" each add their run here.
 * "npx testwhisper reports" prints the latest runs and opens the page.
 */
export type RunKind = 'tests' | 'security' | 'perf' | 'fix';
export type RunLink = { label: string; file: string };
export type RunStatus = 'passed' | 'failed' | 'warnings' | 'stopped';

export type TestRow = {
  title: string;
  project?: string;
  /** The test case file (tests/cases/booking.md) when the test comes from one */
  caseFile?: string;
  file?: string;
  line?: number;
  status: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted' | 'flaky';
  durationMs: number;
  retries?: number;
  /** For a failure: the step that failed, what kind of problem it is, and the error */
  step?: string;
  kind?: string;
  error?: string;
  screenshot?: string;
  aiCalls?: number;
  steps?: number;
  withoutAi?: number;
};
export type FindingRow = { status: string; title: string; owasp: string; detail: string; fix?: string; url: string };
export type MetricRow = { path: string; device: string; status: string; lcp?: number; cls?: number; tbt?: number; fcp?: number; ttfb?: number; error?: string };

export type RunEntry = {
  kind: RunKind;
  when: string;
  status: RunStatus;
  /** What ran, for example "playwright test --project=ai" */
  command: string;
  summary: string;
  links: RunLink[];
  /** Short lines under the run: things fixed, things still to do */
  details?: { text: string; link?: RunLink }[];
  durationMs?: number;
  counts?: { passed: number; failed: number; flaky: number; skipped: number };
  /** Site, browser, AI model, versions… shown as label: value */
  info?: [string, string][];
  ai?: { steps: number; withoutAi: number; calls: number; healed: number; retried: number };
  tests?: TestRow[];
  findings?: FindingRow[];
  metrics?: MetricRow[];
};
/** Stored with paths relative to reports/, so the folder can be moved or zipped */
export type Stored = RunEntry & { id: string; page?: string };

const KEEP = 100;
/** Older runs keep their summary and their page, not every test, so runs.json stays small */
const KEEP_DETAILS = 30;
export const KIND_INFO: Record<RunKind, { title: string; icon: string; how: string }> = {
  tests: { title: 'Tests', icon: '🧪', how: 'npm test, npm run test:cases, npm run test:ui (any Playwright run)' },
  security: { title: 'Security check', icon: '🔒', how: 'npm run secure' },
  perf: { title: 'Page speed', icon: '⚡', how: 'npm run perf' },
  fix: { title: 'Auto-fix', icon: '🔧', how: 'npm run fix' },
};

export const reportsDir = (projectDir: string) => path.join(projectDir, 'reports');
export const indexFile = (projectDir: string) => path.join(reportsDir(projectDir), 'index.html');
const runsFile = (projectDir: string) => path.join(reportsDir(projectDir), 'runs.json');

export function readRuns(projectDir: string): Stored[] {
  try {
    const runs = JSON.parse(fs.readFileSync(runsFile(projectDir), 'utf8'));
    return Array.isArray(runs) ? runs.map((r, i) => ({ id: r.id ?? `old-${i}`, ...r })) : [];
  } catch {
    return [];
  }
}

/**
 * Adds a run, writes its own page and the front page again.
 * Failure screenshots are copied next to the run's page: Playwright empties its output folder on every run,
 * so a link into it would break on the next run.
 * Never throws: a report must not fail a test run.
 */
export function recordRun(projectDir: string, entry: RunEntry): string | null {
  try {
    const dir = reportsDir(projectDir);
    fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
    // Older projects do not ignore reports/: the folder ignores itself, so results never end up in git
    if (!reportsIgnored(projectDir) && !fs.existsSync(path.join(dir, '.gitignore'))) fs.writeFileSync(path.join(dir, '.gitignore'), '# Test results: not for git\n*\n');
    const id = `${entry.when.replace(/[:.]/g, '-').slice(0, 23)}-${entry.kind}`;
    const rel = (file: string) => path.relative(dir, path.resolve(projectDir, file)).replace(/\\/g, '/');
    const exists = (file: string) => fs.existsSync(path.resolve(projectDir, file));
    const shots = path.join(dir, 'runs', id);
    let copied = 0;
    const keepShot = (file?: string) => {
      if (!file || !exists(file) || copied >= 60) return undefined;
      fs.mkdirSync(shots, { recursive: true });
      const target = path.join(shots, `${++copied}${path.extname(file) || '.png'}`);
      fs.copyFileSync(path.resolve(projectDir, file), target);
      return path.relative(dir, target).replace(/\\/g, '/');
    };
    // Small result files are kept with the run (Playwright clears its folder on the next run); folders are linked
    const keepFile = (file: string) => {
      const full = path.resolve(projectDir, file);
      if (!fs.statSync(full).isFile() || fs.statSync(full).size > 5_000_000 || full.startsWith(path.join(dir, 'runs'))) return rel(file);
      fs.mkdirSync(shots, { recursive: true });
      fs.copyFileSync(full, path.join(shots, path.basename(full)));
      return path.relative(dir, path.join(shots, path.basename(full))).replace(/\\/g, '/');
    };
    const stored: Stored = {
      ...entry,
      id,
      page: `runs/${id}.html`,
      links: entry.links
        .filter((l) => exists(l.file) || l.label.startsWith('Playwright'))
        .map((l) => ({ label: l.label, file: l.label.startsWith('Playwright') || !exists(l.file) ? rel(l.file) : keepFile(l.file) })),
      details: entry.details?.map((d) => ({ text: d.text, link: d.link && exists(d.link.file) ? { label: d.link.label, file: keepShot(d.link.file) ?? rel(d.link.file) } : undefined })),
      tests: entry.tests?.slice(0, 2000).map((t) => ({ ...t, screenshot: keepShot(t.screenshot) })),
    };
    const runs = [stored, ...readRuns(projectDir)].slice(0, KEEP).map((run, i) => (i < KEEP_DETAILS ? run : { ...run, tests: undefined, findings: undefined, metrics: undefined }));
    // Pages and screenshots of runs that fell off the list go too
    for (const old of readRuns(projectDir).slice(KEEP - 1)) {
      fs.rmSync(path.join(dir, 'runs', `${old.id}.html`), { force: true });
      fs.rmSync(path.join(dir, 'runs', old.id), { recursive: true, force: true });
    }
    fs.writeFileSync(runsFile(projectDir), JSON.stringify(runs, null, 2));
    fs.writeFileSync(path.join(dir, stored.page!), runHtml(stored, path.basename(projectDir)));
    fs.writeFileSync(indexFile(projectDir), indexHtml(runs, path.basename(projectDir)));
    return indexFile(projectDir);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- HTML

const esc = (text: unknown) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const href = (file: string, up = '') => esc(up + file.split('/').map(encodeURIComponent).join('/'));
const STATUS: Record<RunStatus, [string, string, string]> = { passed: ['✅', 'Passed', 'pass'], failed: ['❌', 'Failed', 'fail'], warnings: ['⚠️', 'Warnings', 'warn'], stopped: ['⏹️', 'Stopped', 'warn'] };
const TEST_STATUS: Record<TestRow['status'], [string, string]> = { passed: ['✅', 'pass'], flaky: ['🌀', 'warn'], failed: ['❌', 'fail'], timedOut: ['⏱️', 'fail'], interrupted: ['⏹️', 'warn'], skipped: ['⏭️', 'skip'] };
const when = (iso: string) => new Date(iso).toLocaleString();
export function duration(ms?: number): string {
  if (ms === undefined) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${Math.round(s % 60)} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
const pct = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);

const STYLE = `
:root{--pass:#1a7f37;--fail:#cf222e;--warn:#bf8700;--muted:#667085;--line:#eaecf0}
*{box-sizing:border-box}body{font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;background:#f6f7f9;color:#1d2330}
main{max-width:1200px;margin:0 auto;padding:24px}h1{margin:0 0 4px;font-size:26px}h2{font-size:19px;margin:28px 0 10px}h3{margin:0 0 6px;font-size:17px}
a{color:#1849a9}.muted{color:var(--muted)}.small{font-size:13px}code{background:#eef0f3;padding:1px 5px;border-radius:4px;font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px}
.card{background:#fff;border-radius:12px;padding:16px 18px;border-left:6px solid #c8ccd4;box-shadow:0 1px 2px #0001}
.pass{border-color:var(--pass)}.fail{border-color:var(--fail)}.warn{border-color:var(--warn)}.skip{border-color:#c8ccd4}
.badge{font-size:13px;font-weight:600;margin-left:6px}.chips a{display:inline-block;margin:4px 6px 0 0;padding:3px 10px;border:1px solid #d0d5dd;border-radius:999px;text-decoration:none;font-size:13px;background:#fff}
.chips a:hover{background:#eef4ff}.open{display:inline-block;margin-top:10px;font-weight:600;text-decoration:none}
.nums{display:flex;gap:18px;flex-wrap:wrap;margin:8px 0}.num b{display:block;font-size:22px;line-height:1.2}.num span{font-size:12px;color:var(--muted)}
.n-pass b{color:var(--pass)}.n-fail b{color:var(--fail)}.n-warn b{color:var(--warn)}
.bar{display:flex;height:10px;border-radius:5px;overflow:hidden;background:#eef0f3;margin:6px 0 10px}.bar i{display:block}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 2px #0001;font-size:14px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#f0f2f5;font-size:13px;white-space:nowrap}
td.n{text-align:right;white-space:nowrap}tr.fail td:first-child{box-shadow:inset 4px 0 var(--fail)}tr.warn td:first-child{box-shadow:inset 4px 0 var(--warn)}
.info{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:8px 18px;background:#fff;border-radius:12px;padding:14px 18px;box-shadow:0 1px 2px #0001}
.info div span{display:block;font-size:12px;color:var(--muted)}.info div b{font-weight:600;word-break:break-word}
pre{white-space:pre-wrap;word-break:break-word;background:#fff5f5;border:1px solid #ffd7d5;border-radius:8px;padding:8px 10px;margin:6px 0 0;font-size:12.5px}
.shot img{max-width:260px;max-height:170px;border:1px solid var(--line);border-radius:6px;margin-top:6px;display:block}
.tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0 12px}.tools button{border:1px solid #d0d5dd;background:#fff;border-radius:999px;padding:4px 12px;cursor:pointer;font:inherit;font-size:13px}
.tools button.on{background:#1d2330;color:#fff;border-color:#1d2330}.tools input{flex:1;min-width:200px;padding:6px 10px;border:1px solid #d0d5dd;border-radius:8px;font:inherit}
.r-good{color:var(--pass);font-weight:600}.r-needs{color:var(--warn);font-weight:600}.r-poor{color:var(--fail);font-weight:600}
.chart{background:#fff;border-radius:12px;padding:12px 14px;box-shadow:0 1px 2px #0001}.chart svg{width:100%;height:auto;display:block}
nav.top{margin-bottom:12px}`;

const page = (title: string, body: string, script = '') =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`;

const chips = (list: RunLink[], up = '') => (list.length ? `<div class="chips">${list.map((l) => `<a href="${href(l.file, up)}">${esc(l.label)}</a>`).join('')}</div>` : '');
const num = (value: string | number, label: string, css = '') => `<div class="num ${css}"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;

function countsBar(c: NonNullable<RunEntry['counts']>) {
  const total = c.passed + c.failed + c.flaky + c.skipped || 1;
  const part = (n: number, color: string) => (n ? `<i style="width:${(n / total) * 100}%;background:${color}"></i>` : '');
  return `<div class="bar">${part(c.passed, 'var(--pass)')}${part(c.flaky, 'var(--warn)')}${part(c.failed, 'var(--fail)')}${part(c.skipped, '#c8ccd4')}</div>`;
}

function testNumbers(run: Stored) {
  const c = run.counts;
  if (!c) return `<p>${esc(run.summary)}</p>`;
  const total = c.passed + c.failed + c.flaky + c.skipped;
  return `<div class="nums">${num(`${pct(c.passed + c.flaky, total - c.skipped)}%`, 'pass rate')}${num(c.passed, 'passed', 'n-pass')}${num(c.failed, 'failed', c.failed ? 'n-fail' : '')}${num(c.flaky, 'flaky', c.flaky ? 'n-warn' : '')}${num(c.skipped, 'skipped')}${run.durationMs !== undefined ? num(duration(run.durationMs), 'run time') : ''}</div>${countsBar(c)}`;
}

function aiLine(ai?: RunEntry['ai']) {
  if (!ai || !ai.steps) return '';
  return `<p class="small">🤖 <b>${ai.calls}</b> AI calls · <b>${pct(ai.withoutAi, ai.steps)}%</b> of ${ai.steps} steps needed no AI${ai.healed ? ` · 🩹 <b>${ai.healed}</b> step(s) healed (review: <code>npm run review</code>)` : ''}${ai.retried ? ` · ${ai.retried} slow step(s) passed on a second try` : ''}</p>`;
}

const RATING = (status: string) => (status === 'pass' ? 'r-good' : status === 'warn' ? 'r-needs' : status === 'fail' ? 'r-poor' : '');

function metricsTable(rows: MetricRow[], limit = Infinity) {
  if (!rows.length) return '';
  const cell = (value: number | undefined, unit: string) => (value === undefined ? '—' : unit === 'cls' ? value.toFixed(3) : duration(value));
  const body = rows
    .slice(0, limit)
    .map((r) => `<tr><td>${esc(r.path)}</td><td>${esc(r.device)}</td><td class="${RATING(r.status)}">${r.error ? '❌ did not load' : esc(r.status)}</td><td class="n">${cell(r.lcp, 'ms')}</td><td class="n">${cell(r.cls, 'cls')}</td><td class="n">${cell(r.tbt, 'ms')}</td><td class="n">${cell(r.fcp, 'ms')}</td><td class="n">${cell(r.ttfb, 'ms')}</td></tr>`)
    .join('');
  return `<table><thead><tr><th>Page</th><th>Device</th><th>Result</th><th>LCP</th><th>CLS</th><th>TBT</th><th>FCP</th><th>TTFB</th></tr></thead><tbody>${body}</tbody></table>`;
}

function findingsTable(rows: FindingRow[], limit = Infinity, withFix = true) {
  if (!rows.length) return '';
  const order = { fail: 0, warn: 1, info: 2, pass: 3, skip: 4 } as Record<string, number>;
  const icon = { fail: '❌', warn: '⚠️', info: 'ℹ️', pass: '✅', skip: '⏭️' } as Record<string, string>;
  const body = [...rows]
    .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9))
    .slice(0, limit)
    .map((f) => `<tr class="${f.status === 'fail' ? 'fail' : f.status === 'warn' ? 'warn' : ''}" data-status="${esc(f.status)}"><td>${icon[f.status] ?? ''} ${esc(f.status)}</td><td><b>${esc(f.title)}</b><div class="small muted">${esc(f.owasp)}</div></td><td>${esc(f.detail)}${withFix && f.fix ? `<div class="small"><b>Fix:</b> ${esc(f.fix)}</div>` : ''}</td><td class="small">${esc(f.url)}</td></tr>`)
    .join('');
  return `<table><thead><tr><th>Result</th><th>Check</th><th>What was found</th><th>Page</th></tr></thead><tbody>${body}</tbody></table>`;
}

/** Line and bars for the last test runs: pass rate (line), run time (bars). Each point opens its run. */
function trendChart(runs: Stored[]) {
  const list = runs.filter((r) => r.kind === 'tests' && r.counts).slice(0, 20).reverse();
  if (list.length < 2) return '<p class="muted small">The trend shows after two test runs.</p>';
  const W = 760, H = 220, L = 44, R = 50, T = 16, B = 34;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(list.length - 1, 1);
  const rate = (r: Stored) => { const c = r.counts!; return pct(c.passed + c.flaky, c.passed + c.flaky + c.failed); };
  const y = (p: number) => T + ((100 - p) * (H - T - B)) / 100;
  const maxTime = Math.max(...list.map((r) => r.durationMs ?? 0), 1);
  const barW = Math.min(26, (W - L - R) / list.length - 6);
  const bars = list.map((r, i) => { const h = ((r.durationMs ?? 0) / maxTime) * (H - T - B); return `<rect x="${x(i) - barW / 2}" y="${H - B - h}" width="${barW}" height="${h}" rx="3" fill="#d6e4ff"><title>${esc(duration(r.durationMs))}</title></rect>`; }).join('');
  const line = list.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(rate(r)).toFixed(1)}`).join(' ');
  const dots = list
    .map((r, i) => { const c = r.counts!; const color = c.failed ? 'var(--fail)' : c.flaky ? 'var(--warn)' : 'var(--pass)'; return `<a href="${href(r.page ?? '')}"><circle cx="${x(i)}" cy="${y(rate(r))}" r="5.5" fill="${color}" stroke="#fff" stroke-width="2"><title>${esc(`${when(r.when)}\n${rate(r)}% passed · ${c.passed} passed, ${c.failed} failed, ${c.flaky} flaky · ${duration(r.durationMs)}`)}</title></circle></a>`; })
    .join('');
  const grid = [0, 50, 100].map((p) => `<line x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}" stroke="#eaecf0"/><text x="${L - 8}" y="${y(p) + 4}" text-anchor="end" font-size="11" fill="#667085">${p}%</text>`).join('');
  const labels = list.map((r, i) => (i === 0 || i === list.length - 1 || i % Math.ceil(list.length / 6) === 0 ? `<text x="${x(i)}" y="${H - 12}" text-anchor="middle" font-size="11" fill="#667085">${esc(new Date(r.when).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))} ${esc(new Date(r.when).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</text>` : '')).join('');
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Pass rate and run time of the last test runs">${grid}${bars}<path d="${line}" fill="none" stroke="#1d2330" stroke-width="2"/>${dots}${labels}<text x="${W - R + 6}" y="${T + 10}" font-size="11" fill="#667085">longest</text><text x="${W - R + 6}" y="${T + 24}" font-size="11" fill="#667085">${esc(duration(maxTime))}</text></svg>
<p class="small muted">Line: pass rate. Bars: run time. Dot colour: red = failures, amber = flaky, green = all passed. Click a dot to open that run. Last ${list.length} test runs.</p></div>`;
}

export function indexHtml(runs: Stored[], project: string): string {
  const card = (kind: RunKind) => {
    const run = runs.find((r) => r.kind === kind);
    const info = KIND_INFO[kind];
    if (!run) return `<section class="card skip"><h3>${info.icon} ${info.title}</h3><p class="muted">Not run yet. Run: <code>${esc(info.how)}</code></p></section>`;
    const [icon, word, css] = STATUS[run.status];
    let body = '';
    if (kind === 'tests') {
      const failures = (run.tests ?? []).filter((t) => ['failed', 'timedOut'].includes(t.status)).slice(0, 4);
      const site = run.info?.find(([k]) => k === 'Site')?.[1];
      const model = run.info?.find(([k]) => k === 'AI model')?.[1];
      body = testNumbers(run) + aiLine(run.ai) + (site || model ? `<p class="small muted">${[site && `Site: ${site}`, model && `AI: ${model}`].filter(Boolean).map(esc).join(' · ')}</p>` : '') + (failures.length ? `<ul class="small">${failures.map((t) => `<li>${TEST_STATUS[t.status][0]} <b>${esc(t.title)}</b>${t.step ? ` — ${esc(t.step)}` : ''}</li>`).join('')}</ul>` : '');
    } else if (kind === 'security') {
      const bad = (run.findings ?? []).filter((f) => f.status === 'fail' || f.status === 'warn');
      body = `<p>${esc(run.summary)}</p>${bad.length ? `<ul class="small">${bad.slice(0, 4).map((f) => `<li>${f.status === 'fail' ? '❌' : '⚠️'} ${esc(f.title)} <span class="muted">(${esc(f.owasp.split(' ')[0])})</span></li>`).join('')}</ul>` : ''}`;
    } else if (kind === 'perf') {
      body = `<p>${esc(run.summary)}</p>${metricsTable(run.metrics ?? [], 4)}`;
    } else {
      body = `<p>${esc(run.summary)}</p>${run.details?.length ? `<ul class="small">${run.details.slice(0, 4).map((d) => `<li>${esc(d.text)}</li>`).join('')}</ul>` : ''}`;
    }
    return `<section class="card ${css}"><h3>${info.icon} ${info.title} <span class="badge">${icon} ${word}</span></h3>
<p class="small muted">${esc(when(run.when))} · <code>${esc(run.command)}</code></p>${body}${chips(run.links)}${run.page ? `<a class="open" href="${href(run.page)}">Open all details →</a>` : ''}</section>`;
  };
  const history = runs
    .map((r) => {
      const [icon] = STATUS[r.status];
      return `<tr class="${STATUS[r.status][2] === 'fail' ? 'fail' : STATUS[r.status][2] === 'warn' ? 'warn' : ''}"><td>${esc(when(r.when))}</td><td>${KIND_INFO[r.kind].icon} ${KIND_INFO[r.kind].title}</td><td>${icon} ${esc(r.summary)}</td><td class="n">${esc(duration(r.durationMs))}</td><td class="small"><code>${esc(r.command)}</code></td><td>${r.page ? `<a href="${href(r.page)}">Details</a>` : ''}</td></tr>`;
    })
    .join('\n');
  return page(
    `Reports · ${project}`,
    `<h1>Reports · ${esc(project)}</h1><p class="muted">Every run in this project, newest first. Open this page any time with <code>npm run reports</code>. Click a run for all its details.</p>
<h2>Latest</h2><div class="grid">${(['tests', 'fix', 'security', 'perf'] as RunKind[]).map(card).join('\n')}</div>
<h2>Trend</h2>${trendChart(runs)}
<h2>All runs</h2><table><thead><tr><th>When</th><th>What</th><th>Result</th><th>Time</th><th>Command</th><th></th></tr></thead><tbody>${history || '<tr><td colspan="6" class="muted">No runs yet.</td></tr>'}</tbody></table>`,
  );
}

const FILTER_SCRIPT = `
const rows=[...document.querySelectorAll('tbody tr[data-status]')];let only='all';
const apply=()=>{const q=(document.getElementById('q')||{}).value?.toLowerCase()||'';let shown=0;
for(const r of rows){const ok=(only==='all'||r.dataset.status.split(' ').includes(only))&&r.textContent.toLowerCase().includes(q);r.style.display=ok?'':'none';if(ok)shown++;}
const c=document.getElementById('shown');if(c)c.textContent=shown+' shown';};
document.querySelectorAll('.tools button').forEach(b=>b.onclick=()=>{only=b.dataset.only;document.querySelectorAll('.tools button').forEach(x=>x.classList.toggle('on',x===b));apply();});
const q=document.getElementById('q');if(q)q.oninput=apply;
const first=document.querySelector('.tools button[data-only="problem"]');if(first&&rows.some(r=>r.dataset.status.includes('problem')))first.click();else apply();`;

/** The page of one run: everything about it */
export function runHtml(run: Stored, project: string): string {
  const info = KIND_INFO[run.kind];
  const [icon, word] = STATUS[run.status];
  const up = '../';
  const head = `<nav class="top small"><a href="../index.html">← All reports</a></nav>
<h1>${info.icon} ${info.title} <span class="badge">${icon} ${word}</span></h1>
<p class="muted">${esc(when(run.when))} · <code>${esc(run.command)}</code>${run.durationMs !== undefined ? ` · took ${esc(duration(run.durationMs))}` : ''}</p>`;
  const infoGrid = run.info?.length ? `<h2>About this run</h2><div class="info">${run.info.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>` : '';
  const links = run.links.length ? `<h2>Files</h2>${chips(run.links, up)}` : '';
  let body = '';
  let script = '';

  if (run.kind === 'tests') {
    const tests = run.tests ?? [];
    const problem = (t: TestRow) => ['failed', 'timedOut', 'interrupted', 'flaky'].includes(t.status);
    const byFile = new Map<string, number>();
    const where = (t: TestRow) => t.caseFile ?? t.file ?? '';
    for (const t of tests) if (problem(t) && t.status !== 'flaky') byFile.set(where(t), (byFile.get(where(t)) ?? 0) + 1);
    const slowest = [...tests].filter((t) => t.status !== 'skipped').sort((a, b) => b.durationMs - a.durationMs).slice(0, 5);
    const rows = tests
      .map((t) => {
        const [ticon, css] = TEST_STATUS[t.status];
        const failure = t.step || t.error ? `${t.step ? `<div><b>Failed at:</b> ${esc(t.step)}${t.kind ? ` <span class="small muted">(${esc(t.kind)})</span>` : ''}</div>` : ''}${t.error ? `<pre>${esc(t.error)}</pre>` : ''}` : '';
        const shot = t.screenshot ? `<a class="shot" href="${href(t.screenshot, up)}"><img loading="lazy" src="${href(t.screenshot, up)}" alt="Page when it failed"></a>` : '';
        const ai = t.steps ? `<span class="small muted">${t.withoutAi}/${t.steps} steps without AI${t.aiCalls ? ` · ${t.aiCalls} AI calls` : ''}</span>` : '';
        return `<tr class="${css === 'fail' ? 'fail' : css === 'warn' ? 'warn' : ''}" data-status="${t.status === 'timedOut' ? 'failed' : t.status}${problem(t) ? ' problem' : ''}"><td>${ticon} ${esc(t.status === 'timedOut' ? 'timed out' : t.status)}</td><td><b>${esc(t.title)}</b>${t.project ? ` <span class="small muted">[${esc(t.project)}]</span>` : ''}<div class="small muted">${t.caseFile ? `Test case file: ${esc(t.caseFile)} · ` : ''}${esc(t.file ?? '')}${t.line ? `:${t.line}` : ''}${t.retries ? ` · ${t.retries} retr${t.retries > 1 ? 'ies' : 'y'}` : ''}</div>${failure}${shot}</td><td class="n">${esc(duration(t.durationMs))}</td><td>${ai}</td></tr>`;
      })
      .join('\n');
    const count = (s: string) => tests.filter((t) => (s === 'problem' ? problem(t) : s === 'failed' ? ['failed', 'timedOut'].includes(t.status) : t.status === s)).length;
    body = `<h2>Result</h2><div class="card ${STATUS[run.status][2]}">${testNumbers(run)}${aiLine(run.ai)}</div>
${byFile.size ? `<h2>Where the failures are</h2><table><thead><tr><th>Test case file or spec</th><th>Failed tests</th></tr></thead><tbody>${[...byFile].sort((a, b) => b[1] - a[1]).map(([f, n]) => `<tr><td>${esc(f)}</td><td class="n">${n}</td></tr>`).join('')}</tbody></table>` : ''}
${slowest.length ? `<h2>Slowest tests</h2><table><thead><tr><th>Test</th><th>Time</th></tr></thead><tbody>${slowest.map((t) => `<tr><td>${esc(t.title)} <span class="small muted">${esc(where(t))}</span></td><td class="n">${esc(duration(t.durationMs))}</td></tr>`).join('')}</tbody></table>` : ''}
<h2>Every test (${tests.length})</h2>
<div class="tools"><button data-only="all" class="on">All ${tests.length}</button><button data-only="problem">Problems ${count('problem')}</button><button data-only="failed">Failed ${count('failed')}</button><button data-only="flaky">Flaky ${count('flaky')}</button><button data-only="passed">Passed ${count('passed')}</button><button data-only="skipped">Skipped ${count('skipped')}</button><input id="q" placeholder="Search test, file, step or error…"><span id="shown" class="small muted"></span></div>
<table><thead><tr><th>Result</th><th>Test</th><th>Time</th><th>AI</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="muted">No tests in this run.</td></tr>'}</tbody></table>`;
    script = FILTER_SCRIPT;
  } else if (run.kind === 'security') {
    const f = run.findings ?? [];
    const n = (s: string) => f.filter((x) => x.status === s).length;
    body = `<h2>Result</h2><div class="card ${STATUS[run.status][2]}"><div class="nums">${num(n('fail'), 'failed', n('fail') ? 'n-fail' : '')}${num(n('warn'), 'warnings', n('warn') ? 'n-warn' : '')}${num(n('pass'), 'passed', 'n-pass')}${num(n('info'), 'info')}${num(n('skip'), 'skipped')}</div></div>
<h2>Every check (${f.length})</h2><div class="tools"><button data-only="all" class="on">All</button><button data-only="fail">Failed</button><button data-only="warn">Warnings</button><button data-only="pass">Passed</button><input id="q" placeholder="Search…"><span id="shown" class="small muted"></span></div>${findingsTable(f)}
<p class="small muted">Passive checks only: they read pages and headers, nothing is attacked. Not covered: logins, business rules, anything that needs an attack. Use a pentest for those.</p>`;
    script = FILTER_SCRIPT;
  } else if (run.kind === 'perf') {
    body = `<h2>Result</h2><div class="card ${STATUS[run.status][2]}"><p>${esc(run.summary)}</p></div>
<h2>Every page</h2>${metricsTable(run.metrics ?? [])}
<p class="small muted"><b>LCP</b> main content shown (good ≤ 2.5 s) · <b>CLS</b> layout moves (good ≤ 0.1) · <b>TBT</b> page busy, stands in for INP (good ≤ 200 ms) · <b>FCP</b> first content · <b>TTFB</b> server answer. Median of the visits.</p>`;
  } else {
    body = `<h2>Result</h2><div class="card ${STATUS[run.status][2]}"><p>${esc(run.summary)}</p></div>${run.details?.length ? `<h2>Changes and what is left</h2><ul>${run.details.map((d) => `<li>${esc(d.text)}${d.link ? ` <a href="${href(d.link.file, up)}">${esc(d.link.label)}</a>` : ''}</li>`).join('')}</ul>` : ''}`;
  }
  if (run.kind !== 'fix' && run.details?.length && run.kind !== 'tests') body += `<h2>Notes</h2><ul>${run.details.map((d) => `<li>${esc(d.text)}</li>`).join('')}</ul>`;
  return page(`${info.title} · ${when(run.when)} · ${project}`, head + body + infoGrid + links, script);
}

// ---------------------------------------------------------------- command

/** Opens a file in the default browser or app. Errors are ignored: the path is printed anyway. */
export function openFile(file: string) {
  try {
    const [command, args] =
      process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', `"${file}"`]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
    spawn(command, args as string[], { detached: true, stdio: 'ignore', windowsVerbatimArguments: process.platform === 'win32' }).on('error', () => {}).unref();
  } catch {
    // printed below
  }
}

const fileUrl = (file: string) => 'file:///' + path.resolve(file).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');

/** npx testwhisper reports: the latest run of each kind, where its results are, and the page opened */
export function runReports(projectDir: string, flags: string[]): number {
  const runs = readRuns(projectDir);
  if (!runs.length) {
    console.log('No runs yet. Run your tests first (npm test), then: npx testwhisper reports');
    return 0;
  }
  console.log('📊 Latest runs\n');
  for (const kind of ['tests', 'fix', 'security', 'perf'] as RunKind[]) {
    const run = runs.find((r) => r.kind === kind);
    const info = KIND_INFO[kind];
    if (!run) {
      console.log(`${info.icon} ${info.title}: not run yet (${info.how})\n`);
      continue;
    }
    console.log(`${info.icon} ${info.title}: ${STATUS[run.status][0]} ${run.summary}${run.durationMs !== undefined ? ` · ${duration(run.durationMs)}` : ''}`);
    console.log(`   ${when(run.when)} · ${run.command}`);
    for (const test of (run.tests ?? []).filter((t) => ['failed', 'timedOut'].includes(t.status)).slice(0, 5)) console.log(`   ${TEST_STATUS[test.status][0]} ${test.title}${test.step ? ` — ${test.step}` : ''}`);
    if (run.page) console.log(`   ${'All details'.padEnd(26)} ${path.join('reports', run.page)}`);
    for (const link of run.links) console.log(`   ${link.label.padEnd(26)} ${path.relative(projectDir, path.join(reportsDir(projectDir), link.file)) || link.file}`);
    console.log('');
  }
  const index = indexFile(projectDir);
  console.log(`All runs, with links: ${fileUrl(index)}`);
  if (!flags.includes('--no-open')) openFile(index);
  return 0;
}
