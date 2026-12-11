import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { reportsIgnored } from './init-files';

/**
 * One page for every run: reports/index.html.
 * The test reporter, "secure check", "perf check" and "fix" each add their run here, with what ran,
 * whether it passed, and links to every result. "npx testwhisper reports" prints the list and opens the page.
 */
export type RunKind = 'tests' | 'security' | 'perf' | 'fix';
export type RunLink = { label: string; file: string };
export type RunEntry = {
  kind: RunKind;
  when: string;
  status: 'passed' | 'failed' | 'warnings';
  /** What ran, for example "playwright test --project=ai" */
  command: string;
  summary: string;
  links: RunLink[];
  /** Short lines under the run: failed tests, things still to do */
  details?: { text: string; link?: RunLink }[];
};
/** Stored with paths relative to reports/, so the folder can be moved or zipped */
type Stored = Omit<RunEntry, 'links' | 'details'> & { links: RunLink[]; details?: { text: string; link?: RunLink }[] };

const KEEP = 100;
export const KIND_INFO: Record<RunKind, { title: string; icon: string; how: string }> = {
  tests: { title: 'Tests', icon: '🧪', how: 'npm test, npm run test:cases, npm run test:ui (any Playwright run)' },
  security: { title: 'Security check', icon: '🔒', how: 'npm run secure' },
  perf: { title: 'Page speed', icon: '⚡', how: 'npm run perf' },
  fix: { title: 'Auto-fix', icon: '🔧', how: 'npx testwhisper fix' },
};

export const reportsDir = (projectDir: string) => path.join(projectDir, 'reports');
export const indexFile = (projectDir: string) => path.join(reportsDir(projectDir), 'index.html');
const runsFile = (projectDir: string) => path.join(reportsDir(projectDir), 'runs.json');

export function readRuns(projectDir: string): Stored[] {
  try {
    const runs = JSON.parse(fs.readFileSync(runsFile(projectDir), 'utf8'));
    return Array.isArray(runs) ? runs : [];
  } catch {
    return [];
  }
}

/** Adds a run and writes the page again. Never throws: a report list must not fail a test run. */
export function recordRun(projectDir: string, entry: RunEntry): string | null {
  try {
    const dir = reportsDir(projectDir);
    fs.mkdirSync(dir, { recursive: true });
    // Older projects do not ignore reports/: the folder ignores itself, so results never end up in git
    if (!reportsIgnored(projectDir) && !fs.existsSync(path.join(dir, '.gitignore'))) fs.writeFileSync(path.join(dir, '.gitignore'), '# Test results: not for git\n*\n');
    const rel = (link: RunLink): RunLink => ({ label: link.label, file: path.relative(dir, path.resolve(projectDir, link.file)).replace(/\\/g, '/') });
    const stored: Stored = {
      ...entry,
      links: entry.links.filter((l) => fs.existsSync(path.resolve(projectDir, l.file)) || l.label.startsWith('Playwright')).map(rel),
      details: entry.details?.map((d) => ({ text: d.text, link: d.link && fs.existsSync(path.resolve(projectDir, d.link.file)) ? rel(d.link) : undefined })),
    };
    const runs = [stored, ...readRuns(projectDir)].slice(0, KEEP);
    fs.writeFileSync(runsFile(projectDir), JSON.stringify(runs, null, 2));
    fs.writeFileSync(indexFile(projectDir), indexHtml(runs, path.basename(projectDir)));
    return indexFile(projectDir);
  } catch {
    return null;
  }
}

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const href = (file: string) => esc(file.split('/').map(encodeURIComponent).join('/'));
const STATUS = { passed: ['✅', 'Passed', 'pass'], failed: ['❌', 'Failed', 'fail'], warnings: ['⚠️', 'Warnings', 'warn'] } as const;
const when = (iso: string) => new Date(iso).toLocaleString();

export function indexHtml(runs: Stored[], project: string): string {
  const links = (list: RunLink[]) => list.map((l) => `<a href="${href(l.file)}">${esc(l.label)}</a>`).join('');
  const card = (kind: RunKind) => {
    const run = runs.find((r) => r.kind === kind);
    const info = KIND_INFO[kind];
    if (!run) return `<section class="card none"><h2>${info.icon} ${info.title}</h2><p class="muted">Not run yet. Run: <code>${esc(info.how)}</code></p></section>`;
    const [icon, word, css] = STATUS[run.status];
    const details = run.details?.length
      ? `<ul>${run.details.slice(0, 15).map((d) => `<li>${esc(d.text)}${d.link ? ` <a href="${href(d.link.file)}">${esc(d.link.label)}</a>` : ''}</li>`).join('')}${run.details.length > 15 ? `<li class="muted">…and ${run.details.length - 15} more in the links above</li>` : ''}</ul>`
      : '';
    return `<section class="card ${css}"><h2>${info.icon} ${info.title} <span class="badge">${icon} ${word}</span></h2>
<p class="muted">${esc(when(run.when))} · <code>${esc(run.command)}</code></p><p>${esc(run.summary)}</p><nav>${links(run.links)}</nav>${details}</section>`;
  };
  const history = runs
    .map((r) => `<tr><td>${esc(when(r.when))}</td><td>${KIND_INFO[r.kind].icon} ${KIND_INFO[r.kind].title}</td><td>${STATUS[r.status][0]}</td><td>${esc(r.summary)}</td><td>${links(r.links)}</td></tr>`)
    .join('\n');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reports · ${esc(project)}</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f6f7f9;color:#1d2330}main{max-width:1100px;margin:0 auto;padding:24px}
h1{margin:0 0 4px}.muted{color:#667085}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin:20px 0}
.card{background:#fff;border-radius:12px;padding:16px 18px;border-left:6px solid #c8ccd4;box-shadow:0 1px 2px #0001}.card h2{font-size:18px;margin:0 0 4px}
.pass{border-color:#1a7f37}.fail{border-color:#cf222e}.warn{border-color:#bf8700}.badge{font-size:13px;font-weight:600;margin-left:6px}
nav a,td a{display:inline-block;margin:4px 8px 0 0;padding:3px 10px;border:1px solid #d0d5dd;border-radius:999px;text-decoration:none;color:#1849a9;font-size:13px;background:#fff}
nav a:hover,td a:hover{background:#eef4ff}ul{margin:10px 0 0;padding-left:18px}code{background:#eef0f3;padding:1px 5px;border-radius:4px;font-size:13px}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 2px #0001}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #eef0f3;vertical-align:top}th{background:#f0f2f5;font-size:13px}
</style></head><body><main>
<h1>Reports · ${esc(project)}</h1><p class="muted">Every run in this project, newest first. Open this page again any time with <code>npx testwhisper reports</code>.</p>
<div class="grid">${(['tests', 'fix', 'security', 'perf'] as RunKind[]).map(card).join('\n')}</div>
<h2>All runs</h2><table><thead><tr><th>When</th><th>What</th><th></th><th>Result</th><th>Open</th></tr></thead><tbody>${history || '<tr><td colspan="5" class="muted">No runs yet.</td></tr>'}</tbody></table>
</main></body></html>`;
}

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
    console.log(`${info.icon} ${info.title}: ${STATUS[run.status][0]} ${run.summary}`);
    console.log(`   ${when(run.when)} · ${run.command}`);
    for (const link of run.links) console.log(`   ${link.label.padEnd(24)} ${path.relative(projectDir, path.join(reportsDir(projectDir), link.file)) || link.file}`);
    console.log('');
  }
  const index = indexFile(projectDir);
  console.log(`All runs, with links: ${fileUrl(index)}`);
  if (!flags.includes('--no-open')) openFile(index);
  return 0;
}
