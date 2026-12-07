// The welcome email: the Worker sends it through Resend (worker/worker.js,
// handleWelcome), the app asks for it once sign-up has signed in (app.js,
// sendWelcomeEmail).
//
// It used to go through an n8n Cloud workflow whose workspace went inactive
// when the trial ended, so from July on nobody got it and the only trace was
// "upstream_error". What can go wrong now: the Worker emailing an address the
// caller typed rather than their own account's, welcoming an account twice,
// welcoming an old account, failing the signup when Resend fails, hiding why
// it failed, or leaking the key through the status check.
const path = require('path');
const { APP, createSandbox, run, createReporter } = require('./harness');

const wait = ms => new Promise(r => setTimeout(r, ms));

module.exports = async function () {
  const r = createReporter('welcomemail');
  const worker = (await import(path.join(APP, 'worker', 'worker.js'))).default;
  const ENV = {
    SUPABASE_SERVICE_KEY: 'svc', RESEND_API_KEY: 're_test',
    WELCOME_FROM: 'Oskar from Arete <oskar@get-arete.com>', WELCOME_REPLY_TO: 'reply@example.com',
  };
  const NOW = new Date().toISOString();
  const OLD = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();

  // A fake of Supabase and Resend. `user` is what the token resolves to;
  // `resend` is the status Resend answers with.
  const realFetch = global.fetch;
  let calls = [];
  const fake = ({ user, resend = 200, meta = true } = {}) => {
    calls = [];
    global.fetch = async (url, opts = {}) => {
      url = String(url);
      calls.push({ url, opts });
      if (url.endsWith('/auth/v1/user')) {
        const tok = (opts.headers || {}).Authorization;
        return user && tok === 'Bearer good'
          ? new Response(JSON.stringify(user), { status: 200 })
          : new Response('{"msg":"bad jwt"}', { status: 401 });
      }
      if (url.includes('/auth/v1/admin/users/')) return new Response('{}', { status: meta ? 200 : 500 });
      if (url.startsWith('https://api.resend.com/')) return new Response('{"id":"e1"}', { status: resend });
      return new Response('{}', { status: 404 });
    };
  };
  const post = async (token, body = '{"email":"stranger@example.com","name":"X"}', env = ENV) => {
    const headers = { 'Content-Type': 'application/json', Origin: 'https://get-arete.com' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await worker.fetch(new Request('https://w.test/welcome', { method: 'POST', headers, body }), env);
    return { status: res.status, body: await res.json() };
  };
  const sends = () => calls.filter(c => c.url.startsWith('https://api.resend.com/'));
  const NEW_USER = { id: 'u1', email: 'alex@example.com', created_at: NOW, user_metadata: { name: 'Alex', plan: 'free' } };

  try {
    r.section('only a signed-in account gets a welcome, at its own address');
    {
      fake({ user: NEW_USER });
      const a = await post(null);
      r.check('no token sends nothing', sends().length === 0 && a.body.reason === 'missing_token', JSON.stringify(a.body));
      const b = await post('forged');
      r.check('a token Supabase rejects sends nothing', sends().length === 0 && b.body.reason === 'invalid_session', JSON.stringify(b.body));
      r.check('and neither breaks signup', a.status === 200 && b.status === 200);

      fake({ user: NEW_USER });
      const c = await post('good');
      const sent = sends()[0];
      const p = sent ? JSON.parse(sent.opts.body) : {};
      r.check('a new account is welcomed', c.body.ok === true && sends().length === 1, JSON.stringify(c.body));
      r.check('at the address on the account, not the one in the body', JSON.stringify(p.to) === '["alex@example.com"]', JSON.stringify(p.to));
      r.check('by its first name', /^Hi Alex,/.test(p.text || ''), (p.text || '').slice(0, 20));
      r.check('from the configured sender, with the reply-to', p.from === ENV.WELCOME_FROM && p.reply_to === ENV.WELCOME_REPLY_TO);
      r.check('with one send per account even if called twice at once', (sent.opts.headers || {})['Idempotency-Key'] === 'welcome-u1');
      const write = calls.find(x => x.url.includes('/auth/v1/admin/users/u1'));
      const m = write ? JSON.parse(write.opts.body).user_metadata : {};
      r.check('the send is recorded on the account', !!m.welcome_sent_at);
      r.check('without losing what was already there', m.plan === 'free' && m.name === 'Alex', JSON.stringify(m));
    }

    r.section('never twice, never late');
    {
      fake({ user: { ...NEW_USER, user_metadata: { name: 'Alex', welcome_sent_at: NOW } } });
      const a = await post('good');
      r.check('an account already welcomed is not welcomed again', sends().length === 0 && a.body.skipped === 'already_sent', JSON.stringify(a.body));
      fake({ user: { ...NEW_USER, created_at: OLD } });
      const b = await post('good');
      r.check('an account older than a day is not welcomed', sends().length === 0 && b.body.skipped === 'not_new', JSON.stringify(b.body));
    }

    r.section('a failure is visible and harmless');
    {
      fake({ user: NEW_USER, resend: 422 });
      const a = await post('good');
      r.check("Resend's refusal comes back with its status", a.status === 200 && a.body.ok === false && a.body.reason === 'upstream_error' && a.body.status === 422, JSON.stringify(a.body));
      r.check('and is not recorded as sent', !calls.some(x => x.url.includes('/auth/v1/admin/users/')));
      fake({ user: NEW_USER, meta: false });
      const b = await post('good');
      r.check('a failed record still reports the email as sent', b.body.ok === true && sends().length === 1, JSON.stringify(b.body));
      fake({ user: NEW_USER });
      const c = await post('good', '{}', { SUPABASE_SERVICE_KEY: 'svc' });
      r.check('without a key it says not_configured and sends nothing', c.body.reason === 'not_configured' && calls.length === 0, JSON.stringify(c.body));
      const d = await post('good', 'not json');
      r.check('a body that is not JSON does not matter', d.status === 200, JSON.stringify(d.body));
    }

    r.section('the status check gives nothing away');
    {
      fake({});
      const res = await worker.fetch(new Request('https://w.test/welcome/status', { headers: { Origin: 'https://get-arete.com' } }), ENV);
      const txt = await res.text();
      const s = JSON.parse(txt);
      r.check('it says whether it is configured and from which domain', s.configured === true && s.fromDomain === 'get-arete.com', txt);
      r.check('and never the key or the addresses', !/re_test|reply@example|oskar@/.test(txt), txt);
      r.check('and sends nothing', calls.length === 0);
    }
  } finally {
    global.fetch = realFetch;
  }

  r.section('the app asks for it once sign-up has signed in');
  {
    const SESSION = JSON.stringify({ access_token: 'tok-new', user: { id: 'u1' } });
    const mk = (answer) => {
      const s = createSandbox({
        files: ['data.js', 'app.js'],
        fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer), text: () => Promise.resolve('') }),
      });
      run(s, `init = function () {}; analyticsIdentify = function () {}; track = function () {};
        _fails = []; trackFail = function (a, b) { _fails.push([a, b]); };
        authSignUp = async function () { return { ok: true }; };
        authSignIn = async function () { localStorage.setItem('hvi_session', ${JSON.stringify(SESSION)}); return { ok: true }; };
        document.getElementById('auth-email').value = 'alex@example.com';
        document.getElementById('auth-password').value = 'secret123';
        document.getElementById('auth-confirm').value = 'secret123';
        document.getElementById('auth-name').value = 'Alex';`);
      return s;
    };
    const welcome = s => s._fetches.filter(f => /workers\.dev\/welcome$/.test(f.url));

    const s = mk({ ok: true });
    run(s, `_authMode = 'signup';`);
    await run(s, 'submitAuth()');
    await wait(10);
    const w = welcome(s);
    r.check('a new account asks once', w.length === 1, `(${w.length})`);
    r.check('with its own session', w[0] && (w[0].opts.headers || {}).Authorization === 'Bearer tok-new');
    r.check('and sends no address of its own', w[0] && !/@/.test(String(w[0].opts.body)), String(w[0] && w[0].opts.body));

    const t = mk({ ok: true });
    run(t, `_authMode = 'signin';`);
    await run(t, 'submitAuth()');
    await wait(10);
    r.check('signing in to an existing account does not ask', welcome(t).length === 0);

    const f = mk({ ok: false, reason: 'upstream_error', status: 403 });
    run(f, `_authMode = 'signup';`);
    await run(f, 'submitAuth()');
    await wait(10);
    const fails = JSON.parse(run(f, 'JSON.stringify(_fails)') || '[]');
    r.check('a failure is reported with its status', fails.some(x => x[0] === 'welcome_webhook' && x[1] === 'upstream_error:403'), JSON.stringify(fails));
  }

  return r.finish();
};
