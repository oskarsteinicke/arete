// The pages search engines actually see.
//
// None of this is exercised by the app, so nothing else would notice it
// breaking: a malformed JSON-LD block is silently ignored by Google, and a
// sitemap entry pointing at a page that disowns itself just quietly wastes
// crawl budget. These are static checks over the shipped HTML.
const fs = require('fs'), path = require('path');
const { APP, createReporter } = require('./harness');

const read = f => fs.readFileSync(path.join(APP, f), 'utf8');
const ORIGIN = 'https://get-arete.com';

// A sitemap URL is served extensionless by Cloudflare Pages; map it back.
function fileFor(loc) {
  let p = loc.replace(ORIGIN, '').replace(/^\//, '');
  if (!p) return 'landing.html';          // "/" renders the landing page
  return /\.html$/.test(p) ? p : p + '.html';
}

module.exports = function () {
  const r = createReporter('seo');

  const sitemap = read('sitemap.xml');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);

  r.section('the sitemap points at pages that exist');
  {
    r.check('it lists something', locs.length > 0);
    for (const loc of locs) {
      const f = fileFor(loc);
      r.check(`${loc} -> ${f}`, fs.existsSync(path.join(APP, f)), '(404 in the sitemap)');
    }
  }

  // Listing a URL whose page names a different canonical asks Google to index
  // something the page itself says is not the real address.
  r.section('no listed page disowns its own URL');
  {
    for (const loc of locs) {
      const f = fileFor(loc);
      if (!fs.existsSync(path.join(APP, f))) continue;
      const m = read(f).match(/rel="canonical"\s+href="([^"]+)"/);
      if (!m) { r.check(`${f} has a canonical`, false, '(no canonical at all)'); continue; }
      const canon = m[1].replace(/\/$/, '');
      const want = loc.replace(/\/$/, '');
      r.check(`${f} canonical agrees with the sitemap`, canon === want,
        `(sitemap says ${want}, page says ${canon})`);
    }
  }

  r.section('every indexable page is describable');
  {
    for (const loc of locs) {
      const f = fileFor(loc);
      if (!fs.existsSync(path.join(APP, f))) continue;
      const src = read(f);
      const title = (src.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
      const desc = (src.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
      r.check(`${f} has a title`, title.length > 10 && title.length < 70, `(${title.length} chars)`);
      // The home page's title was the brand alone until 14 November 2026, when
      // the owner chose to have it say what the app is, so a search has
      // something to match. The brand still comes first.
      if (f === 'landing.html') r.check('the home page title leads with the brand and says what it is',
        /^Arete \| /.test(title) && /habit tracker/i.test(title) && /workout/i.test(title) && /nutrition/i.test(title), `(${title})`);
      r.check(`${f} has a description`, desc.length > 50, `(${desc.length} chars)`);
    }
  }

  // Malformed structured data is not an error anywhere — it is simply ignored,
  // so it can rot indefinitely without a symptom.
  r.section('structured data parses and says the right things');
  {
    let found = 0;
    for (const loc of locs) {
      const f = fileFor(loc);
      if (!fs.existsSync(path.join(APP, f))) continue;
      const blocks = [...read(f).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
      r.check(`${f} carries structured data`, blocks.length > 0, '(no rich result possible)');
      for (const b of blocks) {
        found++;
        let d = null;
        try { d = JSON.parse(b[1]); } catch (e) {
          r.check(`${f} JSON-LD parses`, false, `(${e.message})`);
          continue;
        }
        r.check(`${f} JSON-LD parses`, true);
        r.check(`${f} declares a type`, !!d['@type']);
        if (d.offers) {
          r.check(`${f} states it is free`, String(d.offers.price) === '0',
            `(price ${d.offers.price})`);
        }
      }
    }
    r.check('some structured data exists at all', found > 0);
  }

  // Arete has no reviews. Marking up a rating would be a Google structured-data
  // violation and a straightforward lie to anyone reading the search result.
  r.section('no invented review data');
  {
    for (const loc of locs) {
      const f = fileFor(loc);
      if (!fs.existsSync(path.join(APP, f))) continue;
      const src = read(f);
      r.check(`${f} claims no rating`, !/aggregateRating|"ratingValue"|"reviewCount"/.test(src),
        '(fabricated reviews)');
    }
  }

  // Pages that are reachable but not meant to be found have to say so
  // themselves. robots.txt Disallow would be the wrong tool: it blocks the
  // crawl, so the directive is never read and the URL lingers in the index.
  r.section('pages outside the sitemap refuse indexing');
  {
    const listed = new Set(locs.map(fileFor));
    const PUBLIC_BY_DESIGN = new Set(['privacy.html', 'index.html']);
    const pages = fs.readdirSync(APP).filter(f => f.endsWith('.html'));
    for (const f of pages) {
      if (listed.has(f) || PUBLIC_BY_DESIGN.has(f)) continue;
      const m = read(f).match(/<meta name="robots" content="([^"]*)"/);
      r.check(`${f} is noindex`, !!m && /noindex/.test(m[1]),
        '(reachable and indexable but not a page you meant to rank)');
    }
  }

  r.section('robots does not block the site');
  {
    const robots = read('robots.txt');
    r.check('references the sitemap', robots.includes('sitemap.xml'));
    r.check('does not disallow everything', !/Disallow:\s*\/\s*$/m.test(robots),
      '(whole site blocked from search)');
  }

  // The policy has to match the code. It previously said error reports exclude
  // your email — true of error reports, while a separate user_properties call
  // sent it on every launch.
  r.section('the privacy policy matches what the app actually sends');
  {
    const fs = require('fs'), path = require('path');
    const policy = read('privacy.html');
    const app = fs.readFileSync(path.join(APP, 'app.js'), 'utf8');
    const i = app.indexOf('Identify user in GA4');
    const block = i === -1 ? '' : app.slice(i, i + 900);

    const sendsEmail = /user_email|\.email/.test(block);
    r.check('the app sends no email to analytics', !sendsEmail, '(PII in the payload)');
    r.check('and the policy says so', /not<\/strong> send your email address|does <strong>not<\/strong> send/.test(policy),
      '(policy silent on what is sent)');
    r.check('the policy names the pseudonymous identifier',
      /pseudonymous account identifier/.test(policy),
      '(policy omits the identifier that is sent)');
  }

  // iOS terminates an app that touches the camera or photo library without a
  // usage description in Info.plist. Arete does both, from the meal scanner and
  // progress photos, so a missing key is a guaranteed crash rather than a
  // warning — and it is invisible until someone taps the button on a device.
  r.section('iOS declares why it wants the camera');
  {
    const fs = require('fs'), path = require('path');
    const plist = path.join(APP, 'native/ios/App/App/Info.plist');
    const src = fs.existsSync(plist) ? fs.readFileSync(plist, 'utf8') : '';
    r.check('Info.plist exists', src.length > 0);

    // Only require a key for a capability the web app actually uses.
    const web = ['diet.js', 'profile.js']
      .map(f => fs.readFileSync(path.join(APP, f), 'utf8')).join('');
    const usesCamera = /capture\s*=\s*"(environment|user)"/.test(web);
    const usesPhotos = /accept\s*=\s*"image\/\*"/.test(web);

    if (usesCamera) {
      r.check('NSCameraUsageDescription present', /NSCameraUsageDescription/.test(src),
        '(the app terminates when the camera is opened)');
    }
    if (usesPhotos) {
      r.check('NSPhotoLibraryUsageDescription present',
        /NSPhotoLibraryUsageDescription/.test(src),
        '(the app terminates when the picker is opened)');
    }
    // Apple rejects boilerplate; the string has to say what it is actually for.
    const strings = [...src.matchAll(/<key>NS\w*UsageDescription<\/key>\s*<string>([^<]*)<\/string>/g)]
      .map(m => m[1]);
    r.check('each reason is specific', strings.every(t => t.length > 40),
      `(${JSON.stringify(strings.filter(t => t.length <= 40))})`);
  }

  // iOS 27 traps in _UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption
  // and kills any app still on the pre-scene lifecycle. Capacitor's iOS template
  // ships exactly that, so the adoption here is hand-written and a regenerated
  // project would quietly drop it — and the symptom is the app dying at launch
  // on a real device, which nothing in the web test suite would otherwise see.
  r.section('the site publishes the website, not the repo');
  {
    const cfg = read('_config.yml');
    const list = key => ((cfg.match(new RegExp('^' + key + ':\\n((?:\\s+- .+\\n?)+)', 'm')) || [])[1] || '')
      .split('\n').map(l => l.replace(/^\s+- /, '').trim()).filter(Boolean);
    const ex = list('exclude'), inc = list('include');
    r.check('the store listings and app projects stay off it', ex.includes('native'));
    r.check('so do the tests and the Worker source', ex.includes('tests') && ex.includes('worker'));
    r.check('the app links file is served', inc.includes('.well-known') && fs.existsSync(path.join(APP, '.well-known/assetlinks.json')));
    const pages = fs.readdirSync(APP).filter(f => /\.html$/.test(f));
    r.check('no page is excluded', pages.every(p => !ex.includes(p)));
    r.check('and nothing a page loads is', pages.every(p => {
      const html = read(p);
      return ex.every(e => !new RegExp(`(?:src|href)=["']/?${e.replace(/\./g, '\\.')}(?:/|["'])`).test(html));
    }));
  }

  r.section('iOS adopts the scene lifecycle');
  {
    const fs = require('fs'), path = require('path');
    const IOS = path.join(APP, 'native/ios/App/App');
    const plist = path.join(IOS, 'Info.plist');
    const src = fs.existsSync(plist) ? fs.readFileSync(plist, 'utf8') : '';

    r.check('Info.plist declares a scene manifest',
      /<key>UIApplicationSceneManifest<\/key>/.test(src),
      '(the app is terminated at launch on iOS 27)');

    // The manifest alone launched the app into an empty black window: nothing
    // instantiated the storyboard into the scene. It has to name a delegate.
    const m = src.match(/<key>UISceneDelegateClassName<\/key>\s*<string>([^<]*)<\/string>/);
    r.check('the manifest names a scene delegate', !!m,
      '(app launches to a black screen)');

    // $(PRODUCT_MODULE_NAME).SceneDelegate -> SceneDelegate.swift
    const cls = m ? m[1].split('.').pop() : '';
    r.check(`${cls || 'the delegate'} exists as a source file`,
      !!cls && fs.existsSync(path.join(IOS, cls + '.swift')),
      '(Info.plist points at a class that is not in the project)');

    // Xcode compiles what the pbxproj lists, not what is on disk. A file added
    // to the folder but not the build phase is simply absent at runtime, and
    // the manifest then names a class that does not exist.
    const pbx = path.join(APP, 'native/ios/App/App.xcodeproj/project.pbxproj');
    const proj = fs.existsSync(pbx) ? fs.readFileSync(pbx, 'utf8') : '';
    r.check(`${cls || 'the delegate'} is in the build phase`,
      !!cls && new RegExp(`${cls}\\.swift in Sources`).test(proj),
      '(on disk but never compiled)');

    // Xcode 27 refuses to build anything below 15.0.
    const targets = [...proj.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([\d.]+);/g)]
      .map(x => parseFloat(x[1]));
    r.check('deployment target builds on current Xcode',
      targets.length > 0 && targets.every(t => t >= 15),
      `(${JSON.stringify(targets.filter(t => t < 15))} below the 15.0 minimum)`);
  }

  // A broken image on the landing page is invisible from the app and from
  // every test that loads the app — it only shows to a first-time visitor.
  r.section('every image the landing page shows exists');
  {
    const html = read('landing.html');
    const srcs = [...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map(m => m[1].split('?')[0])
      .filter(src => !/^https?:|^data:/.test(src));
    const missing = srcs.filter(src => !fs.existsSync(path.join(APP, src)));
    r.check(`${srcs.length} images, all present`, missing.length === 0, `(${missing.join(', ')})`);
  }

  // The landing page under the brand standard (October 2026).
  r.section('the landing page keeps what it has to');
  {
    const html = read('landing.html');
    const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
    r.check('faceless: no name, school, sport, city or country',
      !/Oskar|Steinicke|Saint Joseph|\bSJU\b|soccer|football|Philadelphia|Philly|Denmark|Danish|D1|college athlete/i.test(html));
    r.check('no em dashes in the copy', !/\u2014/.test(text));
    const starts = [...html.matchAll(/<a[^>]+href="\/"[^>]*>/g)].map(m => m[0]);
    r.check('every Start free and Open app link still marks the visitor for the app',
      starts.length >= 3 && starts.every(a => /localStorage\.setItem\('hvi_from_landing','1'\)/.test(a)), `(${starts.length} links)`);
    r.check('analytics are unchanged', /gtag\/js\?id=G-4NQYVJR5S2/.test(html) && /gtag\('config', 'G-4NQYVJR5S2'\)/.test(html));
    r.check('the brand palette comes from the app\'s tokens', /href="\/tokens\.css/.test(html));
    r.check('Inter with the optical-size axis, swapping', /family=Inter:opsz,wght@14\.\.32,100\.\.900&display=swap/.test(html));
    const og = (html.match(/property="og:image" content="https:\/\/get-arete\.com\/([^"]+)"/) || [])[1];
    r.check('the share image exists', !!og && fs.existsSync(path.join(APP, og)), `(${og})`);
    r.check('large card for X', /name="twitter:card" content="summary_large_image"/.test(html));
    const vid = (html.match(/<video[^>]*>/) || [''])[0];
    r.check('the hero video autoplays muted, loops inline and loads only metadata',
      ['autoplay', 'muted', 'loop', 'playsinline', 'preload="metadata"'].every(a => vid.includes(a)));
    r.check('and has a size, so it cannot shift the layout', /width="\d+"/.test(vid) && /height="\d+"/.test(vid) && /aspect-ratio:\s*9\s*\/\s*16/.test(html));
    r.check('its poster exists', fs.existsSync(path.join(APP, 'assets/arete_hero_poster.jpg')));
    // The page pointed at a clip that was never added, so every visitor got
    // the poster and two 404s for months. Whatever it points at has to exist.
    const media = [...html.matchAll(/<source[^>]+src="\/([^"?]+)/g)].map(m => m[1])
      .concat([...html.matchAll(/poster="\/([^"?]+)/g)].map(m => m[1]), [...html.matchAll(/rel="preload" as="image" href="\/([^"?]+)/g)].map(m => m[1]));
    const missing = media.filter(f => !fs.existsSync(path.join(APP, f)));
    r.check('every video, poster and preload it points at exists', media.length >= 3 && missing.length === 0, `(${missing.join(', ') || media.length})`);
    const clip = (html.match(/<source[^>]+src="\/([^"?]+\.mp4)"/) || [])[1];
    r.check('the clip is an MP4, small enough for a landing page', !!clip && fs.existsSync(path.join(APP, clip)) && fs.statSync(path.join(APP, clip)).size < 3e6, `(${clip})`);
    r.check('the preloaded poster is the one the video shows', (html.match(/rel="preload" as="image" href="([^"]+)"/) || [])[1] === (vid.match(/poster="([^"]+)"/) || [])[1]);
    // The video never starts under reduced motion, so only its poster shows.
    r.check('reduced motion gets the poster only', /prefers-reduced-motion: reduce\)'\)\.matches\) \{ still\(\); return; \}/.test(html) && /function still\(\) \{ v\.removeAttribute\('autoplay'\)/.test(html));
    r.check('the heading reads as two sentences, whatever the animation does', /id="hero-title" aria-label="Everyone wants to change\. Almost nobody tracks it\."/.test(html));
  }

  // The page animates as it scrolls (October 2026). Every animation starts
  // from a hidden or empty state, so the risk is a visitor who never gets the
  // animation (reduced motion, no JavaScript, a script error) being left with
  // a blank card. The finished state has to be the page's default.
  r.section('the landing page animates without hiding anything for good');
  {
    const html = read('landing.html');
    r.check('motion is switched on only with JavaScript and without reduced motion',
      /className = 'js' \+ \(\(window\.matchMedia && matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches\) \|\| !\('IntersectionObserver' in window\) \? '' : ' motion'\)/.test(html));
    const css = (html.match(/<style>([\s\S]*?)<\/style>/) || ['', ''])[1]
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, '');
    const hides = /opacity:\s*0\s*[;}]|visibility:\s*hidden|translateY\(105%\)|scale\(0\)|scaleX\(0\)|color:\s*transparent|stroke-dashoffset:\s*1\b/;
    // Elements that only exist once the script has built them, or that are
    // meant to be invisible until the script shows them for a moment.
    const scriptOnly = /^\.(tn|odo-col\.lead|typing)\b/;
    const unguarded = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter(([, , body]) => hides.test(body))
      .flatMap(([, sel]) => sel.split(',').map(s => s.trim()))
      .filter(sel => !sel.startsWith('.motion ') && !scriptOnly.test(sel) && !sel.startsWith('@media'));
    r.check('every hidden starting state is behind .motion', unguarded.length === 0, `(${unguarded.join(' | ')})`);
    r.check('a script error drops back to the finished page', /catch \(err\) \{[\s\S]{0,120}root\.classList\.remove\('motion'\)/.test(html));
    const demos = [...html.matchAll(/<div class="demo [^"]*"[^>]*>/g)].map(m => m[0]);
    r.check('each demo card is described for screen readers', demos.length === 5 && demos.every(d => /role="img"/.test(d) && /aria-label="[^"]{20,}"/.test(d)), `(${demos.length} cards)`);
    r.check('the headline is not split into letters any more', !/className = 'rc'|\.split\(''\)\.forEach\(function \(ch\) \{ w\.appendChild/.test(html));
  }

  // The page advertised a $7.99 Premium plan with a 7-day trial while the
  // paywall was switched off and nothing could be bought — contradicting its
  // own structured data, which said free. The page and the product have to
  // agree on the price.
  r.section('the landing page does not sell a plan that does not exist');
  {
    const premium = fs.readFileSync(path.join(APP, 'premium.js'), 'utf8');
    const paywallOn = /let PAYWALL_ENABLED\s*=\s*true/.test(premium);
    const html = read('landing.html');
    const sells = html.match(/\$\d+\.\d{2}|free trial|\/mo\b|\/yr\b|per month/i);
    if (!paywallOn) {
      r.check('no price is advertised while everything is free', !sells,
        `(page says "${sells && sells[0]}")`);
    } else {
      r.check('paywall is on, so a price may be shown', true);
    }
  }

  // Live on the App Store since 2026-11-30. The landing page points iPhone
  // visitors there. The challenge page does not yet: the App Store version
  // (1.0, build 1) predates the weekly challenge, so a visitor sent there
  // could not join it. Add it to that page once 1.0.1 is out.
  r.section('the iPhone app is linked from the landing page');
  {
    const html = read('landing.html');
    const ID = '6835275964';
    r.check('Safari on iPhone offers the app', html.includes(`<meta name="apple-itunes-app" content="app-id=${ID}">`));
    const links = html.match(/https:\/\/apps\.apple\.com\/[^"]+/g) || [];
    r.check('in the hero and at the end, to this app and no other', links.length === 2 && links.every(u => u === `https://apps.apple.com/app/id${ID}`), links.join(' '));
    r.check('no imitation of Apple\'s badge or logo', !/Download on the App Store||apple-logo/i.test(html));
    const ch = read('challenge.html');
    // Drop this check when 1.0.1 (with weekly.js) is live on the App Store
    r.check('the challenge page keeps people on the web app until the iPhone app has the challenge',
      !/apple-itunes-app|apps\.apple\.com/.test(ch));
  }

  return r.finish();
};
