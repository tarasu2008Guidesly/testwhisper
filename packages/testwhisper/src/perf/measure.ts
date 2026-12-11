import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Page, Request } from '@playwright/test';

/**
 * Page speed for QA: how fast one page loads for one user, measured in a real browser.
 *
 * The numbers are the Core Web Vitals and the lab metrics behind them, read in the page with
 * PerformanceObserver (the same browser APIs Lighthouse and web-vitals use):
 *   LCP  Largest Contentful Paint: when the main content is shown
 *   CLS  Cumulative Layout Shift: how much the page jumps while it loads
 *   TBT  Total Blocking Time: how long JavaScript blocks clicks and typing (the lab stand-in for INP)
 *   FCP  First Contentful Paint, TTFB Time To First Byte, load time
 * plus page weight, number of requests and slow requests. Pass or fail is decided by code, against budgets.
 *
 * This is page speed, not a load test: one browser, one user, a few visits. It is safe on a test site.
 */

export type Device = 'desktop' | 'mobile';
export type Rating = 'good' | 'needs-work' | 'poor';

export type SlowRequest = { url: string; type: string; ms: number; status?: number };

export type PageMetrics = {
  url: string;
  device: Device;
  /** All in milliseconds, except cls (a score) */
  lcp: number;
  cls: number;
  tbt: number;
  fcp: number;
  ttfb: number;
  domContentLoaded: number;
  load: number;
  /** Bytes sent over the network, page and everything it loaded */
  pageWeight: number;
  jsWeight: number;
  requests: number;
  failedRequests: number;
  slowRequests: SlowRequest[];
  biggest: { url: string; type: string; bytes: number }[];
  /** How many visits the median is taken from */
  runs: number;
};

export type MeasureOptions = {
  device?: Device;
  /** A request slower than this is listed as slow. Default: 1000 ms */
  slowRequestMs?: number;
  /** Extra wait after the page is quiet, so late content and layout shifts are counted. Default: 1500 ms */
  settleMs?: number;
  /** Page load timeout. Default: 45 s */
  timeoutMs?: number;
};

/** Mobile is measured like Lighthouse mobile: a mid-range phone on slow 4G (4x slower CPU, 150 ms latency, 1.6 Mbps). */
export const MOBILE = {
  viewport: { width: 412, height: 823 },
  deviceScaleFactor: 2.625,
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  cpuSlowdown: 4,
  network: { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
};
export const DESKTOP = { viewport: { width: 1350, height: 940 } };

/** Runs in the page before any of its own scripts: collects the vitals as the page loads. */
const COLLECTOR = `(() => {
  if (window.__twPerf) return;
  const data = (window.__twPerf = { lcp: 0, fcp: 0, shifts: [], longTasks: [] });
  const watch = (type, onEntry) => { try { new PerformanceObserver((list) => list.getEntries().forEach(onEntry)).observe({ type, buffered: true }); } catch {} };
  watch('largest-contentful-paint', (e) => { data.lcp = e.renderTime || e.loadTime || e.startTime; });
  watch('paint', (e) => { if (e.name === 'first-contentful-paint') data.fcp = e.startTime; });
  watch('layout-shift', (e) => { if (!e.hadRecentInput) data.shifts.push([e.startTime, e.value]); });
  watch('longtask', (e) => data.longTasks.push([e.startTime, e.duration]));
})();`;

type Raw = {
  lcp: number;
  fcp: number;
  shifts: [number, number][];
  longTasks: [number, number][];
  ttfb: number;
  domContentLoaded: number;
  load: number;
};

/** CLS as Chrome defines it: the largest burst of shifts (gaps under 1 s, at most 5 s long). */
export function clsFromShifts(shifts: [number, number][]): number {
  let best = 0;
  let current = 0;
  let first = 0;
  let last = 0;
  for (const [time, value] of [...shifts].sort((a, b) => a[0] - b[0])) {
    if (current && time - last < 1000 && time - first < 5000) current += value;
    else (current = value), (first = time);
    last = time;
    best = Math.max(best, current);
  }
  return Math.round(best * 1000) / 1000;
}

/**
 * TBT, as Lighthouse counts it: for each long task, the time over 50 ms that falls after the first paint.
 * A task that starts before the paint and ends after it counts only for its part after the paint.
 */
export function tbtFromTasks(tasks: [number, number][], fcp: number): number {
  let total = 0;
  for (const [start, duration] of tasks) {
    const end = start + duration;
    if (end <= fcp) continue;
    const from = Math.max(start, fcp);
    // The 50 ms allowance belongs to the whole task: only blocking time after the paint is added
    const blockingEnd = start + 50;
    total += Math.max(0, end - Math.max(from, blockingEnd));
  }
  return Math.round(total);
}

/**
 * Opens the page in this Playwright page and measures one visit.
 * Use it inside your own tests: const m = await measurePage(page, '/checkout');
 * Relative addresses use the page's baseURL (from playwright.config), or ai.config.
 */
export async function measurePage(page: Page, url: string, options: MeasureOptions = {}): Promise<PageMetrics> {
  const device = options.device ?? 'desktop';
  const slowMs = options.slowRequestMs ?? 1000;
  const requests: { url: string; type: string; bytes: number; ms: number; status?: number }[] = [];
  let failed = 0;
  let pending = 0;

  await page.addInitScript(COLLECTOR);
  if (device === 'mobile') {
    // Slow CPU and network through the Chrome DevTools Protocol. Only Chromium supports it.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: MOBILE.cpuSlowdown });
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', MOBILE.network);
  }
  const onRequest = () => pending++;
  const onFinished = async (request: Request) => {
    pending--;
    try {
      const [sizes, response] = await Promise.all([request.sizes(), request.response()]);
      const timing = request.timing();
      const status = response?.status();
      if (status && status >= 400) failed++;
      requests.push({ url: request.url(), type: request.resourceType(), bytes: sizes.responseBodySize + sizes.responseHeadersSize, ms: timing.responseEnd > 0 ? Math.round(timing.responseEnd) : 0, status });
    } catch {
      // The page closed first: not counted
    }
  };
  const onFailed = () => (failed++, pending--);
  page.on('request', onRequest);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFailed);
  try {
    await page.goto(url, { waitUntil: 'load', timeout: options.timeoutMs ?? 45_000 });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await page.waitForTimeout(options.settleMs ?? 1500);
    // Requests started late (after a timer or a script) are still part of the page: wait for them, up to 10 s
    for (let waited = 0; pending > 0 && waited < 10_000; waited += 100) await page.waitForTimeout(100);
    const raw: Raw = await page.evaluate(() => {
      const data = (window as any).__twPerf ?? { lcp: 0, fcp: 0, shifts: [], longTasks: [] };
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      return { ...data, ttfb: nav ? nav.responseStart : 0, domContentLoaded: nav ? nav.domContentLoadedEventEnd : 0, load: nav ? nav.loadEventEnd : 0 };
    });
    // Let the last requestfinished handlers record their sizes
    await page.waitForTimeout(100);
    const fcp = Math.round(raw.fcp);
    return {
      url: page.url(),
      device,
      lcp: Math.round(raw.lcp || raw.fcp),
      cls: clsFromShifts(raw.shifts),
      tbt: tbtFromTasks(raw.longTasks, fcp),
      fcp,
      ttfb: Math.round(raw.ttfb),
      domContentLoaded: Math.round(raw.domContentLoaded),
      load: Math.round(raw.load),
      pageWeight: requests.reduce((sum, r) => sum + r.bytes, 0),
      jsWeight: requests.filter((r) => r.type === 'script').reduce((sum, r) => sum + r.bytes, 0),
      requests: requests.length,
      failedRequests: failed,
      slowRequests: requests
        .filter((r) => r.ms >= slowMs)
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 10)
        .map(({ url, type, ms, status }) => ({ url, type, ms, ...(status && { status }) })),
      biggest: [...requests]
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 5)
        .map(({ url, type, bytes }) => ({ url, type, bytes })),
      runs: 1,
    };
  } finally {
    page.off('request', onRequest);
    page.off('requestfinished', onFinished);
    page.off('requestfailed', onFailed);
  }
}

/** The middle visit of several, metric by metric, so one slow visit does not decide the result. */
export function median(visits: PageMetrics[]): PageMetrics {
  if (visits.length === 1) return visits[0];
  const mid = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const m = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
  };
  const pick = (key: keyof PageMetrics) => mid(visits.map((v) => v[key] as number));
  const typical = visits.reduce((best, v) => (Math.abs(v.lcp - pick('lcp')) < Math.abs(best.lcp - pick('lcp')) ? v : best));
  return {
    ...typical,
    lcp: Math.round(pick('lcp')),
    cls: Math.round(pick('cls') * 1000) / 1000,
    tbt: Math.round(pick('tbt')),
    fcp: Math.round(pick('fcp')),
    ttfb: Math.round(pick('ttfb')),
    domContentLoaded: Math.round(pick('domContentLoaded')),
    load: Math.round(pick('load')),
    pageWeight: Math.round(pick('pageWeight')),
    jsWeight: Math.round(pick('jsWeight')),
    requests: Math.round(pick('requests')),
    failedRequests: Math.round(pick('failedRequests')),
    runs: visits.length,
  };
}

// ---------------------------------------------------------------- budgets

export type Budget = {
  lcp?: number;
  cls?: number;
  tbt?: number;
  fcp?: number;
  ttfb?: number;
  load?: number;
  /** Kilobytes */
  pageWeightKb?: number;
  jsWeightKb?: number;
  requests?: number;
  slowRequestMs?: number;
};

export type Budgets = Budget & { pages?: Record<string, Budget> };

/** "Good" and "poor" limits from Google's Core Web Vitals and Lighthouse. Between them is "needs work". */
export const LIMITS: Record<string, { label: string; good: number; poor: number; unit: 'ms' | 'score' | 'kb' | 'count' }> = {
  lcp: { label: 'Largest Contentful Paint (LCP)', good: 2500, poor: 4000, unit: 'ms' },
  cls: { label: 'Cumulative Layout Shift (CLS)', good: 0.1, poor: 0.25, unit: 'score' },
  tbt: { label: 'Total Blocking Time (TBT, stands in for INP)', good: 200, poor: 600, unit: 'ms' },
  fcp: { label: 'First Contentful Paint (FCP)', good: 1800, poor: 3000, unit: 'ms' },
  ttfb: { label: 'Time To First Byte (TTFB)', good: 800, poor: 1800, unit: 'ms' },
  load: { label: 'Page load', good: 3000, poor: 6000, unit: 'ms' },
  pageWeightKb: { label: 'Page weight', good: 1600, poor: 4000, unit: 'kb' },
  jsWeightKb: { label: 'JavaScript', good: 500, poor: 1000, unit: 'kb' },
  requests: { label: 'Requests', good: 80, poor: 150, unit: 'count' },
};

export type Check = {
  metric: keyof typeof LIMITS;
  label: string;
  value: number;
  unit: string;
  rating: Rating;
  /** fail = poor, or over a budget you set. warn = needs work. pass = good */
  status: 'pass' | 'warn' | 'fail';
  limit: string;
  detail: string;
};

const valueOf = (m: PageMetrics, metric: string) => (metric === 'pageWeightKb' ? m.pageWeight / 1024 : metric === 'jsWeightKb' ? m.jsWeight / 1024 : (m as any)[metric]);
export const show = (value: number, unit: string) => (unit === 'ms' ? (value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`) : unit === 'kb' ? (value >= 1024 ? `${(value / 1024).toFixed(1)} MB` : value >= 1 ? `${Math.round(value)} KB` : `${Math.round(value * 1024)} B`) : unit === 'score' ? value.toFixed(3) : String(Math.round(value)));

/** Rates each metric. A budget you set wins over the default limits: over it is a fail. */
export function checkBudgets(metrics: PageMetrics, budgets: Budgets = {}, pagePath?: string): Check[] {
  const own: Budget = { ...stripPages(budgets), ...(pagePath ? budgets.pages?.[pagePath] : undefined) };
  return Object.entries(LIMITS).map(([metric, limit]) => {
    const value = valueOf(metrics, metric);
    const rating: Rating = value <= limit.good ? 'good' : value <= limit.poor ? 'needs-work' : 'poor';
    const budget = own[metric as keyof Budget];
    let status: Check['status'] = rating === 'good' ? 'pass' : rating === 'needs-work' ? 'warn' : 'fail';
    let text = `good ≤ ${show(limit.good, limit.unit)}, poor > ${show(limit.poor, limit.unit)}`;
    if (typeof budget === 'number') {
      status = value <= budget ? (rating === 'poor' ? 'warn' : 'pass') : 'fail';
      text = `your budget ≤ ${show(budget, limit.unit)}`;
    }
    const detail = `${limit.label}: ${show(value, limit.unit)} (${text})`;
    return { metric: metric as Check['metric'], label: limit.label, value: Math.round(value * 1000) / 1000, unit: limit.unit, rating, status, limit: text, detail };
  });
}

const stripPages = (budgets: Budgets): Budget => {
  const { pages, ...rest } = budgets;
  return rest;
};

/** perf.budget.json in the project, if there is one. */
export function loadBudgets(projectDir = process.cwd()): Budgets {
  const file = path.join(projectDir, 'perf.budget.json');
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`perf.budget.json is not valid JSON: ${(error as Error).message}`);
  }
}

/** Measures one page several times in fresh browser windows (no cache), and returns the median visit. */
export async function measureVisits(browser: Browser, url: string, options: MeasureOptions & { runs?: number } = {}): Promise<PageMetrics> {
  const device = options.device ?? 'desktop';
  const visits: PageMetrics[] = [];
  for (let i = 0; i < Math.max(1, options.runs ?? 3); i++) {
    const context = await browser.newContext(device === 'mobile' ? { viewport: MOBILE.viewport, deviceScaleFactor: MOBILE.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: MOBILE.userAgent } : { viewport: DESKTOP.viewport });
    try {
      visits.push(await measurePage(await context.newPage(), url, options));
    } finally {
      await context.close();
    }
  }
  return median(visits);
}
