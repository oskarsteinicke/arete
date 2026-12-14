// ══════════════════════════════════════════════════════════════════════════
// Arete — Application Logic
// ══════════════════════════════════════════════════════════════════════════

// ── ANALYTICS ─────────────────────────────────────────────────────────────
// Every event in the app goes through track(). It feeds two services: Google
// Analytics, as before, and PostHog (EU cloud) for active users, retention and
// which features bring people back.
//
// Both sit behind one switch, analyticsAllowed(). Where the law asks for
// consent first (the EU, EEA, UK and Switzerland, judged from the device's
// time zone), neither loads nor sends anything until the person says yes.
// Elsewhere it is on until they turn it off in Profile. Off is off for both.
const GA_ID = 'G-4NQYVJR5S2';
// The project token is public by design: it can only send events, like the
// Supabase publishable key below. Anything that is not a phc_ token keeps
// PostHog off and Google Analytics carries on alone.
const POSTHOG_KEY = 'phc_qZnyqt9d2DPnEDHfyUhiSbFxE7aq5ytLWjNccUJYCo9h';
const POSTHOG_HOST = 'https://eu.i.posthog.com';
const ANALYTICS_KEY = 'hvi_analytics';   // 'granted' | 'denied', kept on this device
const PH_UID_KEY = 'hvi_ph_uid';         // the account PostHog was last told about

function analyticsChoice() {
  try { return localStorage.getItem(ANALYTICS_KEY) || ''; } catch { return ''; }
}

// The EU and EEA, the UK and Switzerland ask for consent before analytics
// stores an identifier on a device. The time zone is the only signal the app
// has without asking a server, so it decides: every Europe/ zone, and the
// Atlantic and Arctic ones that belong to those countries. No time zone at all
// counts as needing consent.
const _CONSENT_TZ = /^(Europe\/|Atlantic\/(Reykjavik|Canary|Madeira|Azores|Faroe|Faeroe)$|Arctic\/Longyearbyen$|Asia\/(Nicosia|Famagusta)$|(WET|CET|MET|EET|GB|GB-Eire|Eire|Iceland|Poland|Portugal)$)/;
let _consentRegion = null;
function analyticsConsentRequired() {
  if (_consentRegion === null) {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      _consentRegion = !tz || _CONSENT_TZ.test(tz);
    } catch { _consentRegion = true; }
  }
  return _consentRegion;
}

// A browser sending Global Privacy Control has already said no.
function _gpcOn() {
  try { return navigator.globalPrivacyControl === true; } catch { return false; }
}

// Crawlers and automated browsers are not people. Google's renderer was most
// of the first week's "users": headless, with no real time zone (Etc/Unknown),
// and outside the consent check because of it. Nothing is sent for them.
const _BOT_UA = /Googlebot|Google-InspectionTool|AdsBot|Mediapartners-Google|APIs-Google|bingbot|BingPreview|YandexBot|DuckDuckBot|Baiduspider|Applebot|AhrefsBot|SemrushBot|PetalBot|HeadlessChrome|Chrome-Lighthouse|crawler|spider/i;
function analyticsIsBot() {
  try {
    if (navigator.webdriver === true) return true;
    if (_BOT_UA.test(navigator.userAgent || '')) return true;
    return Intl.DateTimeFormat().resolvedOptions().timeZone === 'Etc/Unknown';
  } catch { return false; }
}

function analyticsAllowed() {
  if (analyticsIsBot()) return false;
  const c = analyticsChoice();
  if (c === 'granted') return true;
  if (c === 'denied') return false;
  if (_gpcOn()) return false;
  return !analyticsConsentRequired();
}

// Someone who has to be asked, and has not been yet.
function analyticsNeedsAnswer() {
  return !analyticsChoice() && !_gpcOn() && analyticsConsentRequired();
}

function track(event, params) {
  if (!analyticsAllowed()) return;
  try { if (typeof gtag === 'function') gtag('event', event, params || {}); } catch {}
  try { _phCapture(event, params || {}); } catch {}
}

// Every event above fires only on success, so a broken step showed up as
// "fewer signups" with no reason attached — which is exactly how a signup bug
// stayed invisible for months. Failures get their own event, carrying a short
// reason code and never any user content. Some reasons are the server's own
// words, and a sign-up error can quote the address that was typed, so any
// email address is taken out first.
function trackFail(step, reason) {
  try {
    track('failure', {
      step: String(step || 'unknown').slice(0, 40),
      reason: String(reason || 'unknown').replace(/[^\s"'<>@]+@[^\s"'<>@]+/g, '[email]').slice(0, 80),
    });
  } catch {}
}
// Capture UTM params on first visit. They are handed to the analytics tools
// when those start (_loadGA, _phPersonSetOnce): the address is cleaned here,
// before either could read it.
(function() {
  const p = new URLSearchParams(location.search);
  const src = p.get('utm_source');
  if (src) {
    const utm = { source: src, medium: p.get('utm_medium') || '', campaign: p.get('utm_campaign') || '' };
    localStorage.setItem('hvi_utm', JSON.stringify(utm));
    // Clean the tags off the address without reloading, and only the tags: a
    // challenge or invite on the same link is still waiting to be read.
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].forEach(k => p.delete(k));
    const rest = p.toString();
    if (history.replaceState) history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
  }
})();
function _storedUtm() {
  try { const u = JSON.parse(localStorage.getItem('hvi_utm') || 'null'); return u && u.source ? u : null; } catch { return null; }
}

// Where Arete is running: the iPhone or Android app, the installed web app,
// or a browser tab.
function analyticsPlatform() {
  try {
    const cap = window.Capacitor;
    if (cap) {
      const p = typeof cap.getPlatform === 'function' ? cap.getPlatform() : '';
      if (p === 'ios' || p === 'android') return p;
    }
    if ((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone) return 'pwa';
  } catch {}
  return 'web';
}

// ── Google Analytics ──
// The tag used to load from the page head for everyone. It loads here now,
// and only when analytics is allowed.
let _gaLoaded = false;
function _loadGA(midSession) {
  try {
    window['ga-disable-' + GA_ID] = false;
    if (_gaLoaded) return;
    _gaLoaded = true;
    // Started part-way through a visit, after a yes: nothing queued before the
    // yes is sent.
    if (midSession) window.dataLayer = [];
    if (typeof gtag !== 'function') return;
    gtag('js', new Date());
    gtag('config', GA_ID);
    const utm = _storedUtm();
    if (utm) gtag('set', 'user_properties', { traffic_source: utm.source, traffic_medium: utm.medium, traffic_campaign: utm.campaign });
    _gaIdentify();
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
    (document.head || document.documentElement).appendChild(s);
  } catch {}
}

function _gaIdentify() {
  // ── Identify user in GA4 ───────────────────────────────────────────────
  // user_id only — the Supabase UUID, which is pseudonymous and is the
  // identifier GA4 is designed to take.
  //
  // Email and name used to be sent here as user properties. Google's terms
  // prohibit uploading data that can personally identify someone, naming email
  // addresses specifically, and the penalty is losing the property along with
  // its data. It was never disclosed in the privacy policy either, and Arete
  // has users in Germany, Switzerland and France. Nothing this feeds needed a
  // name or an address to work.
  const _sid = getSession();
  if (_sid?.user?.id && typeof gtag === 'function') {
    gtag('config', GA_ID, { user_id: _sid.user.id });
    gtag('set', 'user_properties', {
      sign_up_date: _sid.user.created_at?.slice(0, 10) || undefined,
      last_active: new Date().toISOString().slice(0, 10)
    });
  }
}

// GA's own cookies, cleared when analytics is turned off.
function _clearGACookies() {
  try {
    const host = location.hostname || '';
    const top = host.split('.').slice(-2).join('.');
    const domains = ['', host, '.' + host, '.' + top];
    String(document.cookie || '').split(';').map(c => c.trim().split('=')[0]).filter(n => /^_ga/.test(n)).forEach(n => {
      domains.forEach(d => { document.cookie = n + '=; Max-Age=0; path=/' + (d ? '; domain=' + d : ''); });
    });
  } catch {}
}

// ── PostHog ──
// Loaded by the official snippet in index.html, which only defines a queue.
// Nothing is fetched or stored until init runs, and init only runs here, once
// analytics is allowed.
//
// Only what the questions need is switched on: events the app sends itself.
// No autocapture, recordings, heatmaps, surveys, dead clicks, exception
// capture or performance timing, no feature flags (so no /flags request and
// no remote config that could turn any of those on), and no extra scripts.
function _phConfigured() { return /^phc_[A-Za-z0-9]{10,}$/.test(POSTHOG_KEY); }

function _phConfig() {
  return {
    api_host: POSTHOG_HOST,
    defaults: '2026-08-30',
    // Guests get a profile as well as accounts: most people use Arete without
    // one, and their platform and path matter as much.
    person_profiles: 'always',
    // localStorage only: a cookie under the iPhone app's capacitor:// address
    // is not dependable, and nothing here needs one.
    persistence: 'localStorage',
    autocapture: false,
    capture_pageview: false,          // sent by go(), only when the screen changes
    capture_pageleave: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    rageclick: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    disable_scroll_properties: true,
    advanced_disable_flags: true,
    mask_all_text: true,
    mask_all_element_attributes: true,
    mask_personal_data_properties: true,
    // Opting out also stops PostHog storing anything on the device.
    opt_out_persistence_by_default: true,
    before_send: _phBeforeSend,
    loaded: _phLoaded,
  };
}

let _phStarted = false, _phLoadFailed = false;
const _phAssetUrl = () => POSTHOG_HOST.replace('.i.posthog.com', '-assets.i.posthog.com') + '/static/array.js';

function _startPostHog() {
  if (_phStarted || !_phConfigured()) return false;
  const stub = window.posthog;
  // The snippet can be missing (an older cached page) or blocked; the app
  // carries on either way.
  if (!stub || typeof stub.init !== 'function') return false;
  try {
    stub.init(POSTHOG_KEY, _phConfig());
    _phStarted = true;
  } catch { return false; }
  // A launch without a connection cannot fetch the library. The snippet keeps
  // events in its queue meanwhile, and the library is fetched again once the
  // connection is back.
  try {
    const el = document.querySelector && document.querySelector('script[src="' + _phAssetUrl() + '"]');
    if (el && el.addEventListener) el.addEventListener('error', () => { _phLoadFailed = true; });
    window.addEventListener('online', _phRetryLoad);
  } catch {}
  return true;
}

function _phRetryLoad() {
  try {
    if (!_phStarted || !_phLoadFailed || !analyticsAllowed()) return;
    const ph = window.posthog;
    if (!ph || ph.__loaded) return;
    _phLoadFailed = false;
    const s = document.createElement('script');
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = _phAssetUrl();
    s.addEventListener('error', () => { _phLoadFailed = true; });
    (document.head || document.documentElement).appendChild(s);
  } catch {}
}

// The library itself, once it has loaded; null before that or when off.
function _phReady() {
  const ph = window.posthog;
  return (_phStarted && ph && ph.__loaded) ? ph : null;
}

function _phLoaded(ph) {
  try {
    if (!analyticsAllowed()) { ph.opt_out_capturing(); return; }
    // Turned off once and back on since: PostHog keeps its own record of the no.
    if (typeof ph.has_opted_out_capturing === 'function' && ph.has_opted_out_capturing()) ph.opt_in_capturing();
    _phReconcile(ph);
  } catch {}
}

function _authStatus() { return getCurrentUserId() ? 'authenticated' : 'guest'; }

// Sent with every event, so any chart can be split by them.
function _phContext() {
  return { platform: analyticsPlatform(), app_version: APP_VERSION, auth_status: _authStatus() };
}

// Properties of the person, kept current.
function _phPersonSet() {
  const set = _phContext();
  try {
    const path = (JSON.parse(localStorage.getItem('hvi_meta') || '{}') || {}).path;
    if (path) set.onboarding_path = String(path).slice(0, 20);
  } catch {}
  return set;
}

// Properties of the person that never change once set.
function _phPersonSetOnce() {
  const once = {};
  const created = getSession()?.user?.created_at;
  if (created) once.signup_date = String(created).slice(0, 10);
  const utm = _storedUtm();
  if (utm) {
    once.initial_traffic_source = String(utm.source).slice(0, 64);
    if (utm.medium) once.initial_traffic_medium = String(utm.medium).slice(0, 64);
    if (utm.campaign) once.initial_traffic_campaign = String(utm.campaign).slice(0, 64);
  }
  return once;
}

// Tell PostHog who this is, and only when that has changed.
//   A guest keeps the anonymous ID PostHog gave this device.
//   Signing in identifies them by their Supabase account ID (never an email
//   or a name), which joins what they did as a guest to their account.
//   Signing out resets, so the next person on the device starts fresh.
// The account last identified is remembered (PH_UID_KEY) so a sign-out that
// happened while PostHog was not loaded, or by any other route (an expired
// session, a deleted account), is caught on the next launch.
function _phReconcile(ph) {
  ph = ph || _phReady();
  if (!ph) return;
  try {
    const uid = getCurrentUserId() || '';
    let known = '';
    try { known = localStorage.getItem(PH_UID_KEY) || ''; } catch {}
    if (known && known !== uid) {
      ph.reset();
      try { localStorage.removeItem(PH_UID_KEY); } catch {}
    }
    if (uid) {
      if (ph.get_distinct_id() !== uid) ph.identify(uid, _phPersonSet(), _phPersonSetOnce());
      try { localStorage.setItem(PH_UID_KEY, uid); } catch {}
    }
  } catch {}
}

// After a successful sign-in.
function analyticsIdentify() { _phReconcile(); }

// On sign-out. The logout event is already queued under the old identity.
function analyticsLogout() {
  const ph = _phReady();
  if (!ph) return;   // not loaded: the next launch resets (_phReconcile)
  try {
    ph.reset();
    localStorage.removeItem(PH_UID_KEY);
  } catch {}
}

// Which events PostHog gets, and which properties each may carry. Anything
// not listed stays with Google Analytics only, and a property not listed is
// dropped: no habit names, meal contents, workout details, coach messages,
// health figures, email addresses or names.
// `now` sends at once, for events followed straight away by a reload.
const PH_EVENTS = {
  app_opened: ['resume'],
  page_view: { as: '$pageview', props: ['screen'] },
  sign_up: ['method'],
  login: ['method'],
  logout: { props: [], now: true },
  password_reset_requested: [],
  password_reset: ['via'],
  account_deleted: { props: [], now: true },
  onboarding_started: [],
  onboarding_complete: ['path', 'program'],
  onboarding_skipped: ['step'],
  habit_created: ['pillar', 'schedule'],
  habit_ready_added: ['habit_id', 'pillar'],
  habit_complete: ['source', 'kind', 'habit_id', 'pillar', 'streak'],
  workout_complete: ['program'],
  meal_logged: ['via', 'items'],
  food_photo_scan: ['items_detected'],
  water_logged: [],
  sleep_logged: ['via'],
  mood_logged: [],
  journal_save: [],
  log_anything_open: [],
  log_anything_logged: ['count', 'types'],
  coach_message: [],
  coach_action: ['applied', 'n'],
  ai_consent: ['allowed'],
  ai_program_request: [],
  ai_program_built: [],
  ai_program_used: [],
  goal_added: [],
  week_review_open: [],
  patterns_open: [],
  readiness_breakdown_open: [],
  level_up: ['level'],
  achievement_unlock: ['achievement_id'],
  targets_from_whoop: ['change'],
  challenge_created: ['template'],
  challenge_accepted: ['template'],
  leaderboard_group_created: [],
  leaderboard_group_joined: [],
  share_invite: ['method'],
  share_recap: ['method'],
  character_card_shared: [],
  app_installed: [],
  install_choice: ['outcome'],
  paywall_shown: ['feature'],
  checkout_start: ['billing'],
  upgrade_complete: [],
  feedback_click: [],
  failure: ['step', 'reason'],
};

function _phValue(key, v) {
  if (key === 'program') {
    // A custom or AI-built program has its own id; only the built-in ones are
    // worth telling apart.
    const known = typeof WORKOUT_PROGRAMS !== 'undefined' && Array.isArray(WORKOUT_PROGRAMS)
      && WORKOUT_PROGRAMS.some(p => p && p.id === v);
    return v == null ? undefined : (known ? v : 'custom');
  }
  if (typeof v === 'number') return isFinite(v) ? v : undefined;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.slice(0, 64);
  return undefined;
}

function _phCapture(event, params) {
  if (!_phStarted) return;
  const spec = PH_EVENTS[event];
  if (!spec) return;
  const ph = window.posthog;
  if (!ph || typeof ph.capture !== 'function') return;
  const keys = Array.isArray(spec) ? spec : spec.props;
  const props = _phContext();
  keys.forEach(k => { const v = _phValue(k, params[k]); if (v !== undefined) props[k] = v; });
  const opts = {};
  // The person's properties ride on the launch event rather than a separate
  // call, so keeping them current costs no extra event.
  if (event === 'app_opened') { opts.$set = _phPersonSet(); opts.$set_once = _phPersonSetOnce(); }
  if (event === 'onboarding_complete' && props.path) opts.$set = { onboarding_path: props.path };
  if (spec.now) { opts.send_instantly = true; opts.transport = 'sendBeacon'; }
  ph.capture(spec.as || event, props, opts);
}

// Addresses go out screen-deep and no further. A password-reset link carries
// the sign-in tokens in the address, an invite link carries the group code,
// and an outside referrer can carry a search: none of that leaves the device.
function _phCleanUrl(u) {
  if (typeof u !== 'string') return u;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return u.split(/[?#]/)[0];   // '$direct' and the like
  try {
    const x = new URL(u);
    const base = x.protocol + '//' + x.host;
    let here = '';
    try { here = location.host || new URL(location.href).host; } catch {}
    const own = x.host === here || x.protocol === 'capacitor:' || x.hostname === 'localhost';
    if (!own) return base;
    return base + x.pathname + (/^#[A-Za-z]{1,40}$/.test(x.hash) ? x.hash : '');
  } catch { return ''; }
}

function _phBeforeSend(ev) {
  try {
    if (!ev) return ev;
    // Turned off while this was waiting to go: it does not go.
    if (!analyticsAllowed()) return null;
    const p = ev.properties || {};
    [p, p.$set, p.$set_once, ev.$set, ev.$set_once].forEach(o => {
      if (!o || typeof o !== 'object') return;
      Object.keys(o).forEach(k => { if (/url|referrer/i.test(k) && typeof o[k] === 'string') o[k] = _phCleanUrl(o[k]); });
    });
    return ev;
  } catch { return ev; }
}

// ── Starting, and the switch ──
let _analyticsStarted = false, _resumeWatched = false, _hiddenAt = 0;
function analyticsStart(midSession) {
  if (_analyticsStarted || !analyticsAllowed()) return false;
  _analyticsStarted = true;
  _loadGA(!!midSession);
  _startPostHog();
  _watchResume();
  track('app_opened', {});
  return true;
}

// The installed app can sit in the background for days, so coming back to it
// after half an hour away counts as opening it again.
function _watchResume() {
  if (_resumeWatched) return;
  _resumeWatched = true;
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { _hiddenAt = Date.now(); return; }
      if (_hiddenAt && Date.now() - _hiddenAt >= 30 * 60 * 1000) track('app_opened', { resume: true });
      _hiddenAt = 0;
    });
  } catch {}
}

function setAnalyticsChoice(on) {
  try { localStorage.setItem(ANALYTICS_KEY, on ? 'granted' : 'denied'); } catch {}
  if (on) {
    const ph = _phReady();
    if (ph) {
      try { if (ph.has_opted_out_capturing()) ph.opt_in_capturing(); } catch {}
      _phReconcile(ph);
    }
    if (_analyticsStarted) { window['ga-disable-' + GA_ID] = false; if (!_gaLoaded) _loadGA(true); }
    else analyticsStart(true);
  } else {
    _analyticsStop();
  }
}

function _analyticsStop() {
  try { window['ga-disable-' + GA_ID] = true; } catch {}
  const ph = _phReady();
  try { if (ph) ph.opt_out_capturing(); } catch {}
  // Nothing of PostHog's is kept on the device once it is off: its identifier
  // goes, and with it the record of which account it was told about.
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf('ph_') === 0 && k.indexOf('_posthog') > -1) drop.push(k);
    }
    drop.concat([PH_UID_KEY]).forEach(k => localStorage.removeItem(k));
  } catch {}
  _clearGACookies();
}

// Home asks once, where it has to. Both answers are one tap and look alike.
function analyticsConsentCardHTML() {
  if (!analyticsNeedsAnswer()) return '';
  return `<div class="ci-card an-card ani" role="region" aria-label="Usage statistics">
    <div class="ci-head"><span class="ci-label">Usage stats</span></div>
    <div class="ci-text ci-teaser">Help improve Arete by sharing which features you use. Never what you log, write or ask the coach.
      <button class="an-link" onclick="window.open('https://get-arete.com/privacy.html#analytics','_blank')">How it works</button></div>
    <div class="an-actions">
      <button class="an-btn" onclick="answerAnalytics(false)">No thanks</button>
      <button class="an-btn" onclick="answerAnalytics(true)">Allow</button>
    </div>
  </div>`;
}

function answerAnalytics(yes) {
  setAnalyticsChoice(!!yes);
  try { document.querySelectorAll('.an-card').forEach(el => el.remove()); } catch {}
  if (typeof showToast === 'function') showToast(yes ? 'Usage stats on. Change it any time in Profile.' : 'Usage stats off. Change it any time in Profile.');
}

// ── STATE ─────────────────────────────────────────────────────────────────
let habits, log, journal, meta;
let workoutLog, workoutMeta, mealLog, dietMeta;
let curView = 'home', curPillar = null, qTimer = null, jDebounce = null;
let curMealItems = [], curMealType = 'Breakfast';
let curRecipeId = null, libTab = 'books';
let curHabitCat = 'mindset';
let builderProg = null, builderDayIdx = 0, builderSearch = '';
let weightLog;
let tdeeProfile;
let wgerCache = {};
let wgerSearchCache = {};
let prs;
let browserContext = null;
let pendingExercise = null;
let browserState = { category: null, equipment: null, search: '', results: [], nextUrl: null, loading: false, expanded: null };
let _habitEditMode = false;
let _habitsTab = 'habits';
let _routineEditMode = false;
let _parsedMealItems = [];   // staging area for describe-meal results
let browserSearchDebounce = null;
let builderSearchDebounce = null;
let builderSearchResults = [];
let builderSearchLoading = false;
let gamification, achievements;
let settings;
let routines, routineLog;
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();
let calSelectedDate = '';
let calView = 'monthly'; // 'monthly' | 'weekly' | 'daily'
let calTasks = {};
let sleepLog;
// Three minutes. Long enough for compound work, which is what the built-in
// programs are mostly made of.
const DEFAULT_REST_SEC = 180;
let restTimer = null, restTimerEnd = 0, restTimerDur = DEFAULT_REST_SEC;

// ── Unit helpers ──────────────────────────────────────────────────────────
const LB_PER_KG = 2.20462;
function isImperial() { return (settings || {}).units === 'imperial'; }
function wtUnit() { return isImperial() ? 'lbs' : 'kg'; }

// Stored weights are kept in whatever unit is on display, so any maths that
// needs real kilograms (calories per kg, protein per kg) must convert first.
function toKg(v) { const n = parseFloat(v) || 0; return isImperial() ? n / LB_PER_KG : n; }

// Switching units has to convert what's already stored. Without this a 100 kg
// squat silently became a 100 lb squat — the label changed, the number didn't.
function setUnits(u) {
  const next = u === 'imperial' ? 'imperial' : 'metric';
  if (next === (isImperial() ? 'imperial' : 'metric')) return;
  _convertStoredWeights(next === 'imperial' ? LB_PER_KG : 1 / LB_PER_KG);
  settings.units = next;
  LS.set('hvi_settings', settings);
}

// Rescales every stored weight: the bodyweight log, every logged set, and
// every personal record. tdeeProfile.weight_kg is deliberately excluded —
// it is always held in kilograms and converted at the point of use.
function _convertStoredWeights(f) {
  const conv = v => Math.round((parseFloat(v) || 0) * f * 10) / 10;

  let touched = false;
  Object.keys(weightLog || {}).forEach(d => {
    if (parseFloat(weightLog[d]) > 0) { weightLog[d] = conv(weightLog[d]); touched = true; }
  });
  if (touched) LS.set('hvi_weight_log', weightLog);

  touched = false;
  Object.keys(workoutLog || {}).forEach(d => {
    ((workoutLog[d] || {}).exercises || []).forEach(ex => {
      (ex.sets || []).forEach(s => {
        if (parseFloat(s.weight) > 0) { s.weight = conv(s.weight); touched = true; }
      });
    });
  });
  if (touched) LS.set('hvi_workout_log', workoutLog);

  touched = false;
  Object.keys(prs || {}).forEach(k => {
    if (prs[k] && parseFloat(prs[k].weight) > 0) { prs[k].weight = conv(prs[k].weight); touched = true; }
  });
  if (touched) LS.set('hvi_prs', prs);
}

// ── SUPABASE AUTH + CLOUD SYNC ────────────────────────────────────────────
const SUPABASE_URL = 'https://socflncohsenjptgkkax.supabase.co';
const SUPABASE_KEY = 'sb_publishable_J2qJ8iTfCESrML5Hm6NGbQ_mz9uPeug';
const SYNC_KEYS = ['hvi_habits','hvi_log','hvi_journal3','hvi_meta','hvi_workout_log','hvi_workout_meta','hvi_meal_log','hvi_diet_meta','hvi_weight_log','hvi_water_log','hvi_prs','hvi_gamification','hvi_achievements','hvi_tdee_profile','hvi_custom_programs','hvi_onboarded','hvi_sleep_log','hvi_settings','hvi_habit_history','hvi_meal_favorites','hvi_routines','hvi_routine_log','hvi_challenges','hvi_habit_links','hvi_why','hvi_goals','hvi_mood_log','hvi_rest_by_exercise','hvi_burn_log','hvi_week_review'];
// Keys that are date-keyed objects — these get merged instead of overwritten
// Kept on this device only, and cleared on sign-out. Connected devices hold
// login tokens: Whoop's refresh token works once, so a copy synced to a second
// device let one device's refresh break the other's connection, and tokens do
// not belong in the backup anyway. Each device connects on its own; the data a
// sync brings in (sleep, workouts, weight) still syncs as usual.
const DEVICE_KEYS = ['hvi_integrations', 'hvi_whoop_body'];
const MERGE_KEYS = ['hvi_workout_log','hvi_meal_log','hvi_journal3','hvi_weight_log','hvi_water_log','hvi_sleep_log','hvi_habit_history','hvi_rest_by_exercise','hvi_burn_log','hvi_week_review'];

// ── AUTH HELPERS ──────────────────────────────────────────────────────────
// Where the link in a reset email lands. Supabase uses the project's Site URL
// instead when this is not on its list of allowed redirects.
const _RESET_REDIRECT = 'https://get-arete.com/';

// Supabase's error body, in one shape.
async function _authErr(r) {
  const d = await r.json().catch(() => ({}));
  return { ok: false, status: r.status, code: d.error_code || d.code || '', error: d.msg || d.error_description || d.message || '' };
}

async function authResetPassword(email) {
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/recover?redirect_to=${encodeURIComponent(_RESET_REDIRECT)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY },
      body: JSON.stringify({ email })
    });
    return r.ok ? { ok: true } : await _authErr(r);
  } catch { return { ok: false, error: 'network' }; }
}

// The code in the reset email, traded for a signed-in session, so the new
// password can be set without leaving the app.
async function authVerifyRecovery(email, token) {
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY },
      body: JSON.stringify({ type: 'recovery', email, token })
    });
    if (!r.ok) return await _authErr(r);
    const d = await r.json().catch(() => ({}));
    if (!d.access_token) return { ok: false, error: 'no session' };
    localStorage.setItem('hvi_session', JSON.stringify(d));
    return { ok: true };
  } catch { return { ok: false, error: 'network' }; }
}

async function authSetPassword(password) {
  const token = getAccessToken();
  if (!token) return { ok: false, code: 'no_session' };
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ password })
    });
    return r.ok ? { ok: true } : await _authErr(r);
  } catch { return { ok: false, error: 'network' }; }
}

// A link from a Supabase email, opened in the browser. It comes back as
// #access_token=…&refresh_token=…&type=recovery, or #error_code=… when it has
// expired or was used already. Nothing read it before, so the reset link
// signed nobody in and offered no way to set a password.
// This tab's own storage, gone when it closes. A reset in progress is kept
// here so a reload (a new version arriving, say) cannot lose it.
const _tabStore = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
  del(k) { try { sessionStorage.removeItem(k); } catch {} },
};
function _resetDone() { _tabStore.del('hvi_reset_pending'); }

async function takeAuthLink() {
  let h = '';
  try { h = String(location.hash || '').replace(/^#/, ''); } catch {}
  if (/(^|&)(access_token|error_code|error)=/.test(h)) {
    _tabStore.set('hvi_auth_link', h);
    // The tokens must not stay in the address bar or the history.
    try { history.replaceState(null, '', location.pathname + location.search); } catch {}
  } else {
    h = _tabStore.get('hvi_auth_link') || '';
  }
  if (!h) return _tabStore.get('hvi_reset_pending') && getAccessToken() ? { type: 'recovery' } : null;
  const p = new URLSearchParams(h);
  if (p.get('error_code') || p.get('error')) { _tabStore.del('hvi_auth_link'); return { error: p.get('error_code') || p.get('error') }; }
  const access = p.get('access_token');
  const session = {
    access_token: access, refresh_token: p.get('refresh_token') || '', token_type: p.get('token_type') || 'bearer',
    expires_in: +p.get('expires_in') || 3600, expires_at: +p.get('expires_at') || 0,
  };
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${access}` } });
    if (r.ok) session.user = await r.json();
  } catch {}
  _tabStore.del('hvi_auth_link');
  if (!session.user || !session.user.id) return { error: 'link_unreadable' };
  localStorage.setItem('hvi_session', JSON.stringify(session));
  const type = p.get('type') || '';
  if (type === 'recovery') _tabStore.set('hvi_reset_pending', '1');
  return { type };
}

function getSession() {
  try { return JSON.parse(localStorage.getItem('hvi_session')); } catch { return null; }
}
function getAccessToken() {
  return getSession()?.access_token || null;
}
function getCurrentUserId() {
  return getSession()?.user?.id || null;
}

// Ask the Worker to send the welcome email for the account that just signed
// up. Fully non-blocking: never awaited, never throws, never blocks signup.
// The Worker takes the address from this access token, not from anything sent
// here, so the call only works for the person's own new account.
function sendWelcomeEmail() {
  try {
    const token = getAccessToken();
    if (!token) { trackFail('welcome_webhook', 'no_session'); return; }
    fetch('https://arete-ai.oskarsteinicke.workers.dev/welcome', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: '{}',
    })
      // The answer is read only to make a failure visible, with the provider's
      // status when there is one: the n8n outage hid behind "upstream_error".
      .then(r => r.json().catch(() => ({})))
      .then(d => {
        if (d && d.ok === false) trackFail('welcome_webhook', (d.reason || 'unknown') + (d.status ? ':' + d.status : ''));
      })
      .catch(() => trackFail('welcome_webhook', 'network'));
  } catch {}
}

async function authSignUp(email, password, name) {
  // GoTrue REST equivalent of supabase-js options.data: `data` → user_metadata
  const body = { email, password };
  if (name) body.data = { name, full_name: name };
  const res = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  // GoTrue reports failures as { code, error_code, msg } — there is no `error`
  // property. Callers used to test for one, so every failed signup looked like
  // a success and fell through to a confusing sign-in error. Normalise here.
  if (!res.ok || (!data.access_token && !data.user)) {
    return {
      ok: false,
      code: data.error_code || '',
      error: data.msg || data.error_description || data.message || 'Sign up failed.',
    };
  }
  return { ok: true, data };
}

async function authSignIn(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json();
  if (data.access_token) {
    localStorage.setItem('hvi_session', JSON.stringify(data));
    return { ok: true, data };
  }
  return { ok: false, error: data.error_description || data.msg || 'Sign in failed' };
}

async function authRefresh() {
  const session = getSession();
  if (!session?.refresh_token) return false;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    const data = await res.json();
    if (data.access_token) { localStorage.setItem('hvi_session', JSON.stringify(data)); return true; }
  } catch {}
  return false;
}

// ── FREE ACCESS ───────────────────────────────────────────────
// Accounts that existed at the cutoff keep every premium feature for good, with
// no payment step of any kind. The server owns the decision; this only asks
// once per account per device and records the answer. Never blocks, never throws.
async function claimFounderAccess() {
  const token = getAccessToken();
  const uid = getCurrentUserId();
  if (!token || !uid) return null;
  // Keyed on the user id, not a bare flag, so signing into a different account
  // on the same device still gets its own answer.
  if (localStorage.getItem('hvi_founder_checked') === uid) return null;
  try {
    const res = await fetch('https://arete-ai.oskarsteinicke.workers.dev/founder/claim', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    // An expired token is worth one retry — this runs at launch, which is
    // exactly when the stored token is most likely to have just gone stale.
    if (res.status === 401 && await authRefresh()) return claimFounderAccess();
    const d = await res.json().catch(() => ({}));
    if (!d || d.ok !== true) return null;
    localStorage.setItem('hvi_founder_checked', uid);
    if (d.founder) {
      if (typeof _markPlanLocally === 'function') _markPlanLocally('founder');
      else localStorage.setItem('hvi_plan', 'premium');
      localStorage.setItem('hvi_founder', '1');
      // The grant was written to user_metadata, but this device is still
      // holding the session from before it. Refreshing pulls it in, so the
      // plan survives a cleared cache and shows up on every other device.
      await authRefresh();
    }
    return d;
  } catch { return null; }
}

async function authSignOut() {
  // Sent while the account is still the one signed in.
  track('logout');
  const token = getAccessToken();
  // Push data to cloud BEFORE signing out so nothing is lost
  if (token) {
    try { await cloudPush(); } catch {}
    try {
      await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${token}` }
      });
    } catch {}
  }
  localStorage.removeItem('hvi_session');
  SYNC_KEYS.concat(DEVICE_KEYS).forEach(k => localStorage.removeItem(k));
  // The next person on this device gets a fresh analytics identity.
  analyticsLogout();
  location.reload();
}

// ── ACCOUNT DELETION ──────────────────────────────────────────────────────
const _ACCOUNT_WORKER = 'https://arete-ai.oskarsteinicke.workers.dev';

// Everything Arete owns on this device. Broader than SYNC_KEYS on purpose:
// sign-out keeps local extras, deletion should not.
function wipeLocalData() {
  try {
    // Collect first: removing while iterating shifts the indices and would
    // silently skip half the keys.
    const doomed = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf('hvi_') === 0) doomed.push(k);
    }
    doomed.forEach(k => localStorage.removeItem(k));
  } catch {}
}

// Server deletes the account; the client only wipes once that succeeds, so a
// failure can never leave someone signed out of an account that still exists.
async function deleteAccount() {
  const uid = getCurrentUserId();
  if (!uid || !getAccessToken()) return { error: 'You are not signed in.' };
  if (!navigator.onLine) return { error: 'You appear to be offline. Reconnect and try again.' };
  try {
    await _ensureFreshToken();
    const res = await fetch(`${_ACCOUNT_WORKER}/account/delete`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${getAccessToken()}` },
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) return { error: 'Your session expired. Sign in again, then retry.' };
    if (!res.ok || !data.ok) {
      reportError('account-delete', data.error || ('HTTP ' + res.status));
      return { error: data.error || 'Deletion failed. Nothing was removed. Please try again.' };
    }
    track('account_deleted');
    return { ok: true };
  } catch (e) {
    reportError('account-delete', e);
    return { error: 'Network error. Nothing was deleted. Please try again.' };
  }
}

// ── SYNC HELPERS ──────────────────────────────────────────────────────────
let _syncDebounce = null;

function setSyncStatus(state) {
  // Only an account has anything to sync. Guests were shown a green "Synced".
  if (!getAccessToken()) { document.getElementById('sync-dot')?.remove(); return; }
  let el = document.getElementById('sync-dot');
  if (!el) { el = document.createElement('div'); el.id = 'sync-dot'; el.title = 'Cloud sync'; document.body.appendChild(el); }
  if (!navigator.onLine && state === 'offline') state = 'away';
  el.className = 'sync-' + state;
  if (state === 'ok') el.title = 'Synced ' + new Date().toLocaleTimeString();
  else if (state === 'away') el.title = 'Offline: changes saved on this device';
  else if (state === 'offline') el.title = 'Sync pending, will retry';
  else if (state === 'pending') el.title = 'Syncing…';
}

function _syncToast(msg) {
  // Log only — no visible popup. Sync state is shown by the subtle sync dot.
  console.log('[sync]', msg);
}

function authHeaders(extra = {}) {
  const token = getAccessToken();
  return { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', ...extra };
}

// Proactively refresh token if it expires within 5 minutes
async function _ensureFreshToken() {
  const session = getSession();
  if (!session?.access_token) return;
  try {
    // Decode JWT expiry (payload is base64url, second segment)
    const payload = JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    const expiresAt = payload.exp * 1000;
    if (Date.now() > expiresAt - 5 * 60 * 1000) {
      console.log('[sync] token expiring soon, refreshing...');
      await authRefresh();
    }
  } catch {}
}

async function cloudPush() {
  const uid = getCurrentUserId();
  if (!uid) return;
  if (!navigator.onLine) { setSyncStatus('away'); return; }
  // Ensure token is fresh before any request
  await _ensureFreshToken();
  // Pull first so we merge before overwriting cloud
  try {
    const pullRes = await fetch(`${SUPABASE_URL}/rest/v1/hvi_data?user_id=eq.${uid}&select=data`, { headers: authHeaders() });
    if (pullRes.ok) {
      const rows = await pullRes.json();
      if (rows.length) {
        const cloud = rows[0].data || {};
        _rescueLegacyPhotos(cloud);
        // Merge date-keyed objects (workouts, meals, journal, etc.)
        MERGE_KEYS.forEach(k => {
          if (cloud[k]) {
            try {
              const local = JSON.parse(localStorage.getItem(k) || '{}');
              const merged = { ...cloud[k], ...local };
              if (k === 'hvi_sleep_log') mergeWhoopNights(merged, cloud[k]);
              if (k === 'hvi_habit_history') mergeHabitHistory(merged, cloud[k]);
              localStorage.setItem(k, JSON.stringify(merged));
            } catch {}
          }
        });
        // Merge habit log — local wins for completedToday, cloud wins for higher streaks
        if (cloud.hvi_log) {
          try {
            const local = JSON.parse(localStorage.getItem('hvi_log') || '{}');
            const cloudLog = cloud.hvi_log;
            const _today = new Date().toLocaleDateString('en-CA');
            // Start with LOCAL as base (preserves checkReset clearing completedToday)
            const merged = { ...local };
            Object.keys(cloudLog).forEach(hid => {
              if (!merged[hid]) {
                // Cloud-only habit: bring it in but clear stale completedToday
                merged[hid] = { ...cloudLog[hid] };
                if (merged[hid].completedToday && merged[hid].lastCompletedDate !== _today) {
                  merged[hid].completedToday = false;
                }
                return;
              }
              // Cloud says completed today AND it's actually today — restore it
              if (cloudLog[hid].completedToday && cloudLog[hid].lastCompletedDate === _today && !local[hid].completedToday) {
                merged[hid] = cloudLog[hid];
                return;
              }
              // Local says completed — keep local
              if (local[hid].completedToday) return;
              // Neither completed today — take higher streak but keep local completedToday (false)
              if ((cloudLog[hid].streak || 0) > (local[hid].streak || 0)) {
                merged[hid] = { ...cloudLog[hid], completedToday: false };
              }
            });
            localStorage.setItem('hvi_log', JSON.stringify(merged));
          } catch {}
        }
        // Merge gamification — never downgrade XP
        if (cloud.hvi_gamification) {
          try {
            const local = JSON.parse(localStorage.getItem('hvi_gamification') || '{}');
            const cloudG = cloud.hvi_gamification;
            const merged = { ...cloudG, ...local };
            merged.xp = Math.max(local.xp || 0, cloudG.xp || 0);
            const pxp = {};
            const allP = new Set([...Object.keys(local.pillarXP || {}), ...Object.keys(cloudG.pillarXP || {})]);
            allP.forEach(p => { pxp[p] = Math.max((local.pillarXP || {})[p] || 0, (cloudG.pillarXP || {})[p] || 0); });
            merged.pillarXP = pxp;
            localStorage.setItem('hvi_gamification', JSON.stringify(merged));
          } catch {}
        }
      }
    }
  } catch {}
  const data = {};
  SYNC_KEYS.forEach(k => { const v = localStorage.getItem(k); if (v !== null) { try { data[k] = JSON.parse(v); } catch {} } });
  setSyncStatus('pending');
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/hvi_data`, {
      method: 'POST',
      headers: authHeaders({ 'Prefer': 'resolution=merge-duplicates' }),
      body: JSON.stringify({ user_id: uid, data, updated_at: new Date().toISOString() })
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn('[sync] push failed:', res.status, errText);
      _syncToast('⚠️ Sync failed: ' + res.status);
      if (res.status === 401) { const ok = await authRefresh(); if (ok) return cloudPush(); }
      setSyncStatus('offline');
    } else {
      console.log('[sync] push OK, keys:', Object.keys(data).length);
      _syncToast('✓ Synced to cloud');
      setSyncStatus('ok');
      // Silently push stats to leaderboard groups in background
      if (typeof lbSyncStats === 'function') setTimeout(() => lbSyncStats().catch(() => {}), 500);
    }
  } catch(e) { console.warn('[sync] push error:', e); setSyncStatus('offline'); _scheduleRetry(); }
}

// ── PROGRESS PHOTOS ───────────────────────────────────────────
// Photos live in their own column rather than the main sync document. They are
// by far the largest thing the app stores — up to 30 base64 JPEGs — and they
// change perhaps weekly, while sync runs on every launch and every visibility
// change. Carried inside `data` they were downloaded and re-uploaded every
// time, for nothing.
//
// So: pulled only when something wants to look at them, pushed only when they
// change, and never on the launch path.
const PHOTO_KEY = 'hvi_progress_photos';
let _photosPulled = false;

async function pushPhotos() {
  const uid = getCurrentUserId();
  if (!uid || !navigator.onLine) return false;
  let photos;
  try { photos = JSON.parse(localStorage.getItem(PHOTO_KEY) || '[]'); } catch { return false; }
  try {
    await _ensureFreshToken();
    const res = await fetch(`${SUPABASE_URL}/rest/v1/hvi_data`, {
      method: 'POST',
      headers: authHeaders({ 'Prefer': 'resolution=merge-duplicates' }),
      body: JSON.stringify({ user_id: uid, photos, updated_at: new Date().toISOString() }),
    });
    return res.ok;
  } catch { return false; }
}

async function pullPhotos(force) {
  const uid = getCurrentUserId();
  if (!uid || !navigator.onLine) return false;
  if (_photosPulled && !force) return true;      // once per session is plenty
  try {
    await _ensureFreshToken();
    const res = await fetch(`${SUPABASE_URL}/rest/v1/hvi_data?user_id=eq.${uid}&select=photos`,
      { headers: authHeaders() });
    if (!res.ok) return false;
    const rows = await res.json();
    const cloud = rows.length ? rows[0].photos : null;
    _photosPulled = true;
    if (!Array.isArray(cloud) || !cloud.length) return true;
    let local = [];
    try { local = JSON.parse(localStorage.getItem(PHOTO_KEY) || '[]'); } catch {}
    // Same shape as the rest of sync: union by date, newest first, capped.
    const byDate = {};
    cloud.concat(local).forEach(p => { if (p && p.date) byDate[p.date] = p; });
    const merged = Object.values(byDate).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 30);
    LS.set(PHOTO_KEY, merged);
    return true;
  } catch { return false; }
}

// Photos synced before they had their own column are still inside the main
// document. Lift them out on the first pull that sees them; the next push
// writes `data` without the key, so the old copy disappears on its own.
function _rescueLegacyPhotos(cloud) {
  try {
    const legacy = cloud && cloud[PHOTO_KEY];
    if (!Array.isArray(legacy) || !legacy.length) return;
    let local = [];
    try { local = JSON.parse(localStorage.getItem(PHOTO_KEY) || '[]'); } catch {}
    if (local.length >= legacy.length) return;
    LS.set(PHOTO_KEY, legacy);
    pushPhotos();
  } catch {}
}

let _retryTimer = null, _retryDelay = 5000;
function _scheduleRetry() {
  if (_retryTimer) return;
  _retryTimer = setTimeout(async () => {
    _retryTimer = null;
    if (!navigator.onLine || !getAccessToken()) return;
    await cloudPush();
    if (document.getElementById('sync-dot')?.className === 'sync-ok') _retryDelay = 5000;
    else { _retryDelay = Math.min(_retryDelay * 2, 60000); _scheduleRetry(); }
  }, _retryDelay);
}

// True when today's workout entry has anything the user logged into it.
// Reads localStorage directly — cloudPull runs before in-memory state reloads.
function _hasLoggedWorkoutToday() {
  try {
    const all = JSON.parse(localStorage.getItem('hvi_workout_log') || '{}');
    const wl = all[new Date().toLocaleDateString('en-CA')];
    if (!wl) return false;
    if (wl.touched || wl.notes) return true;
    return (wl.exercises || []).some(e => (e.sets || []).some(s => s.completed || s.warmup));
  } catch { return false; }
}

// For each day the cloud has a Whoop night and this device has some other
// record, the Whoop night wins. Changes `merged` in place.
function mergeWhoopNights(merged, cloudSleep) {
  Object.keys(cloudSleep || {}).forEach(d => {
    const c = cloudSleep[d], l = merged[d];
    if (c && c.source === 'whoop' && c.hours > 0 && (!l || l.source !== 'whoop')) merged[d] = { ...(l || {}), ...c };
  });
  return merged;
}

// The habit history is kept by habit, not by day like the rest of the merged
// logs, so "this device wins" threw away every day another device had ticked:
// three days on a phone were gone once a laptop last opened on the first one
// synced. Days gone by are taken from both. Today is left as this device has
// it, or a tick taken back here would return from the cloud. Changes `merged`.
function mergeHabitHistory(merged, cloudHist) {
  const t = today();
  Object.keys(cloudHist || {}).forEach(id => {
    const c = cloudHist[id], l = merged[id];
    if (!Array.isArray(c) || !Array.isArray(l) || l === c) return;
    merged[id] = [...new Set(l.concat(c.filter(d => d < t)))].sort().slice(-60);
  });
  return merged;
}

async function cloudPull() {
  const uid = getCurrentUserId();
  if (!uid) return false;
  await _ensureFreshToken();
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/hvi_data?user_id=eq.${uid}&select=data`, {
      headers: authHeaders()
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      trackFail('sync_pull', 'http_' + res.status);
      console.warn('[sync] pull failed:', res.status, errText);
      _syncToast('⚠️ Pull failed: ' + res.status);
      if (res.status === 401) { const ok = await authRefresh(); if (ok) return cloudPull(); }
      return false;
    }
    const rows = await res.json();
    console.log('[sync] pull got', rows.length, 'rows');
    if (!rows.length) { _syncToast('☁️ No cloud data yet'); return false; }
    const cloud = rows[0].data || {};
    _rescueLegacyPhotos(cloud);
    console.log('[sync] cloud keys:', Object.keys(cloud).join(', '));
    _syncToast('✓ Pulled ' + Object.keys(cloud).length + ' keys from cloud');
    SYNC_KEYS.forEach(k => {
      if (cloud[k] === undefined) return;
      if (MERGE_KEYS.includes(k)) {
        try {
          const local = JSON.parse(localStorage.getItem(k) || '{}');
          // Local wins — cloud fills in missing keys only
          const merged = { ...cloud[k], ...local };
          // Except a night from Whoop: it is the record, so it beats one typed
          // on this device, whichever device the Whoop sync ran on.
          if (k === 'hvi_sleep_log') mergeWhoopNights(merged, cloud[k]);
          if (k === 'hvi_habit_history') mergeHabitHistory(merged, cloud[k]);
          localStorage.setItem(k, JSON.stringify(merged));
        } catch { localStorage.setItem(k, JSON.stringify(cloud[k])); }
      } else if (k === 'hvi_log') {
        // Merge habit log: local completedToday always wins, cloud fills gaps
        try {
          const local = JSON.parse(localStorage.getItem(k) || '{}');
          const cloudLog = cloud[k] || {};
          const _today = new Date().toLocaleDateString('en-CA');
          const merged = {};
          // Start with all habits from both sides
          const allIds = new Set([...Object.keys(cloudLog), ...Object.keys(local)]);
          allIds.forEach(hid => {
            const l = local[hid];
            const c = cloudLog[hid];
            if (!c) { merged[hid] = l; return; }
            if (!l) {
              // Cloud only: accept but strip stale completedToday
              merged[hid] = { ...c };
              if (c.completedToday && c.lastCompletedDate !== _today) merged[hid].completedToday = false;
              return;
            }
            // Both exist: local completedToday wins if true
            if (l.completedToday) { merged[hid] = l; return; }
            // Cloud completedToday only valid if from today
            if (c.completedToday && c.lastCompletedDate === _today) { merged[hid] = c; return; }
            // Neither has valid completedToday. Taking the higher streak made
            // broken streaks immortal: checkReset() would correctly zero one,
            // then this restored the stale number from the cloud. Prefer the
            // more recent completion instead, and only fall back to the bigger
            // streak when both sides last completed on the same day.
            const lDate = l.lastCompletedDate || '';
            const cDate = c.lastCompletedDate || '';
            if (lDate > cDate) { merged[hid] = l; }
            else if (cDate > lDate) { merged[hid] = { ...c, completedToday: false }; }
            else if ((l.streak || 0) >= (c.streak || 0)) { merged[hid] = l; }
            else { merged[hid] = { ...c, completedToday: false }; }
          });
          localStorage.setItem(k, JSON.stringify(merged));
        } catch { localStorage.setItem(k, JSON.stringify(cloud[k])); }
      } else if (k === 'hvi_workout_meta') {
        // Never move the program/day pointer out from under a workout that's
        // already been logged into today: the active screen would see the
        // entry as belonging to a different day and rebuild it, wiping every
        // set tracked so far. Otherwise the more recent side wins.
        try {
          const local = JSON.parse(localStorage.getItem(k) || '{}');
          const cloudM = cloud[k] || {};
          const localWins = _hasLoggedWorkoutToday() ||
            (local.lastWorkoutDate || '') >= (cloudM.lastWorkoutDate || '');
          const merged = localWins ? { ...cloudM, ...local } : { ...local, ...cloudM };
          localStorage.setItem(k, JSON.stringify(merged));
        } catch { localStorage.setItem(k, JSON.stringify(cloud[k])); }
      } else if (k === 'hvi_gamification') {
        // Never downgrade XP — keep whichever has more progress
        try {
          const local = JSON.parse(localStorage.getItem(k) || '{}');
          const cloudG = cloud[k] || {};
          const merged = { ...cloudG, ...local };
          merged.xp = Math.max(local.xp || 0, cloudG.xp || 0);
          // Keep highest pillar XP too
          const pxp = {};
          const allPillars = new Set([...Object.keys(local.pillarXP || {}), ...Object.keys(cloudG.pillarXP || {})]);
          allPillars.forEach(p => { pxp[p] = Math.max((local.pillarXP || {})[p] || 0, (cloudG.pillarXP || {})[p] || 0); });
          merged.pillarXP = pxp;
          localStorage.setItem(k, JSON.stringify(merged));
        } catch { localStorage.setItem(k, JSON.stringify(cloud[k])); }
      } else {
        localStorage.setItem(k, JSON.stringify(cloud[k]));
      }
    });
    // Re-check streaks here rather than trusting every caller to remember. The
    // merge can hand back a streak from another device whose last completion is
    // days old, and relying on call-site discipline is exactly how a fix ends up
    // applied in some places and not others.
    try {
      habits = LS.get('hvi_habits', habits);
      log = LS.get('hvi_log', log);
      validateStreaks();
    } catch (e) {
      reportError('sync', e, { step: 'post-merge validate' });
    }
    return true;
  } catch (e) {
    // A pull that fails while offline is not a fault, it is a train tunnel.
    // One that fails while online means this account is not syncing, which is
    // invisible to the person it is happening to.
    console.warn('[sync] pull error:', e);
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      reportError('sync', e, { step: 'pull' });
    }
    return false;
  }
}

function schedulePush() {
  clearTimeout(_syncDebounce);
  _syncDebounce = setTimeout(cloudPush, 2500);
}

// Fire-and-forget push using sendBeacon (survives tab close / mobile sleep)
function _beaconPush() {
  const uid = getCurrentUserId();
  const token = getAccessToken();
  if (!uid || !token) return;
  const data = {};
  SYNC_KEYS.forEach(k => { const v = localStorage.getItem(k); if (v !== null) { try { data[k] = JSON.parse(v); } catch {} } });
  const body = JSON.stringify({ user_id: uid, data, updated_at: new Date().toISOString() });
  // sendBeacon is the only reliable way to push data when a mobile tab goes to sleep
  if (navigator.sendBeacon) {
    const blob = new Blob([body], { type: 'application/json' });
    // sendBeacon doesn't support custom headers, so we use the REST endpoint with apikey in query
    // Instead, try a keepalive fetch which DOES support headers
    try {
      fetch(`${SUPABASE_URL}/rest/v1/hvi_data`, {
        method: 'POST',
        headers: authHeaders({ 'Prefer': 'resolution=merge-duplicates' }),
        body,
        keepalive: true
      }).catch(() => {});
    } catch {
      // Last resort: skip auth header, won't work but at least we tried
    }
  }
}

async function forceSync() {
  const logEl = document.getElementById('sync-log');
  const btn = document.getElementById('force-sync-btn');
  const _log = (msg) => { console.log(msg); if (logEl) logEl.textContent += msg + '\n'; };
  if (btn) btn.disabled = true;
  if (logEl) logEl.textContent = '';
  _log('[sync] Starting force sync...');
  _log('[sync] User ID: ' + (getCurrentUserId() || 'NONE'));
  _log('[sync] Token: ' + (getAccessToken() ? getAccessToken().substring(0, 20) + '...' : 'NONE'));
  await _ensureFreshToken();
  _log('[sync] Token after refresh check: ' + (getAccessToken() ? 'OK' : 'NONE'));
  // Pull
  _log('[sync] Pulling from cloud...');
  const pulled = await cloudPull();
  _log('[sync] Pull result: ' + (pulled ? 'got data' : 'no data / failed'));
  // Push
  _log('[sync] Pushing to cloud...');
  await cloudPush();
  _log('[sync] Push done. Check sync dot color.');
  // Reload in-memory state
  habits = LS.get('hvi_habits', habits);
  log = LS.get('hvi_log', log);
  journal = LS.get('hvi_journal3', journal);
  workoutLog = LS.get('hvi_workout_log', workoutLog);
  workoutMeta = LS.get('hvi_workout_meta', workoutMeta);
  mealLog = LS.get('hvi_meal_log', mealLog);
  dietMeta = LS.get('hvi_diet_meta', dietMeta);
  _log('[sync] Done! Reloading view...');
  if (btn) btn.disabled = false;
  go(curView, {}, false);
}

// ── AUTH UI ───────────────────────────────────────────────────────────────
let _authMode = 'signin'; // 'signin' | 'signup'
// Message to show on the next auth render, e.g. after bouncing a duplicate
// signup over to sign-in. Cleared once shown.
let _authNotice = null;
let _authPrefillEmail = '';
// The reset in progress: who it is for, and whether the code was accepted
// already (a code works once, so a second try must not send it again).
let _resetEmail = '', _resetVerified = false;

function injectAuthStyles() {
  if (document.getElementById('auth-styles')) return;
  const s = document.createElement('style');
  s.id = 'auth-styles';
  s.textContent = `
    #auth-overlay{position:fixed;inset:0;background:var(--bg);z-index:3000;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:40px 28px}
    .auth-logo{margin-bottom:40px;text-align:center;display:flex;flex-direction:column;align-items:center}
    .auth-title{font-family:var(--display);font-size:30px;color:var(--text);text-align:center;margin-bottom:8px;line-height:1.2;letter-spacing:0.5px}
    .auth-sub{font-size:13px;color:var(--text-dim);text-align:center;margin-bottom:36px;line-height:1.6}
    .auth-input{width:100%;padding:16px 18px;border:1px solid rgba(var(--text-rgb), 0.1);border-radius:12px;background:var(--surface);color:var(--text);font-size:15px;margin-bottom:12px;outline:none;transition:border .2s;box-sizing:border-box}
    .auth-input:focus{border-color:var(--accent)}
    .auth-btn{width:100%;padding:18px;border:none;border-radius:14px;background:var(--orange);color:var(--on-orange);font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;cursor:pointer;margin-top:8px;transition:transform .15s,opacity .15s}
    .auth-btn:active{transform:scale(0.98)}
    .auth-btn:disabled{opacity:0.5;cursor:not-allowed}
    .auth-switch{margin-top:24px;font-size:13px;color:var(--text-dim);text-align:center}
    .auth-switch span{color:var(--accent-b);cursor:pointer;font-weight:600}
    .auth-error{color:var(--danger);font-size:13px;text-align:center;margin-top:8px;min-height:20px}
    .auth-divider{display:flex;align-items:center;gap:12px;margin:20px 0;width:100%}
    .auth-divider-line{flex:1;height:1px;background:rgba(var(--text-rgb), 0.08)}
    .auth-divider-text{font-size:11px;color:var(--text-muted);letter-spacing:1px}
  `;
  document.head.appendChild(s);
}

const _AUTH_LOGO = `
    <div class="auth-logo">
      <img src="icon-192.png" alt="Arete" style="width:72px;height:72px;border-radius:16px">
      <div style="font-size:13px;letter-spacing:.25em;color:var(--accent-b);margin-top:8px;font-weight:600">ARETE</div>
    </div>`;

// 'reset': the code from the email and a new password, all inside the app.
// 'newpass': signed in by the link in that email, so only the new password.
function _resetHTML() {
  const withCode = _authMode === 'reset';
  const n = _authNotice;
  return `${_AUTH_LOGO}
    <div class="auth-title">${withCode ? 'Reset your password' : 'Choose a new password'}<span class="dot">.</span></div>
    <div class="auth-sub">${withCode
      ? `We sent an email to ${esc(_resetEmail)}. Enter the code from it and a new password, or tap the link in it.`
      : 'You are signed in. Pick the password you will use from now on.'}</div>
    <div style="width:100%;max-width:360px">
      ${withCode && !_resetVerified ? `<input class="auth-input" type="text" id="auth-code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="Code from the email">` : ''}
      <input class="auth-input" type="password" id="auth-password" placeholder="New password" autocomplete="new-password">
      <input class="auth-input" type="password" id="auth-confirm" placeholder="Confirm new password" autocomplete="new-password" onkeydown="if(event.key==='Enter')submitNewPassword()">
      <div class="auth-error" id="auth-error"${n && n.ok ? ' style="color:var(--success)"' : ''}>${n ? esc(n.text) : ''}</div>
      <button class="auth-btn" id="auth-btn" onclick="submitNewPassword()">SAVE NEW PASSWORD</button>
      ${withCode
        ? `<div class="auth-switch">No email? Check spam, or <span onclick="resendReset()">send it again</span></div>
      <div class="auth-switch" style="margin-top:10px"><span onclick="_authMode='signin';_authPrefillEmail=_resetEmail;renderAuth()" style="color:var(--text-dim);font-weight:400">Back to sign in</span></div>`
        : `<div class="auth-switch"><span onclick="_resetDone();closeAuth()" style="color:var(--text-dim);font-weight:400">Not now</span></div>`}
    </div>`;
}

function renderAuth() {
  injectAuthStyles();
  let overlay = document.getElementById('auth-overlay');
  if (!overlay) { overlay = document.createElement('div'); overlay.id = 'auth-overlay'; document.body.appendChild(overlay); }

  if (_authMode === 'reset' || _authMode === 'newpass') {
    overlay.innerHTML = _resetHTML();
    _authNotice = null;
    riseText(overlay.querySelector('.auth-title'), 100);
    return;
  }

  const isSignIn = _authMode === 'signin';
  overlay.innerHTML = `${_AUTH_LOGO}
    <div class="auth-title">${isSignIn ? 'Welcome back' : 'Begin the path to excellence'}<span class="dot">.</span></div>
    <div class="auth-sub">${isSignIn ? 'Sign in to continue your pursuit of arete.' : 'Create your account and pursue daily excellence.'}</div>
    <div style="width:100%;max-width:360px">
      ${!isSignIn ? `<input class="auth-input" type="text" id="auth-name" placeholder="First name" autocomplete="given-name" value="${esc(userName())}" onkeydown="if(event.key==='Enter')submitAuth()">` : ''}
      <input class="auth-input" type="email" id="auth-email" placeholder="Email address" autocomplete="email" value="${esc(_authPrefillEmail)}">
      <input class="auth-input" type="password" id="auth-password" placeholder="Password" autocomplete="${isSignIn ? 'current-password' : 'new-password'}" onkeydown="if(event.key==='Enter')submitAuth()">
      ${!isSignIn ? `<input class="auth-input" type="password" id="auth-confirm" placeholder="Confirm password" onkeydown="if(event.key==='Enter')submitAuth()">` : ''}
      <div class="auth-error" id="auth-error"${_authNotice && _authNotice.ok ? ' style="color:var(--success)"' : ''}>${_authNotice ? esc(_authNotice.text) : ''}</div>
      <button class="auth-btn" id="auth-btn" onclick="submitAuth()">${isSignIn ? 'SIGN IN' : 'CREATE ACCOUNT'}</button>
      <div class="auth-switch">
        ${isSignIn ? `Don't have an account? <span onclick="_authMode='signup';renderAuth()">Sign up</span>` : `Already have an account? <span onclick="_authMode='signin';renderAuth()">Sign in</span>`}
      </div>
      ${isSignIn ? `<div class="auth-switch" style="margin-top:10px"><span onclick="handleForgotPassword()" style="color:var(--text-dim);font-weight:400">Forgot password?</span></div>` : ''}
      ${(LS.get('hvi_habits', null) || localStorage.getItem('hvi_onboarded')) ? `<div class="auth-switch" style="margin-top:16px"><span onclick="closeAuth()" style="color:var(--text-dim);font-weight:400">Maybe later, keep using the app</span></div>` : ''}
    </div>`;
  // One-shot: don't let a notice linger across later renders
  _authNotice = null;
  _authPrefillEmail = '';
  riseText(overlay.querySelector('.auth-title'), 100);
}

function closeAuth() { document.getElementById('auth-overlay')?.remove(); }
function showSignup() { _authMode = 'signup'; renderAuth(); }
function showAuth() { _authMode = 'signin'; renderAuth(); }
function isGuest() { return !getAccessToken(); }

async function submitAuth() {
  const email = document.getElementById('auth-email')?.value?.trim();
  const password = document.getElementById('auth-password')?.value;
  const confirm = document.getElementById('auth-confirm')?.value;
  const errEl = document.getElementById('auth-error');
  const btn = document.getElementById('auth-btn');

  if (!email || !password) { errEl.textContent = 'Please fill in all fields.'; return; }
  if (_authMode === 'signup' && password !== confirm) { errEl.textContent = 'Passwords do not match.'; return; }
  if (password.length < 6) { errEl.textContent = 'Password must be at least 6 characters.'; return; }

  btn.disabled = true; btn.textContent = _authMode === 'signin' ? 'SIGNING IN...' : 'CREATING ACCOUNT...';
  errEl.textContent = '';
  // A new account signs in straight after; that is the sign-up, not a login.
  let justSignedUp = false;

  if (_authMode === 'signup') {
    const firstName = document.getElementById('auth-name')?.value?.trim();
    if (!firstName) { errEl.textContent = 'Please enter your first name.'; btn.disabled = false; btn.textContent = 'CREATE ACCOUNT'; return; }
    const res = await authSignUp(email, password, firstName);
    if (!res.ok) {
      // Already registered is the common case, and the useful answer is to send
      // them to sign in with their email kept, not to show a raw API string.
      trackFail('signup', res.code || res.error);
      if (res.code === 'user_already_exists' || /already registered/i.test(res.error)) {
        _authMode = 'signin';
        _authNotice = { text: 'You already have an account. Sign in below.', ok: true };
        _authPrefillEmail = email;
        renderAuth();
        return;
      }
      errEl.textContent = res.error;
      btn.disabled = false; btn.textContent = 'CREATE ACCOUNT';
      return;
    }
    localStorage.setItem('hvi_user_name', firstName);
    track('sign_up', { method: 'email' });
    justSignedUp = true;
    // Auto sign in after signup
    _authMode = 'signin';
  }

  const result = await authSignIn(email, password);
  if (!result.ok) {
    const msg = result.error || '';
    const low = msg.toLowerCase();
    trackFail('signin', low.includes('invalid login credentials') ? 'invalid_credentials' : msg);
    if (low.includes('not confirmed')) {
      errEl.style.color = 'var(--success)';
      errEl.textContent = 'Account created! Check your inbox to confirm your email, then sign in.';
    } else if (low.includes('invalid login credentials')) {
      // The API can't say which is wrong, but "invalid credentials" reads like
      // a system fault to most people. Name both possibilities instead.
      errEl.textContent = 'That email and password don\'t match. Check them, use "Forgot password?", or tap Sign up if you\'re new.';
    } else {
      errEl.textContent = msg || 'Sign in failed.';
    }
    btn.disabled = false; btn.textContent = 'SIGN IN'; return;
  }

  // Signed in — remove overlay and boot app normally. Analytics learns the
  // account first, so what the guest did on this device joins it.
  analyticsIdentify();
  if (!justSignedUp) track('login', { method: 'email' });
  // The welcome email needs the new session, so it goes once sign-in is done.
  if (justSignedUp) sendWelcomeEmail();
  document.getElementById('auth-overlay')?.remove();
  init();
}

async function handleForgotPassword() {
  const email = document.getElementById('auth-email')?.value?.trim();
  const errEl = document.getElementById('auth-error');
  if (!email) { errEl.style.color = 'var(--danger)'; errEl.textContent = 'Enter your email above first.'; return; }
  errEl.style.color = 'var(--text-dim)'; errEl.textContent = 'Sending…';
  const res = await authResetPassword(email);
  if (!res.ok) { errEl.style.color = 'var(--danger)'; errEl.textContent = _resetSendError(res); return; }
  _resetEmail = email; _resetVerified = false; _authMode = 'reset';
  track('password_reset_requested');
  renderAuth();
}

function _resetSendError(res) {
  if (res.status === 429 || /rate limit|seconds/i.test(res.error || '')) return 'A reset email was sent a moment ago. Wait a minute, then try again.';
  if (res.error === 'network') return 'No connection. Try again when you are online.';
  return 'Could not send the reset email. Try again.';
}

async function resendReset() {
  const errEl = document.getElementById('auth-error');
  errEl.style.color = 'var(--text-dim)'; errEl.textContent = 'Sending…';
  const res = await authResetPassword(_resetEmail);
  errEl.style.color = res.ok ? 'var(--success)' : 'var(--danger)';
  errEl.textContent = res.ok ? 'Sent. The newest email has the code that works.' : _resetSendError(res);
}

async function submitNewPassword() {
  const withCode = _authMode === 'reset';
  const code = String(document.getElementById('auth-code')?.value || '').replace(/\s+/g, '');
  const pw = document.getElementById('auth-password')?.value || '';
  const confirm = document.getElementById('auth-confirm')?.value || '';
  const errEl = document.getElementById('auth-error'), btn = document.getElementById('auth-btn');
  const fail = t => { errEl.style.color = 'var(--danger)'; errEl.textContent = t; btn.disabled = false; btn.textContent = 'SAVE NEW PASSWORD'; };
  // Supabase sets the length (6 to 10 digits; this project sends 8), so the
  // message names none.
  if (withCode && !_resetVerified && !/^\d{6,10}$/.test(code)) return fail('Enter the whole code from the email.');
  if (pw.length < 6) return fail('Password must be at least 6 characters.');
  if (pw !== confirm) return fail('Passwords do not match.');
  btn.disabled = true; btn.textContent = 'SAVING...'; errEl.textContent = '';

  if (withCode && !_resetVerified) {
    const v = await authVerifyRecovery(_resetEmail, code);
    if (!v.ok) {
      trackFail('reset_code', v.code || v.error);
      return fail(v.error === 'network' ? 'No connection. Try again when you are online.' : 'That code is wrong or has expired. Check it, or send a new one.');
    }
    _resetVerified = true;
  }
  const s = await authSetPassword(pw);
  // Signed in either way by now; the same password again just changes nothing.
  if (!s.ok && s.code !== 'same_password') {
    trackFail('reset_password', s.code || s.error);
    if (s.error === 'network') return fail('No connection. Try again when you are online.');
    return fail(s.code === 'weak_password' && s.error ? s.error : (s.error || 'Could not save the password. Try again.'));
  }
  track('password_reset', { via: withCode ? 'code' : 'link' });
  _resetDone();
  document.getElementById('auth-overlay')?.remove();
  showToast(s.ok ? 'Password changed. You are signed in.' : 'That was already your password. You are signed in.');
  _resetVerified = false;
  // The code route started from the sign-in screen, so the app boots signed in
  // now. The link route is already inside a boot.
  if (withCode) init();
}

// ── STORAGE ───────────────────────────────────────────────────────────────
// Storage is finite — progress photos are base64 and capped at 30, which can
// approach a typical 5MB origin quota on its own. This used to swallow every
// error including QuotaExceededError, so once storage filled, saves failed
// silently: habits ticked, workouts logged, and the lot vanished on reload.
let _storageFullWarned = false;

function _onStorageFull(key, err) {
  const quota = err && (err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014);
  if (typeof reportError === 'function') {
    reportError(quota ? 'storage-full' : 'storage-write', (err && err.name) || 'unknown', { src: key });
  }
  if (!quota || _storageFullWarned) return;
  _storageFullWarned = true;
  if (typeof trackFail === 'function') trackFail('storage', 'quota_exceeded');
  const msg = 'Storage is full. Recent changes were NOT saved. Free space by deleting progress photos (Profile → Progress Photos).';
  try {
    if (typeof _showToast === 'function') _showToast(msg);
    else if (typeof alert === 'function') alert(msg);
  } catch {}
}

const LS = {
  get: (k, fb) => { try { const v = localStorage.getItem(k); return v !== null ? JSON.parse(v) : fb; } catch { return fb; } },
  set: (k, v) => {
    try { localStorage.setItem(k, JSON.stringify(v)); schedulePush(); return true; }
    catch (e) { _onStorageFull(k, e); return false; }
  },
};

// ── BRAND COLOURS FOR CANVAS ─────────────────────────────────────────────
// Canvas cannot read CSS custom properties, so the share cards ask for the
// palette here and tokens.css stays the one place it is written down.
function brandColor(name, alpha) {
  let v = '';
  try { v = getComputedStyle(document.documentElement).getPropertyValue('--c-' + name).trim(); } catch {}
  if (!v) return name === 'ink' || name === 'surface' ? 'black' : 'white';
  if (alpha == null) return v;
  const n = parseInt(v.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
// A heading as the brand sets it: tight, and a closing full stop in orange.
function brandHeading(ctx, text, x, y) {
  const size = parseFloat((/(\d+)px/.exec(ctx.font) || [0, 40])[1]);
  ctx.letterSpacing = `${(-0.035 * size).toFixed(1)}px`;
  const dot = text.endsWith('.');
  const body = dot ? text.slice(0, -1) : text;
  ctx.fillStyle = brandColor('white');
  ctx.fillText(body, x, y);
  if (dot) { ctx.fillStyle = brandColor('orange'); ctx.fillText('.', x + ctx.measureText(body).width, y); }
  ctx.letterSpacing = '0px';
}

// Collision-proof id generator (timestamp + random suffix). Avoids two items
// created in the same millisecond sharing an id.
function genId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 11);
}

// ── DATE ──────────────────────────────────────────────────────────────────
const today = () => new Date().toLocaleDateString('en-CA');
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toLocaleDateString('en-CA'); };
// The one way to turn a Date into a storage key. Everything date-keyed —
// workouts, meals, sleep, weight, routines, habit history — is written in
// LOCAL time, so toISOString() must never be used for a key: it is UTC, and
// for anyone west of Greenwich it rolls over to tomorrow during the evening.
const dateKey = (d) => (d instanceof Date ? d : new Date(d)).toLocaleDateString('en-CA');
const dayName = () => new Date().toLocaleDateString('en-US', { weekday: 'long' });
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const userName = () => localStorage.getItem('hvi_user_name') || '';
const fmtDate = s => { const [y,m,d] = s.split('-'); return new Date(+y,+m-1,+d).toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' }); };

// ── UTILS ─────────────────────────────────────────────────────────────────
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

function ring(r, pct, sw = 3, color = 'var(--accent)') {
  const c = 2 * Math.PI * r;
  const off = c * (1 - Math.min(Math.max(pct, 0), 1));
  const sz = (r + sw) * 2;
  const cx = r + sw;
  return `<svg viewBox="0 0 ${sz} ${sz}">
    <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="rgba(var(--text-rgb), 0.06)" stroke-width="${sw + 1}"/>
    <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="rgba(var(--text-rgb), 0.12)" stroke-width="${sw}"/>
    <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${color}" stroke-width="${sw}"
      stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}" stroke-linecap="round"
      style="--ring-c:${c.toFixed(2)};--ring-off:${off.toFixed(2)}"/>
  </svg>`;
}

// ── MOTION ──────────────────────────────────────────────────────────────────
// CSS already stills itself under prefers-reduced-motion (end of style.css);
// this is for the motion that script drives — count-ups, confetti.
function motionOK() {
  try { return !window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; }
}

// Rolls an element's number from `from` (default 0) to `to` like an odometer:
// each digit is a column of 0-9 that slides to its new value, instead of the
// number counting through every value in between. The element should already
// hold the final number, so if this never runs the right value shows.
function countUp(el, to, ms = 900, delay = 0, from = 0) {
  if (!el) return;
  const finalText = String(to);
  if (!motionOK() || typeof requestAnimationFrame !== 'function' || !document.createElement) { el.textContent = finalText; return; }
  const fromText = String(Math.round(+from || 0));
  // Somewhere that cannot hold the digit columns: show the old number, then the new.
  if (typeof el.appendChild !== 'function') { el.textContent = fromText; setTimeout(() => { el.textContent = finalText; }, delay + ms); return; }
  const pad = finalText.length - fromText.length;
  el.textContent = '';
  const odo = document.createElement('span');
  odo.className = 'odo';
  odo.setAttribute('aria-hidden', 'true');
  const strips = [];
  for (let i = 0; i < finalText.length; i++) {
    const ch = finalText[i];
    if (!/\d/.test(ch)) { const s = document.createElement('span'); s.textContent = ch; odo.appendChild(s); continue; }
    const startCh = fromText[i - pad];
    const start = /\d/.test(startCh || '') ? +startCh : 0;
    const col = document.createElement('span'); col.className = 'odo-col';
    const strip = document.createElement('span'); strip.className = 'odo-strip';
    strip.textContent = '0123456789';
    strip.style.transform = `translateY(${-start}em)`;
    col.appendChild(strip); odo.appendChild(col);
    strips.push([strip, +ch]);
  }
  const sr = document.createElement('span');
  sr.className = 'sr-only'; sr.textContent = finalText;
  el.appendChild(odo); el.appendChild(sr);
  const roll = () => requestAnimationFrame(() => strips.forEach(([s, n], i) => {
    s.style.transition = `transform ${ms}ms var(--ease) ${(strips.length - 1 - i) * 30}ms`;
    s.style.transform = `translateY(${-n}em)`;
  }));
  delay ? setTimeout(roll, delay) : roll();
  // Settle back to plain text once it has landed; also covers a hidden tab or
  // a backgrounded web view, where frames stop. These are real numbers.
  setTimeout(() => { el.textContent = finalText; }, delay + ms + strips.length * 30 + 120);
}

// Big headings slide up a line at a time, each line rising out of a mask at
// its own baseline, and the orange full stop fades in once the last line has
// landed. The lines are wherever the heading already wraps, so nothing moves,
// and the words are never split into letters. Once it has played the heading
// goes back to its own markup. Skipped for reduced motion.
const RISE_STAGGER = 110, RISE_MS = 600;
function riseText(el, delay = 0) {
  if (!el || !motionOK() || !el.childNodes || !el.getBoundingClientRect || el.dataset.risen) return;
  el.dataset.risen = '1';
  const before = el.innerHTML;
  const settle = () => {
    el.querySelectorAll('.rise-ln, .rise-li, .rise-wd').forEach(s => s.replaceWith(...s.childNodes));
    el.normalize();
    el.classList.remove('rising');
    el.style.removeProperty('--rise-dot');
  };
  try {
    // Each word in a span, so its line can be measured. An element touching
    // a word, such as the orange full stop, stays with that word.
    const words = [];
    let word = null;
    const take = node => {
      if (!word) { word = document.createElement('span'); word.className = 'rise-wd'; words.push(word); }
      word.appendChild(node);
    };
    [...el.childNodes].forEach(node => {
      if (node.nodeType !== 3) return take(node);
      node.textContent.split(/(\s+)/).forEach(part => {
        if (/^\s+$/.test(part)) word = null;
        else if (part) take(document.createTextNode(part));
      });
    });
    if (!words.length) return;
    el.textContent = '';
    words.forEach((w, i) => { if (i) el.appendChild(document.createTextNode(' ')); el.appendChild(w); });
    const lines = [];
    let top = null;
    words.forEach(w => {
      const t = w.getBoundingClientRect().top;
      if (top === null || t - top > 4) { lines.push([]); top = t; }
      lines[lines.length - 1].push(w);
    });
    el.textContent = '';
    lines.forEach((ws, i) => {
      if (i) el.appendChild(document.createTextNode(' '));
      const ln = document.createElement('span'); ln.className = 'rise-ln';
      const li = document.createElement('span'); li.className = 'rise-li';
      li.style.animationDelay = `${delay + i * RISE_STAGGER}ms`;
      ws.forEach((w, j) => { if (j) li.appendChild(document.createTextNode(' ')); li.appendChild(w); });
      ln.appendChild(li); el.appendChild(ln);
    });
    const last = delay + (lines.length - 1) * RISE_STAGGER;
    el.style.setProperty('--rise-dot', `${last + 380}ms`);
    el.classList.add('rising');
    // Back to plain markup once it has landed. Also covers a hidden tab, where
    // the animation pauses but this still runs.
    setTimeout(settle, last + RISE_MS + 400);
  } catch {
    try { el.innerHTML = before; el.classList.remove('rising'); } catch {}
  }
}

// Rings redrawn after a change sweep from where they stood to where they are
// now, and their numbers count across, instead of emptying and refilling.
// `key` names the set (one per screen). On arrival an unchanged ring still
// makes its entrance; redrawn in place it stays put. Nothing carries overnight.
const _ringMemo = {};
function carryRings(key, wrapSel, valSel) {
  try {
    const prev = _ringMemo[key];
    const now = { day: today(), offs: [], vals: [] };
    document.querySelectorAll(wrapSel).forEach((w, i) => {
      const c = w.querySelector('svg circle:last-child');
      const v = valSel ? w.querySelector(valSel) : null;
      const off = c ? c.style.getPropertyValue('--ring-off') : '';
      const val = v ? parseFloat(v.textContent) : NaN;
      now.offs[i] = off; now.vals[i] = val;
      if (!c || !prev || prev.day !== now.day || prev.offs[i] === undefined) return;
      if (prev.offs[i] !== off) c.style.setProperty('--ring-from', prev.offs[i]);
      else if (!_arriving) c.style.animation = 'none';
      if (v && isFinite(val) && isFinite(prev.vals[i]) && prev.vals[i] !== val) countUp(v, val, 700, 0, prev.vals[i]);
    });
    _ringMemo[key] = now;
  } catch {}
}

// ── ICON SYSTEM ─────────────────────────────────────────────────────────────
// One consistent line-icon set (Feather/Lucide style) to replace emoji across
// the app. Workout/diet/habit reuse the exact nav paths so the tab bar and the
// rest of the UI agree. inherits color via stroke="currentColor".
const _ICONS = {
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  droplet: '<path d="M12 2.7 6.7 8a7.5 7.5 0 1 0 10.6 0z"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  check: '<polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  target2: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  compass: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  award: '<circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  swords: '<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" y1="19" x2="19" y2="13"/><line x1="16" y1="16" x2="20" y2="20"/><line x1="19" y1="21" x2="21" y2="19"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  scale: '<path d="M12 3v18"/><path d="M5 21h14"/><path d="m3 7 4-2 4 2-4 8H3z" /><path d="m13 7 4-2 4 2-4 8h-4z"/>',
  brain: '<path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44A2.5 2.5 0 0 1 4 17.5a2.5 2.5 0 0 1-1.1-4.62A2.5 2.5 0 0 1 4 8.5a2.5 2.5 0 0 1 3-2.42A2.5 2.5 0 0 1 9.5 2z"/>',
  utensils: '<path d="M3 2v7a3 3 0 0 0 6 0V2"/><path d="M6 9v13"/><path d="M18 2v20"/><path d="M18 9c1.66 0 3-1.34 3-3V2"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>',
  edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
  battery: '<rect x="1" y="6" width="18" height="12" rx="2" ry="2"/><line x1="23" y1="13" x2="23" y2="11"/>',
  meat: '<path d="M13.5 5.5a4.5 4.5 0 0 1 6.36 6.36l-7.07 7.07a4.5 4.5 0 0 1-6.36-6.36z"/><circle cx="8" cy="16" r="2.5"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  footprints: '<path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z"/>',
  trend: '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  timer: '<line x1="10" y1="2" x2="14" y2="2"/><line x1="12" y1="14" x2="15" y2="11"/><circle cx="12" cy="14" r="8"/>',
};
function icon(name, size = 18) {
  return `<svg class="ic" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${_ICONS[name] || ''}</svg>`;
}

// ── CHARACTER AVATARS ───────────────────────────────────────────────────────
// Illustrated stage art (PNG). Stage thresholds match LEVEL_TITLES exactly.
const _AVATAR_V = '5'; // bump to bust caches when art changes
function avatarStage(lvl) {
  return lvl >= 20 ? 6 : lvl >= 12 ? 5 : lvl >= 8 ? 4 : lvl >= 5 ? 3 : lvl >= 3 ? 2 : 1;
}

// Which of the two sets to draw from.
//
// The default comes from the sex on the TDEE profile, because that is the only
// thing the app already knows — but nobody should be handed a character on the
// strength of a field they filled in for calorie maths, so an explicit choice
// always wins and is what the character screen writes.
function avatarSet() {
  const chosen = (typeof settings !== 'undefined' && settings) ? settings.avatarSet : null;
  if (chosen === 'm' || chosen === 'f') return chosen;
  const sex = (typeof tdeeProfile !== 'undefined' && tdeeProfile) ? tdeeProfile.sex : null;
  return sex === 'female' ? 'f' : 'm';
}

function avatarFile(lvl, set) {
  return `avatar-${set || avatarSet()}-${avatarStage(lvl)}.png?v=${_AVATAR_V}`;
}

function avatarImg(lvl, set) {
  const s = avatarStage(lvl);
  return `<img class="avatar-img" src="${avatarFile(lvl, set)}" alt="Character stage ${s}" draggable="false">`;
}

function setAvatarSet(v) {
  if (v !== 'm' && v !== 'f') return;
  settings.avatarSet = v;
  LS.set('hvi_settings', settings);
  if (typeof track === 'function') track('avatar_set_changed', { set: v });
  if (typeof curView !== 'undefined' && curView === 'character' && typeof renderCharacter === 'function') renderCharacter();
  else if (typeof go === 'function' && typeof curView !== 'undefined') go(curView, {}, false);
}

// ── SKELETON LOADING ──────────────────────────────────────────────────────
function showSkeleton(type = 'home') {
  const view = document.getElementById('view');
  if (!view) return;
  const skels = {
    home: `<div class="skel-bar skeleton" style="width:40%;margin-top:48px"></div>
      <div class="skel-bar skeleton" style="width:70%;height:36px;margin-top:4px"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:24px 16px">
        <div class="skel-card skeleton"></div><div class="skel-card skeleton"></div>
        <div class="skel-card skeleton"></div><div class="skel-card skeleton"></div>
      </div>`,
    list: Array.from({length:6}, () => `<div class="skel-row skeleton"></div>`).join(''),
  };
  view.innerHTML = skels[type] || skels.home;
}

// ── UNDO TOAST ───────────────────────────────────────────────────────────
let _undoTimer = null;
function showUndo(msg, undoFn) {
  clearTimeout(_undoTimer);
  document.getElementById('undo-toast-el')?.remove();
  const el = document.createElement('div');
  el.id = 'undo-toast-el';
  el.className = 'undo-toast';
  el.innerHTML = `<div class="undo-toast-text">${msg}</div><button class="undo-toast-btn" id="undo-btn">UNDO</button>`;
  document.body.appendChild(el);
  document.getElementById('undo-btn').onclick = () => { undoFn(); el.remove(); clearTimeout(_undoTimer); };
  _undoTimer = setTimeout(() => el.remove(), 5000);
}

// ── QUICK-LOG FAB ────────────────────────────────────────────────────────
let _fabOpen = false;
function toggleQuickLog() {
  _fabOpen = !_fabOpen;
  const fab = document.getElementById('quick-log-fab');
  if (fab) fab.classList.toggle('open', _fabOpen);
  const existing = document.getElementById('quick-log-menu');
  if (existing) { existing.remove(); _fabOpen = false; fab?.classList.remove('open'); return; }
  if (!_fabOpen) return;
  const menu = document.createElement('div');
  menu.id = 'quick-log-menu';
  menu.className = 'quick-log-menu';
  menu.innerHTML = `
    ${typeof openLogAnything === 'function' ? `<div class="quick-log-item ql-any" onclick="closeQuickLog();openLogAnything()">${icon('zap')} Log anything</div>` : ''}
    <div class="quick-log-item" onclick="closeQuickLog();openAddMeal()">${icon('utensils')} Log Meal</div>
    <div class="quick-log-item" onclick="closeQuickLog();go('workoutActive')">${icon('activity')} Start Workout</div>
    <div class="quick-log-item" onclick="closeQuickLog();go('library')">${icon('edit')} Journal</div>
    <div class="quick-log-item" onclick="closeQuickLog();go('sleep')">${icon('moon')} Log Sleep</div>
    <div class="quick-log-item" onclick="closeQuickLog();quickLogWater()">${icon('droplet')} ${_quickWaterLabel()}</div>`;
  document.body.appendChild(menu);
}
// Brief confirmation for actions taken somewhere the result is not visible —
// logging water from the quick menu happens on whatever screen you are already
// on, so without this there is nothing to say it worked.
let _toastTimer = null;
function showToast(msg, ms = 1700) {
  try {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.remove('toast--shield', 'toast--action');
    // A sentence too long for one line wraps instead of running off the screen
    el.classList.toggle('toast--wrap', String(msg).length > 44);
    _toastAction = null;
    // Restart the animation even if a toast is already on screen.
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  } catch {}
}

// A toast with one action, for something done in a single tap that should be
// easy to take back. It stays long enough to reach.
let _toastAction = null;
function showActionToast(msg, label, fn) {
  try {
    showToast(msg);
    const el = document.getElementById('toast');
    el.innerHTML = `<span>${esc(msg)}</span><button class="toast-act" onclick="runToastAction()">${esc(label)}</button>`;
    el.classList.add('toast--action');
    _toastAction = fn;
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => { el.classList.remove('show'); _toastAction = null; }, 5000);
  } catch {}
}
function runToastAction() {
  const fn = _toastAction;
  _toastAction = null;
  const el = document.getElementById('toast');
  if (el) el.classList.remove('show');
  clearTimeout(_toastTimer);
  if (typeof fn === 'function') fn();
}

// The shield is the one toast worth a moment: it spent something of theirs to
// keep the streak, so it holds longer and the shield draws itself in.
function showShieldToast(msg) {
  try {
    showToast(msg);
    const el = document.getElementById('toast');
    if (!el) return;
    el.classList.add('toast--shield');
    el.innerHTML = `<span class="toast-shield">${icon('shield', 16)}</span>`;
    el.appendChild(document.createTextNode(msg));
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.classList.remove('toast--shield'), 250);
    }, 3200);
  } catch {}
}

// Shows progress before you tap, so the menu is useful even when you only
// wanted to check. diet.js owns the water functions and loads eagerly, but this
// is reachable from every screen, so guard rather than assume.
function _quickWaterLabel() {
  if (typeof waterLabel !== 'function') return 'Log Water';
  const { now, goal, unit } = waterLabel(getWaterMl(), waterGoalMl());
  return `Water \u00b7 ${now} / ${goal} ${unit}`;
}

function quickLogWater() {
  if (typeof addWater !== 'function') return;
  addWater(1);
  const ml = getWaterMl(), goalMl = waterGoalMl();
  const { now, goal, unit } = waterLabel(ml, goalMl);
  showToast(ml >= goalMl ? `Water goal hit \u00b7 ${now} ${unit}` : `${now} / ${goal} ${unit}`);
}

function closeQuickLog() {
  _fabOpen = false;
  document.getElementById('quick-log-menu')?.remove();
  document.getElementById('quick-log-fab')?.classList.remove('open');
}

// ── EVENING REMINDER ─────────────────────────────────────────────────────
function getEveningReminder() {
  const hour = new Date().getHours();
  if (hour < 20 || hour >= 24) return '';
  if (LS.get('hvi_evening_dismissed_' + today(), false)) return '';
  const {done, total} = totalPct();
  const left = total - done;
  if (left <= 0) return '';
  return `<div class="evening-banner ani">
    <div style="font-size:24px">🌙</div>
    <div class="evening-banner-text"><strong>${left} habit${left>1?'s':''} left today.</strong> Still time to show up.</div>
    <button class="evening-banner-close" onclick="LS.set('hvi_evening_dismissed_${today()}',true);this.closest('.evening-banner').remove()">✕</button>
  </div>`;
}

// ── PULL TO REFRESH ──────────────────────────────────────────────────────
function initPullToRefresh() {
  const view = document.getElementById('view');
  if (!view) return;
  let startY = 0, pulling = false;
  view.addEventListener('touchstart', e => {
    if (view.scrollTop <= 0) { startY = e.touches[0].clientY; pulling = true; }
  }, { passive: true });
  view.addEventListener('touchmove', e => {
    if (!pulling) return;
    const diff = e.touches[0].clientY - startY;
    if (diff > 80 && view.scrollTop <= 0) {
      pulling = false;
      const ind = document.createElement('div');
      ind.className = 'ptr-indicator';
      ind.textContent = 'Syncing…';
      view.prepend(ind);
      cloudPull().then(() => {
        ind.textContent = 'Updated ✓';
        setTimeout(() => { ind.remove(); go(curView, {}, false); }, 800);
      });
    }
  }, { passive: true });
  view.addEventListener('touchend', () => { pulling = false; }, { passive: true });
}

// ── OFFLINE INDICATOR ────────────────────────────────────────────────────
function _updateOnlineStatus() {
  let el = document.getElementById('offline-banner');
  if (!navigator.onLine) {
    if (!el) {
      el = document.createElement('div');
      el.id = 'offline-banner';
      el.className = 'offline-banner';
      el.innerHTML = '📡 You\'re offline. Changes will sync when you reconnect.';
      document.body.prepend(el);
    }
  } else if (el) {
    el.textContent = '✓ Back online';
    setTimeout(() => el.remove(), 1500);
  }
}
window.addEventListener('online', () => { _updateOnlineStatus(); if (getAccessToken()) { _retryDelay = 5000; cloudPush(); } });
window.addEventListener('offline', _updateOnlineStatus);

// ── NOTIFICATIONS ───────────────────────────────────────────────────────
// Web notifications only fire while the page is open, which is the opposite of
// what a habit reminder needs. Inside the native shell we schedule real
// on-device notifications that repeat daily whether or not the app is running;
// on the web we keep the old best-effort behaviour.
function _nativeNotifier() {
  try {
    const C = window.Capacitor;
    return (C && C.Plugins && C.Plugins.LocalNotifications) || null;
  } catch { return null; }
}

// Fixed ids so re-arming replaces rather than stacks duplicates
// The wording belongs to the slot; the time belongs to the user. Ids stay fixed
// at 1101-1103 so cancelling still finds a reminder whose time has changed.
const REMINDER_DEFAULTS = ['07:30', '12:30', '20:30'];
const REMINDER_COPY = [
  { title: 'Good morning \u2600\ufe0f',
    body: 'New day, new chance to show up. Set the tone early.' },
  { title: 'Log your meals \ud83e\udd57',
    body: 'A few seconds of tracking keeps your targets honest.' },
  { title: 'Finish the day strong \ud83d\udd25',
    body: "Any habits still open? Don't let a streak break tonight." },
];

function reminderTimes() {
  const set = (typeof settings !== 'undefined' && settings && settings.reminderTimes) || [];
  return REMINDER_DEFAULTS.map((d, i) =>
    (typeof set[i] === 'string' && /^\d{1,2}:\d{2}$/.test(set[i])) ? set[i] : d);
}

function reminderSlots() {
  return reminderTimes().map((t, i) => {
    const [hour, minute] = t.split(':').map(Number);
    return { id: 1101 + i, hour, minute, title: REMINDER_COPY[i].title, body: REMINDER_COPY[i].body };
  });
}

// Returns the value that stuck, so the caller can show what was stored rather
// than what was typed.
function setReminderTime(index, value) {
  if (index < 0 || index >= REMINDER_DEFAULTS.length) return null;
  const cur = reminderTimes();
  const ok = typeof value === 'string' && /^\d{1,2}:\d{2}$/.test(value);
  if (ok) {
    const [h, m] = value.split(':').map(Number);
    if (h > 23 || m > 59) return null;
    cur[index] = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  } else {
    cur[index] = REMINDER_DEFAULTS[index];        // blank resets to the default
  }
  settings.reminderTimes = cur;
  LS.set('hvi_settings', settings);
  // Both delivery paths have to be told: native reminders are re-armed locally,
  // web push lives on the Worker and only learns the new time on a re-subscribe.
  if (_nativeNotifier() && settings.notifications) scheduleNativeReminders();
  refreshPushSubscription();
  return cur[index];
}


async function scheduleNativeReminders() {
  const N = _nativeNotifier();
  if (!N) return false;
  try {
    let perm = await N.checkPermissions();
    if (perm.display !== 'granted') {
      perm = await N.requestPermissions();
      if (perm.display !== 'granted') return false;
    }
    // Always clear ours first so an upgrade or a settings change can't stack
    await N.cancel({ notifications: reminderSlots().map(s => ({ id: s.id })) }).catch(() => {});
    if (!settings.notifications) return true; // permitted, but user turned them off
    await N.schedule({
      notifications: reminderSlots().map(s => ({
        id: s.id, title: s.title, body: s.body,
        schedule: { on: { hour: s.hour, minute: s.minute }, allowWhileIdle: true },
      })),
    });
    return true;
  } catch (e) { reportError('notify-schedule', e); return false; }
}

async function cancelNativeReminders() {
  const N = _nativeNotifier();
  if (!N) return;
  try { await N.cancel({ notifications: reminderSlots().map(s => ({ id: s.id })) }); }
  catch (e) { reportError('notify-cancel', e); }
}

// ── WEB PUSH ──────────────────────────────────────────────────────────────
// The polling fallback can only fire while the tab is alive, so an installed
// PWA uses real Web Push instead: the worker sends on a schedule and the
// service worker shows the notification even when Arete is closed. iOS has
// supported this since 16.4, but only for a Home Screen install.
// Rotated 2026-08-26: the previous key had been committed to this repo, which
// is public. Changing it invalidates every subscription made under the old one,
// so the mismatch handling below is not optional — without it a device keeps
// re-syncing an endpoint the push service will never accept again.
const VAPID_PUBLIC_KEY = 'BOoneX90sRKc6FFHAv9eLy-Bx-YKufBm7HfUKGQ-Y6gsJ-KyeBQzZ2U2oMxt8r6FbMhgpaJCbuhtsirjdoVYmgs';

function _b64ToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function pushSupported() {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator &&
    typeof PushManager !== 'undefined' && 'Notification' in window;
}

function isStandalone() {
  try {
    return !!(navigator.standalone ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));
  } catch { return false; }
}

// On iPhone, Safari only grants push to a Home Screen install
function pushNeedsInstall() {
  return /iP(hone|ad|od)/.test(navigator.userAgent || '') && !isStandalone();
}

function _bytesToB64url(buf) {
  const b = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
  return btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// True when this subscription was made with a different application server key
// than the one shipping now. The push service ties the subscription to the key
// used at subscribe time and rejects anything signed with another, so a
// rotation leaves existing subscriptions permanently undeliverable. They have
// to be torn down and remade, not re-synced.
function _pushKeyChanged(sub) {
  try {
    const k = sub && sub.options && sub.options.applicationServerKey;
    if (k) return _bytesToB64url(k) !== VAPID_PUBLIC_KEY;
  } catch {}
  // options.applicationServerKey is not available everywhere; fall back to
  // what was recorded at subscribe time.
  try {
    const seen = localStorage.getItem('hvi_push_key');
    return !!seen && seen !== VAPID_PUBLIC_KEY;
  } catch { return false; }
}

async function _retireSubscription(sub) {
  // Drop it server-side first. Unsubscribing locally without telling the Worker
  // leaves a record it will try to deliver to forever.
  try {
    await fetch(`${_ACCOUNT_WORKER}/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
  } catch {}
  try { await sub.unsubscribe(); } catch {}
}

async function _subscribeWithCurrentKey(reg) {
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: _b64ToBytes(VAPID_PUBLIC_KEY),
  });
  try { localStorage.setItem('hvi_push_key', VAPID_PUBLIC_KEY); } catch {}
  return sub;
}

async function _syncPushSubscription(sub) {
  try {
    const j = sub.toJSON();
    const res = await fetch(`${_ACCOUNT_WORKER}/push/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: j.endpoint,
        keys: j.keys || {},
        // Sent on every launch so the schedule follows travel and DST
        tzOffset: -new Date().getTimezoneOffset(),
        // Sent on every launch alongside the offset, so a changed reminder time
        // reaches the Worker without needing its own request.
        slots: reminderTimes(),
      }),
    });
    return res.ok;
  } catch { return false; }
}

async function enableWebPush() {
  if (!pushSupported()) return { error: 'This browser cannot deliver background reminders.' };
  if (pushNeedsInstall()) {
    return { error: 'On iPhone, add Arete to your Home Screen first (Share → Add to Home Screen), then turn reminders on from there.' };
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return { error: 'Notifications were not allowed.' };
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && _pushKeyChanged(sub)) { await _retireSubscription(sub); sub = null; }
    if (!sub) sub = await _subscribeWithCurrentKey(reg);
    if (!(await _syncPushSubscription(sub))) {
      return { error: 'Could not reach the reminder service. Check your connection and try again.' };
    }
    return { ok: true };
  } catch (e) {
    reportError('push-enable', e);
    return { error: 'Could not enable reminders.' };
  }
}

async function disableWebPush() {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    // Tell the server first: if unsubscribing succeeds but the call fails we
    // would keep being sent pushes for an endpoint that no longer exists.
    await fetch(`${_ACCOUNT_WORKER}/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  } catch (e) { reportError('push-disable', e); }
}

// Refresh on launch so a changed timezone or a rotated endpoint is picked up
async function refreshPushSubscription() {
  if (!settings.notifications || !pushSupported() || _nativeNotifier()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    // Migrate a subscription left over from an older key. Permission is already
    // granted at this point, so this is silent: no prompt, nothing to notice.
    if (sub && _pushKeyChanged(sub)) {
      await _retireSubscription(sub);
      sub = await _subscribeWithCurrentKey(reg).catch(() => null);
    }
    if (sub) _syncPushSubscription(sub);
  } catch {}
}

function setNotifications(on) {
  settings.notifications = !!on;
  LS.set('hvi_settings', settings);
  const done = () => { if (typeof renderStats === 'function') renderStats(); };
  if (_nativeNotifier()) {
    (on ? scheduleNativeReminders() : cancelNativeReminders()).then(done);
    return;
  }
  if (pushSupported()) {
    (on ? enableWebPush() : disableWebPush()).then(res => {
      // Turning on can fail (permission refused, no Home Screen install)
      if (on && res && res.error) {
        settings.notifications = false;
        LS.set('hvi_settings', settings);
        _notifyError = res.error;
      } else {
        _notifyError = '';
      }
      done();
    });
    return;
  }
  done();
}

// Surfaced under the Reminders toggle so a refusal explains itself
let _notifyError = '';
function notifyError() { return _notifyError; }

function requestNotifications() {
  // Native shell: ask through the plugin and arm the real schedule
  if (_nativeNotifier()) {
    settings.notifications = true;
    LS.set('hvi_settings', settings);
    scheduleNativeReminders().then(ok => {
      settings.notifications = !!ok;
      LS.set('hvi_settings', settings);
      if (typeof renderStats === 'function') renderStats();
    });
    return;
  }
  // Installed web app: real background push
  if (pushSupported()) { setNotifications(true); return; }
  // Last resort: the in-page fallback, which only fires while Arete is open
  if (!('Notification' in window)) return;
  Notification.requestPermission().then(p => {
    settings.notifications = p === 'granted';
    LS.set('hvi_settings', settings);
    if (p === 'granted') _scheduleReminder();
    if (typeof renderStats === 'function') renderStats();
  });
}
function _scheduleReminder() {
  // Native builds use scheduleNativeReminders(); this polling fallback is only
  // meaningful on the web, where it can fire while the tab is alive.
  if (_nativeNotifier()) return;
  if (!('Notification' in window)) return;
  if (!settings.notifications || Notification.permission !== 'granted') return;
  const now = new Date();
  const hour = now.getHours();
  const key = 'hvi_notif_';

  // Morning motivation (7-8am)
  if (hour >= 7 && hour < 8 && !LS.get(key + 'am_' + today(), false)) {
    const morningMsgs = [
      'New day, new chance to show up. What will you conquer today?',
      'The obstacle is the way. Time to begin.',
      'Small daily improvements lead to remarkable results.',
      'Your future self is watching. Make them proud.',
    ];
    const msg = morningMsgs[Math.floor(Math.random() * morningMsgs.length)];
    new Notification('Good morning ☀️', { body: msg, icon: '/icon-192.png' });
    LS.set(key + 'am_' + today(), true);
  }

  // Lunch nutrition nudge (12-1pm) — only if no meals logged yet
  if (hour >= 12 && hour < 13 && !LS.get(key + 'lunch_' + today(), false)) {
    const dm = getDayMacros();
    if (dm.cal === 0) {
      new Notification('Log your meals 🥗', { body: 'No meals logged yet today. A few seconds to track keeps you on target.', icon: '/icon-192.png' });
      LS.set(key + 'lunch_' + today(), true);
    }
  }

  // Evening nudge (8-9pm) — only if habits remain
  if (hour >= 20 && hour < 21 && !LS.get(key + 'pm_' + today(), false)) {
    const {done, total} = totalPct();
    const left = total - done;
    if (left > 0) {
      // Check for streaks at risk first — more urgent
      const atRisk = getStreaksAtRisk();
      if (atRisk.length > 0) {
        const top = atRisk.sort((a,b) => b.streak - a.streak)[0];
        new Notification('Streak at risk 🔥', { body: `${top.name} (${top.streak} day streak). Don't let it break.`, icon: '/icon-192.png' });
      } else {
        new Notification('Arete', { body: `${left} habit${left>1?'s':''} left today. Still time to show up.`, icon: '/icon-192.png' });
      }
      LS.set(key + 'pm_' + today(), true);
    }
  }

  // Re-check every 30 minutes
  setTimeout(_scheduleReminder, 30 * 60 * 1000);
}

// ── MILESTONE CELEBRATIONS ──────────────────────────────────────────────
function showMilestone({ icon, title, subtitle, message, xp }) {
  launchConfetti(2);
  haptic([50, 30, 50, 30, 80]);
  playSound('levelup');
  const el = document.createElement('div');
  el.className = 'milestone-overlay';
  el.innerHTML = `
    <div class="milestone-card">
      <div class="milestone-icon">${icon}</div>
      <div class="milestone-title">${title}</div>
      ${subtitle ? `<div class="milestone-sub">${esc(subtitle)}</div>` : ''}
      <div class="milestone-msg">${message}</div>
      ${xp ? `<div class="milestone-xp">+${xp} XP</div>` : ''}
      <button class="milestone-btn" onclick="this.closest('.milestone-overlay').remove()">Continue</button>
    </div>`;
  document.body.appendChild(el);
  if (typeof riseText === 'function') riseText(el.querySelector('.milestone-title'), 150);
  // Auto-dismiss after 8 seconds
  setTimeout(() => el.remove(), 8000);
}

// ── SOUND EFFECTS ────────────────────────────────────────────────────────
const _audioCtx = typeof AudioContext !== 'undefined' ? new AudioContext() : null;
function playSound(type) {
  if (!_audioCtx || (settings || {}).sounds === false) return;
  if (_audioCtx.state === 'suspended') _audioCtx.resume();
  const osc = _audioCtx.createOscillator();
  const gain = _audioCtx.createGain();
  osc.connect(gain); gain.connect(_audioCtx.destination);
  gain.gain.value = 0.08;
  if (type === 'check') {
    osc.frequency.value = 880; osc.type = 'sine';
    gain.gain.setValueAtTime(0.08, _audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, _audioCtx.currentTime + 0.15);
    osc.start(); osc.stop(_audioCtx.currentTime + 0.15);
  } else if (type === 'levelup') {
    osc.frequency.value = 523; osc.type = 'sine';
    osc.frequency.setValueAtTime(523, _audioCtx.currentTime);
    osc.frequency.setValueAtTime(659, _audioCtx.currentTime + 0.1);
    osc.frequency.setValueAtTime(784, _audioCtx.currentTime + 0.2);
    gain.gain.setValueAtTime(0.1, _audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, _audioCtx.currentTime + 0.4);
    osc.start(); osc.stop(_audioCtx.currentTime + 0.4);
  } else if (type === 'complete') {
    osc.frequency.value = 660; osc.type = 'triangle';
    osc.frequency.setValueAtTime(660, _audioCtx.currentTime);
    osc.frequency.setValueAtTime(880, _audioCtx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.1, _audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, _audioCtx.currentTime + 0.2);
    osc.start(); osc.stop(_audioCtx.currentTime + 0.2);
  }
}

// ── ALL PROGRAMS (built-in + custom) ──────────────────────────────────────
function allPrograms() { return [...WORKOUT_PROGRAMS, ...LS.get('hvi_custom_programs', [])]; }
function findProgram(id) { return allPrograms().find(p => p.id === id); }

// ── NAV PARENT MAP ────────────────────────────────────────────────────────
const NAV_PARENT = {
  // The pillars are opened from Profile
  pillar: 'stats', settings: 'stats',
  habitCreate: 'habits',
  workoutPicker: 'workout', workoutAI: 'workout', workoutActive: 'workout', workoutHistory: 'workout', workoutBuilder: 'workout', exerciseBrowser: 'workout', prHistory: 'workout', workoutProgress: 'workout',
  dietAddMeal: 'diet', dietRecipes: 'diet', dietRecipeDetail: 'diet', dietGoals: 'diet', dietTrend: 'diet', dietTDEE: 'diet',
  calendar: 'stats', progressPhotos: 'stats', challenges: 'home', leaderboard: 'home', character: 'home', goals: 'stats',
};

// ── INIT ──────────────────────────────────────────────────────────────────
// True once this person's data is in memory. Signed in, that means after the
// cloud has answered: before it, `habits` is empty or still this device's, and
// anything that adds to it would save over the real list. Challenge links wait
// for this (social.js).
let _appLoaded = false;

async function init() {
  _appLoaded = false;
  injectAuthStyles();
  // Opened from a reset link: sign in with it and ask for the new password
  // straight away, on top of whatever loads underneath.
  const link = await takeAuthLink();
  if (link && link.type === 'recovery') { _authMode = 'newpass'; renderAuth(); }
  else if (link && link.error) {
    _authMode = 'signin';
    _authNotice = { text: 'That link has expired or was used already. Enter your email and tap "Forgot password?" for a new one.', ok: false };
    renderAuth();
  }
  // Guest mode: the app is fully local-first, so anyone can use it immediately.
  // Cloud sync only runs once they've created an account.
  if (getAccessToken()) {
    try { localStorage.removeItem('hvi_guest'); } catch {}
    setSyncStatus('pending');
    await cloudPull();
    // After the pull, so a founder grant is not overwritten by older cloud
    // state, and not awaited, so a slow or down Worker cannot delay launch.
    claimFounderAccess();
    // The session was just refreshed by the pull, so its metadata is the
    // server's answer. Drop a local premium flag the server does not back.
    if (typeof reconcilePlan === 'function') reconcilePlan();
  } else {
    try { if (!localStorage.getItem('hvi_guest')) localStorage.setItem('hvi_guest', '1'); } catch {}
  }
  const stored = LS.get('hvi_habits', null);
  // A new device starts on the short all-round set. Onboarding swaps it for
  // the chosen path's set (applyStarterPath); someone who skips onboarding
  // keeps it. Anything already stored is the person's own and is left alone.
  habits = stored || starterHabits('all');
  if (!stored) {
    LS.set('hvi_habits', habits);
    if (localStorage.getItem('hvi_habit_links') === null) {
      LS.set('hvi_habit_links', starterLinks(habits));
    }
  }

  log = LS.get('hvi_log', {});
  habits.forEach(h => { if (!log[h.id]) log[h.id] = { streak: 0, lastCompletedDate: '', completedToday: false }; });

  journal = LS.get('hvi_journal3', {});
  meta = LS.get('hvi_meta', { lastOpenedDate: '', quoteIndex: 0, totalPerfectDays: 0 });
  workoutLog = LS.get('hvi_workout_log', {});
  workoutMeta = LS.get('hvi_workout_meta', { activeProgram: 'ppl', currentDayIndex: 0, lastWorkoutDate: '' });
  mealLog = LS.get('hvi_meal_log', {});
  dietMeta = LS.get('hvi_diet_meta', { dailyGoals: { calories: 2500, protein: 180, carbs: 280, fat: 80 } });
  weightLog = LS.get('hvi_weight_log', {});
  if (!dietMeta.goalType) dietMeta.goalType = 'maintain';
  tdeeProfile = LS.get('hvi_tdee_profile', null);
  prs = LS.get('hvi_prs', {});
  wgerCache = LS.get('hvi_wger_cache', {});
  gamification = LS.get('hvi_gamification', { xp: 0, pillarXP: {}, journalXPDate: '', weeklyStats: { weekKey: '', workoutDays: [], journalDays: [], proteinDays: [] } });
  achievements = LS.get('hvi_achievements', []);
  settings = LS.get('hvi_settings', { units: 'metric' });
  calTasks = LS.get('hvi_cal_tasks', {});
  sleepLog = LS.get('hvi_sleep_log', {});
  routines = LS.get('hvi_routines', {
    morning: [
      { name: 'Make bed' },
      { name: 'Hydrate (big glass of water)', habitId: 'h07' },
      { name: 'Stretch / mobility (5 min)' },
      { name: 'Cold shower', habitId: 'h04' },
      { name: 'Meditate (10 min)', habitId: 'h01' },
      { name: 'Review today\'s goals', habitId: 'h02' }
    ],
    night: [
      { name: 'Screen off 30 min before bed' },
      { name: 'Journal / reflect on the day' },
      { name: 'Prepare tomorrow\'s clothes' },
      { name: 'Gratitude (3 things)' },
      { name: 'Lights out by 22:30', habitId: 'h08' }
    ]
  });
  // Migrate old string-based routines to object format
  ['morning', 'night'].forEach(p => {
    routines[p] = (routines[p] || []).map(item => typeof item === 'string' ? { name: item } : item);
  });
  routineLog = LS.get('hvi_routine_log', {});
  _migrateRoutineKeys();

  // The account, if there is one, reaches the analytics tools here: GA4 by
  // its user_id (_gaIdentify) and PostHog by identify (_phReconcile). Both
  // only when analytics is allowed, and never an email or a name.
  if (analyticsAllowed()) { try { _gaIdentify(); } catch {} analyticsIdentify(); }

  applyTheme();
  injectAdaptiveStyles();
  injectExerciseBrowserStyles();
  injectGamificationStyles();
  injectOnboardingStyles();
  checkReset();
  _appLoaded = true;
  // Signed in after joining the monthly challenge as a guest: the account's own
  // data has just replaced what was on this device, the challenge with it.
  if (typeof rejoinMonthly === 'function') rejoinMonthly();
  // Initial sync status
  setSyncStatus('ok');
  // Sync on load: pull cloud data, merge, push, then reload in-memory state
  cloudPush().then(() => {
    habits = LS.get('hvi_habits', habits);
    log = LS.get('hvi_log', log);
    habits.forEach(h => { if (!log[h.id]) log[h.id] = { streak: 0, lastCompletedDate: '', completedToday: false }; });
    // Re-sanitize after sync reload — clear any stale completedToday
    checkReset();
    journal = LS.get('hvi_journal3', journal);
    meta = LS.get('hvi_meta', meta);
    workoutLog = LS.get('hvi_workout_log', workoutLog);
    workoutMeta = LS.get('hvi_workout_meta', workoutMeta);
    mealLog = LS.get('hvi_meal_log', mealLog);
    dietMeta = LS.get('hvi_diet_meta', dietMeta);
    weightLog = LS.get('hvi_weight_log', weightLog);
    sleepLog = LS.get('hvi_sleep_log', sleepLog);
    prs = LS.get('hvi_prs', prs);
    gamification = LS.get('hvi_gamification', gamification);
    achievements = LS.get('hvi_achievements', achievements);
    settings = LS.get('hvi_settings', settings);
    go(curView, {}, false);
  }).catch(() => {});

  // Re-sync when user returns to the app (tab becomes visible again)
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && getAccessToken()) {
      // Re-run checkReset in case the day changed while app was backgrounded
      checkReset();
      setSyncStatus('pending');
      const pulled = await cloudPull();
      if (pulled) {
        // Reload all in-memory state from localStorage with fresh cloud data
        habits = LS.get('hvi_habits', habits);
        log = LS.get('hvi_log', log);
        habits.forEach(h => { if (!log[h.id]) log[h.id] = { streak: 0, lastCompletedDate: '', completedToday: false }; });
        // The merge can still hand back a streak whose last completion is old,
        // so re-check it against the dates rather than trusting the number.
        validateStreaks();
        journal = LS.get('hvi_journal3', journal);
        meta = LS.get('hvi_meta', meta);
        workoutLog = LS.get('hvi_workout_log', workoutLog);
        workoutMeta = LS.get('hvi_workout_meta', workoutMeta);
        mealLog = LS.get('hvi_meal_log', mealLog);
        dietMeta = LS.get('hvi_diet_meta', dietMeta);
        weightLog = LS.get('hvi_weight_log', weightLog);
        sleepLog = LS.get('hvi_sleep_log', sleepLog);
        prs = LS.get('hvi_prs', prs);
        gamification = LS.get('hvi_gamification', gamification);
        achievements = LS.get('hvi_achievements', achievements);
        settings = LS.get('hvi_settings', settings);
        // Push merged state back so cloud has everything from both devices
        cloudPush();
        // Re-render current view
        go(curView, {}, false);
      }
      setSyncStatus('ok');
    } else if (document.visibilityState === 'hidden' && getAccessToken()) {
      // Push to cloud BEFORE the tab goes to sleep (critical on mobile)
      clearTimeout(_syncDebounce);
      _beaconPush();
    }
  });

  // Push to cloud when the page is being closed / navigated away
  window.addEventListener('beforeunload', () => {
    if (getAccessToken()) { clearTimeout(_syncDebounce); _beaconPush(); }
  });

  // Also push when the PWA is being frozen (iOS/Android)
  if ('onfreeze' in document) {
    document.addEventListener('freeze', () => {
      if (getAccessToken()) { clearTimeout(_syncDebounce); _beaconPush(); }
    });
  }

  // Quick-log FAB removed — actions accessible from nav tabs and home cards
  initPullToRefresh();
  _updateOnlineStatus();
  _scheduleReminder();
  // Re-arm native reminders on every launch: a reinstall, an OS update or a
  // schedule change can drop them, and re-arming is idempotent.
  if (_nativeNotifier() && settings.notifications) scheduleNativeReminders();
  refreshPushSubscription();

  if (!LS.get('hvi_onboarded', false)) {
    // Don't handle an invite link yet: it would navigate underneath the
    // onboarding overlay and be replaced by home the moment onboarding ends.
    // obFinish() picks it up instead.
    renderOnboarding(0);
    // The first screen is drawn: the loading screen (index.html) can go.
    if (typeof bootDone === 'function') bootDone();
    return;
  } else {
    (() => {
      const validViews = ['home','pillar','habits','habitCreate','stats','progressPhotos','workout','workoutPicker','workoutAI','workoutActive','workoutHistory','workoutProgress','workoutBuilder','exerciseBrowser','diet','dietAddMeal','dietRecipes','dietRecipeDetail','dietGoals','dietTrend','dietTDEE','library','calendar','sleep','challenges','goals','character','leaderboard','settings'];
      const hash = location.hash.replace(/^#/, '');
      // pushState writes only the view name to the URL; the identifier these
      // screens need travels in history state, which a cold launch does not
      // have. Restoring them gives the view without the thing it is meant to
      // show, and renderPillar threw outright on it.
      const NEEDS_PARAM = ['pillar', 'dietRecipeDetail'];
      const view = (validViews.includes(hash) && !NEEDS_PARAM.includes(hash)) ? hash : 'home';
      go(view, {}, false);
      if (typeof bootDone === 'function') bootDone();
      // Show weekly recap on Monday (or Sunday afternoon)
      setTimeout(() => checkWeeklyRecap(), 600);
      setTimeout(() => checkSleepPrompt(), 900);
    })();
  }
  // Handle a leaderboard invite link (?join=CODE)
  _handlePendingJoin();
}

// ── MILESTONE & INVITE PROMPTS ────────────────────────────────
// Every share and invite mechanic in the app was a button someone had to go
// find, so none of them ever fired. These surface the same machinery at the
// only moments it is actually worth offering: when something happened worth
// showing, and when a leaderboard has nobody in it.
//
// Each prompt fires once, ever. There is no repeat and no nagging: a milestone
// that has been offered is recorded and never offered again, so the ceiling on
// how often this can interrupt anyone is fixed by the list itself.
const STREAK_MILESTONES = [7, 30, 100, 365];

function _seenMilestones() {
  try { return JSON.parse(localStorage.getItem('hvi_milestones_seen') || '[]'); } catch { return []; }
}
function _markMilestoneSeen(key) {
  const seen = _seenMilestones();
  if (seen.includes(key)) return;
  seen.push(key);
  try { localStorage.setItem('hvi_milestones_seen', JSON.stringify(seen.slice(-40))); } catch {}
}

// Nothing may stack on top of another overlay, and a prompt that cannot be
// shown must not be marked as offered — it should simply wait for next time.
function _promptSlotFree() {
  return !document.getElementById('sleep-prompt')
      && !document.getElementById('weekly-recap-modal')
      && !document.getElementById('premium-modal')
      && !document.getElementById('ob-overlay')
      && !document.getElementById('milestone-prompt');
}

function bestStreak() {
  return Math.max(0, ...(habits || []).map(h => (log[h.id] || {}).streak || 0));
}

// Called after a habit is completed. Offers at most one prompt.
function checkMilestones() {
  try {
    if (!LS.get('hvi_onboarded', false)) return;
    if (settings && settings.milestonePrompts === false) return;
    if (!_promptSlotFree()) return;

    const best = bestStreak();
    const hit = STREAK_MILESTONES.filter(m => best >= m).pop();
    if (hit) {
      const key = 'streak' + hit;
      if (!_seenMilestones().includes(key)) {
        _markMilestoneSeen(key);
        showMilestonePrompt({
          eyebrow: 'Milestone',
          title: `${hit} days`,
          body: `You have kept a habit alive for ${hit} straight days. That is the hard part, and most people never get here.`,
          action: 'Share it',
          onAction: 'shareDailyCard',
        });
        return;
      }
    }

    // Nothing to celebrate; see whether the leaderboard is worth mentioning.
    checkInvitePrompt();
  } catch (e) { reportError('milestone_prompt', e && e.message); }
}

// A leaderboard with nobody else in it does nothing for anyone. Offer once, and
// only after enough of a streak that there is something worth comparing.
function checkInvitePrompt() {
  try {
    if (_seenMilestones().includes('invite')) return;
    if (bestStreak() < 3) return;
    if (!getAccessToken()) return;                  // needs an account to have a group
    // Written by the leaderboard screen when it loads. Absent means it has
    // never been opened, which counts as alone — that is exactly the person
    // worth telling.
    let sum = {};
    try { sum = JSON.parse(localStorage.getItem('hvi_lb_summary') || '{}'); } catch {}
    const alone = !(sum.groups > 0) || !(sum.maxMembers > 1);
    if (!alone) return;
    _markMilestoneSeen('invite');
    showMilestonePrompt({
      eyebrow: 'Leaderboard',
      title: 'Nobody to beat',
      body: 'A leaderboard with one person on it is just a list. Bring in someone who will actually push you.',
      action: 'Invite someone',
      onAction: 'go',
      arg: 'leaderboard',
    });
  } catch {}
}

function showMilestonePrompt(o) {
  if (!_promptSlotFree()) return;
  const modal = document.createElement('div');
  modal.id = 'milestone-prompt';
  const act = o.arg ? `${o.onAction}('${o.arg}')` : `${o.onAction}()`;
  modal.innerHTML = `
    <div class="pop-backdrop" style="position:fixed;inset:0;background:rgba(var(--c-ink-rgb), 0.7);z-index:4000;display:flex;align-items:center;justify-content:center;padding:24px" onclick="dismissMilestonePrompt()">
      <div class="pop-card" style="background:var(--bg);border:1px solid var(--border2);border-radius:24px;padding:32px 24px;max-width:360px;width:100%;text-align:center" onclick="event.stopPropagation()">
        <div style="font-size:11px;color:var(--accent);letter-spacing:2px;text-transform:uppercase;margin-bottom:8px">${o.eyebrow}</div>
        <div style="font-family:var(--serif);font-size:32px;color:var(--text);margin-bottom:10px">${o.title}</div>
        <div style="font-size:13px;color:var(--text-dim);line-height:1.5;margin-bottom:24px">${o.body}</div>
        <div style="display:flex;gap:10px">
          <button class="w-action-btn" style="flex:1;margin:0" onclick="dismissMilestonePrompt()">Not now</button>
          <button class="w-action-btn" style="flex:1;margin:0;background:var(--orange);color:var(--on-orange);border-color:var(--orange)" onclick="dismissMilestonePrompt();${act}">${o.action}</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(modal);
  if (typeof track === 'function') track('milestone_prompt_shown', { kind: o.eyebrow });
}

function dismissMilestonePrompt() {
  const m = document.getElementById('milestone-prompt');
  if (m) m.remove();
}

// ── SLEEP ─────────────────────────────────────────────────────
// Hours are derived from bedtime and wake time, never typed. Both were already
// being stored and nothing ever read them, so entering the two times used to
// change nothing at all.
function sleepDuration(bedtime, wake) {
  const mins = (v) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v == null ? '' : v).trim());
    if (!m) return null;
    const h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  };
  const b = mins(bedtime), w = mins(wake);
  if (b === null || w === null) return null;
  // Sleep nearly always crosses midnight, so a wake time at or before bedtime
  // means the next morning rather than a negative night.
  return Math.round((((w - b) + 1440) % 1440) / 6) / 10;
}

// Only overwrite hours when both times are present. An entry synced from Apple
// Health or Google Fit carries hours and no times, and must not be zeroed.
function recalcSleepHours(key) {
  const e = sleepLog && sleepLog[key];
  if (!e) return null;
  const h = sleepDuration(e.bedtime, e.wake);
  if (h === null) return null;
  e.hours = h;
  return h;
}

function formatSleep(h) {
  if (!(h > 0)) return '—';
  // Round to whole minutes before splitting off the hours, or a synced
  // 7.9997 rounds its minutes up to 60 and reads 7h 60m.
  const total = Math.round(h * 60), whole = Math.floor(total / 60), m = total % 60;
  return m ? `${whole}h ${m}m` : `${whole}h`;
}

// Short form for tiles and chart labels. Synced nights (Whoop, Google Fit,
// Apple Health) arrive as raw floats like 5.666666, so round to one decimal
// and let a whole night drop its .0: 5.7h, 8h.
function roundSleep(h) {
  const n = Number(h);
  return n > 0 ? Math.round(n * 10) / 10 : 0;
}
function formatSleepShort(h) {
  const r = roundSleep(h);
  return r > 0 ? `${r}h` : '—';
}

// ── DAILY SLEEP PROMPT ────────────────────────────────────────
// Asked once on the first open of each day, because logging last night is the
// easiest thing in the app to forget and the hardest to reconstruct later.
function _sleepPromptDefaults() {
  // Prefill from the most recent night that has both times, so the usual case
  // is a glance and one tap rather than setting two clocks from scratch.
  const keys = Object.keys(sleepLog || {}).sort().reverse();
  for (const k of keys) {
    const e = sleepLog[k];
    if (e && e.bedtime && e.wake) return { bedtime: e.bedtime, wake: e.wake };
  }
  return { bedtime: '23:00', wake: '07:00' };
}

function checkSleepPrompt(_tries) {
  try {
    if (!LS.get('hvi_onboarded', false)) return;
    if (settings && settings.sleepPrompt === false) return;
    const t = today();
    if (localStorage.getItem('hvi_sleep_prompt_day') === t) return;   // asked already
    const e = (sleepLog || {})[t];
    if (e && e.hours > 0) return;                 // already logged, or synced in
    // A connected Whoop logs the night by itself. Its sync lands a few seconds
    // after launch, so without this the question popped up first, every day.
    if (typeof _getIntegrations === 'function' && _getIntegrations().whoop) return;
    if (document.getElementById('sleep-prompt')) return;
    // Never stack on top of another modal. The weekly recap fires on the same
    // launch on Mondays; wait it out rather than covering it.
    const busy = document.getElementById('weekly-recap-modal')
              || document.getElementById('premium-modal')
              || document.getElementById('ob-overlay');   // an id, not a class
    if (busy) {
      if ((_tries || 0) < 8) setTimeout(() => checkSleepPrompt((_tries || 0) + 1), 2000);
      return;                                      // not marked seen: tomorrow still asks
    }
    showSleepPrompt();
  } catch (err) { reportError('sleep_prompt', err && err.message); }
}

function showSleepPrompt() {
  const d = _sleepPromptDefaults();
  const t = today();
  _sleepPromptQuality = ((sleepLog[t] || {}).quality) || 0;   // fresh each time it opens
  localStorage.setItem('hvi_sleep_prompt_day', t);
  const modal = document.createElement('div');
  modal.id = 'sleep-prompt';
  modal.innerHTML = `
    <div class="pop-backdrop" style="position:fixed;inset:0;background:rgba(var(--c-ink-rgb), 0.7);z-index:4000;display:flex;align-items:center;justify-content:center;padding:24px" onclick="dismissSleepPrompt()">
      <div class="pop-card" style="background:var(--bg);border:1px solid var(--border2);border-radius:24px;padding:28px 24px;max-width:360px;width:100%;text-align:center" onclick="event.stopPropagation()">
        <div style="font-size:11px;color:var(--accent);letter-spacing:2px;text-transform:uppercase;margin-bottom:8px">Last Night</div>
        <div style="font-family:var(--serif);font-size:26px;color:var(--text);margin-bottom:4px">How did you sleep?</div>
        <div style="font-size:13px;color:var(--text-dim);margin-bottom:20px">Set the two times. The rest works itself out.</div>
        <div style="display:flex;gap:12px;margin-bottom:18px">
          <div style="flex:1;min-width:0;text-align:left">
            <div style="font-size:11px;color:var(--text-dim);margin-bottom:4px">Bedtime</div>
            <input class="d-input" id="sp-bed" type="time" value="${d.bedtime}" style="margin:0" oninput="updateSleepPromptTotal()">
          </div>
          <div style="flex:1;min-width:0;text-align:left">
            <div style="font-size:11px;color:var(--text-dim);margin-bottom:4px">Wake time</div>
            <input class="d-input" id="sp-wake" type="time" value="${d.wake}" style="margin:0" oninput="updateSleepPromptTotal()">
          </div>
        </div>
        <div style="font-family:var(--serif);font-size:34px;color:var(--accent-b)" id="sp-total">${formatSleep(sleepDuration(d.bedtime, d.wake))}</div>
        <div style="font-size:10px;color:var(--text-muted);letter-spacing:1px;margin-bottom:18px">TIME ASLEEP</div>
        <div style="font-size:11px;color:var(--text-dim);margin-bottom:6px;text-align:left">How well did you sleep?</div>
        <div class="sl-q-row" id="sp-quality" style="margin-bottom:22px">
          ${[1,2,3,4,5].map(q => `<button class="sl-q-btn" data-q="${q}" onclick="setSleepPromptQuality(${q})">${q}</button>`).join('')}
        </div>
        <div style="display:flex;gap:10px">
          <button class="w-action-btn" style="flex:1;margin:0" onclick="dismissSleepPrompt()">Skip</button>
          <button class="w-action-btn" style="flex:1;margin:0;background:var(--orange);color:var(--on-orange);border-color:var(--orange)" id="sp-save" onclick="saveSleepPrompt()">Save</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(modal);
  if (typeof track === 'function') track('sleep_prompt_shown', {});
}

// Quality is optional here on purpose: the prompt has to stay a two-tap job or
// it gets skipped. Readiness scores on whatever was actually recorded, so
// leaving it unset costs nothing.
let _sleepPromptQuality = 0;

function setSleepPromptQuality(q) {
  _sleepPromptQuality = (_sleepPromptQuality === q) ? 0 : q;   // tap again to clear
  const row = document.getElementById('sp-quality');
  if (!row || !row.querySelectorAll) return;
  Array.prototype.forEach.call(row.querySelectorAll('.sl-q-btn'), b => {
    b.classList.toggle('active', Number(b.getAttribute('data-q')) === _sleepPromptQuality);
  });
}

function updateSleepPromptTotal() {
  const bed = (document.getElementById('sp-bed') || {}).value;
  const wake = (document.getElementById('sp-wake') || {}).value;
  const el = document.getElementById('sp-total');
  const save = document.getElementById('sp-save');
  const h = sleepDuration(bed, wake);
  if (el) el.textContent = formatSleep(h);
  // Half a time is not an answer; don't let it save a zero.
  if (save) save.disabled = !(h > 0);
}

function saveSleepPrompt() {
  const bed = (document.getElementById('sp-bed') || {}).value;
  const wake = (document.getElementById('sp-wake') || {}).value;
  const h = sleepDuration(bed, wake);
  if (!(h > 0)) return;
  const t = today();
  if (!sleepLog[t]) sleepLog[t] = {};
  sleepLog[t].bedtime = bed;
  sleepLog[t].wake = wake;
  // Only write a rating that was actually given. Storing 0 would look like a
  // recorded answer of "worst possible" rather than "not asked".
  if (_sleepPromptQuality > 0) sleepLog[t].quality = _sleepPromptQuality;
  recalcSleepHours(t);
  LS.set('hvi_sleep_log', sleepLog);
  if (window.Arete) window.Arete.emit('sleep:logged', { hours: sleepLog[t].hours });
  if (typeof track === 'function') track('sleep_logged', { hours: sleepLog[t].hours, via: 'prompt' });
  const m = document.getElementById('sleep-prompt');
  if (m) m.remove();
  // Last night now decides today's sets, so the workout screens redraw too.
  if (['home', 'sleep', 'workout', 'workoutActive'].includes(curView)) go(curView, {}, false);
}

function dismissSleepPrompt() {
  const m = document.getElementById('sleep-prompt');
  if (m) m.remove();
  if (typeof track === 'function') track('sleep_prompt_skipped', {});
}

// Someone opened a shared invite link. Auto-join the group if signed in; if a
// guest, keep the code and route them to the leaderboard's join CTA. Retries
// while social.js (which owns the join fn) finishes lazy-loading.
function _handlePendingJoin(_tries) {
  let code = null;
  try { code = localStorage.getItem('hvi_pending_join'); } catch {}
  if (!code) return;
  if (!getAccessToken()) {
    // Guest: send them to the leaderboard, which shows an invite-aware CTA.
    // Wait for social.js (owns renderLeaderboard) to finish lazy-loading.
    if (typeof renderLeaderboard !== 'function') {
      if ((_tries || 0) < 12) return void setTimeout(() => _handlePendingJoin((_tries || 0) + 1), 500);
      return;
    }
    if (curView !== 'leaderboard') go('leaderboard');
    return;
  }
  if (typeof _lbJoinGroupByCode !== 'function') {
    if ((_tries || 0) < 12) return void setTimeout(() => _handlePendingJoin((_tries || 0) + 1), 500);
    return;
  }
  _lbJoinGroupByCode(code).catch(e => {
    // Belt and braces: the function above is meant never to reject, but this is
    // the growth path and a silent failure here loses the invite entirely.
    reportError('pending-join', e && e.message);
    return { error: 'Could not join right now.' };
  }).then(res => {
    try { localStorage.removeItem('hvi_pending_join'); } catch {}
    if (res && res.group) {
      _lbView = 'group'; _lbActiveGroup = res.group.id;
      go('leaderboard');
      if (typeof _showToast === 'function') _showToast('Joined ' + res.group.name + ' 🏆');
    } else if (res && res.error) {
      if (typeof _showToast === 'function') _showToast(res.error);
    }
  }).catch(() => {});
}

// Add or remove a date from a habit's completion history. Kept in one place so
// completing, un-completing and the rollover backfill can't drift apart.
function setHabitHistory(habitId, dateKey, done) {
  try {
    const hist = LS.get('hvi_habit_history', {}) || {};
    const list = hist[habitId] || [];
    const at = list.indexOf(dateKey);
    if (done && at < 0) list.push(dateKey);
    else if (!done && at >= 0) list.splice(at, 1);
    else return;                       // already in the desired state
    list.sort();
    hist[habitId] = list.slice(-60);   // roughly two months is plenty
    LS.set('hvi_habit_history', hist);
  } catch {}
}

// Was this habit due on a given day? Weekly habits count completions per week
// rather than per day, so they are not broken by a single missed day.
function _wasDueOn(h, key) {
  if (!h.schedule || h.schedule === 'daily') return true;
  if (h.schedule === 'specific') {
    const dow = new Date(key + 'T12:00').getDay();
    return (h.days || [0, 1, 2, 3, 4, 5, 6]).includes(dow);
  }
  return false;
}

// How many times a habit has been missed since its last completion, by its
// own schedule. Zero means the run is unbroken and the next tick carries it on.
//   daily     every day in between
//   specific  only the days it was due on; a rest day is not a miss
//   weekly    a full week that fell short of the target, or had nothing in it
// Both the launch check (validateStreaks) and the tick itself (tapHabit) ask
// this. The tick used to ask only "was it done yesterday?", so a habit due on
// Monday, Wednesday and Friday fell back to 1 every time it was ticked.
function _streakMisses(h, e, t, hist) {
  if (!e || !e.lastCompletedDate || e.lastCompletedDate >= t) return 0;
  h = h || {};

  // A weekly habit counts weeks, not days: missing a Tuesday is not a miss,
  // but failing to hit the target across a whole week is. Only fully elapsed
  // weeks are judged: the current one is still in progress.
  if (h.schedule === 'weekly') {
    const perWeek = h.perWeek || 7;
    const curStart = new Date(t + 'T12:00'); curStart.setDate(curStart.getDate() - curStart.getDay());
    const prevStart = new Date(curStart); prevStart.setDate(prevStart.getDate() - 7);
    const curKey = dateKey(curStart), prevKey = dateKey(prevStart);
    // Done already this week, so nothing since has been missed. A short week
    // before it ended the run that came before this one; judging it again
    // would zero the new run every morning until the week was out.
    if (e.lastCompletedDate >= curKey) return 0;
    const days = (hist || {})[h.id] || [];
    // Don't judge a week the habit wasn't being tracked for yet
    if (!days.some(x => x < curKey)) return 0;
    return days.filter(x => x >= prevKey && x < curKey).length < perWeek ? 1 : 0;
  }

  const d = new Date(e.lastCompletedDate + 'T12:00');
  let missed = 0;
  for (let i = 0; i < 400; i++) {
    d.setDate(d.getDate() + 1);
    const key = dateKey(d);
    if (key >= t) break;               // today has not been missed yet
    if (_wasDueOn(h, key)) missed++;
  }
  return missed;
}

// Break any streak whose last completion is too old. Idempotent, so it can run
// again after a cloud pull — which matters, because the merge can bring a stale
// streak back from another device.
//
// The old logic only asked whether the habit was due YESTERDAY, so a gap of
// several days left the streak untouched unless the final day happened to be a
// due day. It now walks every day since the last completion, and a single
// missed day is absorbed by a shield where one is available.
function validateStreaks() {
  const t = today();
  let changed = false;
  const hist = LS.get('hvi_habit_history', {}) || {};
  const _shieldsSpent = [], _shieldIds = [];
  (habits || []).forEach(h => {
    const e = log[h.id];
    if (!e || !(e.streak > 0) || !e.lastCompletedDate) return;
    if (e.lastCompletedDate >= t) return;

    const missed = _streakMisses(h, e, t, hist);
    if (!missed) return;
    // A week that fell short is not something a shield covers.
    if (h.schedule === 'weekly') { e.streak = 0; changed = true; return; }

    // One missed day out of an otherwise kept fortnight is not a reason to
    // wipe the number and greet someone with "Start your streak". A shield is
    // already awarded every Sunday and, until now, could never be spent on
    // anything — so a single miss spends one and the streak survives.
    // useStreakShield moves lastCompletedDate to yesterday, which is what lets
    // the next completion continue the count whatever the habit's schedule is.
    if (missed === 1 && typeof getStreakShields === 'function' && getStreakShields() > 0
        && typeof useStreakShield === 'function') {
      useStreakShield(h.id);
      _shieldsSpent.push(h.name);
      _shieldIds.push(h.id);
      changed = true;
      return;
    }
    e.streak = 0;
    changed = true;
  });
  if (changed) LS.set('hvi_log', log);
  // Spending something of theirs silently would be worse than letting the
  // streak break, so say what was covered and what it cost.
  if (_shieldsSpent.length) {
    // Remembered for the rest of the day so the habit row can show what was
    // covered; the row stamps the shield once, the first time it is drawn.
    const prev = LS.get('hvi_shield_saves', null);
    const ids = (prev && prev.date === t ? prev.ids : []).concat(_shieldIds);
    LS.set('hvi_shield_saves', { date: t, ids: [...new Set(ids)] });
    const n = _shieldsSpent.length;
    const msg = `Streak shield used on ${n === 1 ? _shieldsSpent[0] : n + ' habits'}. ${getStreakShields()} left`;
    if (typeof showShieldToast === 'function') showShieldToast(msg);
    else if (typeof showToast === 'function') showToast(msg);
  }
  return changed;
}

function checkReset() {
  const t = today();
  // Always sanitize: clear any completedToday where lastCompletedDate isn't actually today
  // This catches stale data restored by cloud sync after a previous checkReset
  let sanitized = false;
  habits.forEach(h => {
    const e = log[h.id];
    if (e && e.completedToday && e.lastCompletedDate !== t) {
      e.completedToday = false;
      sanitized = true;
    }
  });
  if (sanitized) LS.set('hvi_log', log);
  // Above the once-per-day guard: a pull later in the session can revive a
  // streak that was already broken, so this has to be re-checkable.
  validateStreaks();
  if (meta.lastOpenedDate === t) return;
  const allDone = habits.every(h => log[h.id]?.completedToday);
  if (allDone && meta.lastOpenedDate) meta.totalPerfectDays = (meta.totalPerfectDays || 0) + 1;
  habits.forEach(h => {
    const e = log[h.id];
    if (e) {
      // Backfill for completions made before history was recorded at tap time,
      // and for anything a cloud restore brought back. Idempotent.
      if (e.lastCompletedDate && e.lastCompletedDate !== t) {
        setHabitHistory(h.id, e.lastCompletedDate, true);
      }
      e.completedToday = false;
    }
  });

  // The workout day is NOT advanced here. finishWorkout already does it, and
  // it is the only thing that writes lastWorkoutDate — so this fired on top of
  // that advance the next morning and the program skipped the day after every
  // session (finish Push A, wake up on Legs A). Synced workouts never set
  // lastWorkoutDate, so this never served them either.

  meta.lastOpenedDate = t;
  LS.set('hvi_log', log);
  LS.set('hvi_meta', meta);
  maybeAwardStreakShield();
}

// ── NAVIGATION ────────────────────────────────────────────────────────────
// Screens owned by scripts that load lazily (social.js). Named as strings and
// resolved off the global object, so a navigation that lands before the script
// does waits for it instead of throwing.
const LAZY_VIEWS = {
  library: 'renderLibrary', sleep: 'renderSleep',
  challenges: 'renderChallenges', leaderboard: 'renderLeaderboard',
};
const _lazyViewTries = {};

// Which side a screen arrives from: +1 from the right, -1 from the left.
// Tabs follow their order in the bar. Inside one tab, going deeper comes from
// the right and coming back out comes from the left.
let _viewShown = false, _arriving = false, _arriveTimer = 0;
function _viewDir(prev, next) {
  const a = _NAV_ORDER.indexOf(NAV_PARENT[prev] || prev);
  const b = _NAV_ORDER.indexOf(NAV_PARENT[next] || next);
  if (a !== -1 && b !== -1 && a !== b) return b > a ? 1 : -1;
  return (NAV_PARENT[prev] && !NAV_PARENT[next]) ? -1 : 1;
}

// The highlight behind the active tab is one element that slides between
// tabs, instead of a background that blinks off one and on the next.
function _moveNavPill() {
  try {
    const nav = document.getElementById('nav');
    const active = nav && nav.querySelector('.ni.active');
    if (!active || !active.offsetWidth) return;   // hidden, or nothing to measure yet
    let pill = document.getElementById('nav-pill');
    if (!pill || !pill.isConnected) {
      pill = document.createElement('span');
      pill.id = 'nav-pill';
      pill.setAttribute('aria-hidden', 'true');
      nav.insertBefore(pill, nav.firstChild);
    }
    const placed = nav.classList.contains('has-pill');
    if (!placed) pill.style.transition = 'none';   // appear in place, do not fly in
    pill.style.width = active.offsetWidth + 'px';
    pill.style.transform = `translateX(${active.offsetLeft}px)`;
    if (!placed) { void pill.offsetWidth; pill.style.transition = ''; nav.classList.add('has-pill'); }
  } catch {}
}

function go(view, params = {}, pushState = true) {
  // Paywall: gate premium sections for free (post-trial) users
  if (typeof isPremium === 'function' && !isPremium()) {
    const _parent = NAV_PARENT[view] || view;
    if (_parent === 'workout') { showUpgradeModal('workout'); return; }
    if (_parent === 'diet') { showUpgradeModal('diet'); return; }
  }
  clearInterval(qTimer);
  closeQuickLog();
  const prevView = curView;
  curView = view;
  curPillar = params.pillar || null;
  curRecipeId = params.recipeId || null;

  if (pushState) {
    const qs = Object.keys(params).length ? '?' + new URLSearchParams(params).toString() : '';
    history.pushState({ view, params }, '', '#' + (view === 'home' ? '' : view));
  }
  // A page view is a move to another screen. go() also redraws the screen
  // already open (after a sync, an automatic tick, a logged glass of water),
  // and every one of those used to count as a visit.
  if (!(_viewShown && prevView === view && !pushState)) track('page_view', { page_title: view, screen: view });

  const navKey = NAV_PARENT[view] || view;
  document.querySelectorAll('.ni').forEach(el => el.classList.toggle('active', el.dataset.n === navKey));
  const viewEl = document.getElementById('view');
  // Redrawing the screen you are already on is not an arrival. Replaying the
  // slide and every card's entrance made a sync or a mood tap look like a page
  // change. A real move slides in from the side it is heading to.
  const redraw = _viewShown && prevView === view && !pushState;
  // Only an arrival starts at the top. A redraw (logging water halfway down
  // Nutrition, a sync, Log anything) used to jump back to the top as well.
  const keepY = redraw ? viewEl.scrollTop : 0;
  viewEl.scrollTop = 0;
  _viewShown = true;
  viewEl.classList.remove('view-slide-in');
  clearTimeout(_arriveTimer);
  viewEl.classList.toggle('view-arriving', !redraw);
  if (!redraw) {
    viewEl.style.setProperty('--view-dx', (_viewDir(prevView, view) * 24) + 'px');
    void viewEl.offsetWidth;
    viewEl.classList.add('view-slide-in');
    // Cards make their entrance only while arriving (style.css keys .ani on
    // this class). A redraw later on, such as logging water or ticking a goal,
    // changes what is there without replaying it.
    _arriveTimer = setTimeout(() => viewEl.classList.remove('view-arriving'), 1100);
  }
  _moveNavPill();

  // Only screens whose script is loaded eagerly may be named directly here. An
  // object literal resolves every identifier the moment it is built, so listing
  // a lazily-loaded screen alongside these threw ReferenceError on any
  // navigation that happened before its script arrived — taking down the whole
  // render, including the screens that were ready. LAZY_VIEWS below is looked
  // up on the global object instead, which yields undefined rather than
  // throwing.
  const renders = {
    home: renderHome, pillar: renderPillar, habits: renderHabits, habitCreate: renderHabitCreate, stats: renderStats,
    workout: renderWorkout, workoutPicker: renderWorkoutPicker, workoutAI: renderWorkoutAI, workoutActive: renderWorkoutActive, workoutHistory: renderWorkoutHistory, workoutBuilder: renderWorkoutBuilder, exerciseBrowser: renderExerciseBrowser, prHistory: renderPRHistory, workoutProgress: renderWorkoutProgress,
    diet: renderDiet, dietAddMeal: renderDietAddMeal, dietRecipes: renderDietRecipes, dietRecipeDetail: renderDietRecipeDetail, dietGoals: renderDietGoals, dietTrend: renderDietTrend, dietTDEE: renderDietTDEE,
    progressPhotos: renderProgressPhotos, character: renderCharacter, goals: renderGoals,
    calendar: () => { window._statsSubView = 'calendar'; renderStats(); },
    settings: () => renderSettings(),
  };

  let render = renders[view];
  if (!render && LAZY_VIEWS[view]) {
    render = window[LAZY_VIEWS[view]];
    if (typeof render !== 'function') {
      // The owning script is still in flight. Wait for it rather than falling
      // through to home, which would silently discard the navigation.
      viewEl.innerHTML = '<div class="view-loading" style="padding:60px 24px;text-align:center;color:var(--text-muted)">Loading\u2026</div>';
      const tries = (_lazyViewTries[view] || 0) + 1;
      _lazyViewTries[view] = tries;
      if (tries <= 40) {                       // ~6s, then give up rather than spin
        setTimeout(() => { if (curView === view) go(view, params, false); }, 150);
        return;
      }
      reportError('lazy-view', 'script never arrived', { src: LAZY_VIEWS[view] });
      render = renderHome;
    }
    _lazyViewTries[view] = 0;
  }
  _arriving = !redraw;
  try { (typeof render === 'function' ? render : renderHome)(); }
  finally { _arriving = false; }
  if (keepY) viewEl.scrollTop = keepY;
  // The screen's big heading rises in as it arrives, not on every redraw.
  if (!redraw) { try { riseText(viewEl.querySelector('.page-title, .hm-hero-name, .w-hero-day')); } catch {} }
}

window.addEventListener('popstate', e => {
  if (e.state && e.state.view) go(e.state.view, e.state.params || {}, false);
});

// ── STARTER AND READY-MADE HABITS ─────────────────────────────────────────
// Copies, so editing a habit never edits the library.
function starterHabits(path) {
  const ids = STARTER_SETS[path] || STARTER_SETS.all;
  return ids.map(id => HABIT_LIBRARY.find(h => h.id === id)).filter(Boolean).map(h => ({ ...h }));
}
// The links that belong to a list of habits: only for the ones in it.
function starterLinks(list) {
  const links = {};
  list.forEach(h => { if (HABIT_LIBRARY_LINKS[h.id]) links[h.id] = HABIT_LIBRARY_LINKS[h.id]; });
  return links;
}

// True while the habits are still exactly what a new device was seeded with:
// same five, same order, unedited, never ticked.
function _isUntouchedSeed() {
  const seed = STARTER_SETS.all;
  if (!Array.isArray(habits) || habits.length !== seed.length) return false;
  return habits.every((h, i) => {
    const lib = HABIT_LIBRARY.find(x => x.id === seed[i]);
    const e = log[h.id] || {};
    return !!lib && h.id === lib.id && h.name === lib.name && h.category === lib.category
      && !h.schedule && !e.streak && !e.lastCompletedDate && !e.completedToday;
  });
}

// The path chosen in onboarding picks the starter habits. It only ever swaps
// the untouched seed. A list that has been edited or ticked, restored from the
// cloud, or carried over from a version that started everyone on twelve is
// the person's own, and is never trimmed.
function applyStarterPath(path) {
  if (!STARTER_SETS[path] || path === 'all' || !_isUntouchedSeed()) return false;
  const old = habits;
  habits = starterHabits(path);
  const links = LS.get('hvi_habit_links', {}) || {};
  old.forEach(h => { delete links[h.id]; if (!habits.some(x => x.id === h.id)) delete log[h.id]; });
  habits.forEach(h => { if (!log[h.id]) log[h.id] = { streak: 0, lastCompletedDate: '', completedToday: false }; });
  Object.assign(links, starterLinks(habits));
  LS.set('hvi_habits', habits);
  LS.set('hvi_log', log);
  LS.set('hvi_habit_links', links);
  return true;
}

// Ready-made habits not in the list yet, by id or by name (someone may have
// built their own "Cold shower"). Pass a pillar id for that pillar's only.
function readyHabits(pid) {
  const ids = new Set(habits.map(h => h.id));
  const names = new Set(habits.map(h => String(h.name || '').trim().toLowerCase()));
  const cats = pid ? ((PILLARS.find(p => p.id === pid) || {}).cats || []) : null;
  return HABIT_LIBRARY.filter(h => !ids.has(h.id) && !names.has(h.name.toLowerCase())
    && (!cats || cats.includes(h.category)));
}

// What a ready-made habit's link will do, said before it is added.
const READY_LINK_NOTES = {
  workout:  'Ticks itself when you finish a workout',
  water:    'Ticks itself when you reach your water goal',
  sleep:    'Ticks itself when you log 7 hours or more',
  protein:  'Ticks itself when you reach your protein goal',
  calories: 'Ticks itself when your calories land on target',
};

function readyRowHTML(h) {
  const note = READY_LINK_NOTES[HABIT_LIBRARY_LINKS[h.id]];
  return `<div class="hi hi-ready" id="hr-${h.id}" onclick="addReadyHabit('${h.id}')" role="button" tabindex="0" aria-label="Add ${esc(h.name)}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();addReadyHabit('${h.id}')}">
    <div class="hi-info"><div class="hi-name">${esc(h.name)}</div>${note ? `<div class="hi-streak">${note}</div>` : ''}</div>
    <div class="hi-add" aria-hidden="true">+</div></div>`;
}

// The ready-made habits still on offer, grouped the way All Habits is.
function readyListHTML() {
  return PILLARS.map(p => {
    const list = readyHabits(p.id);
    if (!list.length) return '';
    return `<div class="sec-lbl" style="padding-top:20px">${p.name}</div>${list.map(readyRowHTML).join('')}`;
  }).join('');
}

// One tap adds a ready-made habit, link and all.
let _pillarOffer = null;
function addReadyHabit(id) {
  const lib = readyHabits().find(h => h.id === id);
  if (!lib) return false;
  if (typeof isPremium === 'function' && !isPremium() && habits.length >= FREE_HABIT_LIMIT) {
    showUpgradeModal('habits');
    return false;
  }
  habits.push({ ...lib });
  log[id] = { streak: 0, lastCompletedDate: '', completedToday: false };
  const links = LS.get('hvi_habit_links', {}) || {};
  const link = HABIT_LIBRARY_LINKS[id];
  if (link) links[id] = link; else delete links[id];
  LS.set('hvi_habits', habits);
  LS.set('hvi_log', log);
  LS.set('hvi_habit_links', links);
  if (typeof track === 'function') track('habit_ready_added', { habit_id: id, pillar: (PILLARS.find(p => p.cats.includes(lib.category)) || {}).id });
  showToast('Added: ' + lib.name);
  // If today already meets what the habit is linked to, it should not sit
  // there unticked.
  if (link && typeof recheckLink === 'function') recheckLink(link);
  // Stay where the tap happened, so a second and third can follow.
  if (curView === 'pillar') {
    _pillarOffer = curPillar;
    go('pillar', { pillar: curPillar }, false);
  } else {
    const el = document.getElementById('hc-ready');
    if (el) el.innerHTML = readyListHTML();
    const wrap = document.getElementById('hc-ready-wrap');
    if (wrap && !readyHabits().length) wrap.style.display = 'none';
  }
  return true;
}

// ── HABIT HELPERS ─────────────────────────────────────────────────────────
function pillarHabits(pid) { const p = PILLARS.find(x => x.id === pid); return habits.filter(h => p.cats.includes(h.category)); }
function isHabitDueToday(h) {
  if (!h.schedule || h.schedule === 'daily') return true;
  const dow = new Date().getDay(); // 0=Sun
  if (h.schedule === 'specific') return (h.days || [0,1,2,3,4,5,6]).includes(dow);
  if (h.schedule === 'weekly') {
    // Due if completed < perWeek this calendar week
    const perWeek = h.perWeek || 7;
    const now = new Date(), start = new Date(now); start.setDate(now.getDate() - now.getDay());
    const hist = LS.get('hvi_habit_history', {}) || {};
    const done = hist[h.id] || [];
    let count = 0;
    for (let d = new Date(start); d <= now; d.setDate(d.getDate() + 1)) {
      // Local date key. toISOString() is UTC, so for anyone west of Greenwich
      // it rolls to tomorrow in the evening: the key never matched today() and
      // the history lookups were off by a day, so weekly habits stayed "due"
      // no matter how often they were completed.
      const key = d.toLocaleDateString('en-CA');
      if (key === today()) { if (log[h.id]?.completedToday) count++; }
      else if (done.includes(key)) count++;
    }
    return count < perWeek;
  }
  return true;
}
function pillarPct(pid) { const ph = pillarHabits(pid).filter(isHabitDueToday); if (!ph.length) return {done:0,total:0,pct:0}; const d = ph.filter(h => log[h.id]?.completedToday).length; return {done:d,total:ph.length,pct:d/ph.length}; }
function totalPct() { const d = habits.filter(h => log[h.id]?.completedToday).length; return {done:d,total:habits.length,pct:habits.length?d/habits.length:0}; }

// A day only counts as trained if at least one set was completed (or the entry
// came from an external source like Strava). Opening the workout screen
// auto-creates an empty log entry, which must never count as training.
function trainedOnDay(dateKey) {
  const w = (workoutLog || {})[dateKey];
  return !!(w && (w.source || (w.exercises || []).some(e => (e.sets || []).some(s => s.completed))));
}
function workoutDoneToday() { return trainedOnDay(today()); }

function habitRowHTML(h, suffix = '', editMode = false) {
  const e = log[h.id] || {}, s = e.streak || 0;
  const due = isHabitDueToday(h);
  // Consistency, not the streak count. The streak is still kept and still
  // celebrated at milestones, but it is the wrong thing to put under every
  // habit every day: one missed day turned the label into "Start your streak"
  // and wiped the fact that the last two weeks went fine.
  const streakTxt = (typeof consistency7 === 'function')
    ? consistencyText(consistency7(h.id))
    : (s > 0 ? `${s} day streak` : 'Start your streak');
  const _lk = (typeof getHabitLink === 'function' && getHabitLink(h.id)) ? ' <span class="hi-auto" title="Auto-completes from another module">\u26A1</span>' : '';
  const _sh = shieldSaveBadge(h.id);
  if (!due && !editMode) {
    return `<div class="hi rest-day" id="hi${suffix}-${h.id}" style="opacity:0.4;pointer-events:none">
      <div class="hi-info"><div class="hi-name">${esc(h.name)}</div><div class="hi-streak">Rest day</div></div>
      <div class="hi-check" aria-hidden="true">\u2014</div></div>`;
  }
  if (editMode) {
    const idx = habits.indexOf(h);
    return `<div class="hi" id="hi${suffix}-${h.id}" style="opacity:0.85">
      <div class="hi-info"><div class="hi-name">${esc(h.name)}${_lk}</div><div class="hi-streak" id="hs${suffix}-${h.id}">${streakTxt}</div></div>
      <div style="display:flex;gap:6px;flex-shrink:0;align-items:center">
        <button class="habit-move-btn" onclick="event.stopPropagation();moveHabit('${h.id}',-1)" ${idx===0?'disabled':''}>▲</button>
        <button class="habit-move-btn" onclick="event.stopPropagation();moveHabit('${h.id}',1)" ${idx===habits.length-1?'disabled':''}>▼</button>
        <button class="habit-edit-btn" onclick="event.stopPropagation();openEditHabit('${h.id}')">✎</button>
        <button class="habit-del-btn" onclick="event.stopPropagation();deleteHabit('${h.id}')">&times;</button>
      </div></div>`;
  }
  return `<div class="hi${e.completedToday?' done':''}" id="hi${suffix}-${h.id}" onclick="tapHabit('${h.id}','${suffix}')" role="checkbox" aria-checked="${!!e.completedToday}" aria-label="${esc(h.name)}, ${streakTxt}" tabindex="0" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();tapHabit('${h.id}','${suffix}')}">
    <div class="hi-info"><div class="hi-name">${esc(h.name)}${_lk}</div><div class="hi-streak-row"><div class="hi-streak${s>=3?' hot':''}" id="hs${suffix}-${h.id}">${streakTxt}</div>${_sh}</div></div>
    <div class="hi-check" id="hc${suffix}-${h.id}" aria-hidden="true">\u2713</div></div>`;
}

// A shield spent this morning shows on its habit for the rest of the day, so
// the covered miss is visible where the habit is \u2014 not only in a toast that
// was gone before the screen was read. It stamps in the first time it is drawn.
const _shieldStamped = new Set();
function shieldSaveBadge(id) {
  const s = LS.get('hvi_shield_saves', null);
  if (!s || s.date !== today() || !(s.ids || []).includes(id)) return '';
  const fresh = !_shieldStamped.has(id);
  _shieldStamped.add(id);
  return `<span class="hi-shield${fresh ? ' hi-shield--new' : ''}" title="A streak shield covered yesterday">${icon('shield', 13)}Covered</span>`;
}

// What a tick is worth at a given streak: the base with its streak bonus, and
// the milestone award on the days that reach one. One place, so taking a tick
// back removes exactly what it gave.
function _tickXP(s) {
  const bonus = s >= 30 ? 10 : s >= 14 ? 7 : s >= 7 ? 5 : 0;
  const milestone = [7, 14, 30, 60, 100, 365].includes(s) ? (s >= 100 ? 200 : s >= 30 ? 100 : 50) : 0;
  return { base: 10 + bonus, milestone };
}

function tapHabit(id, suffix) {
  const e = log[id], t = today();
  const habit = habits.find(h => h.id === id);
  const wasFirst = !habits.some(h => h.id !== id && log[h.id]?.completedToday);
  // A tap by hand makes the tick the person's own: a link that made it earlier
  // today no longer gets to take it back.
  if (suffix !== '__auto' && typeof _forgetAutoTick === 'function') _forgetAutoTick(id);
  let tookBack = null;
  if (!e.completedToday) {
    // The streak is counted once a day. A second tick on the same day used to
    // recount it, and since the last completion was by then today rather than
    // yesterday, ticking, unticking and ticking again reset a long streak to 1.
    if (e.lastCompletedDate !== t) {
      e.undo = { streak: e.streak || 0, date: e.lastCompletedDate || '' };
      // The run carries on if nothing was missed since the last completion,
      // by the habit's own schedule. For a daily habit that is the same as
      // "it was done yesterday".
      const alive = e.streak > 0 && !!e.lastCompletedDate && e.lastCompletedDate < t
        && _streakMisses(habit, e, t, LS.get('hvi_habit_history', {}) || {}) === 0;
      e.streak = alive ? e.streak + 1 : 1;
    }
    e.lastCompletedDate = t; e.completedToday = true;
  } else {
    tookBack = _tickXP(e.streak || 0);
    e.completedToday = false;
    // Taking a tick back puts the streak and the last completion where they
    // stood before it. Left on today, an unticked habit kept the day's credit:
    // the streak carried on tomorrow as if the day had been done.
    if (e.undo && e.lastCompletedDate === t) { e.streak = e.undo.streak; e.lastCompletedDate = e.undo.date; }
    delete e.undo;
  }
  LS.set('hvi_log', log);
  // Record the completion here, where it definitely happened. checkReset()
  // used to be the only writer, but the sanitise pass added above it clears
  // completedToday first, so its push could never fire and the history stayed
  // permanently empty — which quietly broke weekly schedules and left the
  // coach and calendar with nothing to read.
  setHabitHistory(id, t, e.completedToday);
  // An untick takes back a quest the tick finished (see takeBackLapsedQuests).
  if (!e.completedToday && typeof takeBackLapsedQuests === 'function') takeBackLapsedQuests();
  // Offer a share or an invite only when the tap actually completed something.
  if (e.completedToday) setTimeout(checkMilestones, 700);
  const pillarId = habit ? PILLARS.find(p => p.cats.includes(habit.category))?.id : null;
  if (e.completedToday) {
    playSound('check');
    // Never the habit's name: people write their own, and some are personal.
    // A ready-made habit is named by its library id instead. The source says
    // whether a person ticked it, a link did (food, water, sleep, a workout)
    // or a routine step did.
    // The monthly challenge's own habits (weekly.js) count as ready-made too.
    const ready = (typeof HABIT_LIBRARY !== 'undefined' && HABIT_LIBRARY.some(x => x.id === id))
      || (typeof AreteWeekly !== 'undefined' && AreteWeekly.MONTHLY.some(m => m.list.some(x => x.id === id)));
    const hc = { source: suffix === '__auto' ? 'auto' : suffix === 'r' ? 'routine' : 'hand',
      kind: ready ? 'ready' : 'custom', streak: e.streak || 0 };
    if (ready) hc.habit_id = id;
    if (pillarId) hc.pillar = pillarId;
    track('habit_complete', hc);
    const s = e.streak || 0;
    const xp = _tickXP(s);
    awardXP(xp.base, pillarId || undefined);
    if (wasFirst) {
      launchConfetti(0.5);
      // First EVER habit completion — welcome celebration + ask for notifications
      const totalCompletions = Object.values(log).filter(l => l.lastCompletedDate).length;
      if (totalCompletions <= 1 && !settings.notifications && 'Notification' in window && Notification.permission === 'default') {
        setTimeout(() => {
          const el = document.createElement('div');
          el.className = 'streak-toast';
          el.style.cssText = 'bottom:100px;animation-duration:5s';
          el.innerHTML = '🎉 First habit done! You\'re on your way.';
          document.body.appendChild(el);
          setTimeout(() => el.remove(), 4500);
          // Ask for notifications after the celebration settles
          setTimeout(() => requestNotifications(), 3000);
        }, 800);
      }
    }
    // Streak milestone celebrations
    if (xp.milestone) {
      showMilestone({
        icon: s >= 100 ? '👑' : s >= 30 ? '⚡' : '🔥',
        title: `${s}-Day Streak!`,
        subtitle: habit.name,
        message: s >= 365 ? 'A full year. Legendary discipline.'
          : s >= 100 ? 'Triple digits. You are relentless.'
          : s >= 60 ? 'Two months strong. This is who you are now.'
          : s >= 30 ? 'One month of consistency. Most people never get here.'
          : s >= 14 ? 'Two weeks in. The habit is taking root.'
          : 'One full week. The hardest part is behind you.',
        xp: xp.milestone,
      });
      awardXP(xp.milestone, pillarId || undefined);
    } else {
      haptic(10);
    }
    checkDailyQuests();
  } else {
    // Unchecking takes back what the tick gave, streak bonus and milestone
    // award included. A flat 10 left the difference behind on every round trip.
    awardXP(-(tookBack.base + tookBack.milestone), pillarId || undefined);
  }
  const row = document.getElementById(`hi${suffix}-${id}`), chk = document.getElementById(`hc${suffix}-${id}`), stk = document.getElementById(`hs${suffix}-${id}`);
  if (!row) return;
  const s = e.streak || 0;
  row.classList.toggle('done', !!e.completedToday);
  row.setAttribute('aria-checked', !!e.completedToday);
  if (stk) {
    stk.textContent = (typeof consistency7 === 'function')
      ? consistencyText(consistency7(id))
      : (s > 0 ? `${s} day streak` : 'Start your streak');
    // The Today spine reuses this updater with its own markup, so only the
    // habit-screen chip gets the habit-screen classes back.
    if (/^hi-streak/.test(stk.className)) stk.className = `hi-streak${s >= 3 ? ' hot' : ''}`;
  }
  if (chk) { chk.classList.remove('pop'); void chk.offsetWidth; chk.classList.add('pop'); }
  if (typeof refreshTodayWeek === 'function') refreshTodayWeek();
  if (curView === 'pillar') refreshPillarRing();
}

function refreshPillarRing() {
  const {done,total,pct} = pillarPct(curPillar);
  const r = document.querySelector('.pd-ring');
  if (r) {
    // Replacing the ring restarts its fill animation, which used to empty it and
    // refill from zero on every check-off. Start the new one where the old ended.
    const prev = r.querySelector('svg circle:last-child');
    const from = prev && prev.style.getPropertyValue('--ring-off');
    r.innerHTML = ring(32,pct,3.5) + `<div class="pd-pct">${Math.round(pct*100)}%</div>`;
    const next = r.querySelector('svg circle:last-child');
    if (from && next) next.style.setProperty('--ring-from', from);
  }
  const l = document.querySelector('.pd-lbl');
  if (l) l.textContent = `Habits \u00B7 ${done}/${total}`;
}

// ══════════════════════════════════════════════════════════════════════════
// RENDER: HOME
// ══════════════════════════════════════════════════════════════════════════
function renderWeekInReview() {
  ensureWeeklyStats();
  const ws = gamification.weeklyStats;
  const best = Math.max(0, ...habits.map(h => log[h.id]?.streak || 0));
  const weekAvgCal = computeWeeklyAvgCalories(mealLog);

  // Get this week's date range
  const now = new Date();
  const dayOfWeek = now.getDay(); // 0=Sun
  const mon = new Date(now);
  mon.setDate(now.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);
  const fmt = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const weekRange = `${fmt(mon)} – ${fmt(sun)}`;

  // Count habits done this week (from habit history)
  const hist = LS.get('hvi_habit_history', {});
  let weekHabitDays = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    const key = dateKey(d);
    if (key > today()) break;
    const anyDone = Object.values(hist).some(arr => arr.includes(key));
    if (anyDone) weekHabitDays++;
  }

  // Sleep average this week
  let sleepTotal = 0, sleepCount = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    const key = dateKey(d);
    if (key > today()) break;
    const s = sleepLog[key];
    if (s && s.hours) { sleepTotal += s.hours; sleepCount++; }
  }
  const avgSleep = sleepCount ? (sleepTotal / sleepCount).toFixed(1) : null;

  // Weight change this week
  const weekWeights = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    const key = dateKey(d);
    if (weightLog[key]) weekWeights.push(weightLog[key]);
  }
  const weightDelta = weekWeights.length >= 2 ? (weekWeights[weekWeights.length - 1] - weekWeights[0]).toFixed(1) : null;

  // Steps average
  const _sLog = JSON.parse(localStorage.getItem('hvi_steps_log') || '{}');
  let stepsTotal = 0, stepsCount = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    const key = dateKey(d);
    if (key > today()) break;
    if (_sLog[key]) { stepsTotal += _sLog[key]; stepsCount++; }
  }
  const avgSteps = stepsCount ? Math.round(stepsTotal / stepsCount) : null;

  const stats = [
    { icon: '🏋️', val: ws.workoutDays.length, lbl: 'workouts' },
    { icon: '🔥', val: best + 'd', lbl: 'best streak' },
    { icon: '✅', val: weekHabitDays + '/7', lbl: 'active days' },
    { icon: '🍽️', val: weekAvgCal !== null ? weekAvgCal.toLocaleString() : '—', lbl: 'avg cal' },
    ...(avgSleep ? [{ icon: '😴', val: avgSleep + 'h', lbl: 'avg sleep' }] : []),
    ...(avgSteps ? [{ icon: '👟', val: avgSteps.toLocaleString(), lbl: 'avg steps' }] : []),
    ...(weightDelta !== null ? [{ icon: '⚖️', val: (weightDelta > 0 ? '+' : '') + weightDelta + 'kg', lbl: 'weight' }] : []),
  ];

  const statsHTML = stats.map(s => `
    <div class="wir-stat">
      <div class="wir-stat-val">${s.val}</div>
      <div class="wir-stat-lbl">${s.icon} ${s.lbl}</div>
    </div>`).join('');

  return `
    <div class="hm-sec ani" style="margin-top:20px">
      <div class="hm-sec-title">Week in Review</div>
      <div style="font-size:11px;color:var(--text-muted);letter-spacing:0.5px">${weekRange}</div>
    </div>
    <div class="wir-grid ani">${statsHTML}</div>
    <div style="text-align:center;padding:4px 0 0" class="ani">
      <button class="wir-share-btn" onclick="showWeeklyRecap()">View Full Recap</button>
    </div>`;
}

// ── STREAK-AT-RISK DETECTION ─────────────────────────────────────────────
function getStreaksAtRisk() {
  const hour = new Date().getHours();
  if (hour < 18) return []; // only warn in the evening
  return habits.filter(h => {
    const e = log[h.id];
    if (!e || e.completedToday) return false;
    if (e.streak >= 3 && isHabitDueToday(h)) return true;
    return false;
  }).map(h => ({ name: h.name, streak: log[h.id].streak }));
}

// ── WELCOME BACK DETECTION ──────────────────────────────────────────────
function getWelcomeBack() {
  const lastDate = meta.lastOpenedDate;
  if (!lastDate || lastDate === today()) return null;
  const diff = Math.floor((new Date(today() + 'T12:00') - new Date(lastDate + 'T12:00')) / 86400000);
  if (diff < 2) return null;
  return diff;
}

// One quest, one line: done or not, what it is, what it is worth. Home draws
// these and profile.js redraws them when one completes, so the row lives here
// rather than in two places.
function questRowHTML(q, done) {
  return `<div class="hm-quest${done ? ' hm-quest-done' : ''}">
      <div class="hm-quest-cb${done ? ' hm-quest-cb-done' : ''}">${done ? '✓' : ''}</div>
      <div class="hm-quest-lbl">${q.label}</div>
      <div class="hm-quest-xp">+${q.xp} XP</div>
    </div>`;
}

function renderHome() {
  const {done, total, pct} = totalPct();
  const homeLvl = getLevel(gamification.xp || 0);
  const { lvl, progress, needed } = xpToNextLevel(gamification.xp || 0);
  const xpPct = needed > 0 ? (progress / needed * 100).toFixed(1) : 100;
  const score = computeDailyScore();
  const scoreColor = 'var(--orange)';
  const dateStr = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

  // Overall streak — consecutive days with at least 1 habit done
  const _overallStreak = (() => {
    let streak = 0, d = new Date();
    // Check today first
    if (habits.some(h => log[h.id]?.completedToday)) streak++;
    else return 0;
    // Check backwards
    for (let i = 1; i < 365; i++) {
      d.setDate(d.getDate() - 1);
      const key = dateKey(d);
      const hist = LS.get('hvi_habit_history', {});
      const anyDone = Object.values(hist).some(arr => arr.includes(key));
      if (anyDone) streak++; else break;
    }
    return streak;
  })();

  // Workout card
  const wProg = findProgram(workoutMeta.activeProgram) || WORKOUT_PROGRAMS[0];
  const wDay = wProg.days[workoutMeta.currentDayIndex % wProg.days.length];
  const wLogged = workoutDoneToday();
  const wEntry = workoutLog[today()];
  const wExternal = wEntry?.source;
  const wExtraBadges = wExternal ? [
    wEntry.distance ? `📏 ${wEntry.distance}` : '',
    wEntry.avgHr ? `💓 ${wEntry.avgHr} bpm` : '',
    wEntry.calories ? `🔥 ${wEntry.calories} cal` : '',
    wEntry.duration ? `⏱ ${wEntry.duration}m` : ''
  ].filter(Boolean).join('  ') : '';

  // Sleep data
  const slp = sleepLog[today()] || {};
  const slpHours = slp.hours || 0;
  const slpQuality = slp.quality || 0;

  // Steps & energy
  const _stepsLog = JSON.parse(localStorage.getItem('hvi_steps_log') || '{}');
  const _energyLog = JSON.parse(localStorage.getItem('hvi_energy_log') || '{}');
  const todaySteps = _stepsLog[today()] || 0;
  const todayEnergy = _energyLog[today()] || 0;

  // Time since last workout
  const _lastWD = workoutMeta.lastWorkoutDate;
  const _daysSince = _lastWD ? Math.floor((new Date(today() + 'T12:00') - new Date(_lastWD + 'T12:00')) / 86400000) : null;
  const _sinceText = _daysSince === null ? '' : _daysSince === 0 ? 'Today' : _daysSince === 1 ? 'Yesterday' : _daysSince + 'd ago';

  // Streak shields
  const _shields = getStreakShields();

  // Nutrition card (training-adjusted target)
  const dm = getDayMacros();
  const _mt = (typeof getTodaysMacroTargets === 'function') ? getTodaysMacroTargets() : null;
  const dGoal = (_mt && _mt.calories) ? _mt.calories : dietMeta.dailyGoals.calories;
  const dPct = dGoal ? Math.min(dm.cal / dGoal, 1) : 0;
  const _mtNote = (_mt && _mt.adjusted) ? (_mt.type === 'hard' ? icon('flame', 13) + ' Heavy day' : _mt.type === 'rest' ? icon('moon', 13) + ' Rest day' : icon('activity', 13) + ' Training day') : '';

  // Quests
  const _questDone = new Set((gamification.questsCompleted || {})[today()] || []);
  const quests = getDailyQuests();
  const questHTML = quests.map(q => questRowHTML(q, _questDone.has(q.id))).join('');
  const questsDone = quests.filter(q => _questDone.has(q.id)).length;

  // This week's goals, folded into one line under the quests. They had a
  // section of their own, and Home said "This week" next to the weekly
  // challenge as well.
  const challenges = getWeeklyChallenges();
  const chalHTML = challenges.map(c => {
    const cDone = c.current >= c.goal;
    const cPct = Math.min(1, c.current / c.goal);
    return `<div class="hm-chal${cDone ? ' hm-chal-done' : ''}">
      <div class="hm-chal-head">
        <span class="hm-chal-lbl">${c.label}</span>
        <span class="hm-chal-ct">${c.current} of ${c.goal}</span>
      </div>
      <div class="hm-chal-track"><div class="hm-chal-fill" style="width:${(cPct*100).toFixed(0)}%;${cDone ? 'background:var(--accent-b)' : ''}"></div></div>
    </div>`;
  }).join('');
  const goalsDone = challenges.filter(c => c.current >= c.goal).length;

  // One prompt at a time. Up to four used to stack at the bottom: habits left
  // tonight, a challenge, welcome back and a share button. The first that has
  // something to say is shown.
  const prompt = [
    () => getEveningReminder(),
    () => _homeChallengeHTML(_overallStreak),
    () => _homeWelcomeBackHTML(),
    () => done > 0 ? `<button class="hm-share-btn ani" onclick="shareDailyCard()">📤 Share Today's Progress</button>` : '',
  ].reduce((got, f) => got || f(), '');

  document.getElementById('view').innerHTML = `
    <div class="hm-hero ani">
      <div class="hm-hero-card hm-hero-card--center" onclick="go('character')" role="button" tabindex="0" aria-label="Open your character" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();go('character')}">
        <div class="hm-hero-glow"></div>
        <div class="hm-hero-date">${dateStr}</div>
        <div class="avatar-frame hm-hero-portrait">${avatarImg(homeLvl)}</div>
        <div class="hm-hero-name">${greeting()}${userName() ? ', ' + esc(userName()) : ''}<span class="dot">.</span></div>
        <div class="hm-hero-lvl">Lv.${homeLvl} · ${getLevelTitle(homeLvl)}</div>
        <div class="hm-hero-xp" role="img" aria-label="${progress.toLocaleString()} of ${needed.toLocaleString()} XP to level ${lvl + 1}"><span id="hm-xp-fill" style="width:${xpPct}%"></span></div>
      </div>
    </div>

    ${typeof todayBriefingHTML === 'function' ? todayBriefingHTML() : ''}
    ${typeof analyticsConsentCardHTML === 'function' ? analyticsConsentCardHTML() : ''}
    ${typeof coachInsightCardHTML === 'function' ? coachInsightCardHTML() : ''}
    ${typeof patternCardHTML === 'function' ? patternCardHTML() : ''}

    <div class="hm-sec ani">
      <h2 class="hm-sec-title">Today's quests</h2>
      <div class="hm-sec-note" id="quest-count">${questsDone} of ${quests.length}</div>
    </div>
    <div class="hm-quest-list ani" id="quest-section">${questHTML}</div>
    ${challenges.length ? `<details class="hm-goals ani">
      <summary class="hm-goals-sum"><span>Weekly goals</span><span class="hm-goals-ct">${goalsDone} of ${challenges.length} done</span></summary>
      <div class="hm-chal-list">${chalHTML}</div>
    </details>` : ''}

    ${prompt}

    <!-- Daily quote -->
    <div class="hm-quote ani">
      <div class="hm-quote-text">"${esc(QUOTES[meta.quoteIndex % QUOTES.length].text)}"</div>
      <div class="hm-quote-auth">${esc(QUOTES[meta.quoteIndex % QUOTES.length].author)}</div>
    </div>
  `;
}

// "Welcome back" after two days or more away.
function _homeWelcomeBackHTML() {
  const wb = getWelcomeBack();
  if (!wb) return '';
  const msgs = [
    'The best time to start again is now.',
    'Every master was once a beginner who came back.',
    'Consistency beats perfection. You showed up today.',
    'The gap doesn\'t matter. The return does.',
  ];
  return `<div class="hm-wb-banner ani">
    <div class="hm-wb-icon">👋</div>
    <div class="hm-wb-body">
      <div class="hm-wb-title">Welcome back</div>
      <div class="hm-wb-text">${msgs[Math.floor(Math.random() * msgs.length)]}</div>
    </div>
  </div>`;
}

// The challenge you are in, or after a three-day streak the weekly one to join.
function _homeChallengeHTML(_overallStreak) {
  if (typeof _getChallenges !== 'function') return '';
  const active = _getChallenges().filter(c => c.endDate >= today());
  if (!active.length) {
    const dismissedAt = parseInt(localStorage.getItem('hvi_invite_dismissed') || '0');
    const daysSinceDismiss = (Date.now() - dismissedAt) / 86400000;
    // Around the new year the month comes before the week, and it does not wait
    // for a streak: someone back on January 1 with none is who it is for.
    const mo = typeof AreteWeekly !== 'undefined' ? AreteWeekly.monthly(today()) : null;
    if (!((mo || _overallStreak >= 3) && daysSinceDismiss > 7)) return '';
    // The weekly challenge from Arete is the one to offer: it needs no
    // friend to get going. Challenging a friend is a tap further in.
    const wk = typeof AreteWeekly !== 'undefined' ? AreteWeekly.offer(today()) : null;
    const wkTitle = wk && `${wk.startDate > today() ? "Next week's" : "This week's"} challenge: ${esc(wk.name)}`;
    return `<div class="hm-feedback-banner ani" style="display:flex;align-items:center;gap:12px;padding:14px 16px;margin:0 16px 12px;background:linear-gradient(135deg,rgba(var(--accent-rgb), .12),rgba(var(--accent-rgb), .04));border:1px solid rgba(var(--accent-rgb), .2);border-radius:14px;cursor:pointer" onclick="go('challenges')">
      <div style="font-size:24px;flex-shrink:0">${mo ? mo.icon : wk ? wk.icon : '⚔️'}</div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:600;font-size:14px;color:var(--text)">${mo ? esc(mo.name) : wk ? wkTitle : 'Challenge a friend'}</div>
        <div style="font-size:12.5px;color:var(--text-dim);margin-top:2px">${mo ? `${mo.list.length} habits and one rule: ${esc(mo.rule.toLowerCase())}.` : wk ? esc(wk.desc) + '. Same week for everyone.' : 'Compete on streaks, workouts, or journaling'}</div>
      </div>
      <button onclick="event.stopPropagation();localStorage.setItem('hvi_invite_dismissed',Date.now().toString());this.closest('.hm-feedback-banner').remove()" aria-label="Dismiss" style="background:none;border:none;color:var(--text-dim);font-size:18px;padding:4px;cursor:pointer">✕</button>
    </div>`;
  }
  // The top active challenge. One that has begun goes before one that has not:
  // January joined in December would otherwise hide the week under way.
  const ch = active.find(c => c.startDate <= today()) || active[0];
  const prog = _challengeProgress(ch);
  const left = _daysLeft(ch);
  return `<div class="hm-feedback-banner ani" style="padding:14px 16px;margin:0 16px 12px;background:linear-gradient(135deg,rgba(var(--accent-rgb), .08),rgba(var(--accent-rgb), .02));border:1px solid rgba(var(--accent-rgb), .15);border-radius:14px;cursor:pointer" onclick="go('challenges')">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
      <span style="font-size:20px">${ch.icon}</span>
      <span style="font-weight:600;font-size:14px;color:var(--text)">${esc(ch.name)}</span>
      <span style="margin-left:auto;font-size:12.5px;color:var(--text-dim)">${prog.done ? '✓ Done' : ch.startDate > today() ? _challengeWhen(ch, prog) : left + 'd left'}</span>
    </div>
    <div style="height:6px;background:rgba(var(--text-rgb), .06);border-radius:3px;overflow:hidden">
      <div style="height:100%;width:${(prog.pct*100).toFixed(0)}%;background:${prog.done ? 'var(--accent-b)' : 'var(--accent)'};border-radius:3px;transition:width .3s"></div>
    </div>
    <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:12.5px;color:var(--text-dim)">
      <span>${prog.count}/${ch.goal}${ch.metric === 'list_days' && ch.startDate <= today() ? ` days, today ${prog.today} of ${ch.need}` : ''}</span>
      ${active.length > 1 ? `<span>+${active.length - 1} more</span>` : ''}
    </div>
  </div>`;
}


// ══════════════════════════════════════════════════════════════════════════
// RENDER: PILLAR
// ══════════════════════════════════════════════════════════════════════════
function renderPillar() {
  const p = PILLARS.find(x => x.id === curPillar);
  // Belt and braces for the boot guard above: anything reaching this without a
  // pillar gets sent home rather than throwing over the whole screen.
  if (!p) { go('home', {}, false); return; }
  const ph = pillarHabits(curPillar);
  const {done,total,pct} = pillarPct(curPillar);
  // An empty pillar offers its ready-made habits, each one tap to add. The
  // offer stays up while they are being added (addReadyHabit sets the flag for
  // its own redraw), and is gone on the next visit once the pillar has habits.
  const offering = !ph.length || _pillarOffer === curPillar;
  _pillarOffer = null;
  const ready = offering ? readyHabits(curPillar) : [];
  const firstCat = p.cats[0];
  const offer = !offering ? '' : `
    ${ph.length ? '' : `<div class="pd-empty">No habits in ${p.name} yet.${ready.length ? ' Add one to start it.' : ''}</div>`}
    ${ready.length ? `<div class="sec-lbl" style="padding-top:20px">Ready-made</div>${ready.map(readyRowHTML).join('')}` : ''}
    <button class="w-action-btn" style="margin-top:20px" onclick="curHabitCat='${firstCat}';tryAddHabit()">Build your own</button>`;
  document.getElementById('view').innerHTML = `
    <button class="back" onclick="go('stats')"><svg viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg> Profile</button>
    <div class="pd-head ani"><div class="pd-ring">${ring(32,pct,3.5)}<div class="pd-pct">${Math.round(pct*100)}%</div></div>
      <div class="pd-info"><div class="pd-name">${p.name}</div><div class="pd-sep"></div><div class="pd-desc">${p.desc}</div></div></div>
    <div class="sec-lbl pd-lbl">Habits \u00B7 ${done}/${total}</div>
    <div class="ani">${ph.map(h => habitRowHTML(h,'p')).join('')}</div>
    <div class="ani">${offer}</div>`;
  requestAnimationFrame(initSwipeGestures);
}

// ══════════════════════════════════════════════════════════════════════════
// RENDER: ALL HABITS
// ══════════════════════════════════════════════════════════════════════════
function renderHabits() {
  const toggle = `<div class="hab-toggle">
    <button class="hab-toggle-btn${_habitsTab==='habits'?' active':''}" onclick="_habitsTab='habits';renderHabits()">Habits</button>
    <button class="hab-toggle-btn${_habitsTab==='routines'?' active':''}" onclick="tryRoutinesTab()">Routines</button>
  </div>`;

  if (_habitsTab === 'routines') { renderRoutines(toggle); return; }

  const groups = PILLARS.map(p => {
    const ph = pillarHabits(p.id);
    if (!ph.length) return '';
    const rows = ph.map(h => habitRowHTML(h, 'a', _habitEditMode)).join('');
    return `<div class="sec-lbl" style="padding-top:20px">${p.name}</div>${rows}`;
  }).join('');
  document.getElementById('view').innerHTML = `
    ${toggle}
    <div class="ah-head ani" style="display:flex;align-items:flex-start;justify-content:space-between">
      <div><div class="ah-title">All Habits</div><div class="ah-sub">We are what we repeatedly do.</div></div>
      <div style="display:flex;gap:8px;padding-top:8px">
        ${!_habitEditMode ? `<button class="w-action-btn" style="margin:0;padding:8px 18px;font-size:11px;width:auto" onclick="_habitEditMode=true;renderHabits()">Edit</button>` : `<button class="w-action-btn" style="margin:0;padding:8px 18px;font-size:11px;width:auto;background:rgba(var(--accent-rgb), 0.15);border-color:var(--accent)" onclick="_habitEditMode=false;renderHabits()">Done</button>`}
        ${!_habitEditMode ? `<button class="w-action-btn" style="margin:0;padding:8px 14px;font-size:16px;width:auto;line-height:1" onclick="tryAddHabit()">+</button>` : ''}
      </div>
    </div>
    <div class="ani">${groups}</div>
    <div class="sec-lbl" style="padding-top:20px">90-Day Activity</div>
    ${buildHeatmapHTML()}`;
  if (!_habitEditMode) requestAnimationFrame(initSwipeGestures);
}

// ══════════════════════════════════════════════════════════════════════════
// RENDER: ROUTINES
// ══════════════════════════════════════════════════════════════════════════
// Check-offs used to be keyed by list position (`morning_0`). Deleting an item
// renumbered only the current day, and reordering renumbered nothing at all, so
// every past day's ticks were silently re-attributed to whatever moved into
// that slot. Items now carry a stable id and the log is keyed by it, which
// makes delete and reorder need no log surgery whatsoever.
const ROUTINE_PERIODS = ['morning', 'night'];

function _routineId(item, period, idx) {
  if (item && item.id) return item.id;
  // Deterministic so a repeated migration maps to the same key
  return `${period}${idx}_${String((item && item.name) || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12)}`;
}

function _migrateRoutineKeys() {
  try {
    let touched = false;
    const idAt = {};
    ROUTINE_PERIODS.forEach(p => {
      idAt[p] = [];
      (routines[p] || []).forEach((item, i) => {
        if (!item.id) { item.id = _routineId(item, p, i); touched = true; }
        idAt[p][i] = item.id;
      });
    });
    if (touched) LS.set('hvi_routines', routines);

    // Rewrite any positional keys still in the log, on every day, not just today
    let logTouched = false;
    Object.keys(routineLog || {}).forEach(day => {
      const entry = routineLog[day];
      if (!entry || typeof entry !== 'object') return;
      const next = {};
      Object.keys(entry).forEach(k => {
        const at = k.lastIndexOf('_');
        const period = k.slice(0, at), rest = k.slice(at + 1);
        if (ROUTINE_PERIODS.includes(period) && /^\d+$/.test(rest)) {
          const id = (idAt[period] || [])[parseInt(rest, 10)];
          if (id) { next[period + '_' + id] = entry[k]; logTouched = true; return; }
          logTouched = true;          // item is gone: drop the orphaned tick
          return;
        }
        next[k] = entry[k];
      });
      routineLog[day] = next;
    });
    if (logTouched) LS.set('hvi_routine_log', routineLog);
  } catch {}
}

function getRoutineLogToday() {
  const dk = dateKey(new Date());
  if (!routineLog[dk]) routineLog[dk] = {};
  return routineLog[dk];
}

// A routine step can stand for a habit: ticking "Cold shower" in the morning
// routine ticks the Cold shower habit. The default routines point at
// ready-made habits a short starter set may not include, and a habit can be
// deleted from under a step. Tapping such a step used to throw, because it
// went looking for a habit that was not there. It is a plain step of its own
// now, and picks the habit up again if that habit is added later.
function _routineHabit(item) {
  const id = item && item.habitId;
  return (id && log[id] && habits.some(h => h.id === id)) ? id : null;
}

function isRoutineItemDone(period, idx) {
  const item = routines[period]?.[idx];
  if (!item) return false;
  const hid = _routineHabit(item);
  if (hid) return !!log[hid].completedToday;
  const today = getRoutineLogToday();
  return !!today[period + '_' + _routineId(item, period, idx)];
}

function toggleRoutineItem(period, idx) {
  const item = routines[period]?.[idx];
  if (!item) return;
  const hid = _routineHabit(item);
  if (hid) {
    tapHabit(hid, 'r');
    renderHabits();
    return;
  }
  const today = getRoutineLogToday();
  const key = period + '_' + _routineId(item, period, idx);
  today[key] = !today[key];
  LS.set('hvi_routine_log', routineLog);
  renderHabits();
}

function renderRoutines(toggle) {
  const today = getRoutineLogToday();
  const buildSection = (period, label, icon) => {
    const items = routines[period] || [];
    if (!items.length && !_routineEditMode) return `<div class="sec-lbl" style="padding-top:20px">${icon} ${label}</div><div class="routine-empty">No ${label.toLowerCase()} items yet. Tap Edit to add some.</div>`;
    const rows = items.map((item, i) => {
      const done = isRoutineItemDone(period, i);
      const hasHabit = !!_routineHabit(item);
      const linked = hasHabit ? ' · habit' : '';
      if (_routineEditMode) {
        return `<div class="hi" style="opacity:0.85">
          <div class="hi-info"><div class="hi-name">${esc(item.name)}<span style="font-size:10px;color:var(--text-dim);opacity:0.5">${linked}</span></div></div>
          <div style="display:flex;gap:6px;flex-shrink:0;align-items:center">
            ${hasHabit ? `<span style="font-size:9px;color:var(--text-muted)">linked</span>` : ''}
            ${i > 0 ? `<button class="habit-move-btn" onclick="event.stopPropagation();moveRoutineItem('${period}',${i},-1)">▲</button>` : ''}
            ${i < items.length - 1 ? `<button class="habit-move-btn" onclick="event.stopPropagation();moveRoutineItem('${period}',${i},1)">▼</button>` : ''}
            <button class="habit-del-btn" onclick="event.stopPropagation();deleteRoutineItem('${period}',${i})">&times;</button>
          </div></div>`;
      }
      return `<div class="hi${done?' done':''}" onclick="toggleRoutineItem('${period}',${i})" role="checkbox" aria-checked="${done}" tabindex="0">
        <div class="hi-info"><div class="hi-name">${esc(item.name)}<span style="font-size:10px;color:var(--text-dim);opacity:0.5">${linked}</span></div></div>
        <div class="hi-check" aria-hidden="true">✓</div></div>`;
    }).join('');
    return `<div class="sec-lbl" style="padding-top:20px">${icon} ${label}</div>${rows}
      ${_routineEditMode ? `<div style="display:flex;gap:8px;padding:10px 0">
        <input class="d-input" id="add-${period}" placeholder="Add ${label.toLowerCase()} item…" style="flex:1" onkeydown="if(event.key==='Enter')addRoutineItem('${period}')">
        <button class="w-action-btn" style="margin:0;padding:8px 14px;font-size:16px;width:auto;line-height:1" onclick="addRoutineItem('${period}')">+</button>
      </div>` : ''}`;
  };

  const morningItems = routines.morning || [];
  const nightItems = routines.night || [];
  const totalItems = morningItems.length + nightItems.length;
  let doneCount = 0;
  morningItems.forEach((_, i) => { if (isRoutineItemDone('morning', i)) doneCount++; });
  nightItems.forEach((_, i) => { if (isRoutineItemDone('night', i)) doneCount++; });
  const pct = totalItems ? Math.round((doneCount / totalItems) * 100) : 0;

  document.getElementById('view').innerHTML = `
    ${toggle}
    <div class="ah-head ani" style="display:flex;align-items:flex-start;justify-content:space-between">
      <div><div class="ah-title">Routines</div><div class="ah-sub">${totalItems ? `${doneCount}/${totalItems} done today · ${pct}%` : 'Build your daily rituals.'}</div></div>
      <div style="display:flex;gap:8px;padding-top:8px">
        ${!_routineEditMode ? `<button class="w-action-btn" style="margin:0;padding:8px 18px;font-size:11px;width:auto" onclick="_routineEditMode=true;renderHabits()">Edit</button>` : `<button class="w-action-btn" style="margin:0;padding:8px 18px;font-size:11px;width:auto;background:rgba(var(--accent-rgb), 0.15);border-color:var(--accent)" onclick="_routineEditMode=false;renderHabits()">Done</button>`}
      </div>
    </div>
    <div class="ani">
      ${buildSection('morning', 'Morning Routine', '☀️')}
      ${buildSection('night', 'Night Routine', '🌙')}
    </div>`;
}

function addRoutineItem(period) {
  const input = document.getElementById('add-' + period);
  const name = input?.value?.trim();
  if (!name) return;
  if (!routines[period]) routines[period] = [];
  const matchingHabit = habits.find(h => h.name.toLowerCase() === name.toLowerCase());
  const item = matchingHabit ? { name, habitId: matchingHabit.id } : { name };
  item.id = `${period}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  routines[period].push(item);
  LS.set('hvi_routines', routines);
  renderHabits();
}

function moveRoutineItem(period, idx, dir) {
  const arr = routines[period];
  const ni = idx + dir;
  if (ni < 0 || ni >= arr.length) return;
  [arr[idx], arr[ni]] = [arr[ni], arr[idx]];
  LS.set('hvi_routines', routines);
  renderHabits();
}

function deleteRoutineItem(period, idx) {
  const item = routines[period][idx];
  if (!confirm(`Delete "${item.name}"?`)) return;
  const id = _routineId(item, period, idx);
  routines[period].splice(idx, 1);
  LS.set('hvi_routines', routines);
  // Ids are stable, so only this item's own ticks need clearing — the rest of
  // the list, and every past day, are unaffected.
  let changed = false;
  Object.keys(routineLog || {}).forEach(day => {
    const entry = routineLog[day];
    if (entry && Object.prototype.hasOwnProperty.call(entry, period + '_' + id)) {
      delete entry[period + '_' + id];
      changed = true;
    }
  });
  if (changed) LS.set('hvi_routine_log', routineLog);
  renderHabits();
}

function moveHabit(id, dir) {
  const idx = habits.findIndex(h => h.id === id);
  if (idx < 0) return;
  const ni = idx + dir;
  if (ni < 0 || ni >= habits.length) return;
  [habits[idx], habits[ni]] = [habits[ni], habits[idx]];
  LS.set('hvi_habits', habits);
  renderHabits();
}

function deleteHabit(id) {
  const h = habits.find(x => x.id === id);
  if (!confirm(`Delete "${h ? h.name : 'this habit'}"? This can't be undone.`)) return;
  habits = habits.filter(h => h.id !== id);
  delete log[id];
  LS.set('hvi_habits', habits);
  LS.set('hvi_log', log);
  go('habits');
}

function openEditHabit(id) {
  const h = habits.find(x => x.id === id);
  if (!h) return;
  const cats = ['mindset','discipline','fitness','health','learning','social','financial'];
  const catBtns = cats.map(c => `<button class="d-type-btn${c===h.category?' active':''}" onclick="document.querySelectorAll('#edit-habit-modal .cat-btn').forEach(b=>b.classList.remove('active'));this.classList.add('active');this.dataset.val='${c}'" data-val="${c}" class="d-type-btn cat-btn${c===h.category?' active':''}">${c}</button>`).join('');
  const sched = h.schedule || 'daily';
  const dayNames = ['S','M','T','W','T','F','S'];
  const dayBtns = dayNames.map((d,i) => `<button class="sched-day-btn${(!h.days || h.days.includes(i))?' active':''}" data-day="${i}" onclick="this.classList.toggle('active')">${d}</button>`).join('');
  let modal = document.getElementById('edit-habit-modal');
  if (!modal) { modal = document.createElement('div'); modal.id = 'edit-habit-modal'; document.body.appendChild(modal); }
  modal.innerHTML = `
    <div class="edit-habit-backdrop" onclick="closeEditHabit()"></div>
    <div class="edit-habit-sheet">
      <div class="edit-habit-title">Edit Habit</div>
      <input class="d-input" id="edit-habit-name" type="text" value="${esc(h.name)}" placeholder="Habit name" style="margin-bottom:16px">
      <div class="sec-lbl" style="padding:0 0 8px">Category</div>
      <div class="d-type-row" style="flex-wrap:wrap;gap:6px">${catBtns}</div>
      <div class="sec-lbl" style="padding:12px 0 8px">Schedule</div>
      <div class="d-type-row" style="flex-wrap:wrap;gap:6px">
        <button class="d-type-btn sched-btn${sched==='daily'?' active':''}" data-sched="daily" onclick="_setEditSchedMode(this,'daily')">Daily</button>
        <button class="d-type-btn sched-btn${sched==='specific'?' active':''}" data-sched="specific" onclick="_setEditSchedMode(this,'specific')">Specific</button>
        <button class="d-type-btn sched-btn${sched==='weekly'?' active':''}" data-sched="weekly" onclick="_setEditSchedMode(this,'weekly')">× / week</button>
      </div>
      <div id="edit-sched-days" style="display:${sched==='specific'?'block':'none'};padding:8px 0"><div class="sched-day-row">${dayBtns}</div></div>
      <div id="edit-sched-weekly" style="display:${sched==='weekly'?'block':'none'};padding:8px 0">
        <div class="d-goals-row"><div class="d-goals-label">× per week</div><input class="d-input" type="number" id="edit-per-week" value="${h.perWeek||3}" min="1" max="7" style="width:60px;text-align:center"></div>
      </div>
      ${(() => {
        const curLink = (typeof getHabitLink === 'function') ? getHabitLink(id) : '';
        const opt = (val, label) => `<button class="d-type-btn link-btn${curLink===val?' active':''}" data-link="${val}" onclick="_setEditLink(this)">${label}</button>`;
        return `<div class="sec-lbl" style="padding:12px 0 8px">Auto-complete when</div>
      <div class="d-type-row" style="flex-wrap:wrap;gap:6px">
        ${opt('', 'None')}${opt('workout', icon('activity', 14) + ' Workout done')}${opt('protein', icon('meat', 14) + ' Protein hit')}${opt('calories', icon('flame', 14) + ' Calories on target')}${opt('sleep', icon('moon', 14) + ' Slept 7h+')}${opt('water', icon('droplet', 14) + ' Water goal hit')}${opt('journal', icon('book', 14) + ' Journalled')}
      </div>
      <div style="font-size:11px;color:var(--text-muted);padding:6px 0 0">This habit ticks itself when the linked action happens, so you never log it twice.${typeof calorieLinkRule === 'function' ? ` Calories on target means ${calorieLinkRule()}.` : ''}</div>`;
      })()}
      <div style="display:flex;gap:10px;margin-top:20px">
        <button class="w-action-btn" style="flex:1;margin:0" onclick="closeEditHabit()">Cancel</button>
        <button class="w-action-btn" style="flex:1;margin:0;background:var(--orange);color:var(--on-orange);border-color:var(--orange)" onclick="saveEditHabit('${id}')">Save</button>
      </div>
    </div>`;
  modal.style.display = 'block';
}

function _setEditSchedMode(btn, mode) {
  btn.parentElement.querySelectorAll('.sched-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('edit-sched-days').style.display = mode === 'specific' ? 'block' : 'none';
  document.getElementById('edit-sched-weekly').style.display = mode === 'weekly' ? 'block' : 'none';
}

function _setEditLink(btn) {
  btn.parentElement.querySelectorAll('.link-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}

function closeEditHabit() {
  const m = document.getElementById('edit-habit-modal');
  if (m) m.style.display = 'none';
}

function saveEditHabit(id) {
  const name = document.getElementById('edit-habit-name')?.value?.trim();
  const catBtn = document.querySelector('#edit-habit-modal .cat-btn.active');
  const category = catBtn?.dataset?.val || catBtn?.textContent;
  if (!name) return;
  const h = habits.find(x => x.id === id);
  if (!h) return;
  h.name = name;
  if (category) h.category = category;
  // Save schedule
  const schedBtn = document.querySelector('#edit-habit-modal .sched-btn.active');
  const sched = schedBtn?.dataset?.sched || 'daily';
  h.schedule = sched;
  if (sched === 'specific') {
    h.days = [...document.querySelectorAll('#edit-sched-days .sched-day-btn.active')].map(b => parseInt(b.dataset.day));
  } else { delete h.days; }
  if (sched === 'weekly') {
    h.perWeek = Math.min(7, Math.max(1, parseInt(document.getElementById('edit-per-week')?.value) || 3));
  } else { delete h.perWeek; }
  LS.set('hvi_habits', habits);
  // Persist auto-complete link
  const linkBtn = document.querySelector('#edit-habit-modal .link-btn.active');
  const link = linkBtn ? (linkBtn.dataset.link || '') : '';
  const links = LS.get('hvi_habit_links', {});
  if (link) links[id] = link; else delete links[id];
  LS.set('hvi_habit_links', links);
  closeEditHabit();
  renderHabits();
}

function renderHabitCreate() {
  const cats = ['mindset','discipline','fitness','health','learning','social','financial'];
  // Picking a category used to redraw the whole screen, which emptied a name
  // already typed. It only moves the highlight now.
  const catBtns = cats.map(c => `<button class="d-type-btn${c===curHabitCat?' active':''}" onclick="curHabitCat='${c}';this.parentElement.querySelectorAll('.d-type-btn').forEach(b=>b.classList.toggle('active',b===this))">${c}</button>`).join('');

  const dayNames = ['S','M','T','W','T','F','S'];
  const dayBtns = dayNames.map((d,i) => `<button class="sched-day-btn active" data-day="${i}" onclick="this.classList.toggle('active')">${d}</button>`).join('');
  // The ready-made habits come first: the starter set is short on purpose,
  // and the rest are one tap each from here.
  const ready = readyHabits().length > 0;
  document.getElementById('view').innerHTML = `
    <button class="back" onclick="go('habits')"><svg viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg> Back</button>
    <div class="page-head ani"><div class="page-title">New Habit</div><div class="page-sub">${ready ? `Tap a ready-made habit to add it, or <button class="hc-jump" onclick="jumpToOwnHabit()">build your own</button>.` : 'Build your own daily practice.'}</div></div>
    ${ready ? `<div id="hc-ready-wrap" class="ani"><div id="hc-ready">${readyListHTML()}</div>
      <div class="hc-own"><h2 class="hm-sec-title">Build your own</h2></div></div>` : ''}
    <div style="padding:0 24px" class="ani">
      <div class="d-goals-row"><div class="d-goals-label">Name</div><input class="d-input" type="text" id="hc-name" placeholder="e.g. Cold plunge 5 min" style="flex:1"></div>
      <div class="sec-lbl" style="padding:16px 0 8px">Category</div>
      <div class="d-type-btns" style="padding:0 0 16px">${catBtns}</div>
      <div class="sec-lbl" style="padding:0 0 8px">Schedule</div>
      <div class="d-type-btns" style="padding:0 0 8px">
        <button class="d-type-btn active" data-sched="daily" onclick="_setSchedMode(this,'daily')">Daily</button>
        <button class="d-type-btn" data-sched="specific" onclick="_setSchedMode(this,'specific')">Specific Days</button>
        <button class="d-type-btn" data-sched="weekly" onclick="_setSchedMode(this,'weekly')">× per week</button>
      </div>
      <div id="sched-days" style="display:none;padding:0 0 12px"><div class="sched-day-row">${dayBtns}</div></div>
      <div id="sched-weekly" style="display:none;padding:0 0 12px">
        <div class="d-goals-row"><div class="d-goals-label">Times per week</div><input class="d-input" type="number" id="hc-per-week" value="3" min="1" max="7" inputmode="numeric" style="width:60px;text-align:center"></div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="w-finish" style="flex:1" onclick="saveHabit()">SAVE</button>
        <button class="w-action-btn" style="flex:1;margin:16px 0 24px" onclick="go('habits')">CANCEL</button>
      </div>
    </div>`;
}

// The form sits under the ready-made list, which can run past the screen.
function jumpToOwnHabit() {
  const el = document.querySelector('.hc-own');
  if (!el || !el.scrollIntoView) return;
  const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
}

function _setSchedMode(btn, mode) {
  btn.parentElement.querySelectorAll('.d-type-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('sched-days').style.display = mode === 'specific' ? 'block' : 'none';
  document.getElementById('sched-weekly').style.display = mode === 'weekly' ? 'block' : 'none';
}

function _getSchedFromForm() {
  const active = document.querySelector('[data-sched].active');
  const mode = active?.dataset?.sched || 'daily';
  if (mode === 'daily') return { schedule: 'daily' };
  if (mode === 'specific') {
    const days = [...document.querySelectorAll('.sched-day-btn.active')].map(b => parseInt(b.dataset.day));
    return { schedule: 'specific', days };
  }
  if (mode === 'weekly') {
    const pw = Math.min(7, Math.max(1, parseInt(document.getElementById('hc-per-week')?.value) || 3));
    return { schedule: 'weekly', perWeek: pw };
  }
  return { schedule: 'daily' };
}

// Paywall-aware entry points for habit creation & routines
function tryAddHabit() {
  if (typeof isPremium === 'function' && !isPremium() && habits.length >= FREE_HABIT_LIMIT) {
    showUpgradeModal('habits');
    return;
  }
  go('habitCreate');
}
function tryRoutinesTab() {
  if (typeof isPremium === 'function' && !isPremium()) {
    showUpgradeModal('routines');
    return;
  }
  _habitsTab = 'routines';
  renderHabits();
}

function saveHabit() {
  const name = document.getElementById('hc-name')?.value?.trim();
  if (!name) return;
  // Paywall backstop: free tier capped at FREE_HABIT_LIMIT habits
  if (typeof isPremium === 'function' && !isPremium() && habits.length >= FREE_HABIT_LIMIT) {
    showUpgradeModal('habits');
    return;
  }
  const id = genId('cu');
  const sched = _getSchedFromForm();
  const h = { id, name, category: curHabitCat, ...sched };
  habits.push(h);
  log[id] = { streak: 0, lastCompletedDate: '', completedToday: false };
  LS.set('hvi_habits', habits);
  LS.set('hvi_log', log);
  track('habit_created', { pillar: (PILLARS.find(p => p.cats.includes(h.category)) || {}).id, schedule: h.schedule || 'daily' });
  go('habits');
}

// ── SWIPE NAVIGATION ─────────────────────────────────────────────────────
// Swiping sideways moves between the main tabs. It used to fire on a 60px
// drag, and the "is it sideways" test only had to pass for one moment, so a
// scroll that drifted, a habit row swiped to complete it, or a scrolled row of
// chips all changed the page. It now takes a quick, straight swipe across 40%
// of the screen, started somewhere that has no sideways gesture of its own.
const _NAV_ORDER = ['home', 'habits', 'workout', 'diet', 'library', 'stats'];
const _SWIPE = { minFrac: 0.4, minPx: 140, maxDrift: 40, ratio: 3, maxMs: 800 };
let _swipe = null;

// g: { dx, dy, maxDy, ms, multi, blocked } for one finished touch.
function _isPageSwipe(g, viewW) {
  if (!g || g.blocked || g.multi) return false;
  const adx = Math.abs(g.dx);
  if (adx < Math.max(_SWIPE.minPx, (viewW || 0) * _SWIPE.minFrac)) return false;
  if (g.maxDy > _SWIPE.maxDrift) return false;           // it moved up or down: a scroll
  if (adx < Math.abs(g.dy) * _SWIPE.ratio) return false;  // not straight enough
  if (g.ms > _SWIPE.maxMs) return false;                  // a slow drift, not a swipe
  return true;
}

// Habit rows swipe to complete, fields select text, and some rows scroll
// sideways. A touch that starts on any of those is theirs, not the page's.
function _swipeBlocked(el) {
  for (let n = el; n && n.id !== 'view'; n = n.parentElement) {
    if (n.matches && n.matches('.hi, input, textarea, select, [contenteditable="true"], [data-no-swipe]')) return true;
    if (n.scrollWidth > n.clientWidth + 1) {
      const ox = getComputedStyle(n).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
  }
  return false;
}

function initSwipeNav() {
  const view = document.getElementById('view');
  view.addEventListener('touchstart', e => {
    const t = e.touches[0];
    // A second finger starts a fresh record with multi set, which cancels it.
    _swipe = { x0: t.clientX, y0: t.clientY, t0: Date.now(), maxDy: 0,
               multi: e.touches.length > 1, blocked: _swipeBlocked(e.target) };
  }, { passive: true });

  view.addEventListener('touchmove', e => {
    if (!_swipe) return;
    if (e.touches.length > 1) _swipe.multi = true;
    _swipe.maxDy = Math.max(_swipe.maxDy, Math.abs(e.touches[0].clientY - _swipe.y0));
  }, { passive: true });

  view.addEventListener('touchcancel', () => { _swipe = null; }, { passive: true });

  view.addEventListener('touchend', e => {
    const g = _swipe;
    _swipe = null;
    if (!g) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - g.x0;
    const swipe = { dx, dy: t.clientY - g.y0, maxDy: g.maxDy, ms: Date.now() - g.t0, multi: g.multi, blocked: g.blocked };
    if (!_isPageSwipe(swipe, view.clientWidth || window.innerWidth)) return;
    const base = NAV_PARENT[curView] || curView;
    const idx = _NAV_ORDER.indexOf(base);
    if (idx === -1) return;
    const next = dx < 0 ? _NAV_ORDER[idx + 1] : _NAV_ORDER[idx - 1];
    if (next) go(next);
  }, { passive: true });
}

// ── iOS HAPTIC FALLBACK ──────────────────────────────────────────────────
function haptic(pattern) {
  if (navigator.vibrate) {
    navigator.vibrate(pattern || 10);
  } else {
    // iOS Safari fallback — play a short silent-ish tick
    try {
      if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = _audioCtx.createOscillator();
      const gain = _audioCtx.createGain();
      osc.connect(gain); gain.connect(_audioCtx.destination);
      gain.gain.value = 0.01; // nearly silent
      osc.frequency.value = 200;
      osc.start(); osc.stop(_audioCtx.currentTime + 0.02);
    } catch {}
  }
}

// ── INVITE / REFERRAL ────────────────────────────────────────────────────
function shareInvite() {
  const lvl = getLevel(gamification.xp || 0);
  const best = Math.max(0, ...habits.map(h => log[h.id]?.streak || 0));
  const wCount = Object.keys(workoutLog).length;
  const lines = [];
  if (best > 0) lines.push(`🔥 ${best}-day habit streak`);
  if (wCount > 0) lines.push(`💪 ${wCount} workouts logged`);
  if (lvl > 1) lines.push(`⚡ Level ${lvl} ${getLevelTitle(lvl)}`);
  const statsLine = lines.length ? '\n' + lines.join(' · ') + '\n' : '';
  const text = `I've been using Arete to build better habits, track workouts, and stay on top of nutrition.${statsLine}\nFree, no account needed.`;
  const url = 'https://get-arete.com?utm_source=share&utm_medium=invite';
  track('share_invite', { method: navigator.share ? 'native' : 'clipboard', level: lvl });
  if (navigator.share) {
    navigator.share({ title: 'Arete', text, url }).catch(() => {});
  } else {
    navigator.clipboard.writeText(text + '\n' + url).then(() => {
      _showToast('Link copied!');
    }).catch(() => {});
  }
}

// The ordinary toast, for the callers that still use this name ("Challenge
// accepted!", "Link copied!", "Joined group!", storage full). It drew the
// centred .streak-toast celebration box with bottom:100px added on top of its
// top:50%, which stretched it into a tall panel from mid-screen down to the
// nav bar. connect.js had already moved off it for the same reason.
function _showToast(msg, duration = 2500) {
  showToast(msg, duration);
}

// ── PWA INSTALL PROMPT ──────────────────────────────────────────────────
let _deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  _deferredInstallPrompt = e;
  track('install_prompt_available');
  // Show install banner after a delay if user has used the app
  if (localStorage.getItem('hvi_onboarded') && !localStorage.getItem('hvi_install_dismissed')) {
    setTimeout(() => _showInstallBanner(), 3000);
  }
});

// iOS doesn't fire beforeinstallprompt — show install hint on mobile Safari
if (/iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream && !navigator.standalone) {
  if (localStorage.getItem('hvi_onboarded') && !localStorage.getItem('hvi_install_dismissed')) {
    setTimeout(() => _showInstallBanner(), 5000);
  }
}

window.addEventListener('appinstalled', () => {
  track('app_installed');
  _deferredInstallPrompt = null;
  const banner = document.getElementById('install-banner');
  if (banner) banner.remove();
});

function _showInstallBanner() {
  // The store build is already installed. Its web view is not "standalone" by
  // either test below, so it was telling people to add the app they were
  // using to their home screen.
  if (window.Capacitor) return;
  if (navigator.standalone || window.matchMedia('(display-mode: standalone)').matches) return;
  if (document.getElementById('install-banner')) return;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  // For iOS (no beforeinstallprompt), show instructions instead
  if (isIOS && !_deferredInstallPrompt) {
    if (localStorage.getItem('hvi_install_dismissed')) return;
    const banner = document.createElement('div');
    banner.id = 'install-banner';
    banner.innerHTML = `
      <div class="install-banner">
        <img src="icon-192.png" alt="" style="width:40px;height:40px;border-radius:10px;flex-shrink:0">
        <div style="flex:1;min-width:0">
          <div style="font-family:var(--serif);font-size:15px;color:var(--text);font-weight:600">Install Arete</div>
          <div style="font-size:12px;color:var(--text-dim);margin-top:2px">Tap <span style="font-size:16px;vertical-align:-2px">⎙</span> Share then "Add to Home Screen"</div>
        </div>
        <button class="install-dismiss" onclick="dismissInstall()" aria-label="Dismiss">✕</button>
      </div>`;
    document.body.appendChild(banner);
    track('install_banner_shown', { type: 'ios' });
    return;
  }
  if (!_deferredInstallPrompt) return;
  const banner = document.createElement('div');
  banner.id = 'install-banner';
  banner.innerHTML = `
    <div class="install-banner">
      <img src="icon-192.png" alt="" style="width:40px;height:40px;border-radius:10px;flex-shrink:0">
      <div style="flex:1;min-width:0">
        <div style="font-family:var(--serif);font-size:15px;color:var(--text);font-weight:600">Install Arete</div>
        <div style="font-size:12px;color:var(--text-dim);margin-top:2px">Get the full app experience</div>
      </div>
      <button class="install-btn" onclick="triggerInstall()">Install</button>
      <button class="install-dismiss" onclick="dismissInstall()" aria-label="Dismiss">✕</button>
    </div>`;
  document.body.appendChild(banner);
  track('install_banner_shown', { type: 'android' });
}

function triggerInstall() {
  track('install_banner_click');
  if (_deferredInstallPrompt) {
    _deferredInstallPrompt.prompt();
    _deferredInstallPrompt.userChoice.then(result => {
      track('install_choice', { outcome: result.outcome });
      _deferredInstallPrompt = null;
    });
  }
  const banner = document.getElementById('install-banner');
  if (banner) banner.remove();
}

function dismissInstall() {
  track('install_banner_dismiss');
  localStorage.setItem('hvi_install_dismissed', Date.now().toString());
  const banner = document.getElementById('install-banner');
  if (banner) banner.remove();
}

// ── AI PERMISSION ───────────────────────────────────────────────────────
// The coach, the daily focus on home, the meal scanner and the program builder
// are run by AI models at Google (Gemini) and Groq. Using them sends what the person typed
// or photographed, and for the coach a summary of their recent logs, through
// Arete's server to those companies. That is health data going to a third
// party, so nothing is sent until they have said yes, once, in so many words.
// The daily focus used to send a summary on every first open of home without
// asking. hvi_ai_consent holds the answer ('yes' or 'no') for this device.
const AI_CONSENT_KEY = 'hvi_ai_consent';
function aiConsent() { try { return localStorage.getItem(AI_CONSENT_KEY) || ''; } catch { return ''; } }
function aiAllowed() { return aiConsent() === 'yes'; }
function setAIConsent(yes) {
  try { localStorage.setItem(AI_CONSENT_KEY, yes ? 'yes' : 'no'); } catch {}
  // Turning it off also drops the last answer that came back.
  if (!yes) { try { localStorage.removeItem('hvi_coach_insight'); } catch {} }
  if (typeof track === 'function') track('ai_consent', { allowed: !!yes });
}

// Runs fn if AI use is allowed; otherwise asks first and runs it on a yes.
// For things the person tapped. Background work checks aiAllowed() and stays
// silent instead of asking.
let _aiConsentThen = null;
function withAIConsent(fn) {
  if (aiAllowed()) { if (typeof fn === 'function') fn(); return; }
  _aiConsentThen = (typeof fn === 'function') ? fn : null;
  showAIConsent();
}

function showAIConsent() {
  try {
    let el = document.getElementById('ai-consent');
    if (el && el.remove) el.remove();
    el = document.createElement('div');
    el.id = 'ai-consent';
    // Above every sheet: Log anything asks from inside its own sheet (9998),
    // and the question used to open underneath it where it could not be answered.
    el.innerHTML = `
      <div class="pop-backdrop" style="position:fixed;inset:0;background:rgba(var(--c-ink-rgb), 0.78);z-index:10010;display:flex;align-items:center;justify-content:center;padding:24px" onclick="answerAIConsent(false)">
        <div class="pop-card" role="dialog" aria-modal="true" aria-labelledby="ai-consent-title" style="background:var(--bg);border:1px solid var(--border2);border-radius:24px;padding:26px 22px 20px;max-width:380px;width:100%;max-height:calc(100% - 24px);overflow-y:auto" onclick="event.stopPropagation()">
          <div style="font-size:11px;color:var(--accent);letter-spacing:2px;text-transform:uppercase;margin-bottom:8px">Your data and AI</div>
          <div id="ai-consent-title" style="font-family:var(--serif);font-size:23px;color:var(--text);line-height:1.2;margin-bottom:10px">Allow the AI features?</div>
          <div style="font-size:13px;color:var(--text-dim);line-height:1.55">
            The coach, Log anything, the daily focus on your home screen, the meal scanner and the program builder are run by AI models from <b style="color:var(--text)">Google (Gemini)</b> and <b style="color:var(--text)">Groq</b>. To answer, Arete sends them:
            <ul style="margin:10px 0 10px 18px;padding:0;display:grid;gap:5px">
              <li>the message, meal description or training goal you type</li>
              <li>the meal photo you choose</li>
              <li>for the coach and the daily focus, a summary of your recent habits, training, nutrition, sleep, journal and goals</li>
            </ul>
            It goes through Arete's server, which passes it on and returns the answer. It is never used for advertising. Everything else in Arete works without this, and you can turn it off in Profile at any time.
          </div>
          <div style="display:flex;gap:10px;margin-top:18px">
            <button class="w-action-btn" style="flex:1;margin:0" onclick="answerAIConsent(false)">Not now</button>
            <button class="w-action-btn" style="flex:1.3;margin:0;background:var(--orange);color:var(--on-orange);border-color:var(--orange);border-color:var(--accent)" onclick="answerAIConsent(true)">Allow</button>
          </div>
          <div style="text-align:center;margin-top:12px"><a href="https://get-arete.com/privacy.html" target="_blank" rel="noopener" style="font-size:11.5px;color:var(--text-muted)">Privacy policy</a></div>
        </div>
      </div>`;
    document.body.appendChild(el);
  } catch (e) { if (typeof reportError === 'function') reportError('ai-consent', e); }
}

function answerAIConsent(yes) {
  const then = _aiConsentThen;
  _aiConsentThen = null;
  const el = document.getElementById('ai-consent');
  if (el && el.remove) el.remove();
  // "Not now" on a first ask is not a standing refusal: only a yes, or the
  // switch in Profile, is recorded. Asking again next time they tap is fine.
  if (yes) setAIConsent(true);
  if (yes && then) { try { then(); } catch (e) { if (typeof reportError === 'function') reportError('ai-consent', e); } }
  // The home card and the Profile switch both show the current answer.
  if (yes && typeof go === 'function' && typeof curView !== 'undefined' && (curView === 'home' || curView === 'stats')) {
    try { go(curView, {}, false); } catch {}
  }
}

// ── SMART SYNC (only changed keys) ───────────────────────────────────────
let _lastSyncHash = {};

function _computeSyncHash() {
  const h = {};
  SYNC_KEYS.forEach(k => {
    const v = localStorage.getItem(k);
    if (v) h[k] = v.length; // simple length-based change detection
  });
  return h;
}

function _getChangedKeys() {
  const cur = _computeSyncHash();
  const changed = SYNC_KEYS.filter(k => cur[k] !== _lastSyncHash[k]);
  _lastSyncHash = cur;
  return changed;
}

// ── ERROR BOUNDARY + REPORTING ───────────────────────────────────────────
// Errors used to stop at console.error, which meant a bug on someone else's
// phone was invisible — the only ones ever found were the ones we happened to
// trip over. Now they go to Analytics (already loaded) with enough context to
// locate them, and the last few are kept on-device for the diagnostics panel.
//
// Deliberately narrow: only the error text, the script, the line and the view
// being rendered. No habit, meal, workout or account content is ever attached.
const APP_VERSION = (function () {
  try {
    const s = Array.prototype.slice.call(document.scripts).find(x => /app\.js/.test(x.src || ''));
    const m = s && s.src.match(/[?&]v=(\d+)/);
    return m ? m[1] : 'dev';
  } catch { return 'dev'; }
})();

// Force the newest build. A service worker serving a stale bundle looks exactly
// like a change that never shipped — there was no way for anyone, including us,
// to tell which of the two was happening.
async function forceUpdate() {
  try {
    if (navigator.serviceWorker) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
    if (window.caches) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map(k => window.caches.delete(k)));
    }
  } catch (e) { reportError('force-update', e && e.message); }
  // Cache-bust the document itself, or the reload can serve the same stale
  // index.html that referenced the old script versions.
  const u = new URL(location.href);
  u.searchParams.set('_r', Date.now().toString(36));
  u.hash = '';
  location.replace(u.toString());
}

const _ERR_CAP = 8;          // per session, so a render loop can't spam
let _errCount = 0;
const _errSeen = new Set();  // one report per unique error per session

function reportError(kind, msg, extra) {
  try {
    const text = String((msg && msg.message) || msg || 'unknown').slice(0, 300);
    const sig = kind + '|' + text;
    if (_errSeen.has(sig)) return;
    _errSeen.add(sig);
    if (++_errCount > _ERR_CAP) return;

    const rec = Object.assign({
      kind, msg: text,
      where: (typeof curView !== 'undefined' && curView) || 'boot',
      v: APP_VERSION,
      at: new Date().toISOString(),
    }, extra || {});

    // On-device ring buffer, surfaced under Profile so issues can be read back
    try {
      const log = JSON.parse(localStorage.getItem('hvi_error_log') || '[]');
      log.unshift(rec);
      localStorage.setItem('hvi_error_log', JSON.stringify(log.slice(0, 20)));
    } catch {}

    if (typeof gtag === 'function' && analyticsAllowed()) {
      // GA4 truncates event parameter values at 100 characters, so 480 was
      // never arriving intact. Put the fixed-width facts first — kind, view,
      // file, line, version — so a long message loses its own tail instead of
      // costing us the location it happened in, which is the useful half.
      const head = `${kind} @${rec.where}${rec.src ? ' ' + rec.src : ''}${rec.line ? ':' + rec.line : ''} v${rec.v}`;
      gtag('event', 'exception', {
        description: `${head} \u00b7 ${text}`.slice(0, 100),
        fatal: kind === 'crash',
      });
    }
    console.error('[arete]', kind, text, extra || '');
  } catch {}
}

function getErrorLog() {
  try { return JSON.parse(localStorage.getItem('hvi_error_log') || '[]'); } catch { return []; }
}
function clearErrorLog() {
  try { localStorage.removeItem('hvi_error_log'); } catch {}
  if (typeof renderStats === 'function') renderStats();
}

window.onerror = function (msg, src, line, col, err) {
  reportError('crash', msg, {
    src: String(src || '').split('/').pop().split('?')[0],
    line: line || 0,
    stack: err && err.stack ? String(err.stack).slice(0, 240) : undefined,
  });
  const view = document.getElementById('view');
  if (view && !document.querySelector('.error-boundary')) {
    const el = document.createElement('div');
    el.className = 'error-boundary';
    el.innerHTML = `
      <h2>Something went wrong</h2>
      <p>An unexpected error occurred. This won't affect your saved data.</p>
      <button onclick="this.closest('.error-boundary').remove();go('home')">Back to Home</button>`;
    document.body.appendChild(el);
  }
};

window.addEventListener('unhandledrejection', e => {
  const r = e && e.reason;
  reportError('promise', r, {
    stack: r && r.stack ? String(r.stack).slice(0, 240) : undefined,
  });
});

// ── PULL-TO-REFRESH ──────────────────────────────────────────────────────
function initPullToRefresh() {
  const view = document.getElementById('view');
  if (!view) return;
  let startY = 0, pulling = false, dist = 0;
  const threshold = 70;
  let indicator = document.getElementById('ptr-indicator');
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.id = 'ptr-indicator';
    indicator.className = 'ptr-indicator';
    indicator.innerHTML = '<svg viewBox="0 0 24 24"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 102.13-9.36L1 10"/></svg>';
    document.body.appendChild(indicator);
  }

  view.addEventListener('touchstart', e => {
    if (view.scrollTop <= 0) { startY = e.touches[0].clientY; pulling = true; dist = 0; }
  }, { passive: true });

  view.addEventListener('touchmove', e => {
    if (!pulling) return;
    dist = e.touches[0].clientY - startY;
    if (dist < 0) { pulling = false; return; }
    if (dist > 10) {
      indicator.classList.add('ptr-visible');
      indicator.classList.toggle('ptr-ready', dist > threshold);
    }
  }, { passive: true });

  view.addEventListener('touchend', () => {
    if (!pulling) return;
    pulling = false;
    if (dist > threshold) {
      indicator.classList.add('ptr-refreshing');
      indicator.classList.remove('ptr-ready');
      haptic(15);
      const renders = { home: renderHome, habits: renderHabits, workout: renderWorkout, diet: renderDiet, library: renderLibrary, stats: renderStats };
      setTimeout(() => {
        (renders[curView] || renderHome)();
        indicator.classList.remove('ptr-visible', 'ptr-refreshing');
      }, 400);
    } else {
      indicator.classList.remove('ptr-visible', 'ptr-ready');
    }
    dist = 0;
  }, { passive: true });
}

// ── RECOVERY / TRAINING LOAD ─────────────────────────────────────────────
function getRecoveryStatus() {
  const dates = Object.keys(workoutLog || {}).sort().reverse();
  const now = new Date(today() + 'T12:00');
  let workoutsLast7 = 0, totalVolume = 0, consecutiveDays = 0;

  for (const d of dates) {
    const diff = Math.floor((now - new Date(d + 'T12:00')) / 86400000);
    if (diff > 7) break;
    if (!trainedOnDay(d)) continue; // opened-but-empty entries don't count
    workoutsLast7++;
    const w = workoutLog[d];
    if (w && w.exercises) {
      w.exercises.forEach(ex => {
        (ex.sets || []).forEach(s => {
          if (!s.warmup && s.completed && s.weight && s.reps) totalVolume += s.weight * s.reps;
        });
      });
    }
  }

  // Consecutive training days ending today, or yesterday when today has not
  // been trained yet. Starting from today always broke on the first step
  // before a session, so a hard week read as rested until it was too late to
  // change the session (todaysTrainingCall in connect.js reads this).
  for (let i = trainedOnDay(today()) ? 0 : 1; i < 8; i++) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    const key = dateKey(d);
    if (trainedOnDay(key)) consecutiveDays++;
    else break;
  }

  // With Whoop, how hard the training was counts too, not only how often:
  // three heavy days, or a very hard day yesterday (whoopLoad, connect.js).
  let wl = null;
  try { if (typeof whoopLoad === 'function') wl = whoopLoad(); } catch {}
  const strainLevel = (wl && wl.level) || 0, why = strainLevel ? wl.why : '';
  if (consecutiveDays >= 4 || workoutsLast7 >= 6 || strainLevel === 2) return { status: 'fatigued', label: 'Consider rest', days: workoutsLast7, consecutive: consecutiveDays, why };
  if (consecutiveDays >= 3 || workoutsLast7 >= 4 || strainLevel === 1) return { status: 'moderate', label: 'Moderate load', days: workoutsLast7, consecutive: consecutiveDays, why };
  return { status: 'fresh', label: 'Well recovered', days: workoutsLast7, consecutive: consecutiveDays };
}

function recoveryBadgeHTML() {
  const r = getRecoveryStatus();
  if (r.status === 'fresh' && r.days === 0) return '';
  return `<div class="hm-card-recovery recovery-${r.status}">${r.status === 'fatigued' ? '⚠️' : r.status === 'moderate' ? '⚡' : '✓'} ${r.label} (${r.why ? esc(r.why) : r.days + '× this week'})</div>`;
}

// ── START ─────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  // Before init, so its events (the first page view, onboarding) are counted.
  analyticsStart();
  init();
  initSwipeNav();
  initPullToRefresh();
  // The tab highlight is placed by measurement, so re-place it when the bar resizes.
  window.addEventListener('resize', _moveNavPill);
});

// ── THE KEYBOARD IN THE STORE BUILD ──────────────────────────────────────
// The store build shrinks the page to sit above the keyboard (the Keyboard
// plugin, see native/capacitor.config.json), where the website lets the phone
// slide the page up instead. The tab bar and the floating buttons are fixed
// to the bottom of the page, so they rode up with it and took a third of what
// was left to type in. They step aside while the keyboard is up.
// The phone also stops scrolling the focused field into view there, so that
// is done here, once the page has its new height.
function _kbOpen() { document.documentElement.classList.add('kb-open'); }
function _kbClosed() { document.documentElement.classList.remove('kb-open'); }
function _kbShown() {
  setTimeout(() => {
    const el = document.activeElement;
    if (el && el.scrollIntoView && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) el.scrollIntoView({ block: 'nearest' });
  }, 300);
}
// A tab bar that stayed hidden would leave no way around the app, so it comes
// back on every sign the keyboard has gone, not only the first.
function _kbFocusLeft() {
  setTimeout(() => {
    const el = document.activeElement;
    if (!el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) _kbClosed();
  }, 400);
}
if (window.Capacitor) {
  window.addEventListener('keyboardWillShow', _kbOpen);
  window.addEventListener('keyboardDidShow', _kbShown);
  window.addEventListener('keyboardWillHide', _kbClosed);
  window.addEventListener('keyboardDidHide', _kbClosed);
  document.addEventListener('focusout', _kbFocusLeft);
}
