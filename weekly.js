// The weekly challenge from Arete.
//
// One challenge a week for everyone: Monday to Sunday, the same dates for
// whoever joins, so people who never met are doing the same week. It is the
// invite loop of the growth plan: a reel or a friend sends someone to
// get-arete.com/challenge, one tap puts the challenge in their app, and
// sharing it from there sends the next person.
//
// The week picks itself from the date, so nobody has to remember to start
// one on a Sunday night. The app (social.js) and the page (challenge.html)
// both read this file, so the dates and the link are worked out one way.
//
// The template ids travel in the links. Never rename or reuse one: a link
// already sent would open the wrong challenge, or none.
var AreteWeekly = (function () {
  // The first week. Before it there is no challenge, and this one is "next".
  var FIRST = '2026-11-30';   // a Monday

  // In order, round and round. Goals leave room for a late start: a 5 of 7
  // can still be finished by someone who joins on Wednesday.
  var ROTATION = [
    {
      id: 'wk_sleep7', icon: '😴', name: '7 Hours, 5 Nights',
      desc: 'Sleep 7 hours or more on 5 nights this week',
      metric: 'sleep_nights', goal: 5, hours: 7,
      how: 'Each morning, tap + in the app, then Log Sleep, and enter when you went to bed and when you woke up. A connected sleep tracker fills it in for you. A night counts when it reaches 7 hours.',
    },
    {
      id: 'wk_workouts3', icon: '💪', name: '3 Workouts',
      desc: 'Train 3 times this week',
      metric: 'workouts', goal: 3,
      how: 'Tap + in the app, then Start Workout, and finish at least one set. Each day with a logged workout counts once.',
    },
    {
      id: 'wk_meals5', icon: '🥗', name: 'Log Your Food, 5 Days',
      desc: 'Log what you eat on 5 days this week',
      metric: 'meal_days', goal: 5,
      how: 'Tap + in the app, then Log Meal. A day counts when at least one meal is logged.',
    },
    {
      id: 'wk_journal5', icon: '📖', name: 'Journal 5 Days',
      desc: 'Write in your journal on 5 days this week',
      metric: 'journal_days', goal: 5,
      how: 'Tap + in the app, then Journal, and write anything. A day counts when it has an entry.',
    },
  ];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  // Local midnight, never UTC: "2026-11-30" must stay a Monday everywhere.
  function parse(s) { var p = String(s).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return ymd(d); }
  function mondayOf(s) { var d = parse(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return ymd(d); }
  function todayStr() { return ymd(new Date()); }

  // Rounded, because a week that crosses a clock change is an hour short or long.
  function weekIndex(monday) { return Math.round((parse(monday) - parse(FIRST)) / 604800000); }

  function byId(id) {
    for (var i = 0; i < ROTATION.length; i++) if (ROTATION[i].id === id) return ROTATION[i];
    return null;
  }

  // The challenge running in the week that starts on this Monday, or null
  // before the first one.
  function forWeek(monday) {
    var i = weekIndex(monday);
    if (i < 0) return null;
    var c = ROTATION[i % ROTATION.length], out = {};
    for (var k in c) out[k] = c[k];
    out.startDate = monday;
    out.endDate = addDays(monday, 6);
    out.duration = 7;
    return out;
  }

  // The one to offer on a given day: this week's while it can still be
  // finished, otherwise next week's. Offering a 5 of 7 on a Friday would be
  // asking someone to fail.
  function offer(day) {
    day = day || todayStr();
    var mon = mondayOf(day);
    var cur = forWeek(mon);
    var left = 7 - (parse(day).getDay() + 6) % 7;     // days left, today included
    if (cur && left >= cur.goal) return cur;
    return forWeek(addDays(mon, 7)) || forWeek(FIRST);
  }

  // The week after the one offered.
  function after(ch) { return forWeek(addDays(ch.startDate, 7)); }

  // The link's payload, written the way social.js writes a friend's challenge
  // (_encodeChallenge), so the app reads both the same way.
  function payload(ch) {
    var json = JSON.stringify({ t: ch.id, s: ch.startDate, e: ch.endDate, n: 'Arete' });
    var bin = '';
    new TextEncoder().encode(json).forEach(function (b) { bin += String.fromCharCode(b); });
    return encodeURIComponent(btoa(bin));
  }

  // "Monday, November 30"
  function longDate(s) { return parse(s).toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' }); }

  return {
    FIRST: FIRST, ROTATION: ROTATION,
    byId: byId, forWeek: forWeek, offer: offer, after: after,
    mondayOf: mondayOf, addDays: addDays, payload: payload, longDate: longDate,
  };
})();
