import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config';
import { capturePages, finishLine, quickCase, quickSuggest, readVocabulary, writeSteps } from './assist';
import { completeCases, lintCases, suggestNext, writableCaseFiles, writeCases, type Issue, type WriteContext } from './write';

export const CASES_HELP = `testwhisper cases <command>

  lint [file or folder]           Check test cases against the rules (no AI). Default: tests/cases
  lint --strict                   ...and fail on warnings too
  new <name> --from <file>        Write tests/cases/<name>.md from acceptance criteria in a file (.txt, .md)
  new <name> --ac "<text>"        ...or from text. --count 8 asks for about 8 test cases
  complete <file>                 Write the steps of test cases that have only a title, and add missing cases
  complete <file> --from <file>   ...using the acceptance criteria too. --dry-run shows the result only
  next <file> --line <n>          The line at line n, finished or suggested, for editors (autocomplete). --json for tools
  next --stdin --line <n>         ...with the text sent on stdin (unsaved changes in an editor)
  next ... --quick                Only the instant suggestion, with no AI (real names of buttons, fields, pages)
  steps ... --quick               Instant steps with no AI: open the page, fill its fields, press its button
  steps <file> --line <n>         Write all the steps of the test case at line n, which has only a title
  steps ... --write               ...and put them in the file. --stdin and --json for editors
  page <address> [<address>…]     Open pages once and learn their buttons, fields and links, for suggestions
`;

const ICON: Record<Issue['level'], string> = { error: '❌', warning: '⚠️ ', tip: '💡' };

function readRequirement(values: { from?: string; ac?: string }, dir: string): string {
  if (values.ac) return values.ac;
  if (values.from) {
    const file = path.resolve(dir, values.from);
    if (!fs.existsSync(file)) throw new Error(`${values.from} not found.`);
    return fs.readFileSync(file, 'utf8');
  }
  // Piped in: cat ticket.txt | npx testwhisper cases new login
  if (!process.stdin.isTTY) return fs.readFileSync(0, 'utf8');
  return '';
}

function context(dir: string): WriteContext {
  return { config: loadConfig(dir), projectDir: dir };
}

function printIssues(file: string, issues: Issue[], dir: string) {
  const name = path.relative(dir, file) || file;
  if (!issues.length) return console.log(`✅ ${name}`);
  console.log(`\n${name}`);
  for (const issue of issues) console.log(`  ${ICON[issue.level]} line ${issue.line}: ${issue.message}  (${issue.rule})`);
}

export async function runCases(dir: string, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      ac: { type: 'string' },
      count: { type: 'string' },
      line: { type: 'string' },
      strict: { type: 'boolean' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      json: { type: 'boolean' },
      stdin: { type: 'boolean' },
      quick: { type: 'boolean' },
      write: { type: 'boolean' },
    },
  });

  switch (command) {
    case 'lint': {
      const targets = positionals.length ? positionals : ['tests/cases'];
      const files = targets.flatMap((target) => writableCaseFiles(path.resolve(dir, target)));
      if (!files.length) {
        console.log(`No .md or .txt test case files in ${targets.join(', ')}.`);
        return 1;
      }
      let errors = 0;
      let warnings = 0;
      for (const file of files) {
        const issues = lintCases(fs.readFileSync(file, 'utf8'));
        printIssues(file, issues, dir);
        errors += issues.filter((issue) => issue.level === 'error').length;
        warnings += issues.filter((issue) => issue.level === 'warning').length;
      }
      console.log(`\n${files.length} file(s): ${errors} error(s), ${warnings} warning(s).`);
      return errors || (values.strict && warnings) ? 1 : 0;
    }

    case 'new': {
      const [name] = positionals;
      if (!name) throw new Error('Give the file a name: npx testwhisper cases new login --from ticket.txt');
      const requirement = readRequirement(values, dir).trim();
      if (!requirement) throw new Error('Give the acceptance criteria: --from ticket.txt, or --ac "Users can reset their password by email"');
      const file = path.resolve(dir, name.includes('/') || name.includes('\\') ? name : path.join('tests', 'cases', name));
      const target = /\.(md|txt)$/i.test(file) ? file : `${file}.md`;
      if (fs.existsSync(target) && !values.force) throw new Error(`${path.relative(dir, target)} already exists. Use "cases complete" to add to it, or --force to replace it.`);
      console.log('✍️  Writing test cases with the AI...');
      const text = await writeCases(context(dir), requirement, { count: values.count ? Number(values.count) : undefined });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `<!-- Written by testwhisper from acceptance criteria. Review every case before you trust it. -->\n\n${text}`);
      console.log(`✅ ${path.relative(dir, target)}`);
      printIssues(target, lintCases(text), dir);
      console.log('\nRun them: npm run test:cases');
      return 0;
    }

    case 'complete': {
      const [name] = positionals;
      if (!name) throw new Error('Which file? npx testwhisper cases complete tests/cases/login.md');
      const file = path.resolve(dir, name);
      if (!fs.existsSync(file)) throw new Error(`${name} not found.`);
      console.log('✍️  Completing test cases with the AI...');
      const result = await completeCases(context(dir), fs.readFileSync(file, 'utf8'), { requirement: readRequirement(values, dir) || undefined });
      if (!result.filled.length && !result.added.length) {
        console.log('Nothing to add: the AI found no missing steps or test cases.');
        return 0;
      }
      if (values['dry-run']) console.log(`\n${result.text}`);
      else fs.writeFileSync(file, result.text);
      for (const title of result.filled) console.log(`  ✏️  Steps written: ${title}`);
      for (const title of result.added) console.log(`  ➕ New: ${title}`);
      console.log(values['dry-run'] ? '\n(dry run: the file was not changed)' : `\n✅ ${path.relative(dir, file)} updated. New cases are marked "Suggested by testwhisper": review them.`);
      return 0;
    }

    case 'next': {
      const [name] = positionals;
      const line = Number(values.line);
      if ((!name && !values.stdin) || !line) throw new Error('npx testwhisper cases next <file> --line <number>   (or --stdin to read the text, for unsaved editors)');
      // Editors send the text as it is on the screen, which may not be saved yet
      const text = values.stdin ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(dir, name), 'utf8');
      const typed = (text.split(/\r?\n/)[line - 1] ?? '').trim();
      // Instant first: the real names, no AI. Then the AI: the rest of a half-typed line, or the next line.
      let suggestion = quickSuggest(text, line, readVocabulary(dir));
      let source = suggestion ? 'quick' : '';
      if (!suggestion && !values.quick) {
        suggestion = typed && !/^(\d+[.)]|[-*•])$/.test(typed) ? await finishLine(context(dir), text, line) : await suggestNext(context(dir), text, line);
        source = suggestion ? 'ai' : '';
      }
      console.log(values.json ? JSON.stringify({ line, text: suggestion, source }) : suggestion);
      return 0;
    }

    case 'steps': {
      const [name] = positionals;
      const line = Number(values.line);
      if ((!name && !values.stdin) || !line) throw new Error('npx testwhisper cases steps <file> --line <number of the title line>');
      const file = name ? path.resolve(dir, name) : '';
      const text = values.stdin ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
      let steps: string[];
      let source = 'ai';
      if (values.quick) {
        // Instant, with no AI: the page, its fields with example data, its button, and the result
        const lines = text.split(/\r?\n/);
        let title = line - 1;
        while (title >= 0 && !/^\s*#{1,6}\s/.test(lines[title] ?? '')) title--;
        if (title < 0) throw new Error('Put the cursor on a test case title (a line starting with #).');
        let next = title + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        const hasSteps = next < lines.length && !/^\s*#{1,6}\s/.test(lines[next]);
        steps = hasSteps ? [] : quickCase(lines[title].replace(/^\s*#+\s*/, '').trim(), readVocabulary(dir));
        source = 'quick';
      } else {
        if (!values.json) console.log('✍️  Writing the steps with the AI...');
        steps = await writeSteps(context(dir), text, line);
      }
      if (values.json) {
        console.log(JSON.stringify({ line, steps, source }));
        return 0;
      }
      if (!steps.length) {
        console.log('This test case already has steps. To add missing test cases: npx testwhisper cases complete <file>');
        return 0;
      }
      if (values.write && file) {
        const lines = text.split(/\r?\n/);
        let title = line - 1;
        while (title > 0 && !/^\s*#{1,6}\s/.test(lines[title])) title--;
        lines.splice(title + 1, 0, ...steps);
        fs.writeFileSync(file, lines.join('\n'));
        console.log(`✅ ${steps.length} steps written under "${lines[title].replace(/^\s*#+\s*/, '')}". Review them, then run: npm run test:cases`);
      } else console.log(steps.join('\n'));
      return 0;
    }

    case 'page': {
      if (!positionals.length) throw new Error('Which page? npx testwhisper cases page /login /signup   (or a full address)');
      console.log(`🔎 Learning the names on ${positionals.length} page(s)...`);
      const pages = await capturePages(context(dir), positionals);
      for (const [page, found] of Object.entries(pages).filter(([page]) => positionals.some((p) => page === path.basename(p) || page.endsWith(p.replace(/^https?:\/\/[^/]+/, '').replace(/\/$/, '')) || p === page))) {
        console.log(`  ${page}: ${found.buttons.length} buttons, ${found.fields.length} fields, ${found.dropdowns?.length ?? 0} dropdowns, ${found.checks?.length ?? 0} checkboxes, ${found.links.length} links`);
      }
      console.log('✅ Saved in .testwhisper/pages.json. Suggestions now use these names: commit it so the team gets them too.');
      return 0;
    }

    default:
      console.log(CASES_HELP);
      return command && command !== 'help' ? 1 : 0;
  }
}
