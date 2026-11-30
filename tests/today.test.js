// The daily spine: what to do today, and a number that a missed day does not
// destroy.
//
// The old home screen led with a streak count, which is the one metric that
// punishes hardest exactly when someone is most likely to quit. These checks
// hold the replacement to its promise: consistency counts only the days a
// habit was actually due, a single miss costs a shield rather than the streak,
// and the priority list can explain its own order.
const { createSandbox, run, runCatching, createReporter } = require('./harness');

const ALL = ['data.js', 'app.js', 'connect.js', 'today.js', 'premium.js', 'workout.js',
             'diet.js', 'integrations.js', 'profile.js', 'social.js'];

const dk = n => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA'); };

const BASE = `
  settings={}; curView='home'; track=function(){}; history={pushState:function(){}};
  setTimeout=function(){}; go=function(v){ _went=v; }; _went='';
  playSound=function(){}; haptic=function(){}; awardXP=function(){}; launchConfetti=function(){};
  checkDailyQuests=function(){}; checkAchievements=function(){}; checkMilestones=function(){};
  showToast=function(t){ _toasts.push(t); }; _toasts=[];
  renderHabits=function(){}; refreshPillarRing=function(){};
  journal={}; meta={lastOpenedDate:'',quoteIndex:0,totalPerfectDays:0};
  workoutLog={}; workoutMeta={activeProgram:'ppl',currentDayIndex:0,lastWorkoutDate:''};
  mealLog={}; dietMeta={dailyGoals:{calories:2000,protein:150,carbs:200,fat:60}};
  weightLog={}; sleepLog={}; prs={}; achievements=[]; challenges=[]; goals=[];
  gamification={xp:0,level:1,pillarXP:{}}; routines={}; routineLog={};
  habitLinks={}; tdeeProfile=null; customPrograms={}; integrations={};
`;

function sb(store, extra) {
  const s = createSandbox({ files: ALL, store: Object.assign({ hvi_onboarded: 'true' }, store) });
  run(s, BASE);
  run(s, `
    habits = JSON.parse(localStorage.getItem('hvi_habits') || '[]');
    log = JSON.parse(localStorage.getItem('hvi_log') || '{}');
  `);
  if (extra) run(s, extra);
  return s;
}

// One daily habit, kept on the days listed.
function daily(doneDaysAgo) {
  const hist = { h1: doneDaysAgo.map(dk) };
  return {
    hvi_habits: JSON.stringify([{ id: 'h1', name: 'Read', category: 'learning', schedule: 'daily' }]),
    hvi_log: JSON.stringify({ h1: { streak: 3, lastCompletedDate: dk(doneDaysAgo[0] ?? 1), completedToday: doneDaysAgo.includes(0) } }),
    hvi_habit_history: JSON.stringify(hist),
  };
}

module.exports = function () {
  const r = createReporter('today');

  r.section('consistency counts the days a habit was actually due');
  {
    // Kept 5 of the last 7 days, missing two.
    const s = sb(daily([1, 2, 3, 5, 6]));
    const c = run(s, `consistency7('h1')`);
    r.check('due is the whole window for a daily habit', c.due === 7, `(due ${c.due})`);
    r.check('done counts the kept days', c.done === 5, `(done ${c.done})`);
    r.check('and the text says so', run(s, `consistencyText(consistency7('h1'))`) === '5 of last 7',
      `(${run(s, `consistencyText(consistency7('h1'))`)})`);
  }

  // A Mon/Wed/Fri habit kept every Mon, Wed and Fri is perfect, not 43%.
  r.section('a habit due three days a week is judged on those three days');
  {
    // Calendar days back, not 24-hour steps: the day the clocks go back has 25
    // hours, and in its last hour "24 hours ago" is still today.
    const dows = [0, 1, 2, 3, 4, 5, 6].map(i => { const d = new Date(); d.setDate(d.getDate() - i); return d.getDay(); });
    const dueDays = [1, 3, 5];                       // Mon, Wed, Fri
    const dueOffsets = [0, 1, 2, 3, 4, 5, 6].filter(i => dueDays.includes(dows[i]));
    const s = sb({
      hvi_habits: JSON.stringify([{ id: 'h1', name: 'Gym', category: 'fitness', schedule: 'specific', days: dueDays }]),
      hvi_log: JSON.stringify({ h1: { streak: 2, lastCompletedDate: dk(dueOffsets[0] || 1), completedToday: dueOffsets.includes(0) } }),
      hvi_habit_history: JSON.stringify({ h1: dueOffsets.map(dk) }),
    });
    const c = run(s, `consistency7('h1')`);
    r.check('only due days are counted', c.due === dueOffsets.length, `(due ${c.due}, expected ${dueOffsets.length})`);
    r.check('kept every one of them', c.pct === 1, `(${c.done}/${c.due})`);
  }

  r.section('a brand new habit is not reported as failing');
  {
    const s = sb({
      hvi_habits: JSON.stringify([{ id: 'h1', name: 'Read', schedule: 'daily' }]),
      hvi_log: JSON.stringify({ h1: { streak: 0, lastCompletedDate: '', completedToday: false } }),
      hvi_habit_history: JSON.stringify({}),
    });
    const txt = run(s, `consistencyText(consistency7('h1'))`);
    r.check('no zero-shaming', !/0 of/.test(txt), `(${txt})`);
  }

  // The habit row used to read "Start your streak" the day after a miss, which
  // erases a fortnight of work in four words.
  r.section('the habit row shows consistency, not a broken streak');
  {
    const s = sb(daily([1, 2, 3, 4, 5, 6]));   // kept six days, missed today only
    run(s, `log.h1.streak = 0; log.h1.completedToday = false;`);
    const html = run(s, `habitRowHTML(habits[0])`);
    r.check('does not say "Start your streak"', !/Start your streak/.test(html), '(streak language survived)');
    r.check('reports the six kept days', /6 of last 7/.test(html), `(${(html.match(/hi-streak[^>]*>([^<]*)</) || [])[1]})`);
  }

  r.section('one missed day spends a shield instead of the streak');
  {
    const s = sb(daily([2, 3, 4, 5]), `gamification.streakShields = 2;`);
    run(s, `log.h1.streak = 12; log.h1.lastCompletedDate = ${JSON.stringify(dk(2))}; log.h1.completedToday = false;`);
    run(s, `validateStreaks()`);
    r.check('the streak survives', run(s, 'log.h1.streak') === 12, `(streak ${run(s, 'log.h1.streak')})`);
    r.check('a shield was spent', run(s, 'getStreakShields()') === 1, `(${run(s, 'getStreakShields()')} left)`);
    r.check('and the user is told', run(s, '_toasts').some(t => /shield/i.test(t)), `(${JSON.stringify(run(s, '_toasts'))})`);
    // The point of the shield: completing it today has to continue the count.
    run(s, `tapHabit('h1','')`);
    r.check('completing today continues the streak', run(s, 'log.h1.streak') === 13,
      `(streak ${run(s, 'log.h1.streak')})`);
  }

  // The toast is gone in three seconds; the row is where the habit is read.
  r.section('the covered habit shows its shield for the rest of the day');
  {
    const s = sb(Object.assign(daily([2, 3, 4, 5]), {
      hvi_habits: JSON.stringify([{ id: 'h1', name: 'Read', schedule: 'daily' }, { id: 'h2', name: 'Run', schedule: 'daily' }]),
    }), `gamification.streakShields = 2;`);
    run(s, `log.h1.streak = 12; log.h1.lastCompletedDate = ${JSON.stringify(dk(2))}; log.h1.completedToday = false;
            log.h2 = { streak: 0, lastCompletedDate: '', completedToday: false };`);
    run(s, `validateStreaks()`);
    const first = run(s, `habitRowHTML(habits[0])`);
    const again = run(s, `habitRowHTML(habits[0])`);
    const other = run(s, `habitRowHTML(habits[1])`);
    r.check('the covered habit carries the shield', /hi-shield/.test(first), '(no badge on the row)');
    r.check('it stamps in the first time only', /hi-shield--new/.test(first) && !/hi-shield--new/.test(again),
      '(the stamp replays on every render)');
    r.check('an uncovered habit does not', !/hi-shield/.test(other), '(badge on the wrong habit)');
    run(s, `localStorage.setItem('hvi_shield_saves', JSON.stringify({ date: ${JSON.stringify(dk(1))}, ids: ['h1'] }))`);
    r.check('and it is gone the next day', !/hi-shield/.test(run(s, `habitRowHTML(habits[0])`)), '(yesterday\'s shield still shown)');
  }

  r.section('with no shield, or a longer gap, the streak still breaks');
  {
    const s = sb(daily([2, 3, 4]), `gamification.streakShields = 0;`);
    run(s, `log.h1.streak = 12; log.h1.lastCompletedDate = ${JSON.stringify(dk(2))}; validateStreaks()`);
    r.check('no shield means it breaks', run(s, 'log.h1.streak') === 0, `(${run(s, 'log.h1.streak')})`);

    const s2 = sb(daily([4, 5, 6]), `gamification.streakShields = 3;`);
    run(s2, `log.h1.streak = 12; log.h1.lastCompletedDate = ${JSON.stringify(dk(4))}; validateStreaks()`);
    r.check('three missed days is not shielded', run(s2, 'log.h1.streak') === 0, `(${run(s2, 'log.h1.streak')})`);
    r.check('and no shield was wasted on it', run(s2, 'getStreakShields()') === 3, `(${run(s2, 'getStreakShields()')})`);
  }

  r.section('the spine leads with what is slipping');
  {
    const s = sb({
      hvi_habits: JSON.stringify([
        { id: 'solid', name: 'Read', schedule: 'daily' },
        { id: 'slipping', name: 'Meditate', schedule: 'daily' },
      ]),
      hvi_log: JSON.stringify({
        solid: { streak: 6, lastCompletedDate: dk(1), completedToday: false },
        slipping: { streak: 0, lastCompletedDate: dk(6), completedToday: false },
      }),
      hvi_habit_history: JSON.stringify({
        solid: [1, 2, 3, 4, 5, 6].map(dk),
        slipping: [6].map(dk),
      }),
    });
    const p = run(s, 'todayPriorities()');
    r.check('the neglected habit is first', p[0] && p[0].id === 'slipping', `(${p.map(x => x.id).join(', ')})`);
    r.check('it says why', /Slipping/.test(p[0] && p[0].why || ''), `(${p[0] && p[0].why})`);
    r.check('at most three items', p.length <= 3, `(${p.length})`);
  }

  r.section('an open goal holds one of the three slots');
  {
    const s = sb({
      hvi_habits: JSON.stringify([
        { id: 'a', name: 'A', schedule: 'daily' }, { id: 'b', name: 'B', schedule: 'daily' },
        { id: 'c', name: 'C', schedule: 'daily' }, { id: 'd', name: 'D', schedule: 'daily' },
      ]),
      hvi_log: JSON.stringify(Object.fromEntries(['a','b','c','d'].map(k =>
        [k, { streak: 0, lastCompletedDate: '', completedToday: false }]))),
      hvi_goals: JSON.stringify([{ id: 'g1', text: 'Run a half marathon', done: false }]),
    });
    const p = run(s, 'todayPriorities()');
    r.check('the goal is present', p.some(x => x.kind === 'goal'), `(${p.map(x => x.kind).join(', ')})`);
    r.check('habits still fill the rest', p.filter(x => x.kind === 'habit').length === 2, `(${p.length} items)`);
  }

  r.section('a finished day offers reflection instead of an empty panel');
  {
    const s = sb(daily([0]));
    run(s, `log.h1.completedToday = true;`);
    const p = run(s, 'todayPriorities()');
    r.check('something is still offered', p.length > 0);
    r.check('and it is the reflection', p[0].kind === 'reflect', `(${p[0].kind})`);
  }

  r.section('the spine renders for someone with nothing at all');
  {
    const s = sb({ hvi_habits: '[]', hvi_log: '{}' });
    const res = runCatching(s, 'todaySpineHTML()');
    r.check('it does not throw', res.ok, `(${res.error})`);
    const html = run(s, 'todaySpineHTML()');
    r.check('it renders something', typeof html === 'string' && html.length > 0);
    r.check('no NaN leaks into the markup', !/NaN|undefined/.test(html), '(bad interpolation)');
  }

  r.section('mood is one tap and survives a reload');
  {
    const s = sb(daily([1]));
    run(s, `setTodayMood(4)`);
    r.check('stored', (run(s, 'todayMood()') || {}).mood === 4, `(${JSON.stringify(run(s, 'todayMood()'))})`);
    r.check('persisted', /"mood":4/.test(s.localStorage._d.hvi_mood_log || ''), `(${s.localStorage._d.hvi_mood_log})`);
    run(s, `setTodayMood(99)`);
    r.check('out-of-range is clamped, not stored raw', (run(s, 'todayMood()') || {}).mood === 5,
      `(${JSON.stringify(run(s, 'todayMood()'))})`);
    // Every other per-day log travels with the account; one that silently does
    // not is a support question waiting to happen.
    r.check('and it syncs like every other daily log',
      run(s, `SYNC_KEYS.includes('hvi_mood_log')`), '(mood would not follow you to another device)');
  }

  // Asking someone who chose "forge discipline" for a training split and a
  // protein target is two screens of setup about a part of the app they just
  // said they were not here for.
  r.section('onboarding only asks what the chosen path needs');
  {
    const s = sb({});
    const plan = p => { run(s, `_obPath='${p}'`); return run(s, '_obPlan()'); };
    r.check('habits path is three steps', plan('habits').length === 3, `(${plan('habits').join(',')})`);
    r.check('and skips the training split', !plan('habits').includes(4));
    r.check('and skips the macro targets', !plan('habits').includes(5));
    r.check('fitness keeps the split', plan('fitness').includes(4) && !plan('fitness').includes(5),
      `(${plan('fitness').join(',')})`);
    r.check('nutrition keeps the macros', plan('nutrition').includes(5) && !plan('nutrition').includes(4),
      `(${plan('nutrition').join(',')})`);
    r.check('the full path still asks everything', plan('all').length === 5, `(${plan('all').join(',')})`);

    // Skipping a screen must not leave the targets it would have set undefined.
    run(s, `_obPath='habits'; _went=''; obFinish();`);
    const goals = JSON.parse(s.localStorage._d.hvi_diet_meta || '{}').dailyGoals || {};
    r.check('macro targets are still sane', goals.calories > 0 && goals.protein > 0,
      `(${JSON.stringify(goals)})`);
    r.check('onboarding is marked done', s.localStorage._d.hvi_onboarded === 'true');
  }

  // Home opens on the character, not on a Today box. The box was removed at
  // the owner's request: with the readiness card below it, home said "Today"
  // twice and led with a block of small text.
  r.section('home opens on the character, with no Today box above it');
  {
    const why = 'I want to be the kind of person who does what he said he would.';
    const s = sb({ hvi_why: JSON.stringify(why), hvi_goals: JSON.stringify([{ id: 'g1', text: 'Bench 100', done: false }]) },
      `settings={}; meta.lastOpenedDate=today(); editWhy=function(){ _edited=true; }; _edited=false;`);
    const html = run(s, `renderHome(); document.getElementById('view').innerHTML`) || '';
    r.check('the Today box is not drawn', !/td-spine/.test(html), '(the box is back)');
    r.check('the first thing on the page is the character', /^\s*<div class="hm-hero/.test(html), `(${html.trim().slice(0, 40)})`);
    r.check('home says "Today" once', (html.match(/>Today</g) || []).length === 1, `(${(html.match(/>Today</g) || []).length} times)`);
    // What the in-place updates look for after a tick.
    r.check('the XP bar under the figure can be found', /id="hm-xp-fill" style="width:[\d.]+%"/.test(html), '(XP gains have nowhere to land)');
    // The pillar rings moved to Profile (Nov 30), one row per pillar.
    r.check('home has no strip of pillar rings any more', !/id="hm-pc-/.test(html));
    const prof = run(s, `curView='stats'; window._statsSubView='profile'; renderStats(); document.getElementById('view').innerHTML`) || '';
    r.check('each pillar has its ring on Profile', (prof.match(/id="pf-pl-/g) || []).length === run(s, 'PILLARS.length'), '(pillars cannot be reached)');
    run(s, `curView='home'`);

    // The Why and the goals lived on that box. They must still be reachable.
    const profile = require('fs').readFileSync(require('path').join(require('./harness').APP, 'profile.js'), 'utf8');
    r.check('goals are one tap from Profile', /onclick="go\('goals'\)">\$\{icon\('flag'\)\}<span>My Goals<\/span>/.test(profile), '(no way to reach goals)');
    r.check('and the Why is edited from the goals screen', /class="goals-why[^"]*" onclick="editWhy\(\)"/.test(profile), '(no way to change the Why)');
  }

  // Nothing on home may be smaller than body text. It had a dozen 10px
  // letterspaced capitals labels; the complaint was "small text everywhere".
  r.section('home has no tiny text');
  {
    const css = require('fs').readFileSync(require('path').join(require('./harness').APP, 'style.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const HOME = ['hm-hero-date', 'hm-hero-lvl', 'hm-goals-sum', 'hm-goals-ct', 'hm-sec-title', 'hm-sec-note', 'tb-title', 'tb-ready-lbl',
      'tb-cell-val', 'tb-cell-sub', 'tb-cell-lbl', 'ci-label', 'ci-lock', 'ci-text', 'hm-quest-lbl', 'hm-quest-xp',
      'hm-chal-lbl', 'hm-chal-ct', 'hm-quote-text', 'hm-quote-auth'];
    const small = [], caps = [];
    for (const cls of HOME) {
      const re = new RegExp('(^|[\\s,}])\\.' + cls + '\\s*(,[^{]*)?\\{([^}]*)\\}', 'g');
      let m, found = false;
      while ((m = re.exec(css))) {
        found = true;
        const size = /font-size:\s*([\d.]+)px/.exec(m[3]);
        if (size && +size[1] < 12.5) small.push(`${cls} ${size[1]}px`);
        if (/text-transform:\s*uppercase/.test(m[3])) caps.push(cls);
      }
      if (!found) small.push(`${cls} (no rule)`);
    }
    r.check('every label is at least 12.5px', small.length === 0, `(${small.join(', ')})`);
    // Profile had the same: 9 to 11px capitals on the badges and settings.
    const PROFILE = ['pf-edit', 'pf-lvl', 'pf-xp', 'pf-next', 'pf-week-foot', 'pf-more', 'pf-row', 'pf-pl-lv'];
    const psmall = [];
    for (const cls of PROFILE) {
      const re = new RegExp('(^|[\\s,}])\\.' + cls + '\\s*(,[^{]*)?\\{([^}]*)\\}', 'g');
      let m, found = false;
      while ((m = re.exec(css))) {
        found = true;
        const size = /font-size:\s*([\d.]+)px/.exec(m[3]);
        if (size && +size[1] < 12.5) psmall.push(`${cls} ${size[1]}px`);
      }
      if (!found) psmall.push(`${cls} (no rule)`);
    }
    r.check('and nothing on Profile is either', psmall.length === 0, `(${psmall.join(', ')})`);
    // Capitals came back with the brand standard (headings and small labels
    // are set in spaced capitals); the size floor is what keeps them readable.
  }

  r.section('the consistency maths is still loaded');
  {
    const idx = require('fs').readFileSync(
      require('path').join(require('./harness').APP, 'index.html'), 'utf8');
    r.check('the script is loaded', /today\.js/.test(idx), '(file exists but is never loaded)');
    const sw = require('fs').readFileSync(
      require('path').join(require('./harness').APP, 'service-worker.js'), 'utf8');
    r.check('and precached', /today\.js/.test(sw), '(offline would serve habit rows without it)');
  }


  // Ticking a row left "N of M kept this week" on the old count until
  // something else redrew the screen.
  r.section('ticking a row moves the weekly count with it');
  {
    const s = sb(daily([1, 2, 3]));
    const c0 = run(s, 'JSON.stringify(overallConsistency7())');
    run(s, `document.getElementById('td-cons-n').textContent = 'stale'; tapHabit('h1', 'td');`);
    const c1 = JSON.parse(run(s, 'JSON.stringify(overallConsistency7())'));
    r.check('the completion counts', c1.done === JSON.parse(c0).done + 1, `(${c0} -> ${JSON.stringify(c1)})`);
    r.check('the count on the card follows', run(s, `document.getElementById('td-cons-n').textContent`) === `${c1.done} of ${c1.due}`,
      `(${run(s, `document.getElementById('td-cons-n').textContent`)})`);
    r.check('and so does the bar', run(s, `document.getElementById('td-bar-fill').style.width`) === Math.round(c1.pct * 100) + '%',
      `(${run(s, `document.getElementById('td-bar-fill').style.width`)})`);
    run(s, `tapHabit('h1', 'td')`);
    r.check('unticking takes it back', run(s, `document.getElementById('td-cons-n').textContent`) === `${JSON.parse(c0).done} of ${JSON.parse(c0).due}`,
      `(${run(s, `document.getElementById('td-cons-n').textContent`)})`);
    r.check('the card marks the count and bar so they can be found',
      /id="td-cons-n"/.test(run(s, 'todaySpineHTML()')) && /id="td-bar-fill"/.test(run(s, 'todaySpineHTML()')));
  }


  // Twelve starter habits, installed a minute ago, read "0 of 84 kept this
  // week": seven days of misses for habits that did not exist yet.
  r.section('a habit is judged from the day it was first kept');
  {
    const H = [1, 2, 3, 4].map(n => ({ id: 'h' + n, name: 'Habit ' + n, schedule: 'daily' }));
    const blank = {}; H.forEach(h => { blank[h.id] = { streak: 0, lastCompletedDate: '', completedToday: false }; });
    const s = sb({ hvi_habits: JSON.stringify(H), hvi_log: JSON.stringify(blank), hvi_habit_history: '{}' });
    const all = () => JSON.parse(run(s, 'JSON.stringify(overallConsistency7())'));
    r.check('a new user is not behind on anything', all().due === 0, `(${JSON.stringify(all())})`);
    r.check('so the card does not count against them', /Your first days build the picture/.test(run(s, 'todaySpineHTML()')) && !/of 28/.test(run(s, 'todaySpineHTML()')),
      '(a day-one total is shown)');
    run(s, `tapHabit('h1', 'td')`);
    r.check('the first tick is one of one', all().done === 1 && all().due === 1, `(${JSON.stringify(all())})`);
    r.check('and its row says it started today', run(s, `consistencyText(consistency7('h1'))`) === 'Started today', run(s, `consistencyText(consistency7('h1'))`));
    r.check('the untouched ones still say so', run(s, `consistencyText(consistency7('h2'))`) === 'Not started yet');

    // First kept three days ago, then again yesterday: four days on the books.
    const s2 = sb({ hvi_habits: JSON.stringify([H[0]]), hvi_log: JSON.stringify({ h1: { streak: 1, lastCompletedDate: dk(1), completedToday: false } }),
      hvi_habit_history: JSON.stringify({ h1: [dk(3), dk(1)] }) });
    const c = JSON.parse(run(s2, `JSON.stringify(consistency7('h1'))`));
    r.check('days before the first one are not misses', c.done === 2 && c.due === 4, `(${JSON.stringify(c)})`);
    r.check('and it reads as a count, not a verdict', run(s2, `consistencyText(consistency7('h1'))`) === '2 of last 4');

    const s3 = sb({ hvi_habits: JSON.stringify([H[0]]), hvi_log: JSON.stringify({ h1: { streak: 0, lastCompletedDate: dk(20), completedToday: false } }),
      hvi_habit_history: JSON.stringify({ h1: [dk(20)] }) });
    const old = JSON.parse(run(s3, `JSON.stringify(consistency7('h1'))`));
    r.check('a habit started long ago is still judged on all seven', old.done === 0 && old.due === 7, `(${JSON.stringify(old)})`);
  }

  return r.finish();
};
