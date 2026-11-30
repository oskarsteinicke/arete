// Home and Profile, reshaped on Nov 30 because both read as crowded.
//
// Home is today: the character, today's four numbers, the coach's line, the
// quests with this week's goals folded under them, at most one prompt, the
// quote. Profile is progress: name and level, one card for the week, the
// pillars, achievements, a short list of places. Settings moved to a screen of
// their own behind the gear, unchanged.
//
// What can go wrong: a setting that no longer has anywhere to live, prompts
// stacking up again, a switch that redraws Profile when it was flipped on
// Settings, or achievements back to a screen and a half of locked badges.
const fs = require('fs');
const path = require('path');
const { APP, createSandbox, run, createReporter } = require('./harness');

const ALL = ['data.js', 'app.js', 'connect.js', 'today.js', 'premium.js', 'workout.js',
             'diet.js', 'integrations.js', 'profile.js', 'social.js', 'weekly.js'];
const read = f => fs.readFileSync(path.join(APP, f), 'utf8');

const BASE = `
  settings={}; curView='home'; track=function(){}; history={pushState:function(){}};
  playSound=function(){}; haptic=function(){}; awardXP=function(){}; launchConfetti=function(){};
  checkDailyQuests=function(){}; checkAchievements=function(){}; checkMilestones=function(){};
  showToast=function(){}; journal={}; meta={lastOpenedDate:'',quoteIndex:0,totalPerfectDays:0};
  workoutLog={}; workoutMeta={activeProgram:'ppl',currentDayIndex:0,lastWorkoutDate:''};
  mealLog={}; dietMeta={dailyGoals:{calories:2000,protein:150,carbs:200,fat:60}};
  weightLog={}; sleepLog={}; prs={}; achievements=[]; goals=[];
  gamification={xp:0,level:1,pillarXP:{}}; routines={}; routineLog={};
  habitLinks={}; tdeeProfile=null; customPrograms={}; integrations={};
  habits=[{id:'h1',name:'Read',category:'mind'},{id:'h2',name:'Walk',category:'fitness'}]; log={};
`;
const view = s => run(s, "document.getElementById('view').innerHTML") || '';

function sb(store, extra) {
  const s = createSandbox({ files: ALL, store: Object.assign({ hvi_onboarded: 'true', hvi_challenges: '[]' }, store || {}) });
  run(s, BASE);
  if (extra) run(s, extra);
  return s;
}
const profile = s => { run(s, "curView='stats'; window._statsSubView='profile'; renderStats()"); return view(s); };
const settingsView = s => { run(s, "curView='settings'; renderStats()"); return view(s); };

module.exports = function () {
  const r = createReporter('screens');

  r.section('Home is today');
  {
    const s = sb();
    run(s, 'renderHome()');
    const html = view(s);
    const order = ['hm-hero', 'today-brief', 'hm-quest-list', 'hm-quote'].map(c => html.indexOf(`class="${c}`));
    r.check('character, today, quests, quote, in that order', order.every((x, i) => x > -1 && (i === 0 || x > order[i - 1])), JSON.stringify(order));
    r.check('no strip of pillar rings', !/hm-pillars|id="hm-pc-/.test(html));
    r.check("this week's goals fold into one line under the quests", /<details class="hm-goals[^"]*">\s*<summary class="hm-goals-sum"><span>Weekly goals<\/span><span class="hm-goals-ct">\d+ of \d+ done<\/span><\/summary>/.test(html) && html.indexOf('hm-goals') > html.indexOf('hm-quest-list'));
    r.check('with no second "This week" heading', !/<h2 class="hm-sec-title">This week<\/h2>/.test(html));
    r.check('the character card is shorter', /\.hm-hero-portrait \{\s*width: 128px; height: 192px;/.test(read('style.css')));
  }

  r.section('one prompt at a time');
  {
    const count = h => ['evening-banner', 'hm-feedback-banner', 'hm-wb-banner', 'hm-share-btn'].filter(c => h.includes(`class="${c}`)).length;
    // Everything wants to speak: evening with habits left, a challenge under
    // way, back after a week away, and something already done today.
    const all = `getEveningReminder = function () { return '<div class="evening-banner ani">2 habits left</div>'; };
      getWelcomeBack = function () { return 6; }; totalPct = function () { return { done: 1, total: 3, pct: 0.33 }; };`;
    const joined = JSON.stringify([{ id: 'c1', templateId: 'wk_sleep7', icon: 'x', name: 'Seven', desc: 'd', metric: 'sleep_nights', goal: 5, hours: 7, duration: 7, startDate: '2026-11-30', endDate: '2099-12-06', weekly: true }]);
    const s = sb({ hvi_challenges: joined }, all);
    run(s, 'renderHome()');
    r.check('only one shows', count(view(s)) === 1, `(${count(view(s))})`);
    r.check('habits left tonight comes first', /evening-banner/.test(view(s)));
    run(s, "getEveningReminder = function () { return ''; }; renderHome()");
    r.check('then the challenge you are in', count(view(s)) === 1 && /hm-feedback-banner/.test(view(s)) && /Seven/.test(view(s)));
    run(s, "localStorage.setItem('hvi_challenges', '[]'); renderHome()");
    r.check('then welcome back', count(view(s)) === 1 && /hm-wb-banner/.test(view(s)));
    run(s, 'getWelcomeBack = function () { return null; }; renderHome()');
    r.check('then sharing the day', count(view(s)) === 1 && /hm-share-btn/.test(view(s)));
    run(s, 'totalPct = function () { return { done: 0, total: 3, pct: 0 }; }; renderHome()');
    r.check('and nothing when there is nothing to say', count(view(s)) === 0);
  }

  r.section('Profile is progress');
  {
    const s = sb();
    const html = profile(s);
    r.check('a gear opens Settings', /<button class="pf-gear" onclick="go\('settings'\)" aria-label="Settings">/.test(html));
    r.check('no switches on Profile itself', !/chooseTheme\(|setUnits\(|setAnalyticsChoice\(|setAIConsent\(|exportAllData\(/.test(html));
    r.check('the name opens the editor', /<button class="pf-name" onclick="openEditName\(\)"/.test(html) && /id="profile-name-display"/.test(html));
    r.check('one card for the week, with the full recap', (html.match(/Workouts</g) || []).length === 1 && /onclick="showWeeklyRecap\(\)">Full recap</.test(html) && !/Week in Review|THIS WEEK vs LAST WEEK|Pillar Scores|Pillar Levels/.test(html));
    r.check('the pillars, each a tap into it', (html.match(/onclick="go\('pillar',\{pillar:'[a-z]+'\}\)"/g) || []).length === run(s, 'PILLARS.length'));
    r.check('and the places to go', ['goals', 'progressPhotos', 'challenges', 'leaderboard'].every(v => html.includes(`onclick="go('${v}')"`)) && /shareInvite\(\)/.test(html) && /feedback_click/.test(html));
    r.check('no Premium card while nothing is for sale', !/pw-status|Premium<\/span>/.test(html));
    r.check('no second copy of the quote', !/id="qt"|Today's Wisdom/.test(html));
    r.check('no Log Sleep or Share Weekly Recap buttons', !/Log Sleep|Share Weekly Recap/.test(html));
  }

  r.section('achievements: what is earned, then the next three');
  {
    const s = sb();
    const fresh = profile(s);
    const rows = h => (h.match(/class="pf-row pf-ach-row/g) || []).length;
    r.check('someone new sees the next three, not 33', rows(fresh) === 3, `(${rows(fresh)})`);
    r.check('with a way to see them all', /See all 33</.test(fresh) || /See all \d+</.test(fresh));
    run(s, `achievements = ACHIEVEMENTS.slice(0, 5).map(function (a) { return a.id; });`);
    const some = profile(s);
    r.check('after five, the last three earned and the next three', rows(some) === 6 && (some.match(/pf-ach-got/g) || []).length === 3, `(${rows(some)})`);
    run(s, '_pfShowAllAch = true');
    const all = profile(s);
    r.check('See all shows every one', rows(all) === run(s, 'ACHIEVEMENTS.length') && !/See all/.test(all));
  }

  r.section('every setting still has a home');
  {
    const s = sb();
    const html = settingsView(s);
    const want = { 'Units': /setUnits\('metric'\)/, 'Theme': /chooseTheme\('aubs'\)/, 'Avatar': /setGender\('female'\)/,
      'Sounds': /settings\.sounds=false/, 'Ask about sleep daily': /settings\.sleepPrompt=false/,
      'AI coach and meal scan': /setAIConsent\(false\)/, 'Usage analytics': /setAnalyticsChoice\(false\)/,
      'Milestone prompts': /settings\.milestonePrompts=false/, 'Daily water goal': /applyWaterGoal\(this\.value\)/,
      'Backup': /exportAllData\(\)/, 'Connected devices': /Connected Devices/, 'Privacy Policy': /privacy\.html/,
      'Account': /showSignup\(\)|authSignOut\(\)/ };
    const missing = Object.keys(want).filter(k => !want[k].test(html));
    r.check('all of them are on Settings', missing.length === 0, `(missing: ${missing.join(', ')})`);
    r.check('with a way back to Profile', /<button class="back" onclick="go\('stats'\)">/.test(html));
    r.check('signed in, sign out and delete account are there too', /authSignOut\(\)/.test(read('profile.js').slice(read('profile.js').indexOf('function renderSettings'))) && /openDeleteAccount\(\)/.test(read('profile.js').slice(read('profile.js').indexOf('function renderSettings'))));
    // A switch redraws with renderStats(); on Settings it must stay on Settings
    run(s, "curView='settings'; setUnits('imperial'); renderStats()");
    r.check('a switch flipped on Settings stays on Settings', /class="page-title">Settings</.test(view(s)) && /unit-btn unit-btn-active" onclick="setUnits\('imperial'\)/.test(view(s)));
    r.check('and Profile is still Profile', /class="pf-gear"/.test(profile(s)));
  }

  r.section('getting around');
  {
    const app = read('app.js');
    r.check('Settings is a screen of its own', /settings: \(\) => renderSettings\(\)/.test(app));
    r.check('and comes back on reload', /'leaderboard','settings'\]/.test(app));
    r.check('it sits under Profile in the tab bar', /settings: 'stats'/.test(app));
    r.check('a pillar opened from Profile goes back to Profile', /pillar: 'stats'/.test(app) && /<button class="back" onclick="go\('stats'\)"><svg viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"\/><\/svg> Profile<\/button>\n    <div class="pd-head/.test(app));
  }

  return r.finish();
};
