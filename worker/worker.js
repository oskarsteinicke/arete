// Cloudflare Worker — Arete API Proxy (Gemini + OAuth + Health + Stripe)
// Deploy: npx wrangler deploy
// Secrets needed:
//   GEMINI_KEY            — Google Gemini API key
//   GROQ_KEY              — Groq API key (free tier, fallback for diet AI)
//   HEALTH_TOKEN          — Bearer token for Apple Health Shortcut
//   GOOGLE_CLIENT_ID      — Google OAuth client ID
//   GOOGLE_SECRET         — Google OAuth client secret
//   STRAVA_CLIENT_ID      — Strava OAuth client ID
//   STRAVA_SECRET         — Strava OAuth client secret
//   FITBIT_CLIENT_ID      — Fitbit OAuth client ID
//   FITBIT_SECRET         — Fitbit OAuth client secret
//   WHOOP_CLIENT_ID       — Whoop OAuth client ID
//   WHOOP_SECRET          — Whoop OAuth client secret
//   STRIPE_SECRET_KEY     — Stripe secret key (sk_live_… or sk_test_…)
//   STRIPE_WEBHOOK_SECRET — Stripe webhook signing secret (whsec_…)
//   STRIPE_PRICE_MONTHLY  — Stripe price ID for $7.99/mo Premium
//   STRIPE_PRICE_YEARLY   — Stripe price ID for $59/yr Premium
//   SUPABASE_SERVICE_KEY  — Supabase service_role key (updates user plan metadata)
//   RESEND_API_KEY        — Resend API key (sends the welcome email)
//   WELCOME_FROM          — welcome email sender, domain verified in Resend
//   WELCOME_REPLY_TO      — optional reply-to for the welcome email

//   VAPID_PRIVATE_JWK     — Web push signing key (JWK). Set via: wrangler secret put VAPID_PRIVATE_JWK
//   VAPID_PUBLIC_KEY      — Web push public key, must match VAPID_PUBLIC_KEY in app.js

//   HEALTH_KV             — KV namespace for Apple Health data and push subscriptions

const ALLOWED_ORIGINS = [
  'https://get-arete.com',
  'https://www.get-arete.com',
  'https://oskarsteinicke.github.io',
  // The store builds. Their pages are served from inside the app, at these
  // addresses, so without them the web view throws away every answer this
  // worker gives: the coach, the meal scan and account deletion all failed
  // in the iPhone build while working on the website.
  'capacitor://localhost',   // iOS
  'https://localhost',       // Android
  'http://localhost:3000',
  'http://localhost:8080',
  'http://127.0.0.1:5500'
];

const MODEL = 'gemini-2.5-flash';
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// ── The coach is not a doctor ─────────────────────────────────────────────
// coach.js tells the coach this, but only since v245 (Nov 16). The iPhone app
// that went live on Nov 30 is build 1, made the day before, and a store app
// cannot change until its update is approved. Every request that speaks as
// the coach comes through here, so the rule is added here too: for that
// build, and for any copy of the web app a phone has kept from before.
//
// Only coach requests are touched: the chat, the daily focus line and the
// weekly review all open with COACH_MARK. Meal scans, Log anything and the
// program builder pass through byte for byte. A request that already carries
// the rule is left alone. Keep MEDICAL_RULE word for word the same as the
// line in coach.js (tests/coachrule.test.js checks).
const COACH_MARK = 'You are Arete Coach';
const MEDICAL_RULE = 'You are not a doctor. For pain, an injury, illness, a medical condition, medication or disordered eating, say that in one sentence and send them to a doctor or physio; never diagnose, treat or prescribe. Chest pain, fainting, trouble breathing or thoughts of harming themselves: tell them to get urgent help now (their emergency number) and coach nothing else. You can still say to rest the painful area and train around it.';

const _texts = parts => (Array.isArray(parts) ? parts : []).map(p => (p && typeof p.text === 'string') ? p.text : '').join('\n');

// bodyText: the request as the app sent it. kind: 'gemini' or 'groq'.
// Returns the text to forward: the same text unless a rule had to be added.
function withMedicalRule(bodyText, kind) {
  if (typeof bodyText !== 'string' || !bodyText.includes(COACH_MARK)) return bodyText;
  let body;
  try { body = JSON.parse(bodyText); } catch { return bodyText; }
  if (!body || typeof body !== 'object') return bodyText;
  // The coach's own instructions: the system text, or for the daily focus
  // line the prompt it sends as the first message. Whether the rule is there
  // already is read from these alone, so a person typing "you are not a
  // doctor" into the chat cannot switch it off.
  const isCoach = t => t.startsWith(COACH_MARK) || t.includes('\n' + COACH_MARK);
  const hasRule = t => t.includes(MEDICAL_RULE.slice(0, 40));

  if (kind === 'groq') {
    if (!Array.isArray(body.messages)) return bodyText;
    const text = m => (m && typeof m.content === 'string') ? m.content : _texts(m && m.content);
    const first = body.messages.find(m => m && m.role !== 'assistant');
    const sys = body.messages.find(m => m && m.role === 'system' && typeof m.content === 'string');
    const coachText = sys ? sys.content : (first ? text(first) : '');
    if (!isCoach(coachText) || hasRule(coachText)) return bodyText;
    if (sys) sys.content += '\n- ' + MEDICAL_RULE;
    else body.messages.unshift({ role: 'system', content: MEDICAL_RULE });
    return JSON.stringify(body);
  }

  const sysParts = body.systemInstruction && Array.isArray(body.systemInstruction.parts) ? body.systemInstruction.parts : null;
  const firstContent = Array.isArray(body.contents) && body.contents[0] ? _texts(body.contents[0].parts) : '';
  const coachText = sysParts ? _texts(sysParts) : firstContent;
  if (!isCoach(coachText) || hasRule(coachText)) return bodyText;
  if (sysParts) sysParts.push({ text: '- ' + MEDICAL_RULE });
  else body.systemInstruction = { parts: [{ text: MEDICAL_RULE }] };
  return JSON.stringify(body);
}

function cors(origin) {
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

function jsonResponse(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors(origin) }
  });
}

// OAuth service configs
function getOAuthConfig(service, env) {
  const configs = {
    googlefit: {
      tokenUrl: 'https://oauth2.googleapis.com/token',
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_SECRET
    },
    strava: {
      tokenUrl: 'https://www.strava.com/oauth/token',
      clientId: env.STRAVA_CLIENT_ID,
      clientSecret: env.STRAVA_SECRET
    },
    fitbit: {
      tokenUrl: 'https://api.fitbit.com/oauth2/token',
      clientId: env.FITBIT_CLIENT_ID,
      clientSecret: env.FITBIT_SECRET
    },
    whoop: {
      tokenUrl: 'https://api.prod.whoop.com/oauth/oauth2/token',
      clientId: env.WHOOP_CLIENT_ID,
      clientSecret: env.WHOOP_SECRET
    }
  };
  return configs[service] || null;
}

// Trades a provider's sign-in code for tokens. Shared by the website's own
// sign-in and the one started in the iPhone and Android apps.
async function exchangeOAuthCode(service, code, redirect_uri, env) {
  const cfg = getOAuthConfig(service, env);
  if (!cfg) return { status: 400, error: 'Unknown service' };
  if (!cfg.clientId || !cfg.clientSecret) return { status: 400, error: `${service} not configured` };

  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret
  });

  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };

  // Fitbit requires Basic auth header
  if (service === 'fitbit') {
    headers['Authorization'] = 'Basic ' + btoa(cfg.clientId + ':' + cfg.clientSecret);
  }

  const res = await fetch(cfg.tokenUrl, { method: 'POST', headers, body: params.toString() });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) return { status: res.status, error: data.error_description || data.error || 'Token exchange failed' };

  // Normalize response
  const result = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000,
    token_type: data.token_type || 'Bearer'
  };

  // Strava includes athlete info
  if (data.athlete) result.athlete = { id: data.athlete.id, firstname: data.athlete.firstname };
  // What was granted, so the app knows what it may ask for (a Whoop connection
  // made before read:cycles was requested cannot read whole days).
  if (typeof data.scope === 'string') result.scope = data.scope.slice(0, 500);

  return { status: 200, result };
}

async function handleOAuthExchange(body, env, origin) {
  const { service, code, redirect_uri } = body;
  const r = await exchangeOAuthCode(service, code, redirect_uri, env);
  return r.result ? jsonResponse(r.result, 200, origin) : jsonResponse({ error: r.error }, r.status, origin);
}

// ── Sign-in from the iPhone and Android apps ──
// The provider sends people back to https://get-arete.com/ in a browser sheet,
// not into the app. That page hands the code here, and the tokens wait in KV
// for ten minutes under the sign-in's state. Only the app can collect them:
// the state ends in the SHA-256 of a secret the app made and never sent out.
// So the address that reopens the app carries nothing worth stealing.
const NATIVE_STATE = /^n_(whoop|strava|googlefit|fitbit)_([a-f0-9]{64})$/;
const NATIVE_REDIRECT = 'https://get-arete.com/';

async function sha256hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function handleNativeExchange(body, env, origin) {
  const { code, state } = body || {};
  const m = NATIVE_STATE.exec(state || '');
  if (!m || typeof code !== 'string' || !code || code.length > 2048) return jsonResponse({ error: 'Bad request' }, 400, origin);
  const service = m[1];
  const r = await exchangeOAuthCode(service, code, NATIVE_REDIRECT, env);
  if (!r.result) return jsonResponse({ error: r.error }, r.status, origin);
  await env.HEALTH_KV.put('oauth:' + state, JSON.stringify({ service, token: r.result }), { expirationTtl: 600 });
  return jsonResponse({ ok: true, service }, 200, origin);
}

async function handleNativeClaim(body, env, origin) {
  const { state, verifier } = body || {};
  const m = NATIVE_STATE.exec(state || '');
  if (!m || typeof verifier !== 'string' || !/^[a-f0-9]{64}$/.test(verifier)) return jsonResponse({ error: 'Bad request' }, 400, origin);
  if (await sha256hex(verifier) !== m[2]) return jsonResponse({ error: 'Not yours' }, 403, origin);
  const key = 'oauth:' + state;
  const v = await env.HEALTH_KV.get(key);
  if (!v) return jsonResponse({ error: 'Not ready' }, 404, origin);
  await env.HEALTH_KV.delete(key);
  return jsonResponse(JSON.parse(v), 200, origin);
}

async function handleOAuthRefresh(body, env, origin) {
  const { service, refresh_token } = body;
  const cfg = getOAuthConfig(service, env);
  if (!cfg) return jsonResponse({ error: 'Unknown service' }, 400, origin);
  if (!cfg.clientId || !cfg.clientSecret) return jsonResponse({ error: `${service} not configured` }, 400, origin);

  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret
  });
  // Whoop's refresh request carries the offline scope again.
  if (service === 'whoop') params.set('scope', 'offline');

  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (service === 'fitbit') {
    headers['Authorization'] = 'Basic ' + btoa(cfg.clientId + ':' + cfg.clientSecret);
  }

  const res = await fetch(cfg.tokenUrl, { method: 'POST', headers, body: params.toString() });
  const data = await res.json();

  if (!res.ok) return jsonResponse({ error: data.error_description || data.error || 'Refresh failed' }, res.status, origin);

  return jsonResponse({
    access_token: data.access_token,
    refresh_token: data.refresh_token || refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000
  }, 200, origin);
}

async function handleHealth(request, env, origin) {
  if (!env.HEALTH_TOKEN) return jsonResponse({ error: 'Health not configured' }, 500, origin);
  if (!env.HEALTH_KV) return jsonResponse({ error: 'KV not bound' }, 500, origin);

  const auth = (request.headers.get('Authorization') || '').replace('Bearer ', '');
  if (auth !== env.HEALTH_TOKEN) return jsonResponse({ error: 'Unauthorized' }, 401, origin);

  if (request.method === 'POST') {
    const body = await request.json();
    const date = body.date;
    if (!date) return jsonResponse({ error: 'Missing date' }, 400, origin);
    await env.HEALTH_KV.put(`health:${date}`, JSON.stringify(body), { expirationTtl: 30 * 86400 });
    return jsonResponse({ ok: true, date }, 200, origin);
  }

  if (request.method === 'GET') {
    const days = parseInt(new URL(request.url).searchParams.get('days') || '7');
    const results = {};
    const now = new Date();
    for (let i = 0; i < days; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      const val = await env.HEALTH_KV.get(`health:${key}`);
      if (val) results[key] = JSON.parse(val);
    }
    return jsonResponse(results, 200, origin);
  }

  return jsonResponse({ error: 'Method not allowed' }, 405, origin);
}

// ── STRIPE ──────────────────────────────────────────────────────────────────
const STRIPE_API = 'https://api.stripe.com/v1';
const SUPABASE_URL = 'https://socflncohsenjptgkkax.supabase.co';

// Whether Arete may charge anyone. Fail-closed: absent or anything other than
// "true" means no. The client has its own switch, but a client-side flag is
// forgeable — this is the one that actually prevents a charge, because without
// it no Stripe session is ever created and there is nothing to pay.
//
// Set with: npx wrangler secret put PAYWALL_ENABLED   (value: true)
function paywallEnabled(env) {
  return String(env.PAYWALL_ENABLED || '').toLowerCase() === 'true';
}

async function stripeRequest(path, params, env) {
  const res = await fetch(`${STRIPE_API}${path}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
  });
  return res.json();
}

// Update Supabase user metadata (requires service_role key). Merges fields.
async function updateUserMeta(userId, meta, env) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${userId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_KEY}`,
      'apikey': env.SUPABASE_SERVICE_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ user_metadata: meta }),
  });
  return res.ok;
}

// ── AI ABUSE GUARD ────────────────────────────────────────────────────────
// The AI proxy has to stay open: Arete works without an account, so guests use
// the coach and the food scanner. That also means anyone who learns this URL
// can spend the Gemini key — CORS does not stop a non-browser client. Limit by
// IP instead of authenticating.
//
// KV is eventually consistent so the count is approximate, which is fine: the
// job is to stop a script hammering the endpoint, not to be exact. Fails open,
// because a storage hiccup must never take the coach down for real users.
const AI_LIMIT_PER_HOUR = 40;

async function aiRateLimited(request, env) {
  if (!env.HEALTH_KV) return false;
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!ip) return false;
  const bucket = Math.floor(Date.now() / 3600000);
  const key = `rl:ai:${bucket}:${ip}`;
  try {
    const n = parseInt(await env.HEALTH_KV.get(key) || '0', 10) || 0;
    if (n >= AI_LIMIT_PER_HOUR) return true;
    await env.HEALTH_KV.put(key, String(n + 1), { expirationTtl: 7200 });
  } catch { return false; }
  return false;
}

// ── WEB PUSH ──────────────────────────────────────────────────────────────
// Reminders for the installed web app. Pushes carry no payload, so only VAPID
// auth is needed and the RFC 8291 encryption step is skipped entirely; the
// service worker writes the wording locally. Nothing about a person's habits
// or meals passes through Apple's or Google's push service.
//
// Subscriptions live in HEALTH_KV under a `push:` prefix, reusing the existing
// namespace so no new binding has to be provisioned.
// Defaults only. Each subscription carries its own times, set by the person it
// belongs to; these apply to anyone who subscribed before that existed.
const PUSH_SLOTS = ['07:30', '12:30', '20:30'];

function parseSlots(slots) {
  const list = (Array.isArray(slots) ? slots : [])
    .filter(v => typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v))
    .map(v => { const [h, m] = v.split(':').map(Number); return { s: v, min: h * 60 + m }; })
    .filter(x => x.min >= 0 && x.min < 1440);
  // De-duplicate, since two identical times would fight over one `sent` key.
  const seen = new Set();
  return list.filter(x => !seen.has(x.min) && seen.add(x.min)).sort((a, b) => a.min - b.min);
}

function b64urlFromBytes(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Stable, filename-safe key for an endpoint URL
async function pushKeyFor(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return 'push:' + b64urlFromBytes(digest).slice(0, 32);
}

// Signed VAPID header proving the push comes from us. ECDSA P-256 signatures
// from Web Crypto are already raw r||s, which is exactly the JWS ES256 form.
async function vapidAuth(endpoint, env) {
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const key = await crypto.subtle.importKey(
    'jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const enc = new TextEncoder();
  const header = b64urlFromBytes(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64urlFromBytes(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: 'mailto:oskarsteinicke@gmail.com',
  })));
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${payload}`));
  return `vapid t=${header}.${payload}.${b64urlFromBytes(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

async function handlePushSubscribe(body, env, origin) {
  const { endpoint, keys, tzOffset, slots } = body || {};
  if (!endpoint || typeof endpoint !== 'string' || !/^https:\/\//.test(endpoint)) {
    return jsonResponse({ error: 'Invalid endpoint' }, 400, origin);
  }
  if (!env.HEALTH_KV) return jsonResponse({ error: 'Storage not bound' }, 500, origin);
  const k = await pushKeyFor(endpoint);
  const prev = await env.HEALTH_KV.get(k);
  let sent = {};
  try { sent = prev ? (JSON.parse(prev).sent || {}) : {}; } catch {}
  await env.HEALTH_KV.put(k, JSON.stringify({
    endpoint,
    keys: keys || {},
    // Minutes east of UTC. Re-sent on every launch, so DST and travel correct
    // themselves without the server tracking timezone rules.
    tzOffset: Number.isFinite(+tzOffset) ? Math.max(-840, Math.min(840, +tzOffset)) : 0,
    // Re-sent on every launch alongside the timezone, so changing a reminder
    // time takes effect without any separate call.
    slots: parseSlots(slots).map(x => x.s),
    sent,                       // slot -> local date already delivered
    updatedAt: new Date().toISOString(),
  }));
  return jsonResponse({ ok: true }, 200, origin);
}

async function handlePushUnsubscribe(body, env, origin) {
  const { endpoint } = body || {};
  if (!endpoint) return jsonResponse({ error: 'Missing endpoint' }, 400, origin);
  if (!env.HEALTH_KV) return jsonResponse({ error: 'Storage not bound' }, 500, origin);
  await env.HEALTH_KV.delete(await pushKeyFor(endpoint));
  return jsonResponse({ ok: true }, 200, origin);
}

// Which slot, if any, the given local time currently falls in.
//
// The window used to be 30 minutes, which with a cron on the hour and half hour
// gave each slot exactly one chance to land. Miss that single run — a skipped
// cron, a KV hiccup, a throw — and the reminder was gone for the day, despite
// the catch below claiming the next run would retry it. It could not.
//
// A wider window makes that comment true. Double sends are already impossible:
// `sent[slot]` records the local day and is checked before every send. Slots
// are at least five hours apart, so a three hour catch-up never reaches the
// next one.
const PUSH_CATCHUP_MIN = 180;

// How many times an ambiguous rejection must repeat before the subscription is
// dropped. With a 30 minute cron and a 3 hour window, a genuinely stale record
// reaches this inside a single slot.
const PUSH_FAIL_LIMIT = 3;

function slotDueAt(localDate, slots) {
  const list = parseSlots(slots);
  const use = list.length ? list : parseSlots(PUSH_SLOTS);
  const now = localDate.getUTCHours() * 60 + localDate.getUTCMinutes();
  // Catch-up must never reach the following slot. With fixed times three hours
  // apart that could not happen, but people can now put two reminders ninety
  // minutes apart, and the earlier one's window would swallow the later one —
  // it would simply never fire. Cap each window at the gap to the next.
  let due = null;
  for (let i = 0; i < use.length; i++) {
    const next = use[i + 1];
    const gap = next ? next.min - use[i].min : 1440 - use[i].min;
    const delta = now - use[i].min;
    if (delta >= 0 && delta < Math.min(PUSH_CATCHUP_MIN, gap)) due = use[i].s;
  }
  return due;   // the most recent eligible slot, not the first
}

async function sendPush(endpoint, env) {
  return fetch(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': await vapidAuth(endpoint, env),
      'TTL': '3600',
      'Content-Length': '0',
    },
  });
}

// A run that cannot work must say so. Missing VAPID config used to return here
// silently on every single cron tick, so months of reminders went nowhere with
// nothing anywhere to show for it. The breadcrumb is written under a `diag:`
// prefix, never `push:`, or the reminder loop would list it as a subscriber.
async function noteReminderRun(env, summary) {
  try {
    if (env.HEALTH_KV) {
      await env.HEALTH_KV.put('diag:last_reminder_run',
        JSON.stringify({ at: new Date().toISOString(), ...summary }),
        { expirationTtl: 7 * 86400 });
    }
  } catch {}
}

async function runReminders(env) {
  const missing = ['HEALTH_KV', 'VAPID_PRIVATE_JWK', 'VAPID_PUBLIC_KEY'].filter(k => !env[k]);
  if (missing.length) {
    console.error('[reminders] not configured, nothing sent. Missing:', missing.join(', '));
    await noteReminderRun(env, { ok: false, missing });
    return;
  }
  const now = Date.now();
  let seen = 0, sent = 0, pruned = 0, failed = 0;
  // What each push service actually answered, keyed by host and status. Counts
  // alone could not distinguish "Apple rejected the signature" from "the network
  // blipped", which is exactly the question a key rotation raises. The host is
  // safe to record; the rest of the endpoint is a capability URL and is not.
  const statuses = {};
  const noteStatus = (host, code) => {
    const k = `${host} ${code}`;
    if (statuses[k] === undefined && Object.keys(statuses).length >= 20) return;
    statuses[k] = (statuses[k] || 0) + 1;
  };
  let cursor;
  do {
    const page = await env.HEALTH_KV.list({ prefix: 'push:', cursor });
    for (const entry of page.keys) {
      // One unreadable record must not end the run for everybody behind it.
      try {
        const raw = await env.HEALTH_KV.get(entry.name);
        if (!raw) continue;
        let sub;
        try { sub = JSON.parse(raw); } catch { continue; }
        if (!sub.endpoint) continue;
        seen++;

        const local = new Date(now + (sub.tzOffset || 0) * 60000);
        const slot = slotDueAt(local, sub.slots);
        if (!slot) continue;
        const localDay = local.toISOString().slice(0, 10);
        if (sub.sent && sub.sent[slot] === localDay) continue;  // already sent today

        let host = '';
        try { host = new URL(sub.endpoint).host; } catch {}
        const res = await sendPush(sub.endpoint, env);
        noteStatus(host, res.status);
        // 404 and 410 are unambiguous: the push service is telling us the
        // subscription no longer exists. Drop it at once.
        if (res.status === 404 || res.status === 410) {
          await env.HEALTH_KV.delete(entry.name);
          pruned++;
          continue;
        }
        if (res.ok || res.status === 201) {
          sub.sent = sub.sent || {};
          sub.sent[slot] = localDay;
          sub.fails = 0;
          await env.HEALTH_KV.put(entry.name, JSON.stringify(sub));
          sent++;
          continue;
        }
        // 400 and 403 are what Apple returns for a subscription created under
        // a VAPID key we no longer hold — measured, not assumed: after the
        // rotation the stale records came back "web.push.apple.com 400".
        //
        // They are also what a malformed request would return. Pruning on the
        // first one would mean a mistake in our own request format silently
        // unsubscribing every user in a single run, so require the rejection to
        // repeat before acting. A genuinely stale subscription reaches the
        // limit within one slot; a transient or self-inflicted fault shows up
        // in the diagnostics first, with the subscriptions still intact.
        failed++;
        if (res.status === 400 || res.status === 403) {
          sub.fails = (sub.fails || 0) + 1;
          if (sub.fails >= PUSH_FAIL_LIMIT) {
            await env.HEALTH_KV.delete(entry.name);
            pruned++;
          } else {
            await env.HEALTH_KV.put(entry.name, JSON.stringify(sub));
          }
        }
        console.error('[reminders] push rejected', res.status);
      } catch (e) {
        // Genuinely transient now: the window is wide enough that the next run
        // gets another attempt at the same slot.
        failed++;
        noteStatus('threw', (e && e.message ? String(e.message) : 'unknown').slice(0, 40));
        console.error('[reminders] subscriber failed:', e && e.message);
      }
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  await noteReminderRun(env, { ok: true, seen, sent, pruned, failed, statuses });
}

// ── FREE ACCESS ─────────────────────────────────────
// Every account that existed at the cutoff keeps all premium features, free
// and permanently. No Stripe involved: the plan is written straight to user
// metadata, so these users never touch checkout and never appear as customers.
//
// public.founders is the allowlist, seeded once from the SQL editor. This code
// only reads it. That is deliberate — with no insert path here, nothing
// reachable from the internet can widen who has access, so the endpoint below
// cannot grant anything the table does not already say.
//
// Identity comes from the caller's own token and never from the body, the same
// rule account deletion uses. A client cannot claim on another user's behalf.
async function isFounderUser(userId, env) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/founders?user_id=eq.${userId}&select=user_id`,
    {
      headers: {
        'Authorization': `Bearer ${env.SUPABASE_SERVICE_KEY}`,
        'apikey': env.SUPABASE_SERVICE_KEY,
      },
    });
  if (!res.ok) return null;                        // null = could not tell
  const rows = await res.json().catch(() => null);
  return Array.isArray(rows) ? rows.length > 0 : null;
}

async function handleFounderClaim(request, env, origin) {
  if (!env.SUPABASE_SERVICE_KEY) return jsonResponse({ error: 'Not configured' }, 500, origin);
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return jsonResponse({ error: 'Missing token' }, 401, origin);

  const meRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { 'Authorization': `Bearer ${token}`, 'apikey': env.SUPABASE_SERVICE_KEY },
  });
  if (!meRes.ok) return jsonResponse({ error: 'Invalid session' }, 401, origin);
  const me = await meRes.json();
  const userId = me && me.id;
  if (!userId) return jsonResponse({ error: 'Invalid session' }, 401, origin);

  const listed = await isFounderUser(userId, env);
  // Distinguish "not on the list" from "could not reach the list". Answering
  // false on a lookup failure would cache a wrong answer on the device and the
  // user would silently never get their access.
  if (listed === null) return jsonResponse({ error: 'Lookup failed' }, 502, origin);
  if (!listed) return jsonResponse({ ok: true, founder: false }, 200, origin);

  // Spread the existing metadata so anything already on the account survives.
  const meta = { ...(me.user_metadata || {}), plan: 'premium', founder: true };
  if (!(await updateUserMeta(userId, meta, env))) {
    return jsonResponse({ error: 'Could not grant' }, 502, origin);
  }
  return jsonResponse({ ok: true, founder: true }, 200, origin);
}

// ── ACCOUNT DELETION ──────────────────────────────────────────────────────
// Apple requires in-app account deletion for any app that offers sign-up
// (App Store guideline 5.1.1(v)), and GDPR erasure needs it regardless.
// Removing an auth user needs the service_role key, which must never reach the
// client, so it happens here.
//
// Identity is taken from the caller's own access token, never from the request
// body — the token is exchanged for a user id at Supabase, and only that id is
// ever deleted. A stolen or forged token simply fails that exchange.
async function handleAccountDelete(request, env, origin) {
  if (!env.SUPABASE_SERVICE_KEY) {
    return jsonResponse({ error: 'Not configured' }, 500, origin);
  }
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return jsonResponse({ error: 'Missing token' }, 401, origin);

  // Resolve the token to a user. This is the authorisation check.
  const meRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { 'Authorization': `Bearer ${token}`, 'apikey': env.SUPABASE_SERVICE_KEY },
  });
  if (!meRes.ok) return jsonResponse({ error: 'Invalid session' }, 401, origin);
  const me = await meRes.json();
  const userId = me && me.id;
  if (!userId) return jsonResponse({ error: 'Invalid session' }, 401, origin);

  const admin = {
    'Authorization': `Bearer ${env.SUPABASE_SERVICE_KEY}`,
    'apikey': env.SUPABASE_SERVICE_KEY,
    'Content-Type': 'application/json',
  };
  const failed = [];

  // Cancel any live subscription FIRST. Only the customer id is stored, so the
  // subscriptions have to be looked up from it. This deliberately fails closed:
  // deleting the login while a subscription still bills would leave someone
  // paying with no way to sign in and stop it.
  try {
    const customer = me.user_metadata && me.user_metadata.stripe_customer;
    if (customer && env.STRIPE_SECRET_KEY) {
      const listRes = await fetch(
        `${STRIPE_API}/subscriptions?customer=${encodeURIComponent(customer)}&status=all&limit=20`,
        { headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` } });
      const list = await listRes.json();
      if (!listRes.ok) throw new Error('list failed');
      const live = (list.data || []).filter(s =>
        s.status === 'active' || s.status === 'trialing' || s.status === 'past_due');
      for (const s of live) {
        const c = await fetch(`${STRIPE_API}/subscriptions/${s.id}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` },
        });
        if (!c.ok) throw new Error('cancel failed');
      }
    }
  } catch (e) {
    return jsonResponse({
      error: 'Could not cancel your subscription, so nothing was deleted. Please try again, or cancel your subscription first.',
    }, 502, origin);
  }

  // Synced app data, then leaderboard membership, then the account itself.
  // Data first: if anything fails we stop rather than orphan rows behind a
  // deleted login that nobody can authenticate as to retry.
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/hvi_data?user_id=eq.${userId}`,
      { method: 'DELETE', headers: admin });
    if (!r.ok) failed.push('data');
  } catch (e) { failed.push('data'); }

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/leaderboard_members?user_id=eq.${userId}`,
      { method: 'DELETE', headers: admin });
    if (!r.ok) failed.push('leaderboard');
  } catch (e) { failed.push('leaderboard'); }

  if (failed.length) {
    return jsonResponse({ error: 'Could not remove all data', failed }, 500, origin);
  }

  const del = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${userId}`,
    { method: 'DELETE', headers: admin });
  if (!del.ok) {
    const detail = await del.text().catch(() => '');
    return jsonResponse({ error: 'Could not delete account', detail: detail.slice(0, 200) }, 500, origin);
  }

  return jsonResponse({ ok: true }, 200, origin);
}

// Create Stripe Checkout session (single Premium tier, monthly or yearly)
async function handleCheckout(body, env, origin) {
  const { user_id, email, billing } = body;
  if (!user_id || !email) return jsonResponse({ error: 'Missing user_id or email' }, 400, origin);
  if (!env.STRIPE_SECRET_KEY) return jsonResponse({ error: 'Stripe not configured' }, 500, origin);

  const priceId = billing === 'monthly' ? env.STRIPE_PRICE_MONTHLY : env.STRIPE_PRICE_YEARLY;
  if (!priceId) return jsonResponse({ error: `Price not configured for billing: ${billing}` }, 500, origin);

  const session = await stripeRequest('/checkout/sessions', {
    mode: 'subscription',
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    success_url: 'https://get-arete.com/?upgrade=success',
    cancel_url: 'https://get-arete.com/?upgrade=cancel',
    customer_email: email,
    'metadata[user_id]': user_id,
    'metadata[plan]': 'premium',
    'subscription_data[metadata][user_id]': user_id,
    'subscription_data[metadata][plan]': 'premium',
  }, env);

  if (session.error) return jsonResponse({ error: session.error.message }, 400, origin);
  return jsonResponse({ url: session.url }, 200, origin);
}

// Create Stripe Customer Portal session (manage / cancel subscription)
async function handlePortal(body, env, origin) {
  const { customer_id } = body;
  if (!customer_id) return jsonResponse({ error: 'Missing customer_id' }, 400, origin);
  const session = await stripeRequest('/billing_portal/sessions', {
    customer: customer_id,
    return_url: 'https://get-arete.com/',
  }, env);
  if (session.error) return jsonResponse({ error: session.error.message }, 400, origin);
  return jsonResponse({ url: session.url }, 200, origin);
}

// Verify Stripe webhook signature (HMAC-SHA256)
async function verifyStripeSignature(payload, sigHeader, secret) {
  const parts = {};
  for (const item of (sigHeader || '').split(',')) {
    const [k, v] = item.split('=');
    parts[k] = v;
  }
  const timestamp = parts['t'], sig = parts['v1'];
  if (!timestamp || !sig) return false;
  if (Math.abs(Date.now() / 1000 - parseInt(timestamp)) > 300) return false;
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const expected = Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, '0')).join('');
  return expected === sig;
}

async function handleStripeWebhook(request, env) {
  if (!env.STRIPE_WEBHOOK_SECRET || !env.SUPABASE_SERVICE_KEY) {
    return new Response('Webhook not configured', { status: 500 });
  }
  const payload = await request.text();
  const sig = request.headers.get('stripe-signature');
  if (!(await verifyStripeSignature(payload, sig, env.STRIPE_WEBHOOK_SECRET))) {
    return new Response('Invalid signature', { status: 401 });
  }
  const event = JSON.parse(payload);

  switch (event.type) {
    case 'checkout.session.completed': {
      const s = event.data.object;
      const userId = s.metadata?.user_id;
      if (userId) await updateUserMeta(userId, { plan: 'premium', stripe_customer: s.customer || null }, env);
      break;
    }
    case 'customer.subscription.updated': {
      const sub = event.data.object;
      const userId = sub.metadata?.user_id;
      if (userId && (sub.status === 'active' || sub.status === 'trialing')) {
        await updateUserMeta(userId, { plan: 'premium', stripe_customer: sub.customer || null }, env);
      } else if (userId && (sub.status === 'canceled' || sub.status === 'unpaid')) {
        await updateUserMeta(userId, { plan: 'free' }, env);
      }
      break;
    }
    case 'customer.subscription.deleted': {
      const sub = event.data.object;
      const userId = sub.metadata?.user_id;
      if (userId) await updateUserMeta(userId, { plan: 'free' }, env);
      break;
    }
  }
  return new Response('ok', { status: 200 });
}

// ── WELCOME EMAIL ─────────────────────────────────────────────────────────
// The welcome email used to go through an n8n Cloud workflow. That workspace
// went inactive when its trial ended (Jun 29, 2026), so every signup since got
// nothing. The Worker now sends it itself through Resend.
//
// Identity comes from the caller's own access token, never from the body, the
// same rule account deletion uses. Without that, anyone who found this URL
// could make Arete email any address they liked. The address is the one on
// the account, and each account is welcomed once: the send is recorded in its
// metadata, and an account older than a day is never welcomed.
//
// Always answers 200: a welcome that fails must never break signup. The reason
// and Resend's status come back so the app can report them.
//
// Secrets / vars:
//   RESEND_API_KEY   — Resend API key (wrangler secret put RESEND_API_KEY)
//   WELCOME_FROM     — sender, e.g. "Oskar from Arete <oskar@get-arete.com>";
//                      its domain must be verified in Resend
//   WELCOME_REPLY_TO — optional, where replies go (kept out of the repo)
const RESEND_API = 'https://api.resend.com/emails';
const WELCOME_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function welcomeText(firstName) {
  const hi = firstName ? `Hi ${firstName},` : 'Hi,';
  return `${hi}

Welcome to Arete, where your journey to personal growth and discipline begins with every habit you nurture and every step you take.

I built Arete because the systems that actually change your life are simple and consistent, not complicated. So start with one thing today: pick a single habit, track it, and show up again tomorrow.

If anything ever gets in your way, just reply to this email. I read every one.

Oskar
Founder of Arete`;
}

function welcomeFirstName(me) {
  const m = (me && me.user_metadata) || {};
  const raw = String(m.name || m.full_name || '').trim().split(/\s+/)[0] || '';
  // A name typed at signup goes into an email: keep it short and on one line.
  return raw.replace(/[\r\n<>]/g, '').slice(0, 40);
}

async function handleWelcome(request, env, origin) {
  const ok = (data) => jsonResponse(data, 200, origin);
  if (!env.RESEND_API_KEY || !env.WELCOME_FROM || !env.SUPABASE_SERVICE_KEY) {
    return ok({ ok: false, reason: 'not_configured' });
  }
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return ok({ ok: false, reason: 'missing_token' });

  let me;
  try {
    const meRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { 'Authorization': `Bearer ${token}`, 'apikey': env.SUPABASE_SERVICE_KEY },
    });
    if (!meRes.ok) return ok({ ok: false, reason: 'invalid_session' });
    me = await meRes.json();
  } catch (e) {
    return ok({ ok: false, reason: 'auth_unreachable' });
  }
  const userId = me && me.id;
  const email = me && me.email;
  if (!userId || !email) return ok({ ok: false, reason: 'invalid_session' });

  const meta = me.user_metadata || {};
  if (meta.welcome_sent_at) return ok({ ok: true, skipped: 'already_sent' });
  const created = Date.parse(me.created_at || '');
  if (!created || Date.now() - created > WELCOME_MAX_AGE_MS) {
    return ok({ ok: true, skipped: 'not_new' });
  }

  const payload = {
    from: env.WELCOME_FROM,
    to: [email],
    subject: 'Welcome to Arete',
    text: welcomeText(welcomeFirstName(me)),
  };
  if (env.WELCOME_REPLY_TO) payload.reply_to = env.WELCOME_REPLY_TO;

  let res;
  try {
    res = await fetch(RESEND_API, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        // Two calls for the same account in quick succession send one email.
        'Idempotency-Key': `welcome-${userId}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    console.warn('[welcome] send failed:', e);
    return ok({ ok: false, reason: 'unreachable' });
  }
  if (!res.ok) return ok({ ok: false, status: res.status, reason: 'upstream_error' });

  // Record the send so a later call never welcomes the account twice. Spread
  // the existing metadata so nothing already on the account is lost. A failed
  // write still answers ok: the email went out.
  await updateUserMeta(userId, { ...meta, welcome_sent_at: new Date().toISOString() }, env).catch(() => false);
  return ok({ ok: true, status: res.status });
}

// Configuration check that sends nothing, so it is safe to call at any time.
// Says whether the pieces are set and which domain mail is sent from, never
// the key or the full addresses.
function handleWelcomeStatus(env, origin) {
  const from = String(env.WELCOME_FROM || '');
  const m = /@([^>\s]+)>?\s*$/.exec(from);
  return jsonResponse({
    provider: 'resend',
    configured: !!(env.RESEND_API_KEY && env.WELCOME_FROM && env.SUPABASE_SERVICE_KEY),
    hasKey: !!env.RESEND_API_KEY,
    fromDomain: m ? m[1] : null,
    replyTo: !!env.WELCOME_REPLY_TO,
  }, 200, origin);
}

// Whoop's API sends no CORS headers, so a browser cannot call it directly.
// This relays the person's own token unchanged and stores nothing. Only the
// reads Arete uses are forwarded, plus the revoke Whoop asks for on disconnect.
const WHOOP_API = 'https://api.prod.whoop.com/developer/v2';
// /cycle is the whole day's burn (read:cycles), which the calorie target follows.
const WHOOP_READS = ['/activity/sleep', '/recovery', '/activity/workout', '/user/measurement/body', '/cycle'];

async function handleWhoopApi(request, url, origin) {
  const p = url.searchParams.get('path') || '';
  const allowed = request.method === 'GET' ? WHOOP_READS.includes(p)
    : request.method === 'DELETE' ? p === '/user/access'
    : false;
  if (!allowed) return jsonResponse({ error: 'Not allowed' }, 400, origin);

  const auth = request.headers.get('Authorization') || '';
  if (!/^Bearer [\w.~+/=-]+$/.test(auth)) return jsonResponse({ error: 'No token' }, 401, origin);

  const qs = new URLSearchParams();
  for (const k of ['limit', 'start', 'end', 'nextToken']) {
    const v = url.searchParams.get(k);
    if (v) qs.set(k, v);
  }
  const q = qs.toString();

  try {
    const r = await fetch(`${WHOOP_API}${p}${q ? '?' + q : ''}`, {
      method: request.method,
      headers: { Authorization: auth },
    });
    return new Response(r.status === 204 ? null : await r.text(), {
      status: r.status,
      headers: { 'Content-Type': 'application/json', ...cors(origin) },
    });
  } catch (err) {
    return jsonResponse({ error: 'Whoop unreachable' }, 502, origin);
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: { ...cors(origin), 'Access-Control-Max-Age': '86400' } });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Health endpoints accept GET and POST
    if (path === '/health') {
      return handleHealth(request, env, origin);
    }

    // Welcome email configuration check (GET, sends nothing)
    if (path === '/welcome/status') {
      return handleWelcomeStatus(env, origin);
    }

    // Stripe webhook (from Stripe servers — no CORS, raw body)
    if (path === '/stripe/webhook') {
      return handleStripeWebhook(request, env);
    }

    // Whoop data, relayed (GET reads, DELETE to revoke access)
    if (path === '/whoop/api') {
      return handleWhoopApi(request, url, origin);
    }

    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 });
    }

    try {
      // Account deletion — authorised by the caller's own bearer token
      if (path === '/account/delete') {
        return handleAccountDelete(request, env, origin);
      }

      // Founder access — authorised by the caller's own bearer token
      if (path === '/founder/claim') {
        return handleFounderClaim(request, env, origin);
      }

      // Web push reminder subscriptions
      if (path === '/push/subscribe') {
        return handlePushSubscribe(await request.json(), env, origin);
      }
      if (path === '/push/unsubscribe') {
        return handlePushUnsubscribe(await request.json(), env, origin);
      }

      // Stripe checkout session
      if (path === '/stripe/checkout') {
        if (!paywallEnabled(env)) {
          return jsonResponse({ error: 'Subscriptions are not available.' }, 503, origin);
        }
        return handleCheckout(await request.json(), env, origin);
      }

      // Stripe customer portal. Left open when the paywall is off: anyone who
      // already subscribed must still be able to reach their billing and
      // cancel. Disabling this would trap an existing subscriber.
      if (path === '/stripe/portal') {
        return handlePortal(await request.json(), env, origin);
      }

      // Post-signup welcome email, sent through Resend for the caller's own
      // account (never fails the client)
      if (path === '/welcome') {
        return handleWelcome(request, env, origin);
      }

      // OAuth token exchange
      if (path === '/oauth/exchange') {
        const body = await request.json();
        return handleOAuthExchange(body, env, origin);
      }

      // OAuth token refresh
      // Sign-in started in the iPhone or Android app (see handleNativeExchange)
      if (path === '/oauth/native-exchange') {
        return handleNativeExchange(await request.json().catch(() => null), env, origin);
      }
      if (path === '/oauth/native-claim') {
        return handleNativeClaim(await request.json().catch(() => null), env, origin);
      }

      if (path === '/oauth/refresh') {
        const body = await request.json();
        return handleOAuthRefresh(body, env, origin);
      }

      // Groq proxy
      if (path === '/groq') {
        if (!env.GROQ_KEY) return jsonResponse({ error: 'Groq not configured' }, 500, origin);
        if (await aiRateLimited(request, env)) {
          return jsonResponse({ error: 'Too many AI requests. Please wait a few minutes.' }, 429, origin);
        }
        const body = withMedicalRule(await request.text(), 'groq');
        const res = await fetch(GROQ_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${env.GROQ_KEY}`
          },
          body
        });
        const data = await res.text();
        return new Response(data, {
          status: res.status,
          headers: { 'Content-Type': 'application/json', ...cors(origin) }
        });
      }

      // Default: Gemini proxy (root path)
      if (await aiRateLimited(request, env)) {
        return jsonResponse({ error: 'Too many AI requests. Please wait a few minutes.' }, 429, origin);
      }
      const body = withMedicalRule(await request.text(), 'gemini');
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${env.GEMINI_KEY}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }
      );

      const data = await res.text();
      return new Response(data, {
        status: res.status,
        headers: { 'Content-Type': 'application/json', ...cors(origin) }
      });

    } catch (e) {
      return jsonResponse({ error: e.message }, 500, origin);
    }
  },

  // Cron trigger: fires on the hour and half hour, sending any reminder whose
  // local slot has just come round for that subscriber.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env));
  },
};
