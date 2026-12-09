import fs from 'node:fs';
import path from 'node:path';
import type { FullConfig, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import type { Problem } from './cases/runner';
import type { Heal } from './heals';

/**
 * Healing layers 5–7: after the run, problems are grouped, so 50 failures from one renamed button are one line.
 * Prints a short summary and writes test-results/testwhisper-review.md for the person who reviews.
 * Add it in playwright.config: reporter: [['list'], ['testwhisper/reporter']]
 */
type Found = Problem & { count: number; tests: string[] };

const KINDS: Record<Problem['kind'], { title: string; todo: string }> = {
  'possible-bug': { title: '🐞 Possible bugs', todo: 'Check the application. A check failed or the page showed an error. Raise a bug if it is wrong.' },
  'needs-update': { title: '🔧 Tests that need an update', todo: 'The page changed and the AI could not find the way. Update the step in the test case file.' },
  blocked: { title: '🛡️ Blocked by a guardrail', todo: 'The step asked for something not allowed (a site, a payment, a form). Allow it in ai.config or the file settings, if it is safe.' },
  'ai-problem': { title: '🤖 AI problems', todo: 'The AI service did not answer. Run: npx testwhisper doctor' },
};

export default class TestwhisperReporter implements Reporter {
  private problems = new Map<string, Found>();
  private heals = new Map<string, Heal & { tests: string[] }>();
  private generated: string[] = [];
  private outputDir = 'test-results';
  private rootDir = process.cwd();

  onBegin(config: FullConfig) {
    this.rootDir = config.configFile ? path.dirname(config.configFile) : config.rootDir;
    this.outputDir = config.projects[0]?.outputDir ?? path.join(this.rootDir, 'test-results');
  }

  onTestEnd(test: TestCase, result: TestResult) {
    // Only the last try counts, so a test that passed on retry is not listed as a problem
    if (result.retry < test.retries && result.status !== 'passed' && result.status !== 'skipped') return;
    const name = test.titlePath().slice(2).join(' › ');
    // New Playwright versions keep annotations on the result and the test: each is read once
    const seen = new Set<string>();
    for (const { type, description } of [...(result.annotations ?? []), ...test.annotations]) {
      if (!description || seen.has(type + description)) continue;
      seen.add(type + description);
      if (type === 'testwhisper-problem') {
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

  onEnd() {
    if (!this.problems.size && !this.heals.size && !this.generated.length) return;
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
      }
      lines.push('');
    }

    if (this.heals.size) {
      print.push(`🩹 Healed: ${this.heals.size} step(s) changed by the AI. Review: npx testwhisper review`);
      lines.push('## 🩹 Healed steps', '', '_The page changed and the AI found the new way. The fix is used from now on. Accept or reject it with: npx testwhisper review_', '');
      for (const h of this.heals.values()) {
        lines.push(`- \`${h.page}\` ${h.tool}: ${JSON.stringify(h.from)} → ${JSON.stringify(h.to)}`, `  - Tests: ${h.tests.join('; ')}`);
      }
      lines.push('');
    }

    if (this.generated.length) {
      print.push(`📝 Playwright code written for ${this.generated.length} passed test(s) in generated/. Run it: npm run test:generated`);
      lines.push('## 📝 Generated Playwright code', '', ...this.generated.map((file) => `- \`${file}\``), '');
    }

    const file = path.join(this.rootDir, 'test-results', 'testwhisper-review.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join('\n'));
    print.push(`Full list: ${path.relative(process.cwd(), file) || file}`);
    console.log(print.join('\n'));
  }

  printsToStdio() {
    return false;
  }
}
