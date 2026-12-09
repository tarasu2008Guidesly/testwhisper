#!/usr/bin/env node
import { installHook, runGuard } from './guard';

const HELP = `testwhisper <command>

  doctor              Check that everything is ready, and how to fix it
  guard               Check that no secrets (.env, .auth, keys) can end up in git
  guard --fix         ...and take them out of git. Local files are kept
  guard --install     Run the guard before every commit
`;

async function main(): Promise<number> {
  const [command, ...flags] = process.argv.slice(2);
  const dir = process.cwd();

  switch (command) {
    case 'doctor':
      return (await import('./doctor.js')).runDoctor(dir);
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
      return command && command !== 'help' && command !== '--help' ? 1 : 0;
  }
}

main().then(
  (code) => (process.exitCode = code),
  (error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  },
);
