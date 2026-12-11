import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findConfigFile, loadConfig } from '../config';
import { addScripts, ignoreFolder, reportFolder, reportsIgnored, specFile } from '../init-files';
import { loadBudgets, type Device } from './measure';
import { printPerf, runPerf, writePerfReport } from './run';
import { recordRun } from '../reports-index';

export const PERF_HELP = `testwhisper perf <command>     Page speed for QA (Core Web Vitals, one user)

  check [page…]                Measure the pages of the site in ai.config. Default page: /
                               Desktop and mobile (slow phone on 4G), median of 3 visits each
  check --desktop / --mobile   Only one of them
  check --runs 5               Visits per page (more = steadier numbers, slower)
  check --url <address>        ...of another test site (it must be one you may test)
  check --out <folder>         Where the HTML report goes. Default: reports/perf (perf-report in older projects)
  check --strict               Fail on "needs work" too (for CI)
  init                         Add the page speed spec (tests/ui/performance.spec), perf.budget.json
                               and the npm scripts "perf" and "test:perf"

Limits: Google's Core Web Vitals ("good" passes, "poor" fails). Set your own in perf.budget.json:
  { "lcp": 2000, "tbt": 300, "pages": { "/checkout": { "lcp": 3000 } } }
`;

export async function runPerfCli(dir: string, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      out: { type: 'string' },
      runs: { type: 'string' },
      desktop: { type: 'boolean' },
      mobile: { type: 'boolean' },
      strict: { type: 'boolean' },
      json: { type: 'boolean' },
      headed: { type: 'boolean' },
      force: { type: 'boolean' },
    },
  });

  switch (command) {
    case 'check': {
      let baseURL = values.url;
      let allowedHosts: string[] | undefined;
      if (!baseURL) {
        if (!findConfigFile(dir)) throw new Error('No ai.config file here. Run this in your testwhisper project, or give the site: npx testwhisper perf check --url https://staging.example.com');
        const config = loadConfig(dir);
        baseURL = config.baseURL;
        allowedHosts = config.allowedHosts;
      }
      const devices: Device[] = values.desktop && !values.mobile ? ['desktop'] : values.mobile && !values.desktop ? ['mobile'] : ['desktop', 'mobile'];
      const runs = values.runs ? Number(values.runs) : 3;
      if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number from 1 to 10.');
      if (!values.json) console.log(`⚡ Measuring ${positionals.length || 1} page(s) on ${devices.join(' and ')}, ${runs} visit(s) each...`);
      const report = await runPerf({
        baseURL,
        allowedHosts,
        paths: positionals,
        devices,
        runs,
        budgets: loadBudgets(dir),
        headless: !values.headed,
        onProgress: values.json ? undefined : (text) => console.log(`   ${text}`),
      });
      if (values.json) console.log(JSON.stringify(report, null, 2));
      else {
        if (report.productionWarning) console.log(`⚠️  ${new URL(baseURL).host} does not look like a test site. These are a few normal visits, but measure production only with permission.`);
        printPerf(report);
        const files = writePerfReport(report, path.resolve(dir, values.out ?? reportFolder(dir, 'perf')));
        console.log(`\n📄 Report: ${path.relative(dir, files.html) || files.html}`);
        const t = report.summary;
        recordRun(dir, {
          kind: 'perf', when: new Date().toISOString(), status: t.fail || t.errors ? 'failed' : t.warn ? 'warnings' : 'passed',
          command: `testwhisper perf check ${positionals.join(' ')}`.trim() + ` (${devices.join(' and ')})`,
          summary: `${t.pass} passed, ${t.fail} over budget, ${t.warn} warnings${t.errors ? `, ${t.errors} pages did not load` : ''}`,
          links: [{ label: 'Page speed report', file: files.html }, { label: 'Data (JSON)', file: files.json }],
          durationMs: report.durationMs,
          info: [['Site', baseURL], ['Devices', devices.join(', ')], ['Visits per page', `${runs} (the median counts)`]],
          metrics: report.results.map((r) => {
            const worst = r.checks.some((c) => c.status === 'fail') ? 'fail' : r.checks.some((c) => c.status === 'warn') ? 'warn' : r.error ? 'fail' : 'pass';
            const m = r.metrics;
            return { path: r.path, device: r.device, status: worst, lcp: m?.lcp, cls: m?.cls, tbt: m?.tbt, fcp: m?.fcp, ttfb: m?.ttfb, error: r.error };
          }),
        });
      }
      const s = report.summary;
      return s.fail || s.errors || (values.strict && s.warn) ? 1 : 0;
    }

    case 'init': {
      const { file, ts } = specFile(dir, 'performance');
      if (fs.existsSync(file) && !values.force) console.log(`${path.relative(dir, file)} already exists (--force to replace it).`);
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, perfSpecTemplate(ts));
        console.log(`✅ ${path.relative(dir, file)}`);
      }
      const budget = path.join(dir, 'perf.budget.json');
      if (!fs.existsSync(budget)) {
        fs.writeFileSync(budget, `${JSON.stringify(BUDGET_EXAMPLE, null, 2)}\n`);
        console.log('✅ perf.budget.json (optional limits: empty means Google\'s Core Web Vitals limits)');
      }
      const changed = addScripts(dir, { perf: 'testwhisper perf check', 'test:perf': 'playwright test --grep @performance' });
      if (changed.length) console.log(`✅ package.json: ${changed.map((key) => `"${key}"`).join(' and ')}`);
      if (!reportsIgnored(dir)) ignoreFolder(dir, 'perf-report');
      console.log('\nNext:\n  npm run perf        desktop and mobile, with an HTML report\n  npm run test:perf   page speed as Playwright tests (for CI)');
      return 0;
    }

    default:
      console.log(PERF_HELP);
      return command && command !== 'help' ? 1 : 0;
  }
}

/** Starts empty: every metric uses Google's limits until the team sets its own. */
const BUDGET_EXAMPLE = {
  _help: 'Optional page speed limits. A value over a limit fails. Leave a metric out to use Google\'s limits (good passes, poor fails). ms for lcp, fcp, ttfb, tbt, load; a score for cls; KB for pageWeightKb and jsWeightKb. Example: "lcp": 2000, "pages": { "/checkout": { "lcp": 3000 } }',
  pages: {},
};

export function perfSpecTemplate(ts: boolean): string {
  const imports = ts
    ? `import { test, expect } from '@playwright/test';\nimport { measurePage, checkBudgets, loadBudgets, type Device } from 'testwhisper/performance';`
    : `const { test, expect } = require('@playwright/test');\nconst { measurePage, checkBudgets, loadBudgets } = require('testwhisper/performance');`;
  return `${imports}

// Page speed (Core Web Vitals) of your pages: one visit per test, in this browser, no AI.
// "Good" passes, "poor" fails, "needs work" shows as a note. Your own limits: perf.budget.json
// Run: npm run test:perf    For desktop and mobile with a report: npm run perf
// Add pages, for example ['/', '/login', '/products']:
const PAGES = ['/'];
// 'mobile' = a slow phone on 4G (Chromium only)
const DEVICE${ts ? ': Device' : ''} = 'desktop';
const budgets = loadBudgets();

for (const path of PAGES) {
  test(\`Page speed \${path} (\${DEVICE}) @performance\`, async ({ page }) => {
    const metrics = await measurePage(page, path, { device: DEVICE });
    const checks = checkBudgets(metrics, budgets, path);
    for (const c of checks.filter((c) => c.status === 'warn')) test.info().annotations.push({ type: 'needs work', description: c.detail });
    for (const r of metrics.slowRequests) test.info().annotations.push({ type: 'slow request', description: \`\${r.ms} ms \${r.url}\` });
    const failed = checks.filter((c) => c.status === 'fail').map((c) => c.detail);
    expect(failed, failed.join('\\n')).toEqual([]);
  });
}
`;
}
