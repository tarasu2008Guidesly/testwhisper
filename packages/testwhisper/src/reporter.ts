import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import type { FullConfig, FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import type { Problem, Stats } from './cases/runner';
import type { Heal } from './heals';
import { recordRun, type RunEntry, type TestRow } from './reports-index';

/**
 * Healing layers 5–7: after the run, problems are grouped, so 50 failures from one renamed button are one line.
 * Prints a short summary and writes testwhisper-review.md for the person who reviews, in Playwright's outputDir
 * (test-results/ by default, reports/test-results/ in new projects).
 * Add it in playwright.config: reporter: [['list'], ['testwhisper/reporter']]
 */
type Found = Problem & { count: number; tests: string[] };

const KINDS: Record<Problem['kind'], { title: string; todo: string }> = {
  'possible-bug': { title: '🐞 Possible bugs', todo: 'Check the application. A check failed or the page showed an error. Raise a bug if it is wrong.' },
  'needs-update': { title: '🔧 Tests that need an update', todo: 'The page changed and the AI could not find the way. Update the step in the test case file.' },
  blocked: { title: '🛡️ Blocked by a guardrail', todo: 'The step asked for something not allowed (a site, a payment, a form). Allow it in ai.config or the file settings, if it is safe.' },
  'ai-problem': { title: '🤖 AI problems', todo: 'The AI service did not answer. Run: npm run doctor (or npm run tw:doctor in a project testwhisper was added to)' },
};

export default class TestwhisperReporter implements Reporter {
  private problems = new Map<string, Found>();
  private heals = new Map<string, Heal & { tests: string[] }>();
  private generated: string[] = [];
  private flaky: string[] = [];
  private stats: Stats = { lines: 0, withoutAi: 0, aiCalls: 0, retried: 0 };
  private outputDir = 'test-results';
  /** Failed tests without a testwhisper problem (a timeout, an error in a spec file), for testwhisper fix */
  private otherFailures: { test: string; file: string; line: number; status: string; error: string }[] = [];
  private counts = { passed: 0, failed: 0, flaky: 0, skipped: 0 };
  private rootDir = process.cwd();
  private htmlReport?: string;
  private rows: TestRow[] = [];
  private info: [string, string][] = [];
  private started = Date.now();
  private endStatus?: FullResult['status'];
  private durationMs?: number;

  /** Added to an existing project, the commands are "npm run tw:…" (run from that project's folder) */
  private command(name: 'review' | 'doctor' | 'test:generated') {
    if (fs.existsSync(path.join(this.rootDir, 'package.json'))) return name.startsWith('test:') ? `npm run ${name}` : `npx testwhisper ${name}`;
    return `npm run tw:${name.replace('test:', '')}`;
  }

  onBegin(config: FullConfig) {
    this.rootDir = config.configFile ? path.dirname(config.configFile) : config.rootDir;
    this.outputDir = config.projects[0]?.outputDir ?? path.join(this.rootDir, 'test-results');
    const html = (config.reporter ?? []).find(([name]) => name === 'html');
    if (html) {
      const folder = (html[1] as { outputFolder?: string } | undefined)?.outputFolder ?? process.env.PLAYWRIGHT_HTML_OUTPUT_DIR ?? 'playwright-report';
      this.htmlReport = path.join(path.resolve(this.rootDir, folder), 'index.html');
    }
    this.started = Date.now();
    this.info = runInfo(config, this.rootDir);
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const name = test.titlePath().slice(2).join(' › ');
    // AI use counts for every try: each AI call was made
    const find = (list?: { type: string; description?: string }[]) => list?.find((a) => a.type === 'testwhisper-stats')?.description;
    const stats = find(result.annotations) ?? find(test.annotations);
    if (stats) for (const [key, value] of Object.entries(JSON.parse(stats) as Stats)) this.stats[key as keyof Stats] += value;
    // Only the last try counts, so a test that passed on retry is not listed as a problem
    if (result.retry < test.retries && result.status !== 'passed' && result.status !== 'skipped') return;
    // Failed, then passed with nothing changed: flaky, not a bug and not a page change
    if (result.status === 'passed' && result.retry > 0) this.flaky.push(name);
    if (result.status === 'passed') this.counts[result.retry > 0 ? 'flaky' : 'passed']++;
    else if (result.status === 'skipped') this.counts.skipped++;
    else {
      this.counts.failed++;
      const all = [...(result.annotations ?? []), ...test.annotations];
      if (!all.some((a) => a.type === 'testwhisper-problem')) {
        const error = (result.errors?.[0]?.message ?? result.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '');
        this.otherFailures.push({ test: name, file: path.relative(this.rootDir, test.location?.file ?? '').replace(/\\/g, '/'), line: test.location?.line ?? 0, status: result.status, error: error.split('\n').slice(0, 6).join('\n') });
      }
    }
    this.rows.push(this.row(test, result, name));
    // New Playwright versions keep annotations on the result and the test: each is read once
    const seen = new Set<string>();
    for (const { type, description } of [...(result.annotations ?? []), ...test.annotations]) {
      if (!description || seen.has(type + description)) continue;
      seen.add(type + description);
      if (type === 'testwhisper-problem' && result.status !== 'passed') {
        const problem: Problem = JSON.parse(description);
        // Grouped by what failed and where, not by the test, so one cause is one line
        const key = `${problem.kind}|${problem.page}|${problem.reason.replace(/\d+/g, '#').slice(0, 120)}`;
        const found = this.problems.get(key) ?? { ...problem, count: 0, tests: [] };
        found.count++;
        if (!found.tests.includes(name)) found.tests.push(name);
        this.problems.set(key, found);
      } else if (type === 'testwhisper-heal') {
        const heal: Heal = JSON.parse(description);
        const key = `${heal.page}|${heal.tool}|${JSON.stringify(heal.from)}`;
        const found = this.heals.get(key) ?? { ...heal, tests: [] };
        if (!found.tests.includes(name)) found.tests.push(name);
        this.heals.set(key, found);
      } else if (type === 'generated' && result.status === 'passed') {
        this.generated.push(description);
      }
    }
  }

  onEnd(result?: FullResult) {
    this.endStatus = result?.status;
    this.durationMs = result?.duration ?? Date.now() - this.started;
    this.writeRunFile();
    if (!this.problems.size && !this.heals.size && !this.generated.length && !this.flaky.length && !this.stats.lines) {
      const index = this.addToReportsPage();
      if (index) console.log(`\n📊 All reports, with links: ${path.relative(process.cwd(), index) || index}   (open it: npx testwhisper reports)`);
      return;
    }
    const lines: string[] = ['# testwhisper review', '', `Run: ${new Date().toLocaleString()}`, ''];
    const print: string[] = ['', '── testwhisper ──'];

    for (const kind of Object.keys(KINDS) as Problem['kind'][]) {
      const group = [...this.problems.values()].filter((p) => p.kind === kind);
      if (!group.length) continue;
      const failures = group.reduce((sum, p) => sum + p.count, 0);
      print.push(`${KINDS[kind].title}: ${group.length} cause(s), ${failures} failure(s)`);
      lines.push(`## ${KINDS[kind].title}`, '', `_${KINDS[kind].todo}_`, '');
      for (const p of group) {
        lines.push(`- **${p.step}** on \`${p.page}\` (${p.count} failure${p.count > 1 ? 's' : ''})`, `  - ${p.reason.replace(/\n/g, ' ')}`, `  - File: \`${p.file}\``, `  - Tests: ${p.tests.join('; ')}`);
        // The review file is in the output folder, next to the screenshots: the link is relative to it
        if (p.screenshot) lines.push(`  - Screenshot: ![page when it failed](${path.relative(this.outputDir, path.resolve(this.rootDir, p.screenshot)).replace(/\\/g, '/')})`);
      }
      lines.push('');
    }

    if (this.flaky.length) {
      print.push(`🌀 Flaky: ${this.flaky.length} test(s) failed, then passed on retry with nothing changed`);
      lines.push('## 🌀 Flaky tests', '', '_They failed, then passed on retry with nothing changed. Not a bug and not a page change: often a slow page or a timing problem. Fix them so the results can be trusted._', '', ...this.flaky.map((name) => `- ${name}`), '');
    }

    if (this.heals.size) {
      print.push(`🩹 Healed: ${this.heals.size} step(s) changed by the AI. Review: ${this.command('review')}`);
      lines.push('## 🩹 Healed steps', '', `_The page changed and the AI found the new way. The fix is used from now on. Accept or reject it with: ${this.command('review')}_`, '');
      for (const h of this.heals.values()) {
        lines.push(`- \`${h.page}\` ${h.tool}: ${JSON.stringify(h.from)} → ${JSON.stringify(h.to)}`, `  - Tests: ${h.tests.join('; ')}`);
      }
      lines.push('');
    }

    if (this.generated.length) {
      print.push(`📝 Playwright code written for ${this.generated.length} passed test(s) in generated/. Run it: ${this.command('test:generated')}`);
      lines.push('## 📝 Generated Playwright code', '', ...this.generated.map((file) => `- \`${file}\``), '');
    }

    const bugs = [...this.problems.values()].filter((p) => p.kind === 'possible-bug');
    if (bugs.length) {
      const bugFile = this.writeBugs(bugs);
      print.push(`📋 ${bugs.length} bug report(s) ready for Jira: ${path.relative(process.cwd(), bugFile) || bugFile}`);
      lines.push('## 📋 Ready for Jira', '', `_Each possible bug is written as a Jira bug in \`testwhisper-bugs.md\` (copy and paste) and \`testwhisper-bugs.csv\` (Jira: Issues → Import issues from CSV). Check it is a real bug first._`, '');
    }

    const { lines: total, withoutAi, aiCalls, retried } = this.stats;
    if (total) {
      const usage = `🤖 AI calls: ${aiCalls} · ${withoutAi} of ${total} steps needed no AI (${Math.round((withoutAi / total) * 100)}%)${retried ? ` · ${retried} slow step(s) passed on a second try` : ''}`;
      print.push(usage);
      lines.splice(3, 0, usage, '');
    }

    const file = path.join(this.outputDir, 'testwhisper-review.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join('\n'));
    print.push(`Full list: ${path.relative(process.cwd(), file) || file}`);
    const index = this.addToReportsPage();
    if (index) print.push(`📊 All reports, with links: ${path.relative(process.cwd(), index) || index}   (open it: npx testwhisper reports)`);
    console.log(print.join('\n'));
  }

  /** One line of the report for each test: result, time, and for a failure the step, the error and the screenshot */
  private row(test: TestCase, result: TestResult, name: string): TestRow {
    const all = [...(result.annotations ?? []), ...(test.annotations ?? [])];
    const find = (type: string) => all.find((a) => a.type === type)?.description;
    const problem = find('testwhisper-problem');
    const stats = find('testwhisper-stats');
    const s = stats ? (JSON.parse(stats) as Stats) : undefined;
    const p = problem && result.status !== 'passed' ? (JSON.parse(problem) as Problem) : undefined;
    const clean = (text?: string) => (text ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').slice(0, 8).join('\n').trim();
    const image = result.attachments?.find((a) => a.contentType?.startsWith('image/') && a.path)?.path;
    const status: TestRow['status'] = result.status === 'passed' && result.retry > 0 ? 'flaky' : (result.status as TestRow['status']);
    // The spec file is shown on its own line: the title is the describe blocks and the test name
    const parts = test.titlePath().slice(3);
    if (parts.length > 1 && caseFileOf(test)) parts.shift();
    const title = parts.join(' › ') || name;
    return {
      title,
      project: test.titlePath()[1] || undefined,
      caseFile: caseFileOf(test) ?? p?.file,
      file: test.location ? path.relative(this.rootDir, test.location.file).replace(/\\/g, '/') : undefined,
      line: test.location?.line,
      status,
      durationMs: result.duration ?? 0,
      retries: result.retry || undefined,
      step: p?.step ?? (result.status !== 'passed' ? result.steps?.filter((st) => st.error).at(-1)?.title : undefined),
      kind: p ? KINDS[p.kind].title : undefined,
      error: result.status === 'passed' || result.status === 'skipped' ? undefined : p ? p.reason : clean(result.errors?.[0]?.message ?? result.error?.message),
      screenshot: p?.screenshot ? path.resolve(this.rootDir, p.screenshot) : image,
      aiCalls: s?.aiCalls,
      steps: s?.lines,
      withoutAi: s?.withoutAi,
    };
  }

  /** Adds this run to reports/index.html: what ran, the result, and links to everything it wrote */
  private addToReportsPage(): string | null {
    const { passed, failed, flaky, skipped } = this.counts;
    if (!passed && !failed && !flaky) return null;
    const out = (name: string) => path.join(this.outputDir, name);
    const args = process.argv.slice(process.argv.findIndex((a) => a === 'test')).join(' ');
    const entry: RunEntry = {
      kind: 'tests',
      when: new Date(this.started).toISOString(),
      status: this.endStatus === 'interrupted' ? 'stopped' : failed ? 'failed' : flaky ? 'warnings' : 'passed',
      durationMs: this.durationMs,
      counts: this.counts,
      info: this.info,
      ai: { steps: this.stats.lines, withoutAi: this.stats.withoutAi, calls: this.stats.aiCalls, retried: this.stats.retried, healed: this.heals.size },
      tests: this.rows,
      command: args.startsWith('test') ? `playwright ${args}` : 'playwright test',
      summary: [`${passed} passed`, failed && `${failed} failed`, flaky && `${flaky} flaky`, skipped && `${skipped} skipped`].filter(Boolean).join(', '),
      links: [
        ...(this.htmlReport ? [{ label: 'Playwright report (latest run)', file: this.htmlReport }] : []),
        { label: 'Review (what failed and why)', file: out('testwhisper-review.md') },
        { label: 'Bugs for Jira', file: out('testwhisper-bugs.md') },
        { label: 'Bugs as CSV', file: out('testwhisper-bugs.csv') },
      ],
    };
    return recordRun(this.rootDir, entry);
  }

  /** Everything about the run as JSON, for testwhisper fix: it reads this instead of the terminal */
  private writeRunFile() {
    const file = path.join(this.outputDir, 'testwhisper-run.json');
    fs.mkdirSync(this.outputDir, { recursive: true });
    const run = {
      finished: new Date().toISOString(),
      rootDir: this.rootDir,
      counts: this.counts,
      problems: [...this.problems.values()],
      otherFailures: this.otherFailures,
      heals: [...this.heals.values()],
      flaky: this.flaky,
      stats: this.stats,
    };
    fs.writeFileSync(file, JSON.stringify(run, null, 2));
  }

  /** Bug reports a person can paste into Jira, or import as CSV */
  private writeBugs(bugs: Found[]): string {
    const dir = this.outputDir;
    fs.mkdirSync(dir, { recursive: true });
    const report = (p: Found) => {
      const data = p.row ? Object.entries(p.row).map(([key, value]) => `${key} = ${value}`).join(', ') : '';
      return {
        summary: `${p.test}: ${p.step}`.replace(/\s+/g, ' ').slice(0, 250),
        description: [
          `Page: ${p.url ?? p.page}`,
          data ? `Test data: ${data}` : undefined,
          '',
          'Steps to reproduce:',
          ...p.steps.map((step, index) => `${index + 1}. ${step}`),
          '',
          'Expected result:',
          ...(p.expected.length ? p.expected : [p.step]).map((check) => `- ${check}`),
          '',
          'Actual result:',
          p.reason.replace(/\n/g, ' '),
          '',
          `Seen in ${p.count} test run(s): ${p.tests.join('; ')}`,
          `Test case file: ${p.file}`,
          p.screenshot ? `Screenshot: ${p.screenshot} (attach it to the bug)` : undefined,
        ]
          .filter((line): line is string => typeof line === 'string')
          .join('\n'),
      };
    };
    const reports = bugs.map(report);
    fs.writeFileSync(path.join(dir, 'testwhisper-bugs.md'), ['# Bug reports for Jira', '', '_Made by testwhisper from possible bugs. Check each one before you raise it._', '', ...reports.map((r) => `## ${r.summary}\n\n${r.description}\n`)].join('\n'));
    const cell = (text: string) => `"${text.replace(/"/g, '""')}"`;
    const csv = ['Summary,Description,Issue Type,Labels', ...reports.map((r) => [r.summary, r.description, 'Bug', 'testwhisper'].map(cell).join(','))].join('\n');
    const file = path.join(dir, 'testwhisper-bugs.csv');
    fs.writeFileSync(file, csv + '\n');
    return file;
  }

  printsToStdio() {
    return false;
  }
}

/** What a person needs to know about a run: site, browser, AI model, versions, computer */
export function runInfo(config: FullConfig, rootDir: string): [string, string][] {
  const info: [string, string][] = [];
  const projects = config.projects ?? [];
  const use = (projects[0]?.use ?? {}) as { baseURL?: string };
  let site = use.baseURL;
  let model: string | undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { loadConfig } = require('./config') as typeof import('./config');
    const ai = loadConfig(rootDir);
    site ??= ai.baseURL;
    model = `${ai.provider} · ${ai.model}`;
    if (ai.provider === 'ollama') {
      const { readCpuNotes } = require('./llm') as typeof import('./llm');
      model += readCpuNotes()[ai.model] ? ' (on the CPU: it crashed on the graphics card before)' : '';
    }
  } catch {
    // no ai.config: a project with normal tests only
  }
  if (site) info.push(['Site', site]);
  const browsers = [...new Set(projects.map((p) => {
    const u = (p.use ?? {}) as { browserName?: string; channel?: string; defaultBrowserType?: string };
    return u.channel ?? u.browserName ?? u.defaultBrowserType ?? 'chromium';
  }))];
  info.push(['Browser', browsers.join(', ') || 'chromium']);
  if (projects.length) info.push(['Playwright projects', projects.map((p) => p.name).filter(Boolean).join(', ') || '(default)']);
  if (model) info.push(['AI model', model]);
  info.push(['Workers', String(config.workers ?? '')]);
  let own = '';
  try {
    own = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
  } catch {
    // unknown
  }
  info.push(['Versions', `testwhisper ${own || '?'} · Playwright ${config.version ?? '?'} · Node ${process.versions.node}`]);
  info.push(['Computer', `${os.type()} ${os.release()} · ${os.cpus().length} CPU cores · ${Math.round(os.totalmem() / 1024 ** 3)} GB memory`]);
  const git = (...args: string[]) => spawnSync('git', args, { cwd: rootDir, encoding: 'utf8', timeout: 3000 }).stdout?.trim();
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch) info.push(['Git', `${branch} · ${git('rev-parse', '--short', 'HEAD')}`]);
  if (process.env.CI) info.push(['Where', 'CI']);
  return info;
}

/** "booking.md › Book a tour" from the case runner: the test case file, so the report points at the file a person edits */
function caseFileOf(test: TestCase): string | undefined {
  const describe = test.titlePath()[3];
  return describe && /\.(md|txt|feature|csv|tsv|xlsx|json)$/i.test(describe) ? describe : undefined;
}
