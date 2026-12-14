// The January challenge (weekly.js MONTHLY, social.js, january.html).
//
// The reel shows a list of eight lines, the page shows it again, and one tap
// puts it in the app. What can go wrong: the three lists drift apart, someone's
// own habits are changed or lost, a new person gets this list on top of the
// starter one, or an existing account opens the link on a new phone and has its
// real habits replaced.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { APP, createSandbox, run, createReporter } = require('./harness');

const read = f => fs.readFileSync(path.join(APP, f), 'utf8');
const SRC = read('weekly.js');
const FILES = ['data.js', 'weekly.js', 'app.js', 'workout.js', 'diet.js', 'connect.js', 'social.js', 'profile.js'];
const REEL = ['Sleep 7+ hours', 'Train 3x a week', 'Hit your protein', 'Hit your water goal', 'Read 10 pages',
  'Write one line at night', 'No phone for the first 30 minutes', 'Never miss twice'];
const IDS = ['h08', 'j01', 'h13', 'h07', 'j02', 'j03', 'j04'];
const MO = 'mo_2027_01';
const wait = ms => new Promise(r => setTimeout(r, ms));
const J = v => JSON.stringify(v);

function weekly() {
  const ctx = vm.createContext({ TextEncoder, btoa: s => Buffer.from(s, 'binary').toString('base64'), encodeURIComponent, Date });
  vm.runInContext(SRC + '\nthis.AreteWeekly = AreteWeekly;', ctx, { filename: 'weekly.js' });
  return ctx.AreteWeekly;
}

// The app's clock, set to the morning of a day; `_day = '…'` moves it.
const CLOCK = day => `
  var _day = ${J(day)}, _RealDate = Date;
  Date = class extends _RealDate {
    constructor(...a) { if (a.length) super(...a); else super(_RealDate.parse(_day + 'T09:30:00')); }
    static now() { return _RealDate.parse(_day + 'T09:30:00'); }
  };`;

// An app with its data loaded, on a day of our choosing.
function app({ store, day = '2027-01-01', habits, log = {}, links, files = FILES } = {}) {
  const s = createSandbox({ files, store: Object.assign({ hvi_challenges: '[]', hvi_onboarded: 'true' },
    links ? { hvi_habit_links: J(links) } : {}, store || {}) });
  run(s, CLOCK(day));
  run(s, `
    settings={units:'metric'}; curView='challenges'; meta={quoteIndex:0};
    track=function(n,p){_tracked.push([n,p])}; go=function(v){_nav.push(v)};
    journal={}; workoutLog={}; workoutMeta={}; mealLog={}; sleepLog={}; gamification={xp:0,pillarXP:{}}; achievements=[]; prs={}; weightLog={}; routineLog={};
    dietMeta={dailyGoals:{calories:2500,protein:180}};
    _toasts=[]; _showToast=function(m){_toasts.push(m)};
    playSound=function(){}; awardXP=function(){}; launchConfetti=function(){}; showMilestone=function(){}; checkMilestones=function(){};
    habits=${habits ? J(habits) : "starterHabits('all')"};
    log=${J(log)}; habits.forEach(h=>{ if(!log[h.id]) log[h.id]={streak:0,lastCompletedDate:'',completedToday:false}; });
    LS.set('hvi_habits',habits); LS.set('hvi_log',log);
    ${links ? '' : "LS.set('hvi_habit_links', starterLinks(habits));"}
  `);
  return s;
}
const get = (s, expr) => JSON.parse(run(s, `JSON.stringify(${expr})`) || 'null');
const ids = s => get(s, 'habits.map(h=>h.id)');
const mine = s => get(s, '_getChallenges()')[0] || {};

module.exports = async function () {
  const r = createReporter('january');
  const W = weekly();
  const M = W.monthlyById(MO);

  r.section('one list, the same everywhere');
  {
    r.check('the app has the eight lines the reel shows, in order', J([...M.list.map(h => h.name), M.rule]) === J(REEL));
    const page = [...read('january.html').match(/<ol class="list">([\s\S]*?)<\/ol>/)[1].matchAll(/<li>(.*?)<\/li>/g)].map(m => m[1]);
    r.check('and so does the page', J(page) === J(REEL), J(page));
    // Saved in people's data and in links that are out there
    r.check('its ids are the ones already handed out', J(M.list.map(h => h.id)) === J(IDS) && M.id === MO);
    const lib = get(createSandbox({ files: ['data.js'] }), 'HABIT_LIBRARY.map(h=>h.id)');
    r.check('h-ids are the app\'s own habits, j-ids are not', M.list.every(h => (h.id[0] === 'h') === lib.includes(h.id)));
    r.check('January is 31 days, one to thirty-one', M.startDate === '2027-01-01' && M.endDate === '2027-01-31');
  }

  r.section('when it is offered, and what joining late means');
  {
    r.check('not offered on December 19', W.monthly('2026-12-19') === null);
    r.check('offered from December 20 to January 25', ['2026-12-20', '2026-12-31', '2027-01-01', '2027-01-25'].every(d => (W.monthly(d) || {}).id === MO));
    r.check('not after', W.monthly('2027-01-26') === null);
    const f = d => { const x = W.monthlyFrom(M, d); return x && [x.startDate, x.endDate, x.duration, x.goal].join(' '); };
    r.check('a link works before it is offered, and waits for the 1st', f('2026-12-13') === '2027-01-01 2027-01-31 31 25', f('2026-12-13'));
    r.check('on the 1st, the whole month: 25 of 31', f('2027-01-01') === '2027-01-01 2027-01-31 31 25');
    r.check('on the 10th, what is left: 18 of 22', f('2027-01-10') === '2027-01-10 2027-01-31 22 18', f('2027-01-10'));
    r.check('on the 25th, a last week: 6 of 7', f('2027-01-25') === '2027-01-25 2027-01-31 7 6', f('2027-01-25'));
    r.check('closed on the 26th', f('2027-01-26') === null);
  }

  r.section('someone new starts on this list, and only this list');
  {
    const s = app({ day: '2026-12-28', store: { hvi_onboarded: 'false' } });
    run(s, "showFeatureTour=function(){_nav.push('tour')}");
    run(s, `acceptChallenge(${J(decodeURIComponent(W.payload(M)))})`);
    r.check('seven habits, not seven and the starter five', J(ids(s)) === J(IDS), J(ids(s)));
    r.check('training is three times a week, the rest every day', get(s, 'habits').every(h => h.id === 'j01' ? h.schedule === 'weekly' && h.perWeek === 3 : !h.schedule));
    r.check('five tick themselves: sleep, workout, protein, water, journal', J(get(s, "LS.get('hvi_habit_links',{})")) === J({ h08: 'sleep', j01: 'workout', h13: 'protein', h07: 'water', j03: 'journal' }), J(get(s, "LS.get('hvi_habit_links',{})")));
    r.check('nothing of the starter list is left in the log', J(Object.keys(get(s, 'log')).sort()) === J([...IDS].sort()));
    r.check('setup says the challenge is in', /You're in the challenge/.test(run(s, '_obWelcomeSub()')));
    run(s, "_obPath='fitness'; _obName=''; _nav.length=0; obFinish()");
    r.check('choosing a path in setup does not swap the list out', J(ids(s)) === J(IDS), J(ids(s)));
    r.check('and setup ends on the challenge, with no tour over it', J(get(s, '_nav')) === J(['challenges']), J(get(s, '_nav')));
  }

  r.section('someone who already uses Arete keeps everything');
  {
    const own = [
      { id: 'h05', name: 'Morning workout / movement (30+ min)', category: 'fitness' },
      { id: 'h08', name: 'Lights out early', category: 'health' },
      { id: 'cu1', name: 'Call my brother', category: 'social', schedule: 'specific', days: [0] },
      { id: 'cu2', name: 'read 10 Pages ', category: 'learning' },
    ];
    const log = { h05: { streak: 9, lastCompletedDate: '2027-01-02', completedToday: false }, cu1: { streak: 3, lastCompletedDate: '2026-12-27', completedToday: false } };
    const links = { h05: 'workout' };
    const s = app({ day: '2027-01-03', habits: own, log, links });
    run(s, `joinMonthlyChallenge('${MO}')`);
    r.check('their habits are the same, first, in order', J(get(s, 'habits.slice(0,4)')) === J(own));
    r.check('with their streaks', get(s, 'log.h05.streak') === 9 && get(s, 'log.cu1.streak') === 3);
    r.check('only what was missing is added', J(ids(s).slice(4)) === J(['h13', 'h07', 'j03', 'j04']), J(ids(s)));
    r.check('their own workout, sleep and reading habits count for the list', J(mine(s).habits) === J(['h08', 'h05', 'h13', 'h07', 'cu2', 'j03', 'j04']), J(mine(s).habits));
    r.check('a habit they had unlinked stays unlinked', !('h08' in get(s, "LS.get('hvi_habit_links',{})")));
    run(s, `joinMonthlyChallenge('${MO}')`);
    r.check('joining twice changes nothing', ids(s).length === 8 && get(s, '_getChallenges().length') === 1 && /already joined/.test(get(s, '_toasts').pop()));
    const t = get(s, '_tracked').filter(x => x[0] === 'challenge_accepted');
    r.check('analytics hears the challenge once, and no habit names', J(t) === J([['challenge_accepted', { template: MO }]]), J(t));
    run(s, 'removeChallenge(_getChallenges()[0].id)');
    r.check('leaving the challenge leaves the habits', ids(s).length === 8);

    // Skipped setup and never touched the five they were given: still theirs
    const b = app({ day: '2027-01-03' });
    const seed = ids(b);
    run(b, `joinMonthlyChallenge('${MO}')`);
    r.check('an untouched starter list is only replaced before setup ends', J(ids(b).slice(0, seed.length)) === J(seed), J(ids(b)));

    const late = app({ day: '2027-01-26' });
    const was = ids(late);
    run(late, `joinMonthlyChallenge('${MO}')`);
    r.check('an old link after the 25th adds nothing and says why', J(ids(late)) === J(was) && !get(late, '_getChallenges().length') && /closed/.test(get(late, '_toasts').pop()));
  }

  r.section('a day counts at five of the seven');
  {
    const s = app({ day: '2027-01-01', store: { hvi_onboarded: 'false' } });
    run(s, `joinMonthlyChallenge('${MO}'); LS.set('hvi_onboarded', true)`);
    const p = () => get(s, '_challengeProgress(_getChallenges()[0])');
    run(s, "['h08','h13','h07','j02'].forEach(id=>tapHabit(id,''))");
    r.check('four do not', p().count === 0 && p().today === 4, J(p()));
    run(s, "tapHabit('j04','')");
    r.check('five do', p().count === 1 && p().today === 5);
    run(s, "tapHabit('j04','')");
    r.check('taking one back takes the day back', p().count === 0);
    // The line in the journal ticks its habit, which makes the day
    run(s, "journal[today()]={wins:'Slept, trained, read.'}; checkJournalTriggers()");
    r.check('the journal line ticks itself and the day counts', get(s, 'log.j03.completedToday') === true && p().count === 1);

    // Four days later: kept, kept, missed, missed
    run(s, `_day='2027-01-04'; Object.values(log).forEach(e=>{e.completedToday=false});
      LS.set('hvi_habit_history', { h08:['2027-01-01','2027-01-02','2027-01-03'], h13:['2027-01-01','2027-01-02'], h07:['2027-01-01','2027-01-02'],
        j02:['2027-01-01','2027-01-02'], j03:['2027-01-01'], j01:['2027-01-02'], j04:[] });`);
    r.check('past days are read from the history', J(p().marks) === J([true, true, false, false]) && p().count === 2, J(p()));
    const card = run(s, 'renderChallenges(), document.getElementById("view").innerHTML');
    r.check('a square for each of the 31 days', (card.match(/class="chal-day[ "]/g) || []).length === 31);
    r.check('two kept, one missed, today marked', (card.match(/chal-day kept/g) || []).length === 2 && (card.match(/chal-day missed/g) || []).length === 1 && (card.match(/ now"/g) || []).length === 1);
    r.check('after a miss, it says today matters', card.includes('Yesterday slipped, so today matters. 5 more to go.'));
    run(s, `_day='2027-02-03'`);
    r.check('in February the count stands, over 31 days and no more', p().count === 2 && p().marks.length === 31, J(p()));
    const over = run(s, 'renderChallenges(), document.getElementById("view").innerHTML');
    r.check('and the month moves to the past ones', /chal-card-past[\s\S]*January Challenge/.test(over) && !/chal-days/.test(over));
  }

  r.section('the Challenges screen and home');
  {
    const s = app({ day: '2026-12-29' });
    let html = run(s, 'renderChallenges(), document.getElementById("view").innerHTML');
    r.check('the card shows the whole list', REEL.every(x => html.includes(`>${x}</li>`)));
    r.check('and says it only adds', /Adds \d habits? to yours\. The ones you have stay as they are\./.test(html));
    r.check('above the weekly one', html.indexOf('joinMonthlyChallenge') > -1 && html.indexOf('joinMonthlyChallenge') < html.indexOf('joinWeeklyChallenge'));
    const offer = run(s, '_homeChallengeHTML(0)');
    r.check('home offers it without waiting for a streak', /January Challenge/.test(offer) && /never miss twice/.test(offer), offer && offer.slice(0, 80));
    run(s, `joinMonthlyChallenge('${MO}')`);
    html = run(s, 'renderChallenges(), document.getElementById("view").innerHTML');
    r.check('once joined, the month comes before another Join', html.indexOf('January Challenge') < html.indexOf('joinWeeklyChallenge') && !/joinMonthlyChallenge/.test(html));
    r.check('and says when it starts, by date', /Starts January 1</.test(html) && /you can start today/.test(html));
    // The week under way is not hidden by a month that has not begun
    run(s, "LS.set('hvi_challenges', _getChallenges().concat([{ id:'w', templateId:'wk_sleep7', icon:'x', name:'The week', metric:'sleep_nights', goal:5, duration:7, startDate:'2026-12-28', endDate:'2027-01-03', weekly:true }]))");
    r.check('home shows the one under way first', /The week/.test(run(s, '_homeChallengeHTML(0)')));
    const quiet = app({ day: '2026-12-14' });
    r.check('before December 20 the app looks as it did', !/January/.test(run(quiet, 'renderChallenges(), document.getElementById("view").innerHTML')) && run(quiet, '_homeChallengeHTML(0)') === '');
    run(s, `_shared=[]; navigator.share=function(o){_shared.push(o); return Promise.resolve();}; reshareChallenge(_getChallenges()[0].id)`);
    const sh = get(s, '_shared')[0] || {};
    r.check('sharing it sends the page, not "this week\'s challenge"', /^https:\/\/get-arete\.com\/january/.test(sh.url || '') && !/week/.test(sh.text || '') && !/[—–]/.test(sh.text || ''), J(sh));
  }

  // The real startup, against a stand-in for the cloud.
  r.section('an existing account is never overwritten');
  {
    const cloud = {
      hvi_habits: [{ id: 'cu1', name: 'Call my brother', category: 'social' }, { id: 'h08', name: 'Sleep 7+ hours', category: 'health' }],
      hvi_log: { cu1: { streak: 40, lastCompletedDate: '', completedToday: false }, h08: { streak: 0, lastCompletedDate: '', completedToday: false } },
      hvi_habit_links: { h08: 'sleep' }, hvi_challenges: [], hvi_onboarded: true,
    };
    const session = J({ access_token: 'a.' + Buffer.from(J({ exp: 4e9 })).toString('base64') + '.c', refresh_token: 'r', user: { id: 'u1' } });
    const boot = async (store, search, slow) => {
      const s = createSandbox({
        files: ['data.js', 'weekly.js', 'app.js', 'connect.js', 'premium.js', 'workout.js', 'diet.js', 'profile.js'], store,
        fetch: async (url, o) => {
          const get = !o.method || o.method === 'GET';
          if (/hvi_data/.test(url) && get) await wait(slow || 0);
          return { ok: true, status: 200, text: async () => '', json: async () => (/hvi_data/.test(url) && get ? [{ data: JSON.parse(J(cloud)) }] : {}) };
        },
      });
      run(s, CLOCK('2026-12-28'));
      run(s, `document.addEventListener=function(){}; location.search=${J(search || '')}; go=function(v){_nav.push(v); curView=v}; renderOnboarding=function(){}; history={replaceState(){}};
        checkReset=function(){}; _showToast=function(){}; showToast=function(){}; curView='home';`);
      run(s, 'init()');
      // social.js is loaded after the page has started, as in index.html
      vm.runInContext(read('social.js'), s, { filename: 'social.js' });
      return s;
    };
    const s = await boot({ hvi_session: session, hvi_analytics: 'denied' }, '?challenge=' + W.payload(M), 900);
    await wait(700);
    r.check('on a slow connection it waits for the account before adding', !run(s, "localStorage.getItem('hvi_challenges')") || run(s, "localStorage.getItem('hvi_challenges')") === '[]');
    await wait(1400);
    r.check('a new phone: their own habits first, then the missing ones', J(ids(s).slice(0, 2)) === J(['cu1', 'h08']) && ids(s).length === 8, J(ids(s)));
    r.check('with the streak from the account', get(s, 'log.cu1.streak') === 40);
    r.check('and they are in the challenge', mine(s).templateId === MO);

    // Joined as a guest, then signed in: the account replaces the device
    const guest = { hvi_analytics: 'denied', hvi_onboarded: 'true', hvi_habits: J(M.list.map(({ id, name, category }) => ({ id, name, category }))),
      hvi_log: J({ j04: { streak: 2, lastCompletedDate: '2026-12-27', completedToday: false } }), hvi_challenges: J([{ id: 'g', templateId: MO, monthly: true, endDate: '2027-01-31' }]),
      hvi_monthly_joined: J({ id: MO, from: '2026-12-26' }), hvi_session: session };
    const g = await boot(guest);
    await wait(500);
    r.check('signing in as a guest keeps the challenge', mine(g).templateId === MO && mine(g).startDate === '2027-01-01', J(mine(g)));
    r.check('on top of the account\'s own habits', J(ids(g).slice(0, 2)) === J(['cu1', 'h08']) && ids(g).length === 8, J(ids(g)));
    r.check('with what they ticked as a guest', get(g, 'log.j04.streak') === 2);
    r.check('and only once', run(g, "localStorage.getItem('hvi_monthly_joined')") === null && get(g, '_getChallenges().length') === 1);
  }
  {
    const s = app({ day: '2026-12-28' });
    run(s, `joinMonthlyChallenge('${MO}')`);
    r.check('a guest\'s join is noted for that', get(s, "LS.get('hvi_monthly_joined',null)").id === MO);
    run(s, 'removeChallenge(_getChallenges()[0].id)');
    r.check('and forgotten when they leave it', run(s, "localStorage.getItem('hvi_monthly_joined')") === null);
  }

  r.section('the page');
  {
    const html = read('january.html');
    const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
    r.check('is in the sitemap and linked from the site', read('sitemap.xml').includes('<loc>https://get-arete.com/january</loc>') && read('landing.html').includes('href="/january"') && read('challenge.html').includes('href="/january"'));
    r.check('without scripts, the button already joins January', (html.match(/id="join" href="\/\?challenge=([^"]+)"/) || [])[1] === W.payload(M));
    r.check('is faceless', !/Oskar|Steinicke|Saint Joseph|\bSJU\b|soccer|football|Philadelphia|Philly|Denmark|Danish|\bD1\b|college athlete/i.test(html));
    r.check('has no em dashes', !/[—–]/.test(text));
    r.check('loads no analytics of its own', !/googletagmanager|gtag\(|posthog/i.test(html));
    r.check('has one h1', (html.match(/<h1/g) || []).length === 1);
    r.check('both pages load the same weekly.js', (html.match(/weekly\.js\?v=(\d+)/) || [])[1] === (read('challenge.html').match(/weekly\.js\?v=(\d+)/) || [])[1]);
    // The App Store version (1.0.1) has no January challenge, so a visitor sent
    // there could not join. Drop this once a build with it is live.
    r.check('keeps people on the web app until the iPhone app has it', !/apple-itunes-app|apps\.apple\.com/.test(html));

    const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
    const page = (day, { source, ua } = {}) => {
      const p = day.split('-').map(Number);
      const fixed = new Date(p[0], p[1] - 1, p[2], 9, 30).getTime();
      class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } }
      const els = {};
      const el = id => els[id] || (els[id] = { id, textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.on = f; } });
      const ctx = vm.createContext({ Date: FakeDate, TextEncoder, btoa: s => Buffer.from(s, 'binary').toString('base64'), encodeURIComponent, URLSearchParams, String, navigator: { userAgent: ua || '' }, setTimeout });
      ctx.window = ctx; ctx.document = { getElementById: el };
      vm.runInContext(SRC, ctx);
      ctx.areteSource = () => source || null;
      vm.runInContext(script, ctx);
      return els;
    };
    const dec = page('2026-12-28', { source: { utm_source: 'instagram', utm_campaign: 'january' }, ua: 'Mozilla/5.0 (iPhone) AppleWebKit Mobile/15E148 Instagram 400.0.0' });
    r.check('Join carries where they came from', dec.join.attrs.href === '/?challenge=' + W.payload(M) + '&utm_source=instagram&utm_campaign=january', dec.join.attrs.href);
    r.check('in Instagram\'s browser it says how to keep the habits', dec.keep.hidden === false && /Instagram.s own browser/.test(dec.keep.textContent));
    const safari = page('2026-12-28', { ua: 'Mozilla/5.0 (iPhone) AppleWebKit Version/19.0 Mobile/15E148 Safari/604.1' });
    r.check('in Safari it does not', !safari.keep);
    const mid = page('2027-01-10');
    r.check('on January 10 it gives the days left, as the app will', /22 days left, keep 18/.test(mid.lede.textContent) && /18 of the 22/.test(mid.goal.textContent), mid.lede.textContent);
    const feb = page('2027-02-02', { source: { utm_source: 'instagram' } });
    r.check('when it is over it points to the weekly one', feb.join.attrs.href === '/challenge?utm_source=instagram' && /closed/.test(feb.lede.textContent));
  }

  return r.finish();
};
