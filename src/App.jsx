import { useState, useEffect, useLayoutEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Nav }         from './components/Nav';
import { Lightbox }    from './components/Lightbox';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HomePage }    from './pages/HomePage';
import { MenuPage }    from './pages/MenuPage';
import { BlogPage }    from './pages/BlogPage';
import { ArticlePage } from './pages/ArticlePage';
import { GalleryPage } from './pages/GalleryPage';
import { OrderPage }   from './pages/OrderPage';
import { StatusPage }  from './pages/StatusPage';
import { routeFromPath, pathForRoute } from './utils/routes';
import { api } from './utils/api';
import { removeStored } from './utils/storage';
import { markChunkLoaded, shouldReloadForChunkFailure } from './utils/chunkReload';
import { metadataForRoute } from './data/routeMetadata';

// Split out of the initial bundle. Everything above is on the path a first-time
// visitor actually walks (home → menu/blog/gallery → order); everything below
// is either staff-only or a detour, and together it was 42% of the JS every
// visitor downloaded before seeing a single pizza:
//
//   slices  ~35 KB gz — the community wall, one nav click off the landing path
//   studio  ~17 KB gz — the share-card canvas generator, which has no UI entry
//                       point at all (see CLAUDE.md, Routing)
//   admin   ~13 KB gz — the order board and the nights archive, staff-only
//
// These are named exports, so each import is mapped onto `default` — `lazy()`
// resolves the default export and nothing else.
//
// The failure path matters more here than the happy one: a chunk that fails to
// download is poisoned for the rest of the session, since React.lazy caches the
// rejection and re-throws it on every later render. `shouldReloadForChunkFailure`
// in utils/chunkReload.js carries the reasoning and the loop guard.
const lazyPage = (load, name) =>
  lazy(() =>
    load().then(
      (m) => {
        markChunkLoaded();
        return { default: m[name] };
      },
      (err) => {
        if (shouldReloadForChunkFailure()) window.location.reload();
        throw err;
      },
    ),
  );

const StudioPage        = lazyPage(() => import('./pages/StudioPage'), 'StudioPage');
const SlicesPage        = lazyPage(() => import('./pages/SlicesPage'), 'SlicesPage');
const AdminPage         = lazyPage(() => import('./pages/AdminPage'), 'AdminPage');
const NightsArchivePage = lazyPage(() => import('./pages/NightsArchivePage'), 'NightsArchivePage');

gsap.registerPlugin(ScrollTrigger);

const TRANSITION_MS = 260;

// Where the app starts is whatever the address bar says. An unrecognised path
// falls back to home and gets rewritten to '/' on mount, so a typo'd or dead
// link doesn't leave a lie in the URL bar.
const readRoute = () => routeFromPath(window.location.pathname) || { page: 'home', article: null };

// Called once per committed swap. The pathname check keeps a re-navigation to
// the address we're already at from stacking a duplicate Back entry.
function writeHistory(page, article, mode) {
  if (mode === 'none') return;
  const url = pathForRoute(page, article);
  if (mode === 'replace') window.history.replaceState(null, '', url);
  else if (url !== window.location.pathname) window.history.pushState(null, '', url);
}

export default function App() {
  const [page,    setPage]    = useState(() => readRoute().page);
  const [article, setArticle] = useState(() => readRoute().article);
  const [lbPhotos, setLbPhotos] = useState([]);
  const [lbIndex,  setLbIndex]  = useState(0);
  const [lbOpen,   setLbOpen]   = useState(false);
  const [lbCaptions, setLbCaptions] = useState(null);
  const [lbAltTexts, setLbAltTexts] = useState(null);
  // Bumped in the same batch as the page swap purely so the rise below always
  // gets a commit to hang off — navigating to the page that's already mounted
  // (article → same article) changes no other state, and a layout effect that
  // never runs would strand the wrapper at opacity 0.
  const [navTick, setNavTick] = useState(0);
  const pending = useRef({});
  const navTimer = useRef(null);
  const navRaf = useRef(null);
  const refreshTimer = useRef(null);
  // Separate from refreshTimer because the ScrollTrigger re-measure is now
  // scheduled alongside the style-clear rather than chained behind it.
  const scrollRefreshTimer = useRef(null);
  // Non-null between "nav() asked for the new page" and "the rise started":
  // holds the transition string the rise should use. Also keeps nav()'s
  // in-flight guard true across that gap, which navTimer/navRaf don't cover.
  const riseTransition = useRef(null);
  // The transition (old page slides up/out, new page rises in) is driven
  // imperatively on this wrapper node. Routing it through state instead would
  // re-render the whole mounted page three times per switch (out/enter/in) —
  // a visible cost on phones when tapping between pages quickly.
  const wrapRef = useRef(null);
  // Mirrors the committed page for nav()'s guards. Synced in an effect, not
  // during render — React can replay or discard render work (StrictMode,
  // concurrent features), and a discarded render must not leak into the ref.
  // A *layout* effect, so it lands in the same phase that clears
  // riseTransition below: a passive effect flushes in a later task, leaving a
  // window where the swap is no longer "requested" but pageNow still names the
  // page we just left — and a tap in that window takes the reverse-fade
  // shortcut, which reveals the new page without navigating anywhere.
  const pageNow = useRef(page);
  const articleNow = useRef(article);
  useLayoutEffect(() => { pageNow.current = page; articleNow.current = article; }, [page, article]);

  // Is a staff session signed in? Ordering moved behind the admin login, so
  // this decides whether the nav shows Order Now at all and what /order
  // renders — which makes it App state rather than any one page's.
  //
  // `null` means "not known yet", and the distinction matters: false is a
  // claim, and painting the public treatment on an admin's screen only to
  // swap it out a moment later is worse than showing nothing for that moment.
  // Nav renders no CTA while it's null; OrderPage holds its reserved space.
  //
  // One check for the whole app: the admin board, the community wall and the
  // order page each used to ask independently.
  const [isAdmin, setIsAdmin] = useState(null);
  useEffect(() => {
    let cancelled = false;
    api('/api/login')
      .then((d) => { if (!cancelled) setIsAdmin(Boolean(d.authenticated)); })
      // A check that fails reads as signed-out. It only drives what the UI
      // offers; every write is gated server-side no matter what this says.
      .catch(() => { if (!cancelled) setIsAdmin(false); });
    return () => { cancelled = true; };
  }, []);

  // The URL replaced pp_page2 as the restore mechanism. The old key is cleared
  // once so a returning visitor isn't carrying dead state around forever.
  useEffect(() => {
    removeStored('pp_page2');
    // Every page scrolls itself to top on mount, so letting the browser also
    // restore a remembered offset on Back just makes the two fight.
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    // Canonicalise: '/menuu' rendered home, so the bar should say '/' too.
    const canonical = pathForRoute(page, article);
    if (canonical !== window.location.pathname) {
      window.history.replaceState(null, '', canonical + window.location.search);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The tab title doubles as the label on each history entry. Skipped on the
  // admin board: useBoardTitle owns the title there, and it only rewrites
  // on a count change, so clobbering it here could leave the wrong title up
  // until the next new order.
  useEffect(() => {
    if (page === 'admin') return;
    const metadata = metadataForRoute(page, article);
    document.title = metadata.title;
    const setContent = (selector, value) => document.querySelector(selector)?.setAttribute('content', value);
    setContent('meta[name="description"]', metadata.description);
    setContent('meta[property="og:title"]', metadata.title);
    setContent('meta[property="og:description"]', metadata.description);
    setContent('meta[property="og:type"]', metadata.type);
    setContent('meta[property="og:url"]', metadata.canonical);
    setContent('meta[property="og:image"]', metadata.image);
    setContent('meta[name="twitter:title"]', metadata.title);
    setContent('meta[name="twitter:description"]', metadata.description);
    setContent('meta[name="twitter:image"]', metadata.image);
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', metadata.canonical);
  }, [page, article]);

  // Second half of nav()'s swap: the new page is now committed to the DOM
  // (that's what a layout effect guarantees — it runs after React's mutation
  // pass, before the browser paints), parked 18px low and invisible, so the
  // rise can start. This used to be a flushSync() inside nav() forcing the
  // commit early; a layout effect gets the same ordering without opting the
  // update out of concurrent rendering.
  useLayoutEffect(() => {
    const transition = riseTransition.current;
    const el = wrapRef.current;
    // Locals own what this run scheduled, so the teardown below can release
    // every allocation unconditionally. The refs mirror them because nav() has
    // to cancel the same set when a navigation interrupts one mid-flight —
    // that happens on a tap, with no re-render to drive this effect's cleanup.
    let raf = 0;
    let settleTimer = 0;
    let scrollTimer = 0;
    if (transition && el) {
      riseTransition.current = null;
      // Two frames so the parked position is painted before the transition to
      // it is armed — one frame can coalesce the two and skip the rise.
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => {
          el.style.transition = transition;
          el.style.opacity = '1';
          el.style.transform = 'none';
          raf = 0;
          navRaf.current = null;
        });
        navRaf.current = raf;
      });
      navRaf.current = raf;
      // Clear the inline styles as soon as the rise settles: while a transform
      // (or will-change: transform) is active the wrapper is a containing block
      // for position:fixed descendants, e.g. the order page's bottom bar.
      settleTimer = setTimeout(() => {
        el.style.willChange = '';
        el.style.transition = '';
        el.style.opacity = '';
        el.style.transform = '';
        settleTimer = 0;
        refreshTimer.current = null;
      }, TRANSITION_MS + 150);
      refreshTimer.current = settleTimer;
      // The new page mounted while the wrapper was translated 18px, so its
      // ScrollTriggers measured offset start positions. Re-measure — but only
      // after the entrance reveal tweens finish (~0.3s max delay + 0.85s
      // duration): refresh() forces a full layout pass, and running it
      // mid-tween causes a visible hitch on phones. The interim 18px error in
      // trigger starts is imperceptible. Scheduled flat rather than nested in
      // the settle timer above so both ids stay cancellable from one place.
      scrollTimer = setTimeout(() => {
        ScrollTrigger.refresh();
        scrollTimer = 0;
        scrollRefreshTimer.current = null;
      }, TRANSITION_MS + 150 + 1100);
      scrollRefreshTimer.current = scrollTimer;
    }
    // Release everything if another nav lands (this effect re-runs) or App
    // unmounts, so a stale rise can't fire against a wrapper that moved on.
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(settleTimer);
      clearTimeout(scrollTimer);
      navRaf.current = null;
      refreshTimer.current = null;
      scrollRefreshTimer.current = null;
    };
  }, [navTick]);

  // `opts.history` decides what the address bar does once the swap commits:
  //   'push'    (default) — a normal navigation, adds a Back entry
  //   'replace' — a redirect the visitor shouldn't have to Back through
  //   'none'    — we're *responding* to Back/Forward; the entry already exists
  const nav = useCallback((newPage, newArticle = null, opts = {}) => {
    const historyMode = opts.history || 'push';
    const el = wrapRef.current;
    // Swap already asked for but not yet committed: `page` state is the new
    // page even though pageNow (synced in a passive effect) still reads the
    // old one, so the reverse-the-fade shortcut below can't trust pageNow here.
    const swapRequested = riseTransition.current !== null;
    const inFlight = navTimer.current !== null || navRaf.current !== null || swapRequested;
    // Re-tapping the current (or already-pending) page shouldn't replay the
    // whole unmount/mount cycle — just head back to the top. Not when we're
    // answering a popstate, though: following the skip link's `#main` fires
    // one too, and scrolling to the top would undo the jump it just made. An
    // article only counts as the same page when it's the same article.
    const target = inFlight ? pending.current : { page: pageNow.current, article: articleNow.current };
    if (newPage === target.page && (!newArticle || newArticle.id === target.article?.id)) {
      if (!inFlight && historyMode !== 'none') window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    // Null every ref as it's cancelled. The early returns below (reverse-fade,
    // reduced motion) leave without bumping navTick, so the layout effect's
    // cleanup — the only other place these get released — never runs. A ref
    // left holding a dead timer id keeps inFlight true forever, and the guard
    // above then matches every later tap on pending.current.page and silently
    // drops it: that page becomes unreachable until you visit another one.
    if (navTimer.current) clearTimeout(navTimer.current);
    navTimer.current = null;
    if (navRaf.current) cancelAnimationFrame(navRaf.current);
    navRaf.current = null;
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    if (scrollRefreshTimer.current) clearTimeout(scrollRefreshTimer.current);
    scrollRefreshTimer.current = null;
    // Drop any rise the previous nav() had queued but that hasn't committed
    // yet — otherwise it fires on top of the fade-out being set up below.
    riseTransition.current = null;
    // Reduced motion: swap instantly. The CSS reduced-motion block forces
    // transition-duration to ~0 (!important beats inline styles), so the fade
    // choreography below would just blank the page for the whole 260ms timeout.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // Clear any leftovers from a fade that was in flight when the
      // preference flipped — otherwise the wrapper could stay at opacity 0.
      el.style.willChange = '';
      el.style.transition = '';
      el.style.opacity = '';
      el.style.transform = '';
      if (newArticle) setArticle(newArticle);
      setPage(newPage);
      writeHistory(newPage, newArticle, historyMode);
      return;
    }
    const transition = `opacity ${TRANSITION_MS}ms ease, transform ${TRANSITION_MS}ms ease`;
    // Tapping back to the still-rendered page mid-fade-out: reverse the fade
    // in place rather than completing a swap to the same page (which would
    // replay the whole out/in for nothing).
    if (inFlight && !swapRequested && !newArticle && newPage === pageNow.current) {
      el.style.transition = transition;
      el.style.opacity = '1';
      el.style.transform = 'none';
      refreshTimer.current = setTimeout(() => {
        el.style.willChange = '';
        el.style.transition = '';
        el.style.opacity = '';
        el.style.transform = '';
        refreshTimer.current = null;
      }, TRANSITION_MS + 150);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      // Usually a no-op: the fade being cancelled hadn't touched the URL. But
      // if it was started by Back, the browser had already moved the address,
      // and staying put has to put it back.
      writeHistory(newPage, null, historyMode);
      return;
    }
    // Promote the wrapper to its own layer for the whole out→in sequence so the
    // compositor isn't re-rasterizing the page at each phase; cleared on settle.
    el.style.willChange = 'opacity, transform';
    el.style.transition = transition;
    el.style.opacity = '0';
    el.style.transform = 'translateY(-14px)';
    pending.current = { page: newPage, article: newArticle, history: historyMode };
    navTimer.current = setTimeout(() => {
      // Park the (invisible) wrapper below its resting spot before the swap…
      el.style.transition = 'none';
      el.style.transform = 'translateY(18px)';
      // …and ask for the new page. The rise is picked up by the layout effect
      // above, which runs once React has actually committed it to the DOM.
      riseTransition.current = transition;
      if (pending.current.article) setArticle(pending.current.article);
      setPage(pending.current.page);
      setNavTick((n) => n + 1);
      // The URL moves with the swap rather than with the tap. Tapping back to
      // the page you're leaving mid-fade cancels this timer and takes the
      // reverse-fade path above, which never navigated — so pushing at the tap
      // would leave the bar pointing at a page that was never shown.
      writeHistory(pending.current.page, pending.current.article, pending.current.history);
      navTimer.current = null;
    }, TRANSITION_MS);
  }, []);

  // Back/Forward: the browser has already moved the entry, so re-run the same
  // transition with the history write suppressed.
  useEffect(() => {
    const onPopState = () => {
      // The lightbox is App state, not page state, so it would otherwise stay
      // open over whatever page Back lands on.
      setLbOpen(false);
      const { page: p, article: a } = readRoute();
      nav(p, a, { history: 'none' });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [nav]);

  const openArticle  = useCallback((post) => nav('article', post), [nav]);
  // `captions` is optional — only the community wall passes one.
  const openLightbox = useCallback((photos, index, captions = null, altTexts = null) => {
    setLbPhotos(photos); setLbIndex(index); setLbCaptions(captions); setLbAltTexts(altTexts); setLbOpen(true);
  }, []);
  const lbPrev = useCallback(() => setLbIndex((i) => (i - 1 + lbPhotos.length) % lbPhotos.length), [lbPhotos]);
  const lbNext = useCallback(() => setLbIndex((i) => (i + 1) % lbPhotos.length), [lbPhotos]);

  const pageProps = { nav, openArticle, openLightbox };

  return (
    <>
      {/* First thing in the tab order: a keyboard user shouldn't have to walk
          the whole nav on every page. Visible only while focused. */}
      <a className="skip-link" href="#main">Skip to content</a>
      <Nav page={page} nav={nav} isAdmin={isAdmin} />

      {/* Transition styles are applied imperatively in nav() — no style prop,
          so React re-renders never clobber them. tabIndex lets the skip link
          move focus here, which a plain <main> can't receive. */}
      <main id="main" tabIndex={-1} ref={wrapRef}>
        {/* Keyed by what's actually rendered — page alone would keep a crashed
            article's boundary in place when you open the next article, since
            `page` never leaves 'article'. */}
        {/* The escape hatch is a real document navigation, not nav('home').
            React.lazy memoizes its import promise *including the rejection*
            (verified against React 19.2.8: the loader is called once and every
            later render re-throws the cached error). A client-side hop to home
            would clear this boundary but leave the failed module poisoned, so
            tapping that route again would crash again for the rest of the
            session. Reloading rebuilds the module registry — and fetches the
            current deploy, which is usually what fixed it.

            The usual cause is a chunk from a superseded deploy: its hashed
            filename is gone, so the import 404s until the page reloads. */}
        <ErrorBoundary
          key={`${page}:${article?.id ?? ''}`}
          onGoHome={() => window.location.assign(pathForRoute('home'))}
        >
        {/* Suspense sits inside the boundary so a chunk that fails to download
            (deploy mid-session, flaky network) surfaces as the crash page
            rather than an unhandled rejection. Recovery has to be a reload —
            see the note on onGoHome below. The fallback reserves height for
            the same reason .order-gate does: a zero-height fallback would
            collapse the page under the footer for the length of the fetch. */}
        <Suspense fallback={<div className="route-loading" aria-busy="true" />}>
        {page === 'home'    && <HomePage    {...pageProps} />}
        {page === 'menu'    && <MenuPage    nav={nav} isAdmin={isAdmin} />}
        {page === 'blog'    && <BlogPage    nav={nav} openArticle={openArticle} />}
        {page === 'article' && <ArticlePage article={article} nav={nav} />}
        {page === 'gallery' && <GalleryPage nav={nav} openLightbox={openLightbox} />}
        {page === 'studio'  && <StudioPage  nav={nav} />}
        {page === 'order'   && <OrderPage   nav={nav} isAdmin={isAdmin} />}
        {page === 'status'  && <StatusPage  nav={nav} isAdmin={isAdmin} />}
        {page === 'slices'  && <SlicesPage  nav={nav} openLightbox={openLightbox} isAdmin={isAdmin} />}
        {/* The board owns its own login form, so it's the one place that can
            change the answer mid-session — it reports back rather than
            leaving the nav a page-load behind. */}
        {page === 'admin'   && <AdminPage   nav={nav} onAuthChange={setIsAdmin} />}
        {page === 'nights'  && <NightsArchivePage nav={nav} />}
        </Suspense>
        </ErrorBoundary>
      </main>

      {lbOpen && (
        <Lightbox
          photos={lbPhotos}
          captions={lbCaptions}
          altTexts={lbAltTexts}
          index={lbIndex}
          onClose={() => setLbOpen(false)}
          onPrev={lbPrev}
          onNext={lbNext}
        />
      )}
    </>
  );
}
