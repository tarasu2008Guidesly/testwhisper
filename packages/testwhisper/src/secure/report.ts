import fs from 'node:fs';
import path from 'node:path';
import { OWASP, type Finding, type Owasp, type SecurityReport, type Status } from './checks';

/** Reports in QA language: what failed, where, and how to fix it, grouped by OWASP category. */

const ICON: Record<Status, string> = { fail: '❌', warn: '⚠️ ', pass: '✅', info: 'ℹ️ ', skip: '⏭️ ' };
const ORDER: Status[] = ['fail', 'warn', 'info', 'pass', 'skip'];

/** One line per check for passed checks, every detail for problems. */
export function printReport(report: SecurityReport, log = console.log) {
  log(`\n🔒 Security checks for ${report.target}  (${report.pages.length} page(s), ${report.requests} requests, ${(report.durationMs / 1000).toFixed(1)}s)\n`);
  for (const [owasp, findings] of byCategory(report.findings)) {
    log(`${owasp} ${OWASP[owasp]}`);
    for (const group of groupByCheck(findings)) {
      const worst = ORDER.find((s) => group.some((f) => f.status === s))!;
      const problems = group.filter((f) => f.status === 'fail' || f.status === 'warn' || f.status === 'info');
      log(`  ${ICON[worst]} ${group[0].title}`);
      for (const f of problems) log(`      ${f.detail}${report.pages.length > 1 ? `  (${shortUrl(f.url)})` : ''}`);
    }
  }
  const s = report.summary;
  log(`\n${s.fail} failed, ${s.warn} warnings, ${s.pass} passed${s.info ? `, ${s.info} notes` : ''}${s.skip ? `, ${s.skip} skipped` : ''}.`);
  log('\nNot covered by these checks:');
  for (const line of report.notCovered) log(`  • ${line}`);
}

export function writeReport(report: SecurityReport, folder: string): { html: string; json: string } {
  fs.mkdirSync(folder, { recursive: true });
  const json = path.join(folder, 'security-report.json');
  const html = path.join(folder, 'index.html');
  fs.writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(html, reportHtml(report));
  return { html, json };
}

function byCategory(findings: Finding[]): [Owasp, Finding[]][] {
  const map = new Map<Owasp, Finding[]>();
  for (const f of findings) map.set(f.owasp, [...(map.get(f.owasp) ?? []), f]);
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function groupByCheck(findings: Finding[]): Finding[][] {
  const map = new Map<string, Finding[]>();
  for (const f of findings) map.set(f.check, [...(map.get(f.check) ?? []), f]);
  return [...map.values()];
}

const shortUrl = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function reportHtml(report: SecurityReport): string {
  const s = report.summary;
  const rows = byCategory(report.findings)
    .map(([owasp, findings]) => {
      const items = [...findings]
        .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
        .map(
          (f) => `<tr class="${f.status}">
  <td><span class="badge ${f.status}">${f.status}</span></td>
  <td><b>${esc(f.title)}</b><div class="detail">${esc(f.detail)}</div>${f.fix ? `<div class="fix">Fix: ${esc(f.fix)}</div>` : ''}</td>
  <td class="url">${esc(shortUrl(f.url))}</td>
</tr>`,
        )
        .join('\n');
      const failed = findings.filter((f) => f.status === 'fail').length;
      return `<section><h2>${owasp} · ${esc(OWASP[owasp])}${failed ? ` <span class="count">${failed} failed</span>` : ''}</h2>
<table><thead><tr><th>Result</th><th>Check</th><th>Page</th></tr></thead><tbody>
${items}
</tbody></table></section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Security report · ${esc(new URL(report.target).host)}</title>
<style>
  :root { color-scheme: light dark; --fg:#1b1f24; --muted:#5b6470; --bg:#fff; --card:#f5f7fa; --line:#e3e7ec;
    --fail:#c62828; --warn:#b26a00; --pass:#2e7d32; --info:#1565c0; --skip:#6b7280; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8eaed; --muted:#a0a8b3; --bg:#14171a; --card:#1d2125; --line:#2c3238; } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
  main { max-width: 1040px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 24px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 32px 0 10px; }
  .sub { color: var(--muted); margin: 0 0 20px; }
  .cards { display:grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; }
  .card { background: var(--card); border-radius: 10px; padding: 12px 14px; }
  .card b { display:block; font-size: 26px; } .card span { color: var(--muted); font-size: 13px; }
  .card.fail b { color: var(--fail); } .card.warn b { color: var(--warn); } .card.pass b { color: var(--pass); }
  .alert { border-left: 4px solid var(--warn); background: var(--card); padding: 10px 14px; border-radius: 6px; margin: 16px 0; }
  table { width:100%; border-collapse: collapse; } th { text-align:left; font-size:12px; color:var(--muted); font-weight:600; }
  th, td { padding: 9px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  .badge { display:inline-block; min-width: 46px; text-align:center; font-size: 12px; font-weight: 600; border-radius: 99px; padding: 1px 8px; color:#fff; text-transform: uppercase; }
  .badge.fail { background: var(--fail); } .badge.warn { background: var(--warn); } .badge.pass { background: var(--pass); }
  .badge.info { background: var(--info); } .badge.skip { background: var(--skip); }
  .detail { color: var(--muted); word-break: break-word; } .fix { margin-top: 4px; font-size: 13px; }
  .url { color: var(--muted); font-size: 13px; word-break: break-all; } .count { color: var(--fail); font-size: 13px; font-weight: 600; margin-left: 6px; }
  ul.not { padding-left: 20px; } ul.not li { margin: 4px 0; }
  footer { margin-top: 40px; color: var(--muted); font-size: 13px; }
</style></head>
<body><main>
<h1>Security report</h1>
<p class="sub">${esc(report.target)} · ${report.pages.length} page(s) · ${report.requests} requests · ${esc(new Date(report.startedAt).toLocaleString('en-GB'))}</p>
<div class="cards">
  <div class="card fail"><b>${s.fail}</b><span>Failed</span></div>
  <div class="card warn"><b>${s.warn}</b><span>Warnings</span></div>
  <div class="card pass"><b>${s.pass}</b><span>Passed</span></div>
  <div class="card"><b>${s.info}</b><span>Notes</span></div>
</div>
${report.productionWarning ? '<div class="alert">This host does not look like a test site. These checks only read pages, but run them on production only with permission.</div>' : ''}
${rows}
<h2>Not covered by these checks</h2>
<ul class="not">${report.notCovered.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
<footer>Passive checks by testwhisper secure, mapped to the OWASP Top 10:2025. Every result is decided by code, not by AI.</footer>
</main></body></html>
`;
}
