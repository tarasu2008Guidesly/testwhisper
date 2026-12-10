/** Words that make a line a check of the result. Shared by the runner and the test case rules. */
const CHECK_WORDS = /^(then\b|check|verify|ensure|expect|assert|validate|confirm)\b|\bshould\b|\b(appears?|is (shown|visible|displayed))\b/i;

export const isCheck = (line: string) => CHECK_WORDS.test(line);
