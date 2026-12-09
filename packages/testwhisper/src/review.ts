import readline from 'node:readline/promises';
import path from 'node:path';
import { describeArgs, readHeals, writeHeals } from './heals';

/**
 * Healing layer 7: a person decides. Each step the AI fixed is listed; accept keeps it, reject stops using it.
 * The fixes are in .testwhisper/heals.json. Commit that file, so the whole team gets the same fixes.
 */
export async function runReview(dir: string, flags: string[]): Promise<number> {
  const stateDir = path.join(dir, '.testwhisper');
  const heals = readHeals(stateDir);
  const waiting = heals.filter((heal) => heal.status === 'new');
  if (!waiting.length) {
    console.log(`✅ Nothing to review. ${heals.length} fix(es) in .testwhisper/heals.json.`);
    return 0;
  }
  if (flags.includes('--accept-all')) {
    waiting.forEach((heal) => (heal.status = 'accepted'));
    writeHeals(stateDir, heals);
    console.log(`✅ Accepted ${waiting.length} fix(es).`);
    return 0;
  }
  if (!process.stdin.isTTY) {
    console.log(`${waiting.length} fix(es) to review. Run "npx testwhisper review" in a terminal, or use --accept-all.`);
    return 0;
  }
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const [index, heal] of waiting.entries()) {
      console.log(`\n${index + 1}/${waiting.length}  Page ${heal.page}  (found ${heal.date}, used ${heal.used} time(s))`);
      console.log(`  Before: ${heal.tool}(${describeArgs(heal.from)})`);
      console.log(`  Now:    ${heal.tool}(${describeArgs(heal.to)})`);
      const answer = (await ask.question('  Is this the same element? [a]ccept, [r]eject, [s]kip: ')).trim().toLowerCase();
      if (answer.startsWith('a')) heal.status = 'accepted';
      else if (answer.startsWith('r')) heal.status = 'rejected';
    }
  } finally {
    ask.close();
  }
  writeHeals(stateDir, heals);
  const left = heals.filter((heal) => heal.status === 'new').length;
  console.log(`\nSaved. ${left ? `${left} left to review.` : 'All reviewed.'} A rejected fix is not used again; the AI will look again next time.`);
  return 0;
}
