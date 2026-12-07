// The calorie target and Whoop's whole day (Nov 30).
//
// Until then the target only heard about Whoop activities: a day on your feet
// with no workout never moved it, and on a usual day nothing said Whoop had
// been counted at all. Now Whoop's days (cycles) come in with the whole day's
// burn. The target adds what goes past a usual whole day (half on a cut), the
// Diet screen always says what Whoop counted, and the "Energy in and out" card
// offers a target from Whoop's usual day without ever applying one.
//
// What can go wrong: a day filed under the wrong date, the training counted
// twice, a quiet day lowering the target, a connection made before the new
// permission silently doing nothing, or a target changed without a tap.
const path = require('path');
const { APP, createSandbox, run, createReporter } = require('./harness');

const FILES = ['data.js', 'app.js', 'workout.js', 'diet.js', 'connect.js', 'social.js', 'integrations.js'];
const dk = n => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA'); };

function sb(store, opts) {
  const s = createSandbox({ files: FILES, store: store || {}, fetch: (opts || {}).fetch });
  run(s, `
    settings={units:'metric'}; curView='diet'; track=function(n,p){ _tracked.push([n,p]); }; go=function(v){ _nav.push(v); };
    weightLog={}; sleepLog=JSON.parse(localStorage.getItem('hvi_sleep_log')||'{}');
    workoutLog=JSON.parse(localStorage.getItem('hvi_workout_log')||'{}'); mealLog={};
    dietMeta=JSON.parse(localStorage.getItem('hvi_diet_meta')||'null') || { goalType:'cut', dailyGoals:{ calories:3000, protein:200, carbs:330, fat:90 } };
    workoutMeta={ activeProgram:'ppl', currentDayIndex:0 };
    getTrainingDays=function(){ return [0,1,2,3,4,5,6]; };
  `);
  return s;
}
const J = (s, e) => JSON.parse(run(s, `JSON.stringify(${e})`));
// Whoop, connected; with the new permission unless said otherwise
const whoop = cycles => JSON.stringify({ whoop: { access_token: 'tok', expires_at: Date.now() + 1e7, scope: cycles === false ? 'read:recovery read:sleep read:workout offline' : 'read:recovery read:sleep read:workout read:body_measurement read:cycles offline' } });
// N finished usual days of `kcal`, and today so far
function burns(usual, n, todayKcal, extra) {
  const b = {};
  for (let i = 1; i <= n; i++) b[dk(i)] = { kcal: 400, dayKcal: usual, dayDone: true };
  if (todayKcal != null) b[dk(0)] = Object.assign({ kcal: 0, dayKcal: todayKcal, dayDone: false }, extra || {});
  return JSON.stringify(b);
}

module.exports = async function () {
  const r = createReporter('wholeday');

  r.section("Whoop's days land on the day they cover");
  {
    const s = sb();
    const cycles = [
      // Starts at bedtime: 23:30 on the 29th, New York time. It covers the 30th.
      { id: 1, start: '2026-11-30T04:30:00.000Z', end: '2026-12-01T04:10:00.000Z', timezone_offset: '-05:00', score_state: 'SCORED', score: { kilojoule: 14644, strain: 12.1 } },
      // Today, still going: no end, the burn so far
      { id: 2, start: '2026-12-01T04:10:00.000Z', timezone_offset: '-05:00', score_state: 'SCORED', score: { kilojoule: 6276 } },
      // Starts at 01:00 local, and one in Copenhagen starting at 07:00
      { id: 3, start: '2026-11-28T06:00:00.000Z', end: '2026-11-29T05:00:00.000Z', timezone_offset: '-05:00', score_state: 'SCORED', score: { kilojoule: 12552 } },
      { id: 4, start: '2026-11-27T06:00:00.000Z', end: '2026-11-28T05:30:00.000Z', timezone_offset: '+01:00', score_state: 'SCORED', score: { kilojoule: 10460 } },
      // Not scored yet: nothing to count
      { id: 5, start: '2026-11-26T05:00:00.000Z', timezone_offset: '-05:00', score_state: 'PENDING_SCORE' },
    ];
    const b = { '2026-11-30': { kcal: 516, strain: 12.5, n: 2 } };
    run(s, `_b = ${JSON.stringify(b)}; _n = applyWhoopCycles(${JSON.stringify(cycles)}, _b)`);
    const got = J(s, '_b');
    r.check('a day that starts at bedtime is the next day', got['2026-11-30'].dayKcal === 3500 && got['2026-11-30'].dayDone === true, JSON.stringify(got['2026-11-30']));
    r.check('kilojoules become calories', got['2026-11-30'].dayKcal === Math.round(14644 / 4.184));
    r.check("the day's activities are kept beside it", got['2026-11-30'].kcal === 516 && got['2026-11-30'].strain === 12.5);
    r.check('today, still going, is the burn so far', got['2026-12-01'].dayKcal === 1500 && got['2026-12-01'].dayDone === false);
    r.check('one that starts after midnight is that day', got['2026-11-28'] && got['2026-11-28'].dayKcal === 3000);
    r.check('and one that starts at waking, in another time zone', got['2026-11-27'] && got['2026-11-27'].dayKcal === 2500, JSON.stringify(got));
    r.check('an unscored day is left out', !got['2026-11-26'] && run(s, '_n') === 4);
    // The same day, later: it grows, then ends
    run(s, `applyWhoopCycles([{ id: 2, start: '2026-12-01T04:10:00.000Z', timezone_offset: '-05:00', score: { kilojoule: 10460 } }], _b)`);
    r.check('today grows as Whoop counts more', J(s, '_b')['2026-12-01'].dayKcal === 2500);
    run(s, `applyWhoopCycles([{ id: 9, start: '2026-12-01T05:00:00.000Z', timezone_offset: '-05:00', score: { kilojoule: 400 } }], _b)`);
    r.check('a stray short cycle does not replace the day', J(s, '_b')['2026-12-01'].dayKcal === 2500);
    // A later workout sync rewrites the activities, not the day
    run(s, `applyWhoopData({ workouts: [{ id: 'w', start: '2026-11-30T15:00:00.000Z', end: '2026-11-30T16:00:00.000Z', timezone_offset: '-05:00', score_state: 'SCORED', score: { strain: 13, kilojoule: 2500 } }] }, {}, {}, _b)`);
    r.check('a workout sync afterwards keeps the whole day', J(s, '_b')['2026-11-30'].dayKcal === 3500 && J(s, '_b')['2026-11-30'].kcal === 598);
  }

  r.section('the sync reads days only with the permission for them');
  {
    const calls = [];
    const page = recs => ({ ok: true, status: 200, json: () => Promise.resolve({ records: recs }) });
    const fetch = url => {
      calls.push(url);
      const p = new URL(url).searchParams.get('path');
      if (p === '/cycle') return Promise.resolve(page([{ id: 7, start: new Date(Date.now() - 3 * 3600000).toISOString(), timezone_offset: '+00:00', score: { kilojoule: 8368 } }]));
      if (p === '/user/measurement/body') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
      return Promise.resolve(page([]));
    };
    const s = sb({ hvi_integrations: whoop(true) }, { fetch });
    await run(s, `syncIntegration('whoop')`);
    const asked = calls.map(u => new URL(u).searchParams.get('path'));
    r.check('with read:cycles, the days are asked for', asked.includes('/cycle'), asked.join(' '));
    const stored = Object.values(JSON.parse(s.localStorage._d.hvi_burn_log || '{}')).find(b => b.dayKcal);
    r.check('and stored with the burn log', stored && stored.dayKcal === 2000, JSON.stringify(stored));

    calls.length = 0;
    const old = sb({ hvi_integrations: whoop(false) }, { fetch });
    await run(old, `syncIntegration('whoop')`);
    r.check('a connection made before it does not ask', calls.length > 0 && !calls.some(u => new URL(u).searchParams.get('path') === '/cycle'));
    r.check('it knows it needs reconnecting', run(old, 'whoopNeedsReconnect()') === true && run(s, 'whoopNeedsReconnect()') === false);

    const failing = sb({ hvi_integrations: whoop(true) }, { fetch: url => new URL(url).searchParams.get('path') === '/cycle' ? Promise.resolve({ ok: false, status: 403, json: () => Promise.resolve({}) }) : fetch(url) });
    await run(failing, `syncIntegration('whoop')`);
    r.check('days that fail to come leave the rest of the sync standing', run(failing, 'typeof _getIntegrations().whoop.lastSync') === 'number' && run(failing, '_getIntegrations().whoop.lastError') === undefined);

    const html = run(old, 'renderIntegrationsSection()');
    r.check("the Whoop row asks to reconnect, and says why", /onclick="connectIntegration\('whoop'\)">Reconnect</.test(html) && /counts your whole day/.test(html));
    r.check('a connection with the permission is not asked', !/Reconnect</.test(run(s, 'renderIntegrationsSection()')));
  }

  r.section('the server lets it through and says what was granted');
  {
    const worker = (await import(path.join(APP, 'worker', 'worker.js'))).default;
    const real = global.fetch, sent = [];
    global.fetch = async (url, opts) => {
      sent.push(String(url));
      if (String(url).includes('/oauth/oauth2/token')) return new Response(JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_in: 3600, scope: 'read:sleep read:cycles offline' }), { status: 200 });
      return new Response('{"records":[]}', { status: 200 });
    };
    try {
      const env = { WHOOP_CLIENT_ID: 'c', WHOOP_SECRET: 's' };
      const ex = await worker.fetch(new Request('https://w.test/oauth/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://get-arete.com' }, body: JSON.stringify({ service: 'whoop', code: 'x', redirect_uri: 'https://get-arete.com/' }) }), env);
      r.check('the token says which permissions Whoop granted', (await ex.json()).scope === 'read:sleep read:cycles offline');
      const cy = await worker.fetch(new Request('https://w.test/whoop/api?path=/cycle&limit=25', { headers: { Authorization: 'Bearer tok', Origin: 'https://get-arete.com' } }), env);
      r.check('and the days can be read through it', cy.status === 200 && sent.some(u => u === 'https://api.prod.whoop.com/developer/v2/cycle?limit=25'), sent.join(' '));
    } finally { global.fetch = real; }
  }

  r.section('a usual whole day');
  {
    const s = sb({ hvi_burn_log: burns(3400, 6) });
    r.check('nothing until seven finished days', run(s, 'usualDayBurn(7)') === null);
    const t = sb({ hvi_burn_log: burns(3400, 20, 1200) });
    r.check('then their average, today left out', J(t, 'usualDayBurn(7)').kcal === 3400 && J(t, 'usualDayBurn(7)').days === 20);
    const old = JSON.parse(burns(3400, 7)); old[dk(30)] = { dayKcal: 9000, dayDone: true };
    r.check('only the last four weeks count', J(sb({ hvi_burn_log: JSON.stringify(old) }), 'usualDayBurn(7)').kcal === 3400);
  }

  r.section('the target follows the whole day');
  {
    const at = (todayKcal, opts) => {
      const o = opts || {};
      const s = sb({ hvi_integrations: whoop(true), hvi_burn_log: burns(3400, 20, todayKcal, o.extra),
        hvi_diet_meta: JSON.stringify({ goalType: o.goal || 'cut', dailyGoals: { calories: 3000, protein: 200, carbs: 330, fat: 90 } }),
        hvi_workout_log: JSON.stringify(o.workout ? { [dk(0)]: o.workout } : {}) });
      if (o.rest) run(s, 'getTrainingDays = function () { return []; }');
      return { s, t: J(s, 'getTodaysMacroTargets()') };
    };
    const under = at(2100);
    r.check('under a usual day, nothing changes', under.t.day && under.t.day.applied === false && under.t.calories === Math.round(3000 + (Math.round(330 * 1.08) - 330) * 4), JSON.stringify(under.t.day));
    r.check('and the Diet screen says what Whoop counted', /Whoop: 2,100 cal burned so far today\. Your usual day is 3,400/.test(run(under.s, 'whoopTargetLine()')));
    // Carbs are whole grams, so the calories land on a multiple of 4
    const plus = extra => 3000 + Math.round(extra / 4) * 4;
    const over = at(3900);
    r.check('500 past a usual day on a cut: half comes back, 250', over.t.day.applied && over.t.calories === plus(250), `(${over.t.calories})`);
    r.check('said in the reason, with why it is half', /^Whoop: 3,900 cal burned today, 500 more than your usual day · \+250 cal as carbs, half of it so you stay in a deficit/.test(run(over.s, 'macroAdjustReason()')), run(over.s, 'macroAdjustReason()'));
    r.check('and not said twice', run(over.s, 'whoopTargetLine()') === '');
    r.check('not on a cut, all of it', at(3900, { goal: 'maintain' }).t.calories === plus(500));
    r.check('a cut never gets more than 500', at(6000).t.calories === plus(500));
    r.check('and nothing more than 1,000 otherwise', at(6000, { goal: 'maintain' }).t.calories === plus(1000));
    // A logged session already earned more than the day so far says: it stands, once
    const both = at(3600, { extra: { kcal: 1500, strain: 15 }, workout: { source: 'whoop', strain: 15, dayName: 'Football', exercises: [] } });
    // The session alone earns 500 (capped); the day so far, 200 past usual, would earn 100
    r.check('the training is never counted twice', both.t.burn && both.t.burn.extra === 500 && both.t.day.applied === false && both.t.calories === plus(500) + (both.t.protein - 200) * 4, JSON.stringify({ cal: both.t.calories, burn: both.t.burn, day: both.t.day }));
    const rest = at(2000, { rest: true });
    r.check('a quiet rest day keeps its lower carbs', rest.t.carbs === Math.round(330 * 0.75) && !rest.t.day.applied);
    const busyRest = at(4400, { rest: true });
    r.check('a rest day on your feet earns it back', busyRest.t.day.applied && busyRest.t.carbs === 330 + Math.round(500 / 4), JSON.stringify(busyRest.t));
  }

  r.section('the Diet screen always says what Whoop counted');
  {
    const none = sb({});
    r.check('without Whoop, nothing', run(none, 'whoopTargetLine()') === '');
    const old = sb({ hvi_integrations: whoop(false) });
    r.check('a day with no training yet says so', /^Whoop: no training recorded yet today, so 3,\d{3} cal stands\./.test(run(old, 'whoopTargetLine()')), run(old, 'whoopTargetLine()'));
    r.check('and an old connection is asked to reconnect', /Reconnect Whoop in Settings to count your whole day/.test(run(old, 'whoopTargetLine()')));
    const usual = sb({ hvi_integrations: whoop(false), hvi_burn_log: JSON.stringify(Object.assign(JSON.parse(burns(0, 0)), (() => { const b = {}; for (let i = 1; i <= 10; i++) b[dk(i)] = { kcal: 400 }; b[dk(0)] = { kcal: 390, strain: 9 }; return b; })())),
      hvi_sleep_log: JSON.stringify((() => { const n = {}; for (let i = 1; i <= 10; i++) n[dk(i)] = { source: 'whoop', hours: 7 }; return n; })()),
      hvi_workout_log: JSON.stringify({ [dk(0)]: { source: 'whoop', strain: 9, dayName: 'Run', exercises: [] } }) });
    r.check('a usual training day says it was counted', /^Whoop: 390 cal of training today, about a usual day for you \(400\), so 3,000 cal stands\./.test(run(usual, 'whoopTargetLine()')), run(usual, 'whoopTargetLine()'));
    // A usual session leaves the target exactly as set: the badge still says why
    r.check('nothing changed on that day', J(usual, 'getTodaysMacroTargets()').adjusted === false);
    const html = run(usual, 'macroAdjustBadgeHTML()');
    r.check('and the line shows anyway', /d-adjust-badge--note/.test(html) && /d-adjust-whoop">Whoop: 390 cal of training today/.test(html), html.slice(0, 160));
    r.check('beside a change, it shows too', /d-adjust-whoop/.test(run(old, 'macroAdjustBadgeHTML()')));
    const fresh = sb({ hvi_integrations: whoop(true), hvi_burn_log: burns(3400, 3, 1500) });
    r.check('before a week of days, it says when it starts', /Your target starts following it after 7 days of Whoop data\./.test(run(fresh, 'whoopTargetLine()')));
  }

  r.section("Whoop's usual day is offered as a target, never applied");
  {
    const short = sb({ hvi_burn_log: burns(3640, 10) });
    r.check('not before two weeks of days', run(short, 'whoopBaseCheck()') === null && run(short, 'whoopBaseHTML()') === '');
    const s = sb({ hvi_burn_log: burns(3640, 20) });
    const w = J(s, 'whoopBaseCheck()');
    r.check('a cut is 400 under Whoop\'s usual day, as the other suggestion', w.suggested === 3240 && w.offer === true, JSON.stringify(w));
    const html = run(s, 'whoopBaseHTML()');
    r.check('it says where the number comes from, and to trust the scale', /Whoop puts your usual day at <strong>3,640 cal<\/strong>, from your last 20 days/.test(html) && /trust the scale/.test(html) && /onclick="applyWhoopBase\(\)">Use 3,240 cal</.test(html));
    run(s, 'renderDiet && renderDiet()');
    r.check('showing it changes nothing', J(s, 'dietMeta.dailyGoals').calories === 3000);
    run(s, 'applyWhoopBase()');
    const g = J(s, 'dietMeta.dailyGoals');
    r.check('one tap sets it, protein and fat kept, carbs take the difference', g.calories === 3240 && g.protein === 200 && g.fat === 90 && g.carbs === Math.round((3240 - 800 - 810) / 4), JSON.stringify(g));
    r.check('analytics hears the size of the change, not the numbers', J(s, '_tracked').some(([n, p]) => n === 'targets_from_whoop' && p.change === 250 && Object.keys(p).length === 1));
    const close = sb({ hvi_burn_log: burns(3480, 20) });
    r.check('within 150, it only says the target fits', J(close, 'whoopBaseCheck()').offer === false && /already fits it/.test(run(close, 'whoopBaseHTML()')) && !/applyWhoopBase/.test(run(close, 'whoopBaseHTML()')));
  }

  return r.finish();
};
