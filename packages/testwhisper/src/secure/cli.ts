import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findConfigFile, loadConfig } from '../config';
import { runChecks } from './checks';
import { writeSecurityCases } from './cases';
import { printReport, writeReport } from './report';

export const SECURE_HELP = `testwhisper secure <command>     Security testing for QA (OWASP Top 10:2025)

  check [page…]                Passive security checks of the site in ai.config. Default page: /
                               Only reads pages (about 15 requests). Nothing is typed, sent or attacked.
  check --url <address>        ...of another test site (it must be one you may test)
  check --out <folder>         Where the HTML report goes. Default: security-report
  check --strict               Fail on warnings too (for CI)
  cases <file>                 Write security test cases from your functional cases (rules + AI)
  cases <file> --no-ai         ...with the rules only: instant and offline
  cases <file> --count 8       ...ask the AI for about 8 extra cases. --out <file> to choose the file
  init                         Add tests/security/security.spec and the npm scripts "secure" and "test:security"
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
      const report = await runChecks({ baseURL, allowedHosts, paths: positionals });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        if (report.productionWarning) console.log(`⚠️  ${new URL(baseURL).host} does not look like a test site. These checks only read pages, but check production only with permission.`);
        printReport(report);
        const files = writeReport(report, path.resolve(dir, values.out ?? 'security-report'));
        console.log(`\n📄 Report: ${path.relative(dir, files.html) || files.html}`);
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
      const ts = fs.existsSync(path.join(dir, 'tsconfig.json')) || fs.existsSync(path.join(dir, 'playwright.config.ts'));
      const file = path.join(dir, 'tests', 'security', `security.spec.${ts ? 'ts' : 'js'}`);
      if (fs.existsSync(file) && !values.force) console.log(`${path.relative(dir, file)} already exists (--force to replace it).`);
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, specTemplate(ts));
        console.log(`✅ ${path.relative(dir, file)}`);
      }
      const pkgFile = path.join(dir, 'package.json');
      if (fs.existsSync(pkgFile)) {
        const text = fs.readFileSync(pkgFile, 'utf8');
        const pkg = JSON.parse(text);
        pkg.scripts ??= {};
        const added = Object.entries({ secure: 'testwhisper secure check', 'test:security': 'playwright test tests/security' }).filter(([key]) => !pkg.scripts[key]);
        for (const [key, value] of added) pkg.scripts[key] = value;
        if (added.length) {
          const indent = text.match(/^\s+(?=")/m)?.[0] ?? '  ';
          fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, indent)}\n`);
          console.log(`✅ package.json: added ${added.map(([key]) => `"${key}"`).join(' and ')}`);
        }
      }
      ignoreReport(dir);
      console.log('\nNext:\n  npm run secure          quick check with an HTML report\n  npm run test:security   the same checks as Playwright tests (for CI)\n  npx testwhisper secure cases tests/cases/<file>.md   security test cases');
      return 0;
    }

    default:
      console.log(SECURE_HELP);
      return command && command !== 'help' ? 1 : 0;
  }
}

/** The HTML report changes on every run: keep it out of git. */
function ignoreReport(dir: string) {
  const file = path.join(dir, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (/^\/?security-report\/?$/m.test(text)) return;
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}security-report/\n`);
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
