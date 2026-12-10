import fs from 'node:fs';
import path from 'node:path';
import { readXlsx } from './xlsx';

/**
 * Test cases from any common format, turned into one shape: a title and plain-English steps.
 *
 *   .md .txt        # Title, then one step per line
 *   .feature        Gherkin: Feature, Background, Scenario, Scenario Outline + Examples
 *   .csv .tsv .xlsx Columns such as Title, Steps, Expected Result (Jira, TestRail, Zephyr, Xray exports)
 *   .json           [{ "title": "...", "steps": ["..."] }]
 */
export type TestCase = {
  title: string;
  steps: string[];
  /** Settings for this file, from front matter (--- baseURL: ... ---) */
  settings: Record<string, string | boolean | number>;
  file: string;
  /** The row of test data this test runs with */
  row?: Record<string, string>;
  /** Test data before it is expanded into one test per row */
  data?: Record<string, string>[];
  dataFile?: string;
  table?: string[][];
};

export const CASE_EXTENSIONS = ['.md', '.txt', '.feature', '.csv', '.tsv', '.xlsx', '.json'];

/** All test case files in a folder and its subfolders. README files and names starting with "_" are skipped. */
export function findCaseFiles(folder: string): string[] {
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => CASE_EXTENSIONS.includes(path.extname(file).toLowerCase()))
    .filter((file) => !path.relative(folder, file).split(path.sep).some((part) => part.startsWith('_') || /^readme\./i.test(part)))
    .sort();
}

export function loadCases(file: string): TestCase[] {
  return withData(readCases(file));
}

function readCases(file: string): TestCase[] {
  const extension = path.extname(file).toLowerCase();
  if (extension === '.xlsx') return fromTable(readXlsx(file), file);
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  if (extension === '.feature') return fromGherkin(text, file);
  if (extension === '.csv' || extension === '.tsv') return fromTable(parseDelimited(text, extension === '.tsv' ? '\t' : guessDelimiter(text)), file);
  if (extension === '.json') return fromJson(text, file);
  return fromText(text, file);
}

// ---------------------------------------------------------------- test data: one run per row

const DATA_FILE = /\.(csv|tsv|xlsx|json)$/i;

/** Rows of a data file as objects: the first row is the header. JSON is an array of objects. */
export function readDataFile(file: string): Record<string, string>[] {
  if (!fs.existsSync(file)) throw new Error(`The test data file ${file} does not exist.`);
  const extension = path.extname(file).toLowerCase();
  if (extension === '.json') {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(value)) throw new Error(`${path.basename(file)} must be a list: [{ "name": "Sam" }, ...]`);
    return value.map((row) => Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, String(cell)])));
  }
  if (extension === '.xlsx') return tableToRows(readXlsx(file));
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  return tableToRows(parseDelimited(text, extension === '.tsv' ? '\t' : guessDelimiter(text)));
}

function tableToRows(rows: string[][]): Record<string, string>[] {
  const [header = [], ...body] = rows.filter((row) => row.some((cell) => cell?.trim()));
  return body.map((row) => Object.fromEntries(header.map((name, index) => [name.trim(), (row[index] ?? '').trim()])));
}

/** "| name | trip |" lines of an Examples table. A separator line gives an empty list. */
export function pipeRow(line: string): string[] | null {
  if (!/^\|.*\|$/.test(line)) return null;
  const cells = line.slice(1, -1).split('|').map((cell) => cell.trim());
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell)) ? [] : cells;
}

/** Fills <name> and {name} with the row's values */
const fillRow = (text: string, row: Record<string, string>) =>
  text.replace(/<([^<>]+)>|\{([^{}]+)\}/g, (match, a, b) => row[(a ?? b).trim()] ?? match);

/** A test case with test data becomes one test per row */
function withData(cases: TestCase[]): TestCase[] {
  return cases.flatMap((testCase) => {
    let rows = testCase.data;
    const fileSetting = testCase.settings.data;
    const dataFile = testCase.dataFile ?? (typeof fileSetting === 'string' && DATA_FILE.test(fileSetting) ? fileSetting : undefined);
    if (!rows && dataFile) {
      const nearCase = path.resolve(path.dirname(testCase.file), dataFile);
      rows = readDataFile(fs.existsSync(nearCase) ? nearCase : path.resolve(dataFile));
    }
    const { data, dataFile: _file, table, ...rest } = testCase;
    if (!rows?.length) return [rest];
    return rows.map((row, index) => {
      const filled = fillRow(testCase.title, row);
      const label = Object.values(row).find(Boolean) ?? `row ${index + 1}`;
      return { ...rest, title: filled === testCase.title ? `${testCase.title} (${label})` : filled, steps: testCase.steps.map((step) => fillRow(step, row)), row };
    });
  });
}

// ---------------------------------------------------------------- shared helpers

/** "1. Click Save", "Step 2: Click Save", "- Click Save" all become "Click Save" */
const cleanStep = (line: string) =>
  line
    .trim()
    .replace(/^([-*•]|\d+[.)]|step\s*\d+\s*[:.)-]?)\s*/i, '')
    .trim();

const splitSteps = (cell: string) => cell.split(/\r?\n/).map(cleanStep).filter(Boolean);

/** An expected result becomes a check step. Quoted text gives an exact check. */
export const expectedToStep = (expected: string) => (/^(check|verify|ensure|then|expect)\b/i.test(expected) ? expected : `Check that ${expected}`);

function parseValue(value: string): string | boolean | number {
  const text = value.trim().replace(/^["']|["']$/g, '');
  if (/^(true|yes)$/i.test(text)) return true;
  if (/^(false|no)$/i.test(text)) return false;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

// ---------------------------------------------------------------- .md and .txt

const TEST_START = /^(#{1,6}\s+|(test\s*case|test|scenario|tc[-\s]?\d+)\s*[:.-]\s*)/i;

export function fromText(text: string, file: string): TestCase[] {
  const settings: TestCase['settings'] = {};
  let lines = text.split(/\r?\n/);
  // Front matter: settings for the whole file
  if (lines[0]?.trim() === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      for (const line of lines.slice(1, end)) {
        const [, key, value] = line.match(/^\s*([\w-]+)\s*:\s*(.*)$/) ?? [];
        if (key) settings[key] = parseValue(value);
      }
      lines = lines.slice(end + 1);
    }
  }

  const cases: TestCase[] = [];
  let current: TestCase | undefined;
  let inComment = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (inComment || line.startsWith('<!--')) {
      inComment = !line.includes('-->');
      continue;
    }
    if (!line || line.startsWith('>') || line.startsWith('//') || /^[-=]{3,}$/.test(line)) continue;
    if (TEST_START.test(line)) {
      // "## Steps" style section names inside a test are not new tests
      if (/^#{2,6}\s+(steps?|expected( results?)?|preconditions?|notes?)\s*:?$/i.test(line)) continue;
      current = { title: line.replace(TEST_START, '').trim(), steps: [], settings, file };
      cases.push(current);
      continue;
    }
    if (!current) continue;
    // Test data: "Data: users.csv", or an Examples table of | name | trip | lines
    const dataLine = line.match(/^(test\s*)?data\s*:\s*(\S+\.(csv|tsv|xlsx|json))$/i);
    if (dataLine) {
      current.dataFile = dataLine[2];
      continue;
    }
    const cells = pipeRow(line);
    if (cells) {
      if (cells.length) (current.table ??= []).push(cells);
      continue;
    }
    // A label line such as "Steps:" or "Preconditions:" alone is not a step
    if (/^[\w\s]{1,30}:$/.test(line)) continue;
    const expected = line.match(/^expected(\s+results?)?\s*[:-]\s*(.+)$/i);
    if (/^preconditions?\s*[:-]/i.test(line) || /^notes?\s*[:-]/i.test(line)) continue;
    current.steps.push(expected ? expectedToStep(expected[2]) : cleanStep(line));
  }
  for (const testCase of cases) {
    if (testCase.table) testCase.data = tableToRows(testCase.table);
    delete testCase.table;
  }
  return cases.filter((testCase) => testCase.steps.length);
}

// ---------------------------------------------------------------- Gherkin

export function fromGherkin(text: string, file: string): TestCase[] {
  const cases: TestCase[] = [];
  let background: string[] = [];
  let inBackground = false;
  let tags: string[] = [];
  let featureTags: string[] = [];
  let outline: { title: string; steps: string[]; tags: string[]; header?: string[] } | undefined;
  let current: TestCase | undefined;

  const finishOutline = () => (outline = undefined);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('@')) {
      tags.push(...line.split(/\s+/).filter((tag) => tag.startsWith('@')));
      continue;
    }
    const block = line.match(/^(Feature|Rule|Background|Scenario Outline|Scenario Template|Scenario|Example|Examples|Scenarios)\s*:\s*(.*)$/i);
    if (block) {
      const [, keyword, name] = block;
      const kind = keyword.toLowerCase();
      if (kind === 'feature' || kind === 'rule') {
        finishOutline();
        current = undefined;
        inBackground = false;
        if (kind === 'feature') featureTags = tags;
        tags = [];
        continue;
      }
      if (kind === 'background') {
        inBackground = true;
        background = [];
        current = undefined;
        continue;
      }
      if (kind === 'examples' || kind === 'scenarios') {
        current = undefined;
        continue;
      }
      inBackground = false;
      const title = [name.trim(), ...new Set([...featureTags, ...tags])].join(' ').trim();
      tags = [];
      if (kind.startsWith('scenario outline') || kind.startsWith('scenario template')) {
        outline = { title, steps: [], tags: [] };
        current = undefined;
      } else {
        finishOutline();
        current = { title, steps: [...background], settings: {}, file };
        cases.push(current);
      }
      continue;
    }
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
      if (!outline) continue;
      if (!outline.header) {
        outline.header = cells;
        continue;
      }
      // One test per row of Examples, with <name> replaced by the row's value
      const fill = (step: string) => step.replace(/<([^>]+)>/g, (match, key) => cells[outline!.header!.indexOf(key)] ?? match);
      const filled = fill(outline.title);
      cases.push({ title: filled === outline.title ? `${filled} (${cells.join(', ')})` : filled, steps: [...background, ...outline.steps.map(fill)], settings: {}, file });
      continue;
    }
    const step = line.replace(/^(Given|When|Then|And|But|\*)\s+/i, (match) => (/^then/i.test(match) ? 'Then ' : ''));
    if (inBackground) background.push(step);
    else if (outline) outline.steps.push(step);
    else current?.steps.push(step);
  }
  return cases.filter((testCase) => testCase.steps.length);
}

// ---------------------------------------------------------------- tables: .csv .tsv .xlsx

const COLUMNS = {
  id: /^(id|key|issue key|test ?case ?id|case ?id|tc ?id|test ?id)$/,
  title: /^(title|name|summary|scenario|test ?case|test ?case ?(name|title|summary)|test ?name|test)$/,
  steps: /^(steps?|test ?steps?|actions?|step ?(description|action)|test ?script|description)$/,
  expected: /^(expected|expected ?results?|expected ?outputs?|expected ?behaviou?r)$/,
  tags: /^(tags?|labels?|components?)$/,
  data: /^(data|test ?data|data ?file)$/,
};

export function fromTable(rows: string[][], file: string): TestCase[] {
  const headerIndex = rows.findIndex((row) => row.some((cell) => COLUMNS.steps.test(cell.trim().toLowerCase())));
  if (headerIndex < 0) throw new Error(`${path.basename(file)}: no column named Steps (or Test Steps, Action). Add a header row.`);
  const header = rows[headerIndex].map((cell) => cell.trim().toLowerCase().replace(/[_\s]+/g, ' '));
  const column = (pattern: RegExp) => header.findIndex((name) => pattern.test(name));
  const at = {
    id: column(COLUMNS.id),
    title: column(COLUMNS.title),
    steps: column(COLUMNS.steps),
    expected: column(COLUMNS.expected),
    tags: column(COLUMNS.tags),
    data: column(COLUMNS.data),
  };
  // "Description" counts as steps only if there is no better column
  if (at.title === at.steps) at.title = -1;

  const cases: TestCase[] = [];
  let current: TestCase | undefined;
  for (const row of rows.slice(headerIndex + 1)) {
    const cell = (index: number) => (index >= 0 ? (row[index] ?? '').trim() : '');
    if (!row.some((value) => value?.trim())) continue;
    const title = cell(at.title);
    const id = cell(at.id);
    // A row without a title continues the test above (one row per step, as in Zephyr and TestRail exports)
    if (title || id || !current) {
      const tags = cell(at.tags)
        .split(/[,;\s]+/)
        .filter(Boolean)
        .map((tag) => (tag.startsWith('@') ? tag : `@${tag}`));
      current = { title: [id && `[${id}]`, title || `Row ${cases.length + 1}`, ...tags].filter(Boolean).join(' '), steps: [], settings: {}, file };
      cases.push(current);
    }
    if (DATA_FILE.test(cell(at.data))) current.dataFile = cell(at.data);
    current.steps.push(...splitSteps(cell(at.steps)), ...splitSteps(cell(at.expected)).map(expectedToStep));
  }
  return cases.filter((testCase) => testCase.steps.length);
}

function guessDelimiter(text: string) {
  const first = text.split(/\r?\n/, 1)[0];
  return [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
}

/** CSV with quotes, commas and line breaks inside cells. */
export function parseDelimited(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true; // Quotes only matter at the start of a cell
    else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

// ---------------------------------------------------------------- .json

export function fromJson(text: string, file: string): TestCase[] {
  const data = JSON.parse(text);
  const list: any[] = Array.isArray(data) ? data : (data.tests ?? data.testCases ?? data.cases ?? data.scenarios ?? []);
  return list
    .map((item, index) => {
      const steps: string[] = [];
      const rawSteps = item.steps ?? item.testSteps ?? item.actions ?? [];
      for (const step of Array.isArray(rawSteps) ? rawSteps : splitSteps(String(rawSteps))) {
        if (typeof step === 'string') steps.push(cleanStep(step));
        else {
          const action = step.action ?? step.step ?? step.description ?? step.text;
          if (action) steps.push(cleanStep(String(action)));
          const expected = step.expected ?? step.expectedResult ?? step.result;
          if (expected) steps.push(expectedToStep(String(expected)));
        }
      }
      const expected = item.expected ?? item.expectedResult;
      if (expected) steps.push(...splitSteps(String(expected)).map(expectedToStep));
      const tags = [item.tags ?? item.labels ?? []].flat().map((tag: string) => (String(tag).startsWith('@') ? tag : `@${tag}`));
      const id = item.id ?? item.key;
      const title = [id && `[${id}]`, item.title ?? item.name ?? item.summary ?? `Test ${index + 1}`, ...tags].filter(Boolean).join(' ');
      return { title, steps: steps.filter(Boolean), settings: {}, file };
    })
    .filter((testCase) => testCase.steps.length);
}
