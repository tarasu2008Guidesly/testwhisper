// @ts-check
import path from 'node:path';
import { test, caseFiles } from 'testwhisper';

// Runs every test case file in tests/cases/ (.md .txt .feature .csv .tsv .xlsx .json).
// You do not need to change this file: add test cases in tests/cases/. Help: HELP.md
for (const file of caseFiles(path.join(__dirname, '../cases'))) {
  test.describe(file.name, () => {
    for (const testCase of file.tests) test(testCase.title, testCase.details, testCase.run);
  });
}
