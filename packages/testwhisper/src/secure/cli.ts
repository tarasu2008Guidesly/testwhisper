import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findConfigFile, loadConfig } from '../config';
import { runChecks } from './checks';
import { writeSecurityCases } from './cases';
import { printReport, writeReport } from './report';
import { recordRun } from '../reports-index';
import { addScripts, ignoreFolder, reportFolder, reportsIgnored, specFile } from '../init-files';

export const SECURE_HELP = `testwhisper secure <command>     Security testing for QA (OWASP Top 10:2025)

  check [page…]                Passive security checks of the site in ai.config. Default page: /
                               Only reads pages (about 15 requests). Nothing is typed, sent or attacked.
  check --url <address>        ...of another test site (it must be one you may test)
  check --out <folder>         Where the HTML report goes. Default: reports/security (security-report in older projects)
  check --strict               Fail on warnings too (for CI)
  cases <file>                 Write security test cases from your functional cases (rules + AI)
  cases <file> --no-ai         ...with the rules only: instant and offline
  cases <file> --count 8       ...ask the AI for about 8 extra cases. --out <file> to choose the file
  init                         Add the security spec (tests/ui/security.spec) and the npm scripts "secure" and "test:security"
`;

export async function runSecure(dir: string, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      out: { type: 'string' },
      strict: { type: 'boolean' },
      json: { type: 'boolean' },
      'no-ai': { type: 'boolean' },
      count: { type: 'string' },
      force: { type: 'boolean' },
    },
  });

  switch (command) {
    case 'check': {
      let baseURL = values.url;
      let allowedHosts: string[] | undefined;
      if (!baseURL) {
        if (!findConfigFile(dir)) throw new Error('No ai.config file here. Run this in your testwhisper project, or give the site: npx testwhisper secure check --url https://staging.example.com');
        const config = loadConfig(dir);
        baseURL = config.baseURL;
        allowedHosts = config.allowedHosts;
      }
      const started = Date.now();
      const report = await runChecks({ baseURL, allowedHosts, paths: positionals });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        if (report.productionWarning) console.log(`⚠️  ${new URL(baseURL).host} does not look like a test site. These checks only read pages, but check production only with permission.`);
        printReport(report);
        const files = writeReport(report, path.resolve(dir, values.out ?? reportFolder(dir, 'security')));
        console.log(`\n📄 Report: ${path.relative(dir, files.html) || files.html}`);
        const s = report.summary;
        recordRun(dir, {
          kind: 'security', when: new Date().toISOString(), status: s.fail ? 'failed' : s.warn ? 'warnings' : 'passed',
          command: `testwhisper secure check ${positionals.join(' ')}`.trim() + ` (${new URL(baseURL).host})`,
          summary: `${s.pass} passed, ${s.fail} failed, ${s.warn} warnings`,
          links: [{ label: 'Security report', file: files.html }, { label: 'Data (JSON)', file: files.json }],
          durationMs: Date.now() - started,
          info: [['Site', baseURL], ['Pages', positionals.length ? positionals.join(', ') : '/']],
          findings: report.findings.map((f) => ({ status: f.status, title: f.title, owasp: f.owasp, detail: f.detail, fix: f.fix, url: f.url })),
        });
      }
      return report.summary.fail || (values.strict && report.summary.warn) ? 1 : 0;
    }

    case 'cases': {
      const [name] = positionals;
      if (!name) throw new Error('Which file? npx testwhisper secure cases tests/cases/login.md');
      const source = path.resolve(dir, name);
      if (!fs.existsSync(source)) throw new Error(`${name} not found.`);
      const useAi = !values['no-ai'];
      const config = useAi && findConfigFile(dir) ? loadConfig(dir) : undefined;
      if (useAi) console.log(config ? '✍️  Writing security test cases (rules + AI)...' : '✍️  Writing security test cases (rules only: no ai.config here)...');
      const result = await writeSecurityCases({ source, projectDir: dir, config, useAi, out: values.out, count: values.count ? Number(values.count) : undefined });
      if (result.aiError) console.log(`⚠️  The AI could not add cases (${result.aiError}). The rule-based cases were written.`);
      const byOwasp = new Map<string, number>();
      for (const c of result.cases) byOwasp.set(c.owasp, (byOwasp.get(c.owasp) ?? 0) + 1);
      const manual = result.cases.filter((c) => c.manual).length;
      const ai = result.cases.filter((c) => c.source === 'ai').length;
      console.log(`✅ ${path.relative(dir, result.file)}: ${result.cases.length} security cases${ai ? ` (${ai} from the AI)` : ''}, ${manual} @manual`);
      console.log(`   ${[...byOwasp.entries()].sort().map(([k, v]) => `${k}: ${v}`).join('  ')}`);
      console.log('   Review them before you trust them. Run them only on a test site.');
      return 0;
    }

    case 'init': {
      const { file, ts } = specFile(dir, 'security');
      // 0.4.x put the spec in tests/security/, which projects made by create-testwhisper do not run: move it
      const old = path.join(dir, 'tests', 'security', `security.spec.${ts ? 'ts' : 'js'}`);
      if (old !== file && fs.existsSync(old) && !fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.renameSync(old, file);
        try {
          fs.rmdirSync(path.dirname(old)); // only when empty: security test cases may live there too
        } catch {}
        console.log(`✅ Moved ${path.relative(dir, old)} to ${path.relative(dir, file)}, where Playwright runs it`);
      } else if (fs.existsSync(file) && !values.force) console.log(`${path.relative(dir, file)} already exists (--force to replace it).`);
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, specTemplate(ts));
        console.log(`✅ ${path.relative(dir, file)}`);
      }
      const changed = addScripts(dir, { secure: 'testwhisper secure check', 'test:security': 'playwright test --grep @security' }, { 'test:security': 'playwright test tests/security' });
      if (changed.length) console.log(`✅ package.json: ${changed.map((key) => `"${key}"`).join(' and ')}`);
      if (!reportsIgnored(dir)) ignoreFolder(dir, 'security-report');
      console.log('\nNext:\n  npm run secure          quick check with an HTML report\n  npm run test:security   the same checks as Playwright tests (for CI)\n  npx testwhisper secure cases tests/cases/<file>.md   security test cases');
      return 0;
    }

    default:
      console.log(SECURE_HELP);
      return command && command !== 'help' ? 1 : 0;
  }
}

export function specTemplate(ts: boolean): string {
  const imports = ts
    ? `import { test, expect } from '@playwright/test';\nimport { checkSiteOnce, SECURITY_CHECKS, type SecurityReport } from 'testwhisper/security';`
    : `const { test, expect } = require('@playwright/test');\nconst { checkSiteOnce, SECURITY_CHECKS } = require('testwhisper/security');`;
  return `${imports}

// Passive security checks (OWASP Top 10:2025) on the site in ai.config.
// They only read pages: nothing is typed, sent or attacked, so they are safe for every pull request.
// Run: npm run test:security
// Add the pages to check, for example ['/', '/login', '/signup']:
const PAGES = ['/'];

let report${ts ? ': SecurityReport' : ''};

// The site is checked once per run (about 15 requests), then each check is its own test
test.beforeAll(async () => {
  report = await checkSiteOnce({ paths: PAGES });
});

for (const check of SECURITY_CHECKS) {
  test(\`\${check.owasp} \${check.title} @security\`, async () => {
    const found = report.findings.filter((f) => f.check === check.id);
    test.skip(found.length === 0 || found.every((f) => f.status === 'skip'), 'Not applicable to these pages');
    // Warnings and notes do not fail the test: they are shown in the HTML report
    for (const f of found.filter((f) => f.status === 'warn' || f.status === 'info')) {
      test.info().annotations.push({ type: f.status, description: \`\${f.detail} (\${f.url})\` });
    }
    const failed = found.filter((f) => f.status === 'fail').map((f) => \`\${f.detail} (\${f.url})\${f.fix ? \`\\n   Fix: \${f.fix}\` : ''}\`);
    expect(failed, failed.join('\\n')).toEqual([]);
  });
}
`;
}
