// Abyss docs site
// The page always scrolls vertically. On wide screens that vertical scroll
// slides the track sideways, so keys, links, screen readers and touch keep working.
//
// One smoothed scroll value (currentY) drives everything on wide screens, as on
// the Inkfish site this is modelled on: the track position, and on the first
// screen a scrubbed reveal (--intro, 0 to 1) that raises the black gradient,
// the info row and the bottom bar in step with your scrolling.

const root = document.documentElement;
const stage = document.getElementById('stage');
const track = document.getElementById('track');
const sticky = document.getElementById('stage-sticky');
const hero = document.getElementById('top');
const rulerTrack = document.getElementById('ruler-track');
const rulerMarker = document.getElementById('ruler-marker');
const percentEls = document.querySelectorAll('.js-percent');

const horizontalQuery = window.matchMedia('(min-width: 1024px) and (min-height: 600px)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const GLIDE = 0.085;         // smoothing: lower is slower and silkier
const START_HOLD = 0.75;     // screen widths of scrolling spent on the first screen
const INTRO_SHARE = 0.6;     // part of that over which the gradient, info and bar rise
const CUSTOMISE_HOLD = 0.6;  // screen heights of scrolling the Customise panel stays put

let horizontal = false;
let distance = 0;      // how far the track can travel, in px
let targetY = 0;       // scroll position inside the stage (where the visitor is)
let currentY = 0;      // smoothed version of targetY; everything draws from this
let current = 0;       // track x drawn now (derived from currentY)
let frame = null;
let stops = [];        // where each section starts, in the same units as position()
let ticks = [];
let holds = [];        // [{ at: x, len: px of scroll }]: places where the track pauses
let totalHold = 0;
let introLen = 1;
let introOn = false;
let markerDrag = null; // set while the [ Scroll ] marker is being dragged
let scrollAnim = null; // set while a link or snap is gliding the page
let lx = 0, ly = 0, ltx = 0, lty = 0, labelFrame = null; // cursor label position
let following = false; // [ Watch full preview ] is following the pointer
let returning = false; // ...or flying back to its place

// ---------------------------------------------------------------
// Layout
// ---------------------------------------------------------------

function trackX(el) {
  return el.getBoundingClientRect().left - track.getBoundingClientRect().left;
}

// Vertical scroll -> sideways position, with flat stretches where the track holds still
function xForY(y) {
  let rest = y;
  for (const h of holds) {
    if (rest <= h.at) break;
    if (rest <= h.at + h.len) return h.at;
    rest -= h.len;
  }
  return clamp(rest, 0, distance);
}

// Sideways position -> vertical scroll; lands at the start of a hold
function yForX(x) {
  let y = x;
  for (const h of holds) if (x > h.at) y += h.len;
  return y;
}

function maxScroll() {
  return Math.max(0, root.scrollHeight - window.innerHeight);
}

function maxY() {
  return horizontal ? distance + totalHold : maxScroll();
}

// Page scroll position that brings an element to the start of the view
function scrollFor(el) {
  if (horizontal) return stage.offsetTop + yForX(clamp(trackX(el), 0, distance));
  return el.getBoundingClientRect().top + window.scrollY;
}

// What the visitor sees: the track's x, or the page scroll
function position() {
  return horizontal ? current : window.scrollY;
}

function positionLimit() {
  return horizontal ? distance : maxScroll();
}

function measure() {
  horizontal = horizontalQuery.matches;
  root.classList.toggle('is-horizontal', horizontal);

  if (horizontal) {
    distance = Math.max(0, track.scrollWidth - window.innerWidth);
    const startLen = Math.round(window.innerWidth * START_HOLD);
    introLen = Math.max(1, startLen * INTRO_SHARE);
    holds = [{ at: 0, len: startLen }];
    const custom = document.getElementById('customise');
    if (custom) holds.push({ at: clamp(trackX(custom), 0, distance), len: Math.round(window.innerHeight * CUSTOMISE_HOLD) });
    totalHold = holds.reduce((sum, h) => sum + h.len, 0);
    stage.style.height = `${distance + totalHold + window.innerHeight}px`;
    targetY = currentY = clamp(window.scrollY - stage.offsetTop, 0, maxY());
  } else {
    distance = 0;
    holds = [];
    totalHold = 0;
    stage.style.height = '';
    track.style.transform = '';
    targetY = currentY = window.scrollY;
  }

  const limit = positionLimit();
  stops = [...track.querySelectorAll('.panel')].map(panel => ({
    pos: Math.min(horizontal ? clamp(trackX(panel), 0, distance) : scrollFor(panel), limit),
    panel,
  }));

  buildRuler();
  render();
}

// Draw everything from currentY
function render() {
  let intro;
  if (horizontal) {
    current = xForY(currentY);
    track.style.transform = `translate3d(${-current}px, 0, 0)`;
    intro = clamp(currentY / introLen, 0, 1);
  } else {
    intro = 1;
  }
  root.style.setProperty('--intro', intro.toFixed(4));

  const on = horizontal ? currentY > 4 : window.scrollY > 6;
  if (on !== introOn) {
    introOn = on;
    root.classList.toggle('is-scrolled', on);
    if (on) restFollower();
  }
  updateProgress();
  noteEnd();
}

function glide() {
  const diff = targetY - currentY;
  if (Math.abs(diff) < 0.3) {
    currentY = targetY;
    render();
    frame = null;
    return;
  }
  currentY += diff * GLIDE;
  render();
  frame = requestAnimationFrame(glide);
}

let lastY = 0;
let scrollDir = 1;

function onScroll() {
  const y = window.scrollY;
  if (y !== lastY) scrollDir = y > lastY ? 1 : -1;
  lastY = y;
  if (!horizontal) {
    render();
    return;
  }
  targetY = clamp(y - stage.offsetTop, 0, maxY());
  sticky.scrollLeft = 0;
  if (scrollAnim) return; // the glide sets currentY itself
  if (reducedMotion.matches) {
    currentY = targetY;
    render();
  } else if (!frame) {
    frame = requestAnimationFrame(glide);
  }
  scheduleSnap();
}

// ---------------------------------------------------------------
// Ruler and percentage
// ---------------------------------------------------------------

function buildRuler() {
  if (!rulerTrack) return;
  rulerTrack.querySelectorAll('.tick').forEach(t => t.remove());
  ticks = [];
  if (!horizontal) return;

  const limit = positionLimit() || 1;
  const majors = [0, ...stops.slice(1).map(s => s.pos / limit), 1];
  const minorCount = 44;
  const add = (pct, major) => {
    const t = document.createElement('span');
    t.className = major ? 'tick major' : 'tick';
    t.style.left = `${pct * 100}%`;
    rulerTrack.appendChild(t);
    ticks.push({ el: t, pct });
  };
  for (let i = 0; i <= minorCount; i++) {
    const pct = i / minorCount;
    if (majors.some(m => Math.abs(m - pct) < 0.5 / minorCount)) continue;
    add(pct, false);
  }
  majors.forEach(m => add(m, true));
}

const navLinks = [...document.querySelectorAll('.bar-nav a[href^="#"]')];
let lastSection = null;

function updateProgress() {
  const pos = position();
  const limit = positionLimit();
  const progress = limit > 0 ? clamp(pos / limit, 0, 1) : 0;
  const pct = String(Math.round(progress * 100)).padStart(2, '0');
  percentEls.forEach(el => { el.textContent = pct; });

  // Section in view: the last one whose start is within the leading third of the screen
  let section = stops[0] ? stops[0].panel : null;
  const lead = horizontal ? window.innerWidth * 0.35 : window.innerHeight * 0.35;
  stops.forEach(s => { if (pos + lead >= s.pos) section = s.panel; });

  if (section !== lastSection) {
    lastSection = section;
    navLinks.forEach(link => {
      const on = section && section.id === link.getAttribute('href').slice(1);
      if (on) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  }

  if (horizontal && rulerMarker) {
    const width = rulerTrack.clientWidth;
    const markerW = rulerMarker.offsetWidth;
    const x = Math.round((width - markerW) * progress);
    rulerMarker.style.setProperty('--marker-x', `${x}px`);
    ticks.forEach(t => {
      const tx = t.pct * width;
      t.el.classList.toggle('covered', tx > x - 8 && tx < x + markerW + 8);
    });
  }
}

// ---------------------------------------------------------------
// Eased glides for links, Back to start and snapping.
// On wide screens the glide runs on the smoothed value itself, and skips
// the Customise pause so a long jump is one continuous movement.
// ---------------------------------------------------------------

function easeInOut(t) {
  return t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2;
}

function stopScrollAnim() {
  if (scrollAnim) cancelAnimationFrame(scrollAnim.frame);
  scrollAnim = null;
}

// The Customise pause, folded out of the path a glide travels
function foldY(y) {
  if (holds.length < 2) return y;
  const s = yForX(holds[1].at);
  const len = holds[1].len;
  if (y <= s) return y;
  if (y <= s + len) return s;
  return y - len;
}

function unfoldY(f) {
  if (holds.length < 2) return f;
  const s = yForX(holds[1].at);
  return f <= s ? f : f + holds[1].len;
}

function glideTo(yDest, duration) {
  stopScrollAnim();
  if (frame) {
    cancelAnimationFrame(frame);
    frame = null;
  }
  const dest = clamp(yDest, 0, maxY());
  const from = currentY;
  if (reducedMotion.matches || Math.abs(dest - from) < 2) {
    window.scrollTo({ top: stage.offsetTop + dest, behavior: 'instant' });
    targetY = currentY = dest;
    render();
    return;
  }
  const f0 = foldY(from);
  const f1 = foldY(dest);
  const time = duration || clamp(600 + Math.abs(f1 - f0) * 0.04, 700, 1500);
  const start = performance.now();
  scrollAnim = {};
  const step = now => {
    const t = clamp((now - start) / time, 0, 1);
    const y = t < 1 ? unfoldY(f0 + (f1 - f0) * easeInOut(t)) : dest;
    targetY = currentY = y;
    window.scrollTo({ top: stage.offsetTop + y, behavior: 'instant' });
    render();
    if (t < 1 && scrollAnim) scrollAnim.frame = requestAnimationFrame(step);
    else scrollAnim = null;
  };
  scrollAnim.frame = requestAnimationFrame(step);
}

// Phones and tablets: plain eased page scroll
function animateScrollTo(top, duration) {
  stopScrollAnim();
  const from = window.scrollY;
  const to = clamp(top, 0, maxScroll());
  const span = Math.abs(to - from);
  if (span < 2) return;
  if (reducedMotion.matches) {
    window.scrollTo({ top: to, behavior: 'instant' });
    return;
  }
  const time = duration || clamp(450 + span * 0.12, 600, 1400);
  const start = performance.now();
  scrollAnim = {};
  const step = now => {
    const t = clamp((now - start) / time, 0, 1);
    window.scrollTo({ top: from + (to - from) * easeInOut(t), behavior: 'instant' });
    if (t < 1 && scrollAnim) scrollAnim.frame = requestAnimationFrame(step);
    else scrollAnim = null;
  };
  scrollAnim.frame = requestAnimationFrame(step);
}

['wheel', 'touchstart', 'mousedown'].forEach(type => {
  window.addEventListener(type, event => {
    if (type === 'mousedown' && event.target.closest('a, button')) return;
    stopScrollAnim();
  }, { passive: true });
});
window.addEventListener('keydown', event => {
  if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) stopScrollAnim();
});

function goTo(el, smooth = true) {
  if (horizontal) {
    const yDest = el === hero ? 0 : yForX(clamp(trackX(el), 0, distance));
    // Already showing this section: stay put
    if (el !== hero && Math.abs(xForY(yDest) - current) < 4) return;
    if (el === hero && currentY < 2) return;
    if (!smooth) {
      window.scrollTo({ top: stage.offsetTop + yDest, behavior: 'instant' });
      targetY = currentY = yDest;
      render();
    } else {
      glideTo(yDest);
    }
    return;
  }
  const top = el === hero ? 0 : scrollFor(el);
  if (Math.abs(top - window.scrollY) < 4) return;
  if (!smooth) window.scrollTo({ top, behavior: 'instant' });
  else animateScrollTo(top);
}

// Reel-style snapping around Customise and Install: stop between them
// and the page settles on one, in the direction you were going
let snapTimer = null;

function scheduleSnap() {
  clearTimeout(snapTimer);
  snapTimer = setTimeout(snapPanels, 160);
}

function snapPanels() {
  if (!horizontal || scrollAnim || markerDrag || holds.length < 2) return;
  const hold = holds[1];
  const y = targetY;
  const holdStart = yForX(hold.at);
  const holdEnd = holdStart + hold.len;
  const endY = maxY();
  if (y >= holdStart && y <= holdEnd) return;

  if (y < holdStart) {
    if (holdStart - y < window.innerWidth * 0.32) glideTo(holdStart + 2, 650);
    return;
  }

  if (y < endY - 2) {
    const progress = (y - holdEnd) / Math.max(1, endY - holdEnd);
    const toInstall = scrollDir > 0 ? progress > 0.12 : progress > 0.88;
    glideTo(toInstall ? endY : holdEnd - 2, 700);
  }
}

// ---------------------------------------------------------------
// Overscroll at the very end: no rubber-band stretch. Once you have
// rested on the last screen, a fresh scroll makes [ Back to start ]
// glitch: its letters scramble and resolve, with shifted slices.
// ---------------------------------------------------------------

const backToStart = document.getElementById('scroll-top');
const backText = backToStart.textContent;
backToStart.dataset.text = backText;
const GLITCH_CHARS = '#%&*+=<>/\\_~$@!?';
let endSince = 0;      // when the visitor arrived at the end
let lastWheelAt = 0;
let glitching = false;
let lastGlitch = 0;

function atEnd() {
  return horizontal ? targetY >= maxY() - 2 : window.scrollY >= maxScroll() - 2;
}

function noteEnd() {
  if (atEnd()) {
    if (!endSince) endSince = performance.now();
  } else {
    endSince = 0;
  }
}

function glitchBack() {
  if (glitching || reducedMotion.matches) return;
  glitching = true;
  lastGlitch = performance.now();
  backToStart.classList.add('is-glitching');
  const letters = [...backText];
  const slots = letters.map((ch, i) => (/[a-z]/i.test(ch) ? i : -1)).filter(i => i >= 0);
  const frames = 14;
  let n = 0;
  const tick = () => {
    n++;
    // Letters resolve left to right; those not yet resolved flicker
    const settled = Math.floor((n / frames) * slots.length);
    const out = letters.slice();
    slots.forEach((i, k) => {
      if (k >= settled && Math.random() < 0.7) out[i] = GLITCH_CHARS[Math.floor(Math.random() * GLITCH_CHARS.length)];
    });
    backToStart.textContent = out.join('');
    if (n < frames) {
      setTimeout(tick, 48);
    } else {
      backToStart.textContent = backText;
      backToStart.classList.remove('is-glitching');
      glitching = false;
    }
  };
  tick();
}

// One glitch per fresh push past the end, after resting there.
// Holding the push does not repeat it.
function overscrollIntent(fresh) {
  const now = performance.now();
  if (!fresh || !atEnd() || scrollAnim || !endSince || now - endSince < 450) return;
  glitchBack();
}

window.addEventListener('wheel', event => {
  const now = performance.now();
  const fresh = now - lastWheelAt > 280;
  lastWheelAt = now;
  if (event.deltaY > 0) overscrollIntent(fresh);
}, { passive: true });

let touchY = null;
let touchFresh = false;
window.addEventListener('touchstart', event => {
  touchY = event.touches[0].clientY;
  touchFresh = true;
}, { passive: true });
window.addEventListener('touchmove', event => {
  if (touchY === null) return;
  const y = event.touches[0].clientY;
  if (touchY - y > 24) {
    overscrollIntent(touchFresh);
    touchFresh = false;
    touchY = y;
  }
}, { passive: true });
window.addEventListener('touchend', () => { touchY = null; }, { passive: true });

// ---------------------------------------------------------------
// Moving around: links, focus, trackpads, arrow keys
// ---------------------------------------------------------------

document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link) return;
  const id = link.getAttribute('href').slice(1);
  const el = id ? document.getElementById(id) : hero;
  if (!el) return;
  event.preventDefault();
  closeMobileMenu();
  goTo(el);
  history.replaceState(null, '', id === 'top' ? location.pathname : `#${id}`);
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
});

// Keep the focused element on screen when tabbing through the track
track.addEventListener('focusin', event => {
  // A glide is already bringing it into view (links move focus to their section)
  if (!horizontal || scrollAnim) return;
  const el = event.target;
  const x = trackX(el);
  const w = el.getBoundingClientRect().width;
  const inView = x >= current - 1 && x + Math.min(w, window.innerWidth) <= current + window.innerWidth + 1;
  if (inView) return;
  const next = clamp(el.classList.contains('panel') ? x : x - window.innerWidth * 0.2, 0, distance);
  const y = yForX(next);
  window.scrollTo({ top: stage.offsetTop + y, behavior: 'instant' });
  targetY = currentY = y;
  render();
});

// Sideways trackpad swipes and shift+wheel move the track too
window.addEventListener('wheel', event => {
  if (!horizontal || event.ctrlKey) return;
  if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
  event.preventDefault();
  window.scrollBy(0, event.deltaX);
}, { passive: false });

document.addEventListener('keydown', event => {
  if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) overscrollIntent(!event.repeat);
  if (!horizontal || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  if (event.target.closest('input, textarea, select, pre, [contenteditable]')) return;
  event.preventDefault();
  window.scrollBy(0, (event.key === 'ArrowRight' ? 1 : -1) * window.innerWidth * 0.5);
});

window.addEventListener('scroll', onScroll, { passive: true });

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(measure, 120);
});
horizontalQuery.addEventListener('change', measure);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
window.addEventListener('load', () => {
  measure();
  if (location.hash) {
    const el = document.getElementById(location.hash.slice(1));
    if (el) goTo(el, false);
  }
});
measure();

// ---------------------------------------------------------------
// Hand-drawn feature sketches draw themselves in when reached
// ---------------------------------------------------------------

const drawables = document.querySelectorAll('#features .panel-head, #features .feature');
if (reducedMotion.matches || !('IntersectionObserver' in window)) {
  document.getElementById('features').classList.add('no-draw');
} else {
  const drawObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-drawn');
      drawObserver.unobserve(entry.target);
    });
  }, { threshold: 0.5 });
  drawables.forEach(el => drawObserver.observe(el));
}

// ---------------------------------------------------------------
// [ Watch full video ] follows the cursor anywhere on screen until the
// bottom bar comes up, then flies back to its place under the title.
// A decorative copy (#cursor-label) does the following, above everything;
// the real button stays in place for keyboards and screen readers.
// ---------------------------------------------------------------

const follower = document.querySelector('.hero-actions .video-facade');
const cursorLabel = document.getElementById('cursor-label');

function restPoint() {
  const r = follower.getBoundingClientRect();
  return { x: r.left, y: r.top };
}

function drawLabel() {
  cursorLabel.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;
}

function labelTick() {
  if (returning) {
    const p = restPoint();
    ltx = p.x;
    lty = p.y;
  }
  lx += (ltx - lx) * 0.16;
  ly += (lty - ly) * 0.16;
  drawLabel();
  if (Math.abs(ltx - lx) + Math.abs(lty - ly) > 0.5) {
    labelFrame = requestAnimationFrame(labelTick);
    return;
  }
  lx = ltx;
  ly = lty;
  drawLabel();
  labelFrame = null;
  if (returning) {
    returning = false;
    cursorLabel.classList.remove('is-on');
    hero.classList.remove('is-following');
  }
}

function kickLabel() {
  if (!labelFrame) labelFrame = requestAnimationFrame(labelTick);
}

function canFollow() {
  return finePointer.matches && !reducedMotion.matches &&
    !root.classList.contains('is-scrolled') && !videoDialog.open;
}

function startFollow() {
  following = true;
  returning = false;
  if (!cursorLabel.classList.contains('is-on')) {
    const p = restPoint();
    lx = p.x;
    ly = p.y;
    drawLabel();
  }
  cursorLabel.classList.add('is-on');
  hero.classList.add('is-following');
}

function restFollower() {
  if (!following) return;
  following = false;
  returning = true;
  kickLabel();
}

window.addEventListener('pointermove', event => {
  if (event.pointerType === 'touch') return;
  // Over the top bar's links it steps aside and waits at home
  if (!canFollow() || event.target.closest('.bar a, .bar button, .menu-panel')) {
    restFollower();
    return;
  }
  if (!following) startFollow();
  // Ride just below and to the right of the pointer, which stays visible
  ltx = event.clientX + 16;
  lty = event.clientY + 14;
  kickLabel();
}, { passive: true });

// While it follows, a click anywhere that is not a link or control opens the video
document.addEventListener('click', event => {
  if (!following) return;
  if (event.target.closest('a, button, input, select, textarea, summary, label')) return;
  follower.click();
});

// ---------------------------------------------------------------
// Drag the [ Scroll ] marker to scrub through the page.
// The page follows at once; the track and marker glide after it.
// ---------------------------------------------------------------

rulerMarker.addEventListener('pointerdown', event => {
  if (!horizontal || !root.classList.contains('is-scrolled')) return;
  event.preventDefault();
  rulerMarker.setPointerCapture(event.pointerId);
  markerDrag = { offset: event.clientX - rulerMarker.getBoundingClientRect().left };
  stopScrollAnim();
  clearTimeout(snapTimer);
  root.classList.add('is-dragging-marker');
});

rulerMarker.addEventListener('pointermove', event => {
  if (!markerDrag) return;
  const box = rulerTrack.getBoundingClientRect();
  const room = Math.max(1, box.width - rulerMarker.offsetWidth);
  const p = clamp((event.clientX - box.left - markerDrag.offset) / room, 0, 1);
  // Never drop back into the first screen's reveal, so the bottom bar stays up
  const y = Math.max(yForX(p * distance), introLen);
  window.scrollTo({ top: stage.offsetTop + y, behavior: 'instant' });
});

function endMarkerDrag() {
  if (!markerDrag) return;
  markerDrag = null;
  root.classList.remove('is-dragging-marker');
  scheduleSnap();
}

['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => {
  rulerMarker.addEventListener(type, endMarkerDrag);
});

// ---------------------------------------------------------------
// Mobile menu
// ---------------------------------------------------------------

const hamburger = document.getElementById('nav-hamburger');
const mobileMenu = document.getElementById('nav-mobile');
const mobileQuery = window.matchMedia('(max-width: 768px)');

function closeMobileMenu() {
  hamburger.setAttribute('aria-expanded', 'false');
  hamburger.textContent = '[ Menu ]';
  mobileMenu.classList.remove('open');
  mobileMenu.setAttribute('aria-hidden', 'true');
}

hamburger.addEventListener('click', () => {
  const isOpen = !mobileMenu.classList.contains('open');
  mobileMenu.classList.toggle('open', isOpen);
  hamburger.setAttribute('aria-expanded', String(isOpen));
  hamburger.textContent = isOpen ? '[ Close ]' : '[ Menu ]';
  mobileMenu.setAttribute('aria-hidden', String(!isOpen));
});

mobileQuery.addEventListener('change', event => { if (!event.matches) closeMobileMenu(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMobileMenu(); });

// ---------------------------------------------------------------
// Background video (muted loop of the YouTube demo)
// Loads after the page, never with reduced motion or data saver on.
// ---------------------------------------------------------------

const VIDEO_ID = 'CAjI7qgvJzo';
let bgPlayer = null;
let heroVisible = true;

function wantsBackgroundVideo() {
  const conn = navigator.connection;
  if (reducedMotion.matches) return false;
  if (conn && (conn.saveData || /2g/.test(conn.effectiveType || ''))) return false;
  return true;
}

function hideCaptions(player) {
  try {
    if (player.unloadModule) player.unloadModule('captions');
    if (player.setOption) player.setOption('captions', 'track', {});
  } catch (e) { /* captions module not loaded */ }
}

function loadBackgroundVideo() {
  if (!wantsBackgroundVideo()) return;
  window.onYouTubeIframeAPIReady = () => {
    bgPlayer = new YT.Player('bg-video-player', {
      host: 'https://www.youtube-nocookie.com',
      videoId: VIDEO_ID,
      playerVars: {
        autoplay: 1, mute: 1, controls: 0, loop: 1, playlist: VIDEO_ID, playsinline: 1,
        rel: 0, disablekb: 1, fs: 0, iv_load_policy: 3, modestbranding: 1, cc_load_policy: 0,
      },
      events: {
        onReady: e => {
          e.target.mute();
          hideCaptions(e.target);
          if (heroVisible) e.target.playVideo();
        },
        onApiChange: e => hideCaptions(e.target),
        // Show the video only while it plays, so YouTube's pause and end screens never appear
        onStateChange: e => {
          hero.classList.toggle('video-on', e.data === YT.PlayerState.PLAYING);
        },
      },
    });
  };
  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  tag.async = true;
  document.head.appendChild(tag);
}

const videoDialog = document.getElementById('video-dialog');
const videoFrame = document.getElementById('video-dialog-frame');

// Pause the loop when the hero is off screen
const heroObserver = new IntersectionObserver(entries => {
  heroVisible = entries[0].isIntersecting;
  if (!bgPlayer || !bgPlayer.playVideo) return;
  if (heroVisible && !videoDialog.open) bgPlayer.playVideo();
  else bgPlayer.pauseVideo();
}, { threshold: 0.05 });
heroObserver.observe(hero);

reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches && bgPlayer && bgPlayer.pauseVideo) bgPlayer.pauseVideo();
});

window.addEventListener('load', () => setTimeout(loadBackgroundVideo, 300));

// Fetch the gallery quietly after load, so long glides never stall on image decoding
window.addEventListener('load', () => {
  const warm = () => document.querySelectorAll('.gallery img[loading="lazy"]').forEach(img => { img.loading = 'eager'; });
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 3000 });
  else setTimeout(warm, 1500);
});

// ---------------------------------------------------------------
// Full demo video with sound, loaded only when asked for
// ---------------------------------------------------------------

document.querySelectorAll('.video-facade').forEach(button => {
  button.addEventListener('click', () => {
    const iframe = document.createElement('iframe');
    iframe.src = `https://www.youtube-nocookie.com/embed/${button.dataset.videoId}?autoplay=1&controls=1&rel=0&playsinline=1`;
    iframe.title = 'Abyss theme for Jellyfin, demo video';
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.allowFullscreen = true;
    videoFrame.replaceChildren(iframe);
    if (bgPlayer && bgPlayer.pauseVideo) bgPlayer.pauseVideo();
    restFollower();
    videoDialog.showModal();
  });
});

document.getElementById('video-close').addEventListener('click', () => videoDialog.close());
videoDialog.addEventListener('close', () => {
  videoFrame.replaceChildren();
  if (bgPlayer && bgPlayer.playVideo && heroVisible && wantsBackgroundVideo()) bgPlayer.playVideo();
});

// ---------------------------------------------------------------
// Copy button
// ---------------------------------------------------------------

document.querySelectorAll('.copy-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const pre = document.getElementById(btn.dataset.target);
    if (!pre) return;
    navigator.clipboard.writeText(pre.textContent.trim()).then(() => {
      btn.textContent = '[ Copied ]';
      setTimeout(() => { btn.textContent = '[ Copy ]'; }, 2000);
    }).catch(() => {
      btn.textContent = '[ Select and copy ]';
    });
  });
});

// ---------------------------------------------------------------
// Customiser: accent colour and radius re-tint the whole page
// ---------------------------------------------------------------

const swatches = document.querySelectorAll('.swatch');
const accentVal = document.querySelector('.accent-val');
const accentChannelVal = document.querySelector('.accent-channel-val');

swatches.forEach(swatch => {
  swatch.addEventListener('click', () => {
    const val = swatch.dataset.val;
    swatches.forEach(s => {
      s.classList.toggle('active', s === swatch);
      s.setAttribute('aria-pressed', String(s === swatch));
    });
    root.style.setProperty('--accent', val);
    if (accentVal) accentVal.textContent = val;
    if (accentChannelVal) accentChannelVal.textContent = val.replace(/,\s*/g, ' ');
  });
});

const slider = document.getElementById('radius-slider');
const radiusVal = document.querySelector('.radius-val');
const radiusDisplay = document.querySelector('.radius-display');
const stopButtons = document.querySelectorAll('.radius-stops button');
const SNAP_STOPS = [...stopButtons].map(b => Number(b.dataset.val));

function setRadius(val) {
  const px = `${val}px`;
  root.style.setProperty('--radius', px);
  if (radiusVal) radiusVal.textContent = px;
  if (radiusDisplay) radiusDisplay.textContent = px;
  slider.value = val;
  slider.setAttribute('aria-valuetext', px);
  slider.style.setProperty('--fill', `${(val / 24) * 100}%`);
  stopButtons.forEach(b => b.classList.toggle('active', Number(b.dataset.val) === val));
}

function snap(raw) {
  const near = SNAP_STOPS.find(stop => Math.abs(raw - stop) <= 1);
  return near === undefined ? raw : near;
}

if (slider) {
  slider.addEventListener('input', () => setRadius(snap(Number(slider.value))));
  stopButtons.forEach(b => b.addEventListener('click', () => setRadius(Number(b.dataset.val))));
  setRadius(Number(slider.value));
}

// ---------------------------------------------------------------
// Latest release and platform picker
// ---------------------------------------------------------------

const RELEASES = 'https://github.com/AumGupta/abyss-jellyfin/releases/latest';
const dlAssets = { win: null, lin: null };
const downloadBtn = document.getElementById('download-btn-active');
const downloadLabel = document.getElementById('download-label-active');
const installNote = document.getElementById('install-note-active');

function selectOS(os) {
  document.querySelectorAll('.os-card').forEach(card => {
    card.classList.toggle('active', card.dataset.os === os);
    card.setAttribute('aria-pressed', String(card.dataset.os === os));
  });

  const isWin = os === 'windows';
  const asset = isWin ? dlAssets.win : dlAssets.lin;
  const name = asset ? asset.name : (isWin ? 'abyss-setup.exe' : 'abyss-setup.sh');
  const platform = isWin ? 'Windows' : os === 'macos' ? 'macOS' : 'Linux';

  downloadBtn.href = asset ? asset.browser_download_url : RELEASES;
  downloadLabel.textContent = asset ? `Download ${asset.name}` : `Download for ${platform}`;
  installNote.innerHTML = isWin
    ? 'For Windows. Run it and sign in with a Jellyfin admin account.'
    : `For ${platform}. Run it with <code>sudo bash ${name}</code>`;
}

function guessOS() {
  const ua = navigator.userAgent;
  if (ua.includes('Win')) return 'windows';
  if (ua.includes('Mac')) return 'macos';
  return 'linux';
}

document.querySelectorAll('.os-card').forEach(card => {
  card.addEventListener('click', () => selectOS(card.dataset.os));
});

selectOS(guessOS());

(async () => {
  try {
    const res = await fetch('https://api.github.com/repos/AumGupta/abyss-jellyfin/releases/latest');
    if (!res.ok) return;
    const data = await res.json();
    const assets = data.assets || [];
    dlAssets.lin = assets.find(a => a.name.endsWith('.sh')) || null;
    dlAssets.win = assets.find(a => a.name.endsWith('.exe')) || null;
    if (data.tag_name) {
      document.querySelectorAll('[data-version]').forEach(el => { el.textContent = data.tag_name; });
    }
    const active = document.querySelector('.os-card.active');
    selectOS(active ? active.dataset.os : guessOS());
  } catch (e) { /* offline: the buttons keep pointing at the releases page */ }
})();