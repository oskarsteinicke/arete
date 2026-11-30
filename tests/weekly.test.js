// The weekly challenge from Arete (weekly.js, social.js, challenge.html).
//
// One challenge a week, Monday to Sunday, the same dates for everyone, picked
// from the date so nobody has to start one. What can go wrong: a week that
// starts on a Sunday somewhere, a challenge offered when it can no longer be
// finished, a link the app cannot read, or a page that promises one week
// while the app joins another.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { APP, createSandbox, run, createReporter } = require('./harness');

const read = f => fs.readFileSync(path.join(APP, f), 'utf8');
const SRC = read('weekly.js');
const FILES = ['data.js', 'weekly.js', 'app.js', 'workout.js', 'diet.js', 'connect.js', 'social.js'];
const dk = n => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA'); };

function weekly(extra) {
  const ctx = vm.createContext(Object.assign({ TextEncoder, btoa: s => Buffer.from(s, 'binary').toString('base64'), encodeURIComponent, Date }, extra || {}));
  vm.runInContext(SRC + '\nthis.AreteWeekly = AreteWeekly;', ctx, { filename: 'weekly.js' });
  return ctx.AreteWeekly;
}

function app(store) {
  const s = createSandbox({ files: FILES, store: Object.assign({ hvi_challenges: '[]' }, store || {}) });
  run(s, `
    settings={units:'metric'}; curView='challenges';
    track=function(n,p){_tracked.push([n,p])}; go=function(v){_nav.push(v)};
    habits=[]; log={}; journal={}; workoutLog={}; mealLog={};
    sleepLog=JSON.parse(localStorage.getItem('hvi_sleep_log')||'{}');
    _toasts=[]; _showToast=function(m){_toasts.push(m)};
  `);
  return s;
}

module.exports = function () {
  const r = createReporter('weekly');
  const W = weekly();
  const days = (from, n) => Array.from({ length: n }, (_, i) => W.addDays(from, i));
  const dow = s => { const p = s.split('-'); return new Date(+p[0], p[1] - 1, +p[2]).getDay(); };

  r.section('every week runs Monday to Sunday');
  {
    r.check('the first week starts on a Monday', dow(W.FIRST) === 1, W.FIRST);
    let ok = true, bad = '';
    for (let i = 0; i < 52 * 3; i++) {
      const c = W.forWeek(W.addDays(W.FIRST, i * 7));
      if (!c || dow(c.startDate) !== 1 || dow(c.endDate) !== 0 || W.addDays(c.startDate, 6) !== c.endDate) { ok = false; bad = bad || JSON.stringify(c); }
    }
    r.check('for three years, clock changes included', ok, bad);
    // The dates are read as local midnight. Read as UTC, "2026-11-30" is a
    // Sunday evening west of Greenwich and the whole week slides by a day.
    const probe = `${SRC}
      var out = [];
      ['2026-11-24','2027-03-14','2027-03-28','2027-10-31','2027-11-07'].forEach(function (d) {
        var o = AreteWeekly.offer(d); out.push(o.id + ' ' + o.startDate + ' ' + new Date(+o.startDate.slice(0,4), +o.startDate.slice(5,7)-1, +o.startDate.slice(8)).getDay());
      });
      console.log(JSON.stringify(out));`;
    const zones = ['America/Los_Angeles', 'Pacific/Auckland', 'Europe/Copenhagen', 'Asia/Kolkata', 'UTC'];
    const seen = zones.map(TZ => { try { return execFileSync(process.execPath, ['-e', probe], { env: { TZ }, encoding: 'utf8' }).trim(); } catch (e) { return 'error ' + e.message; } });
    r.check('the same weeks in every time zone', seen.every(x => x === seen[0]) && JSON.parse(seen[0]).every(x => / 1$/.test(x)), seen[0]);
  }

  r.section('the week picks itself');
  {
    r.check('before the first week, the first one is offered', W.offer('2026-11-24').startDate === W.FIRST);
    const ids = days(W.FIRST, 7 * 8).filter((_, i) => i % 7 === 0).map(m => W.forWeek(m).id);
    const want = Array.from({ length: 8 }, (_, i) => W.ROTATION[i % W.ROTATION.length].id);
    r.check('then round the rotation in order', JSON.stringify(ids) === JSON.stringify(want), ids.join(' '));
    r.check('nothing before the first week', W.forWeek(W.addDays(W.FIRST, -7)) === null);
    // Sleep is 5 of 7: joinable through Wednesday. Training is 3 of 7: through Friday.
    r.check('a 5 of 7 is offered Monday to Wednesday', ['2026-11-30', '2026-12-01', '2026-12-02'].every(d => W.offer(d).startDate === '2026-11-30'));
    r.check('from Thursday, next week is offered instead', W.offer('2026-12-03').startDate === '2026-12-07' && W.offer('2026-12-06').startDate === '2026-12-07');
    r.check('a 3 of 7 is still offered on Friday', W.offer('2026-12-11').startDate === '2026-12-07');
    r.check('but not on Saturday', W.offer('2026-12-12').startDate === '2026-12-14');
    let fair = true, bad = '';
    for (const d of days('2026-11-20', 400)) {
      const c = W.offer(d);
      const left = d < c.startDate ? 7 : 7 - (dow(d) + 6) % 7;
      if (left < c.goal || c.endDate < d) { fair = false; bad = bad || `${d}: ${c.id} ${c.startDate}`; }
    }
    r.check('every day of the year, the offer can still be finished', fair, bad);
  }

  r.section('the challenges themselves');
  {
    const s = app();
    const own = JSON.parse(run(s, 'JSON.stringify(CHALLENGE_TEMPLATES.map(function(t){return t.id}))'));
    const ids = W.ROTATION.map(c => c.id);
    r.check('ids are unique and marked as weekly', new Set(ids).size === ids.length && ids.every(id => /^wk_/.test(id)), ids.join());
    r.check('none shares an id with a challenge you start yourself', ids.every(id => !own.includes(id)));
    r.check('they are not on the "Start a Challenge" list, since their dates are fixed', own.every(id => !/^wk_/.test(id)));
    r.check('every goal fits in a week', W.ROTATION.every(c => c.goal >= 1 && c.goal <= 7));
    r.check('every one says how it counts, in full sentences', W.ROTATION.every(c => c.how && /\.$/.test(c.how) && c.desc && / this week$/.test(c.desc)));
    r.check('no em dashes in what people read', W.ROTATION.every(c => !/[—–]/.test(c.name + c.desc + c.how)));
    // Each metric has to be one the progress counter knows, or it would sit at 0
    const counted = JSON.parse(run(s, `JSON.stringify(AreteWeekly.ROTATION.map(function (c) {
      var t = today();
      sleepLog[t] = { hours: 8 }; mealLog[t] = { meals: [{ items: [] }] }; journal[t] = { wins: 'x' };
      workoutLog[t] = { exercises: [{ exerciseId: 'bench_press', sets: [{ weight: 60, reps: 5, completed: true }] }] };
      return _challengeProgress({ metric: c.metric, goal: c.goal, hours: c.hours, duration: 1, startDate: t, endDate: t }).count;
    }))`));
    r.check('every metric is one the app counts', Array.isArray(counted) && counted.every(n => n === 1), JSON.stringify(counted));
  }

  r.section('a night counts at 7 hours');
  {
    const s = app({ hvi_sleep_log: JSON.stringify({
      [dk(7)]: { hours: 9 },            // the day before the week
      [dk(6)]: { hours: 7 },
      [dk(5)]: { hours: 6.98 },
      [dk(4)]: { hours: 8.5 },
      [dk(3)]: { bedtime: '23:00' },    // half entered, no hours yet
      [dk(2)]: { hours: 7.25 },
      [dk(0)]: { hours: 7 },
    }) });
    const ch = { metric: 'sleep_nights', goal: 5, hours: 7, duration: 7, startDate: dk(6), endDate: dk(0) };
    const p = JSON.parse(run(s, `JSON.stringify(_challengeProgress(${JSON.stringify(ch)}))`));
    r.check('7, 8.5, 7.25 and 7 count; 6.98 and a half-entered night do not', p.count === 4, JSON.stringify(p));
    r.check('a night before the week does not count', p.count === 4);
    r.check('4 of 5 is not done yet', p.done === false && Math.abs(p.pct - 0.8) < 1e-9);
    const q = JSON.parse(run(s, `JSON.stringify(_challengeProgress(${JSON.stringify(Object.assign({}, ch, { hours: undefined }))}))`));
    r.check('a challenge saved without its hours still uses 7', q.count === 4);
  }

  r.section('the link opens the challenge in the app');
  {
    const s = app();
    for (const c of W.ROTATION) {
      const ch = W.forWeek(W.FIRST);
      Object.assign(ch, c);
      const same = run(s, `_encodeChallenge(${JSON.stringify({ t: c.id, s: ch.startDate, e: ch.endDate, n: 'Arete' })})`) === W.payload(ch);
      r.check(`${c.id}: the page writes the link exactly as the app does`, same);
    }
    const ch = W.forWeek(W.FIRST);
    const arrived = new URLSearchParams('?challenge=' + W.payload(ch) + '&utm_source=instagram').get('challenge');
    run(s, `acceptChallenge(${JSON.stringify(arrived)})`);
    const saved = JSON.parse(run(s, "localStorage.getItem('hvi_challenges')"));
    r.check('accepting it adds the challenge', saved.length === 1 && saved[0].templateId === 'wk_sleep7');
    r.check('for the week in the link', saved[0].startDate === '2026-11-30' && saved[0].endDate === '2026-12-06');
    r.check('marked as weekly, from Arete, with its 7 hours', saved[0].weekly === true && saved[0].createdBy === 'Arete' && saved[0].hours === 7, JSON.stringify(saved[0]));
    r.check('it opens the Challenges screen', run(s, '_nav[_nav.length-1]') === 'challenges');
    const t = JSON.parse(run(s, 'JSON.stringify(_tracked)'));
    r.check('analytics hears which challenge, and no name', t.some(([n, p]) => n === 'challenge_accepted' && p.template === 'wk_sleep7' && Object.keys(p).length === 1), JSON.stringify(t));
    run(s, `acceptChallenge(${JSON.stringify(arrived)})`);
    r.check('opening the link again does not add it twice', JSON.parse(run(s, "localStorage.getItem('hvi_challenges')")).length === 1);

    // Someone edits a link to put words in Arete's mouth
    const s2 = app();
    const forged = decodeURIComponent(run(s2, `_encodeChallenge(${JSON.stringify({ t: 'wk_sleep7', s: '2026-11-30', e: '2026-12-06', n: 'Free money at scam.example' })})`));
    run(s2, `acceptChallenge(${JSON.stringify(forged)})`);
    r.check('a weekly challenge always says it is from Arete, whatever the link says', JSON.parse(run(s2, "localStorage.getItem('hvi_challenges')"))[0].createdBy === 'Arete');

    // A friend's challenge still works as before
    const s3 = app();
    run(s3, `acceptChallenge(${JSON.stringify(decodeURIComponent(run(s3, "_encodeChallenge({ t: '7day_habits', s: '2026-11-14', e: '2026-11-20', n: 'Alex' })")))})`);
    const f = JSON.parse(run(s3, "localStorage.getItem('hvi_challenges')"))[0];
    r.check("a friend's challenge keeps the friend's name and is not weekly", f.createdBy === 'Alex' && !f.weekly);
  }

  r.section('the Challenges screen offers it');
  {
    const s = app();
    const offer = JSON.parse(run(s, 'JSON.stringify(AreteWeekly.offer(today()))'));
    run(s, 'renderChallenges()');
    const html = run(s, "document.getElementById('view').innerHTML");
    r.check('a card for the week on offer, with a Join button', html.includes(offer.name) && /onclick="joinWeeklyChallenge\(\)"/.test(html));
    r.check('saying whether it is this week or next', html.includes(offer.startDate > dk(0) ? 'Next week, from Arete' : 'This week, from Arete'));
    run(s, 'joinWeeklyChallenge()');
    const saved = JSON.parse(run(s, "localStorage.getItem('hvi_challenges')"));
    r.check('Join puts that week in your challenges', saved.length === 1 && saved[0].templateId === offer.id && saved[0].startDate === offer.startDate && saved[0].weekly === true);
    run(s, 'renderChallenges()');
    const after = run(s, "document.getElementById('view').innerHTML");
    r.check('and the card goes, leaving it under Active', !/joinWeeklyChallenge\(\)/.test(after) && after.includes(offer.name));
    // Joined on a Thursday for next Monday: it hasn't started, so no countdown
    const later = run(s, `_challengeWhen({ startDate: '2099-01-05', endDate: '2099-01-11' }, { done: false })`);
    r.check('a challenge that has not begun says when it starts', later === 'Starts Monday', later);
    const now = run(s, `_challengeWhen({ startDate: today(), endDate: today() }, { done: false })`);
    r.check('one under way still counts down', /^\d+d left$/.test(now), now);
  }

  r.section('sharing it invites someone into the week');
  {
    const s = app();
    run(s, `_shared = []; navigator.share = function (o) { _shared.push(o); return Promise.resolve(); };`);
    run(s, 'joinWeeklyChallenge(); reshareChallenge(JSON.parse(localStorage.getItem("hvi_challenges"))[0].id)');
    const sh = JSON.parse(run(s, 'JSON.stringify(_shared)'))[0] || {};
    r.check('the text invites, it does not claim Arete sent it', /^Join me in this week's Arete challenge/.test(sh.text || '') && !/challenged you/.test(sh.text || ''), sh.text);
    r.check('the link carries the same week', (sh.url || '').includes('?challenge=') && new URLSearchParams((sh.url || '').split('?')[1]).get('challenge') &&
      run(s, `_decodeChallenge(${JSON.stringify(new URLSearchParams((sh.url || '').split('?')[1] || '').get('challenge') || '')}).t`) === JSON.parse(run(s, 'localStorage.getItem("hvi_challenges")'))[0].templateId);
    r.check('no em dashes in it', !/[—–]/.test(sh.text || ''));
  }

  r.section('the home screen offers it instead of a bare "Challenge a friend"');
  {
    const src = read('app.js');
    r.check('the banner reads the week on offer', /AreteWeekly\.offer\(today\(\)\)/.test(src) && /"This week's"/.test(src) && /"Next week's"/.test(src));
    r.check('and still falls back to a friend when weekly.js is missing', /'Challenge a friend'/.test(src));
  }

  // Someone new taps Join on the page and meets onboarding first. The app
  // used to open the challenge underneath it, then home replaced it.
  r.section('someone new lands on the challenge after onboarding');
  {
    const arrive = (finish) => {
      const s = createSandbox({ files: [...FILES, 'profile.js'], store: { hvi_challenges: '[]' } });
      run(s, `track=function(){}; _shown=[]; go=function(v){_shown.push(v)}; launchConfetti=function(){}; showFeatureTour=function(){_shown.push('tour')};
        habits=[]; log={}; journal={}; workoutLog={}; mealLog={}; sleepLog={}; dietMeta={}; applyStarterPath=function(){};`);
      run(s, `acceptChallenge(${JSON.stringify(decodeURIComponent(W.payload(W.forWeek(W.FIRST))))})`);
      const flagged = run(s, "localStorage.getItem('hvi_pending_challenge')") === '1';
      run(s, `_shown=[]; ${finish}()`);
      return { s, flagged, shown: JSON.parse(run(s, 'JSON.stringify(_shown)')) };
    };
    const a = arrive('obFinish');
    r.check('joining during onboarding is remembered', a.flagged);
    r.check('finishing onboarding opens Challenges, not home', a.shown[0] === 'challenges', JSON.stringify(a.shown));
    r.check('only once', run(a.s, "localStorage.getItem('hvi_pending_challenge')") === null);
    const b = arrive('obSkip');
    r.check('skipping onboarding opens it too', b.shown[0] === 'challenges', JSON.stringify(b.shown));
    // Someone already set up joins: no note, nothing deferred
    const s = app({ hvi_onboarded: 'true' });
    run(s, `acceptChallenge(${JSON.stringify(decodeURIComponent(W.payload(W.forWeek(W.FIRST))))})`);
    r.check('someone already set up goes straight there, with nothing left over', run(s, '_nav[_nav.length-1]') === 'challenges' && run(s, "localStorage.getItem('hvi_pending_challenge')") === null);
  }

  // Found while testing the Join button: "Challenge accepted!" came up as a
  // tall panel from mid-screen to the nav bar, as did every other _showToast.
  r.section('the confirmation is a small toast, not a tall panel');
  {
    const real = createSandbox({ files: ['data.js', 'app.js'] });
    run(real, `_shown = null; var _sT = showToast; showToast = function (m, ms) { _shown = [m, ms]; _sT(m, ms); };`);
    run(real, "_showToast('Challenge accepted! 😴 7 Hours, 5 Nights')");
    r.check('it goes through the ordinary toast', JSON.stringify(run(real, 'JSON.stringify(_shown)')) === JSON.stringify(JSON.stringify(['Challenge accepted! 😴 7 Hours, 5 Nights', 2500])), run(real, 'JSON.stringify(_shown)'));
    r.check('and never builds the celebration box', !/streak-toast/.test(read('app.js').slice(read('app.js').indexOf('function _showToast'), read('app.js').indexOf('function _showToast') + 600)));
    r.check('a long message wraps instead of running off the screen', /\.toast\.toast--wrap \{[^}]*white-space: normal/.test(read('style.css')) && /toast--wrap', String\(msg\)\.length > 44/.test(read('app.js')));
  }

  r.section('the app loads it');
  {
    const index = read('index.html');
    const at = f => index.indexOf(`<script src="${f}?v=`);
    r.check('index.html loads weekly.js before app.js, at the current version', at('weekly.js') > -1 && at('weekly.js') < at('app.js') &&
      (index.match(/weekly\.js\?v=(\d+)/) || [])[1] === (index.match(/app\.js\?v=(\d+)/) || [])[1]);
    r.check('the service worker keeps it for offline', /'\/weekly\.js'/.test(read('service-worker.js')));
    r.check('the native build copies it', !/rm[^\n]*weekly\.js/.test(read('native/sync-www.sh')));
  }

  r.section('the page');
  {
    const html = read('challenge.html');
    const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
    r.check('is in the sitemap', read('sitemap.xml').includes('<loc>https://get-arete.com/challenge</loc>'));
    r.check('loads the shared weekly maths and the visitor\'s source', /<script src="\/weekly\.js\?v=\d+"><\/script>/.test(html) && /<script src="\/source\.js"><\/script>/.test(html));
    r.check('source.js comes first, so the join link can carry it', html.indexOf('/source.js') < html.lastIndexOf('<script>'));
    const fallback = (html.match(/id="join" href="\/\?challenge=([^"]+)"/) || [])[1];
    r.check('without scripts, the button joins the week the page describes', fallback === W.payload(W.forWeek(W.FIRST)) && /7&nbsp;Hours, 5&nbsp;Nights/.test(html), fallback);
    r.check('is faceless', !/Oskar|Steinicke|Saint Joseph|\bSJU\b|soccer|football|Philadelphia|Philly|Denmark|Danish|\bD1\b|college athlete/i.test(html));
    r.check('has no em dashes', !/[—–]/.test(text));
    r.check('loads no analytics of its own', !/googletagmanager|gtag\(|posthog/i.test(html));
    r.check('has one h1', (html.match(/<h1/g) || []).length === 1);
    r.check('links to the brand accounts', /instagram\.com\/arete_habits\//.test(html) && /tiktok\.com\/@arete_habits1"/.test(html) && /youtube\.com\/@ARETE_Habits"/.test(html));
    for (const p of ['landing.html', 'calorie-calculator.html', 'one-rep-max-calculator.html', 'sleep-calculator.html'])
      r.check(`${p} links to it`, read(p).includes('href="/challenge"'));
  }

  r.section('the page shows the right week and joins it');
  {
    const html = read('challenge.html');
    const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
    function page(day, source) {
      const p = day.split('-').map(Number);
      const fixed = new Date(p[0], p[1] - 1, p[2], 9, 30).getTime();
      class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } }
      const els = {};
      const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.on = f; } });
      const ctx = vm.createContext({ Date: FakeDate, TextEncoder, btoa: s => Buffer.from(s, 'binary').toString('base64'), encodeURIComponent, URLSearchParams, String, navigator: {}, setTimeout });
      ctx.window = ctx;
      ctx.document = { getElementById: el };
      vm.runInContext(SRC, ctx);
      ctx.areteSource = () => source || null;
      vm.runInContext(script, ctx);
      return { els, W: ctx.AreteWeekly, el };
    }
    // Wednesday of the sleep week, arriving from the Instagram bio
    const a = page('2026-12-02', { utm_source: 'instagram', utm_medium: 'social', utm_campaign: 'challenge' });
    const want = W.forWeek('2026-11-30');
    r.check('the name of this week\'s challenge', a.els.name.innerHTML.startsWith('7&nbsp;Hours, 5&nbsp;Nights'));
    r.check('its dates', a.els.lede.textContent.includes('Monday, November 30 to Sunday, December 6'), a.els.lede.textContent);
    r.check('Monday and Tuesday dimmed, Wednesday marked as today', (a.els.days.innerHTML.match(/class="past"/g) || []).length === 2 && /class="today" aria-current="date"><span>Wed<\/span><b>2<\/b>/.test(a.els.days.innerHTML), a.els.days.innerHTML.slice(0, 160));
    r.check('seven days', (a.els.days.innerHTML.match(/<li/g) || []).length === 7);
    r.check('Join opens that week, carrying where the visitor came from',
      a.els.join.attrs.href === '/?challenge=' + W.payload(want) + '&utm_source=instagram&utm_medium=social&utm_campaign=challenge', a.els.join.attrs.href);
    r.check('next week is named', a.els.next.innerHTML.includes('3 Workouts') && a.els.next.innerHTML.includes('December 7'), a.els.next.innerHTML);
    // Thursday: too late for 5 of 7, so the page moves on to next week
    const b = page('2026-12-03');
    r.check('on Thursday the page offers next week instead', b.els.name.innerHTML.startsWith('3&nbsp;Workouts') && !/past|today/.test(b.els.days.innerHTML));
    r.check('and with no known source, the link carries none', b.els.join.attrs.href === '/?challenge=' + W.payload(W.forWeek('2026-12-07')));
    r.check('how it counts follows the week', b.els.how.textContent === W.byId('wk_workouts3').how);
    // What the app will do with that link, on the same day
    const s = app();
    const arrived = new URLSearchParams(a.els.join.attrs.href.slice(2)).get('challenge');
    run(s, `acceptChallenge(${JSON.stringify(arrived)})`);
    const saved = JSON.parse(run(s, "localStorage.getItem('hvi_challenges')"))[0] || {};
    r.check('the app joins exactly the week the page showed', saved.templateId === want.id && saved.startDate === want.startDate && saved.endDate === want.endDate, JSON.stringify(saved));
  }

  return r.finish();
};
