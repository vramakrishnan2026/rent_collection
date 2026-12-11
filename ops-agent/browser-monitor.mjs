import { chromium } from 'playwright';
import { appendFile } from 'node:fs/promises';

let base = process.env.APP_URL || 'https://rent-collection.kvinay14.workers.dev';
if (base.endsWith('/')) base = base.slice(0, -1);
const pin = process.env.RENT_OPS_VISITOR_PIN || '';
const maxReadyMs = Number(process.env.MAX_APP_READY_MS || 10000);
const maxRouteMs = Number(process.env.MAX_ROUTE_MS || 6000);
const report = { project: 'rent_collection', checked_at: new Date().toISOString(), status: 'running', checks: [], navigation: [], api: { requests: 0, failures: [] }, browser_errors: [] };

function addCheck(name, ok, detail) {
  report.checks.push({ name, ok, detail: detail || '' });
}
async function finish() {
  console.log(JSON.stringify(report, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    let md = '### Rent Collection browser journey\n\n- Status: **' + report.status + '**\n\n';
    if (report.navigation.length) {
      md += '| Screen | Time | Result |\n|---|---:|---|\n';
      for (const n of report.navigation) md += '|' + n.screen + '|' + n.duration_ms + ' ms|' + (n.ok ? 'Passed' : 'Failed') + '|\n';
      md += '\n';
    }
    for (const c of report.checks) md += '- ' + (c.ok ? 'PASS' : 'FAIL') + ': ' + c.name + (c.detail ? ' — ' + c.detail : '') + '\n';
    await appendFile(process.env.GITHUB_STEP_SUMMARY, md);
  }
}
if (!pin) {
  report.status = 'awaiting-secret';
  addCheck('authenticated browser journey', true, 'Skipped: add repository secret RENT_OPS_VISITOR_PIN.');
  await finish();
  process.exit(0);
}
if (!/^[0-9]{8}$/.test(pin)) {
  report.status = 'failed';
  addCheck('visitor PIN format', false, 'RENT_OPS_VISITOR_PIN must contain exactly eight digits.');
  await finish();
  process.exit(1);
}

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const apiStarted = new Map();
  page.on('pageerror', error => report.browser_errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === base && url.pathname.startsWith('/api/')) {
      report.api.requests += 1;
      apiStarted.set(request, Date.now());
    }
  });
  page.on('response', response => {
    const request = response.request();
    const url = new URL(response.url());
    if (url.origin !== base || !url.pathname.startsWith('/api/')) return;
    apiStarted.delete(request);
    if (response.status() >= 400) report.api.failures.push(request.method() + ' ' + url.pathname + ': HTTP ' + response.status());
  });
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    if (url.origin === base && url.pathname.startsWith('/api/')) report.api.failures.push(request.method() + ' ' + url.pathname + ': request failed');
  });

  const start = Date.now();
  const login = await page.goto(base + '/auth/login', { waitUntil: 'domcontentloaded', timeout: 20000 });
  addCheck('public sign-in page', !!login && login.status() === 200, 'HTTP ' + (login ? login.status() : 'no response'));
  const pinInput = page.locator('form.pin input[name="pin"]');
  if (await pinInput.count() === 0) throw new Error('Visitor PIN sign-in is not enabled in the deployed app; the PIN form is absent.');
  await pinInput.fill(pin);
  await Promise.all([
    page.waitForURL(url => url.origin === base && url.pathname === '/', { timeout: 20000 }),
    page.locator('form.pin button[type="submit"]').click()
  ]);
  await page.waitForSelector('header.top h1', { timeout: 20000 });
  await page.waitForFunction(() => {
    const h = document.querySelector('header.top h1');
    return h && h.textContent.trim().startsWith('Dashboard');
  });
  const ready = Date.now() - start;
  addCheck('visitor PIN sign-in and dashboard load', ready <= maxReadyMs, ready + ' ms; budget ' + maxReadyMs + ' ms');

  const identity = await page.evaluate(async () => {
    const r = await fetch('/api/me', { cache: 'no-store' });
    return { status: r.status, body: await r.json() };
  });
  addCheck('visitor session is read-only', identity.status === 200 && identity.body.viewOnly === true && identity.body.role === 'owner',
    'role=' + identity.body.role + ', viewOnly=' + identity.body.viewOnly);
  addCheck('read-only banner visible', await page.locator('main.wrap .banner').filter({ hasText: 'View only' }).count() === 1, '');

  async function visit(route, heading) {
    const link = page.locator('nav.tabs a[href="#/' + route + '"]');
    if (await link.count() === 0) {
      report.navigation.push({ screen: route, duration_ms: 0, ok: false });
      return;
    }
    const t = Date.now();
    await link.click();
    await page.waitForFunction(prefix => {
      const h = document.querySelector('header.top h1');
      return h && h.textContent.trim().startsWith(prefix);
    }, heading, { timeout: 20000 });
    const ms = Date.now() - t;
    report.navigation.push({ screen: route, duration_ms: ms, ok: ms <= maxRouteMs });
  }

  await visit('units', 'Units');
  const tiles = page.locator('a.tile');
  const count = await tiles.count();
  addCheck('Units screen renders units', count > 0, count + ' unit tiles');
  if (count > 0) {
    const t = Date.now();
    await tiles.first().click();
    await page.waitForURL(url => url.hash.startsWith('#/unit/'), { timeout: 15000 });
    await page.waitForFunction(() => {
      const h = document.querySelector('header.top h1');
      return h && h.textContent.trim() !== 'Units';
    }, null, { timeout: 20000 });
    const ms = Date.now() - t;
    report.navigation.push({ screen: 'unit detail', duration_ms: ms, ok: ms <= maxRouteMs });
  }
  await visit('payments', 'Payments');
  await visit('send', 'Send rent links');
  await visit('menu', 'Settings');
  addCheck('Settings sections rendered',
    await page.locator('h2').filter({ hasText: 'Razorpay' }).count() === 1 &&
    await page.locator('h2').filter({ hasText: 'Google Drive' }).count() === 1, '');
  addCheck('no API HTTP errors', report.api.failures.length === 0, report.api.failures.join('; '));
  addCheck('no uncaught browser errors', report.browser_errors.length === 0, report.browser_errors.join('; '));
  report.status = report.checks.every(c => c.ok) && report.navigation.every(n => n.ok) ? 'passed' : 'failed';
  await finish();
  if (report.status !== 'passed') process.exitCode = 1;
  await context.close();
} catch (error) {
  report.status = 'failed';
  addCheck('browser journey', false, error.message);
  await finish();
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
}
