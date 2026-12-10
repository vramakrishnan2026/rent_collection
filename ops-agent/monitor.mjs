const base = (process.env.APP_URL || 'https://rent-collection.kvinay14.workers.dev').replace(/\/$/, '');
const timeoutMs = 12_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, redirect = 'follow') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(base + path, {
      method: 'GET',
      redirect,
      signal: controller.signal,
      headers: { 'user-agent': 'rent-collection-ops-monitor/0.1' },
    });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

async function retry(label, check) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const result = await check();
      return { check: label, ok: true, attempts: attempt, ...result };
    } catch (error) {
      lastError = error;
      if (attempt < 3) await sleep(attempt * 1500);
    }
  }
  return { check: label, ok: false, attempts: 3, error: String(lastError?.message || lastError) };
}

const checks = [];
checks.push(await retry('login-page', async () => {
  const started = Date.now();
  const response = await request('/auth/login');
  const body = await response.text();
  if (response.status !== 200) throw new Error('Expected HTTP 200, received ' + response.status);
  if (!body.includes('Sign in with Google')) throw new Error('Expected Google sign-in page marker was not found');
  return { status: response.status, duration_ms: Date.now() - started };
}));

checks.push(await retry('unauthenticated-home-redirect', async () => {
  const started = Date.now();
  const response = await request('/', 'manual');
  const location = response.headers.get('location') || '';
  if (![301, 302, 303, 307, 308].includes(response.status)) {
    throw new Error('Expected a redirect to sign-in, received HTTP ' + response.status);
  }
  if (!location.includes('/auth/login')) throw new Error('Redirect did not point to /auth/login');
  return { status: response.status, location, duration_ms: Date.now() - started };
}));

const report = {
  project: 'rent_collection',
  checked_at: new Date().toISOString(),
  base_url: base,
  ok: checks.every((check) => check.ok),
  checks,
};
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exitCode = 1;
