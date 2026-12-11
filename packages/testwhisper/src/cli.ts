#!/usr/bin/env node
import { installHook, runGuard } from './guard';

const HELP = `testwhisper <command>

  doctor              Check that everything is ready, and how to fix it
  doctor --retry-gpu  Use the graphics card again for a model that crashed on it before
  guard               Check that no secrets (.env, .auth, keys) can end up in git
  guard --fix         ...and take them out of git. Local files are kept
  guard --install     Run the guard before every commit
  cases lint          Check your test cases against the rules (no AI)
  cases new <name>    Write test cases from acceptance criteria with the AI
  cases complete <f>  Write missing steps and add missing test cases with the AI
  cases               All "cases" commands
  review              Accept or reject the steps the AI fixed (heals)
  review --accept-all Accept every new fix
  secure check        Security checks of your test site (OWASP Top 10, read-only)
  secure cases <f>    Write security test cases from your functional test cases
  secure              All "secure" commands
  perf check          Page speed of your test site: Core Web Vitals, desktop and mobile
  perf                All "perf" commands
  fix                 Run the tests, fix what is safe to fix, run the failed ones again
  fix --last          ...starting from the run you just did
  reports             List every run (tests, fix, security, speed) and open the reports page
  help                Show the "How do I…" guide (HELP.md)
`;

function showHelp(dir: string): number {
  const fs = require('node:fs') as typeof import('node:fs');
  const file = require('node:path').join(dir, 'HELP.md');
  console.log(HELP);
  if (fs.existsSync(file)) {
    // Only the questions, so it fits on the screen. The answers are in the file.
    const questions = fs.readFileSync(file, 'utf8').split('\n').filter((line: string) => line.startsWith('## ') || line.startsWith('### '));
    console.log('How do I… (answers in HELP.md)\n' + questions.map((q: string) => '  ' + q.replace(/^#+\s*/, '')).join('\n'));
  }
  return 0;
}

async function main(): Promise<number> {
  const [command, ...flags] = process.argv.slice(2);
  const dir = process.cwd();

  switch (command) {
    case 'doctor':
      return (await import('./doctor.js')).runDoctor(dir, flags);
    case 'cases':
      return (await import('./cases/cli.js')).runCases(dir, flags);
    case 'review':
      return (await import('./review.js')).runReview(dir, flags);
    case 'secure':
    case 'security':
      return (await import('./secure/cli.js')).runSecure(dir, flags);
    case 'perf':
    case 'performance':
      return (await import('./perf/cli.js')).runPerfCli(dir, flags);
    case 'fix':
      return (await import('./fix.js')).runFix(dir, flags);
    case 'reports':
    case 'report':
      return (await import('./reports-index.js')).runReports(dir, flags);
    case 'help':
    case '--help':
      return showHelp(dir);
    case 'guard':
      if (flags.includes('--install')) {
        // Runs during "npm install", so it must never stop an install
        const status = installHook(dir);
        if (status === 'other-hook') console.log('testwhisper: you already have a pre-commit hook. Add this line to it: npx testwhisper guard --fix');
        return 0;
      }
      return runGuard(dir, { fix: flags.includes('--fix') });
    default:
      console.log(HELP);
      return command ? 1 : 0;
  }
}

main().then(
  (code) => (process.exitCode = code),
  (error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  },
);
