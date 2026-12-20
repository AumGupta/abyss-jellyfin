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
const PANE_SCALE = 0.5;      // the video pane's starting size, as a share of the screen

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
let pointer = null;     // last pointer position, to know if it is still over the video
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

// The percentage lines up with the version on the first screen's info row
function placePercent() {
  const version = document.querySelector('.hero-meta [data-version]');
  const row = version && version.closest('dd');
  if (!row) return;
  const box = row.getBoundingClientRect();
  root.style.setProperty('--pct-top', `${Math.round(box.top + box.height / 2)}px`);
  root.style.setProperty('--pct-size', getComputedStyle(row).fontSize);
}

// On wide screens [ Back to start ] lives in the bar, in the percentage's
// spot, and takes over from it at the very end; otherwise it sits in the footer.
const footHome = document.querySelector('.install-foot');
const bar = document.getElementById('nav');
let isEnd = false;

function placeBackToStart() {
  const btn = document.getElementById('scroll-top');
  if (!btn || !bar || !footHome) return;
  const parent = horizontal ? bar : footHome;
  if (btn.parentElement !== parent) parent.appendChild(btn);
}

function setEnd(on) {
  if (on === isEnd) return;
  isEnd = on;
  root.classList.toggle('is-end', on);
  // Arriving at the end, it glitches in as it replaces the percentage
  if (on && typeof glitchBack === 'function') setTimeout(glitchBack, 60);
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
    placePane();
    placePercent();
    placeBackToStart();
    stage.style.height = `${distance + totalHold + window.innerHeight}px`;
    targetY = currentY = clamp(window.scrollY - stage.offsetTop, 0, maxY());
  } else {
    distance = 0;
    placeBackToStart();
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

// Where the video pane sits before it grows: right side, between the top bar
// and the info row, clear of the title. The whole frame is scaled, not cropped.
function placePane() {
  const bar = document.getElementById('nav');
  const meta = hero.querySelector('.hero-meta');
  const title = document.getElementById('hero-title');
  const w = hero.clientWidth;
  const h = hero.clientHeight;
  const pad = parseFloat(getComputedStyle(bar).paddingLeft) || 20;
  const top = bar.offsetHeight + 14;
  const bottom = meta.offsetTop - 18;
  const heroLeft = hero.getBoundingClientRect().left;
  const textRight = Math.max(
    title.getBoundingClientRect().right,
    ...[...hero.querySelectorAll('.hero-actions > *')].map(el => el.getBoundingClientRect().right)
  ) - heroLeft;

  let scale = PANE_SCALE;
  scale = Math.min(scale, (bottom - top) / h);             // fits between bar and info row
  scale = Math.min(scale, (w - pad - textRight - 48) / w); // stays clear of the title
  scale = clamp(scale, 0.25, 1);

  const x = w - pad - w * scale;
  const y = Math.max(top, (top + bottom) / 2 - (h * scale) / 2);
  root.style.setProperty('--pane-x', `${Math.round(x)}px`);
  root.style.setProperty('--pane-y', `${Math.round(y)}px`);
  root.style.setProperty('--pane-s', scale.toFixed(4));

  // How far [ Download ] pushes [ Watch full preview ] once it is in
  const dl = hero.querySelector('.hero-download');
  const gap = parseFloat(getComputedStyle(dl.parentElement).columnGap) || 32;
  root.style.setProperty('--dl-shift', `${Math.round(dl.offsetWidth + gap)}px`);
}

function overVideo(p) {
  if (!p) return false;
  const r = hero.querySelector('.hero-media').getBoundingClientRect();
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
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
  }
  if (following && !overVideo(pointer)) restFollower();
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

  // Every tick sits on one even grid, like a ruler. The tick nearest each
  // section start (and both ends) is drawn long.
  const limit = positionLimit() || 1;
  const count = 44;
  const majors = new Set([0, count, ...stops.slice(1).map(st => Math.round((st.pos / limit) * count))]);
  for (let i = 0; i <= count; i++) {
    const t = document.createElement('span');
    t.className = majors.has(i) ? 'tick major' : 'tick';
    t.style.left = `${(i / count) * 100}%`;
    rulerTrack.appendChild(t);
    ticks.push({ el: t, pct: i / count });
  }
}

const navLinks = [...document.querySelectorAll('.bar-nav a[href^="#"]')];
let lastSection = null;

function updateProgress() {
  const pos = position();
  const limit = positionLimit();
  const progress = limit > 0 ? clamp(pos / limit, 0, 1) : 0;
  const pct = String(Math.round(progress * 100)).padStart(2, '0');
  percentEls.forEach(el => { el.textContent = pct; });
  setEnd(horizontal && progress >= 0.995);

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

const drawables = document.querySelectorAll('#features .panel-head, #features .feature, .sketch-logo');
if (reducedMotion.matches || !('IntersectionObserver' in window)) {
  document.getElementById('features').classList.add('no-draw');
  document.querySelector('.sketch-logo').classList.add('no-draw');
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

// Hovering a sketch, or the circled "only", draws it again
function redraw(el) {
  el.classList.toggle('redraw');
}
document.querySelectorAll('#features .feature').forEach(el => {
  el.addEventListener('mouseenter', () => { if (el.classList.contains('is-drawn')) redraw(el); });
});
const onlyWord = document.querySelector('.only');
onlyWord.addEventListener('mouseenter', () => { if (root.classList.contains('is-ready')) redraw(onlyWord); });

// ---------------------------------------------------------------
// [ Watch full preview ] follows the cursor while it is over the video,
// and flies back to its place under the title when it leaves.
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
  // Slow and soft both ways: it drifts after the pointer and floats home
  const ease = returning ? 0.045 : 0.07;
  lx += (ltx - lx) * ease;
  ly += (lty - ly) * ease;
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
  return finePointer.matches && !reducedMotion.matches && !videoDialog.open;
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
  pointer = { x: event.clientX, y: event.clientY };
  // Only over the video; over links, buttons or the top bar it waits at home
  const blocked = event.target.closest('a, button:not(.video-facade), .bar, .menu-panel, .ruler');
  if (!canFollow() || blocked || !overVideo(pointer)) {
    restFollower();
    return;
  }
  if (!following) startFollow();
  // Ride just below and to the right of the pointer, which stays visible
  ltx = event.clientX + 16;
  lty = event.clientY + 14;
  kickLabel();
}, { passive: true });

// ---------------------------------------------------------------
// The same chase for the screenshot captions and [ Copy ]: over a screen
// its caption drifts after the pointer, staying inside that screen; moving
// on to the next one sends the last caption home while the new one follows.
// These move the real label with a transform, measured from where it sits.
// ---------------------------------------------------------------

class Chaser {
  constructor(label, zone) {
    this.label = label;
    this.zone = zone;
    this.dx = 0;
    this.dy = 0;
    this.active = false;
    this.frame = null;
  }

  target() {
    if (!this.active || !pointer) return { x: 0, y: 0 };
    const l = this.label.getBoundingClientRect();
    const z = this.zone.getBoundingClientRect();
    const homeX = l.left - this.dx;
    const homeY = l.top - this.dy;
    // Just below and right of the pointer, kept inside the zone
    const x = clamp(pointer.x + 16, z.left + 6, z.right - l.width - 6);
    const y = clamp(pointer.y + 14, z.top + 6, z.bottom - l.height - 6);
    return { x: x - homeX, y: y - homeY };
  }

  tick() {
    const t = this.target();
    const ease = this.active ? 0.07 : 0.045;
    this.dx += (t.x - this.dx) * ease;
    this.dy += (t.y - this.dy) * ease;
    const settled = Math.abs(t.x - this.dx) + Math.abs(t.y - this.dy) < 0.4;
    if (settled && !this.active) {
      this.dx = 0;
      this.dy = 0;
      this.zone.classList.remove('is-chasing');
    }
    this.place(this.dx, this.dy);
    // Keeps running while following, so it tracks the page as it scrolls
    this.frame = settled && !this.active ? null : requestAnimationFrame(() => this.tick());
  }

  // Captions move by margin, not transform: a transform would put the
  // caption on its own layer and its inverting tag would stop working
  place(x, y) {
    const st = this.label.style;
    if (this.label.tagName === 'FIGCAPTION') {
      st.marginLeft = x ? `${x}px` : '';
      st.marginBottom = y ? `${-y}px` : '';
    } else {
      st.transform = x || y ? `translate3d(${x}px, ${y}px, 0)` : '';
    }
  }

  follow() {
    this.active = true;
    this.zone.classList.add('is-chasing');
    if (!this.frame) this.frame = requestAnimationFrame(() => this.tick());
  }

  release() {
    this.active = false;
    if (!this.frame) this.frame = requestAnimationFrame(() => this.tick());
  }
}

const chasers = [];
document.querySelectorAll('#preview .shot').forEach(shot => {
  const cap = shot.querySelector('figcaption');
  if (cap) chasers.push(new Chaser(cap, shot));
});
const codeBlock = document.querySelector('#customise .code-block');
const copyButton = codeBlock && codeBlock.querySelector('.copy-btn');
if (codeBlock && copyButton) chasers.push(new Chaser(copyButton, codeBlock));
let chasing = null;

function updateChase(el) {
  let next = null;
  if (el && pointer && finePointer.matches && !reducedMotion.matches && !videoDialog.open) {
    next = chasers.find(c => c.zone.contains(el)) || null;
    // Over the button itself, or other controls, the label waits at home
    if (next && el.closest('a, button')) next = null;
  }
  if (next === chasing) return;
  if (chasing) chasing.release();
  chasing = next;
  if (chasing) chasing.follow();
}

window.addEventListener('pointermove', event => {
  if (event.pointerType === 'touch') return;
  updateChase(event.target);
}, { passive: true });

// When the page scrolls under a still pointer, check what is under it now
window.addEventListener('wheel', () => {
  if (!pointer) return;
  requestAnimationFrame(() => updateChase(document.elementFromPoint(pointer.x, pointer.y)));
}, { passive: true });

document.documentElement.addEventListener('pointerleave', () => updateChase(null));

// While [ Copy ] follows, a plain click in the code copies (a drag still selects text)
if (codeBlock && copyButton) {
  codeBlock.addEventListener('click', event => {
    if (chasing === null || chasing.zone !== codeBlock || event.target.closest('button')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    copyButton.click();
  });
}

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

let bgRevealTimer = null;

function loadBackgroundVideo() {
  if (!wantsBackgroundVideo()) return;
  window.onYouTubeIframeAPIReady = () => {
    bgPlayer = new YT.Player('bg-video-player', {
      host: 'https://www.youtube-nocookie.com',
      videoId: VIDEO_ID,
      playerVars: {
        autoplay: 1, mute: 1, controls: 0, playsinline: 1,
        rel: 0, disablekb: 1, fs: 0, iv_load_policy: 3, modestbranding: 1, cc_load_policy: 0,
      },
      events: {
        onReady: e => {
          e.target.mute();
          hideCaptions(e.target);
          if (heroVisible) e.target.playVideo();
        },
        onApiChange: e => hideCaptions(e.target),
        // Show the video only once it has played a few seconds (YouTube's
        // title shows at the start) and hide it the moment it stops, so its
        // title, pause and end screens never appear. It loops by seeking back
        // to the start rather than reloading, which would flash the title again.
        onStateChange: e => {
          clearTimeout(bgRevealTimer);
          if (e.data === YT.PlayerState.PLAYING) {
            bgRevealTimer = setTimeout(() => hero.classList.add('video-on'), 3500);
          } else if (e.data !== YT.PlayerState.BUFFERING) {
            hero.classList.remove('video-on');
          }
          if (e.data === YT.PlayerState.ENDED) {
            e.target.seekTo(0, true);
            e.target.playVideo();
          }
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

// Plays on YouTube (so it counts as a view, since the visitor starts it) with
// YouTube's own controls hidden through its official controls=0 setting.
// Our control bar sits below the video, never on top of it.
const playerStage = document.querySelector('.video-stage');
const playBtn = document.getElementById('player-play');
const muteBtn = document.getElementById('player-mute');
const fullBtn = document.getElementById('player-full');
const seekTrack = document.getElementById('player-track');
const seekFill = document.getElementById('player-fill');
const timeNow = document.getElementById('player-time');
const timeDur = document.getElementById('player-dur');
let fullPlayer = null;
let progressTimer = null;

function withYouTube(ready) {
  if (window.YT && window.YT.Player) {
    ready();
    return;
  }
  const previous = window.onYouTubeIframeAPIReady;
  window.onYouTubeIframeAPIReady = () => {
    if (previous) previous();
    ready();
  };
  if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    document.head.appendChild(tag);
  }
}

function clock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function showProgress() {
  if (!fullPlayer || !fullPlayer.getDuration) return;
  const dur = fullPlayer.getDuration() || 0;
  const now = primed ? fullPlayer.getCurrentTime() || 0 : 0;
  const pct = dur ? (now / dur) * 100 : 0;
  seekFill.style.width = `${pct}%`;
  seekTrack.setAttribute('aria-valuenow', String(Math.round(pct)));
  timeNow.textContent = clock(now);
  timeDur.textContent = clock(dur);
}

// The full preview starts muted and hidden for a few seconds while YouTube
// shows its title, then jumps back to the start, turns the sound on and
// appears. After that it is visible only while it plays.
let primed = false;      // the hidden first seconds are over
let userMuted = false;   // the visitor's own mute choice
let primeTimer = null;
let fullEnded = false;

function setLive(on, state = '') {
  videoFrame.classList.toggle('is-live', on);
  videoFrame.dataset.state = state;
}

function openFullPreview(videoId) {
  if (bgPlayer && bgPlayer.pauseVideo) bgPlayer.pauseVideo();
  restFollower();
  primed = false;
  userMuted = false;
  fullEnded = false;
  clearTimeout(primeTimer);
  primeTimer = null;
  videoFrame.innerHTML = '<div id="full-player"></div>';
  setLive(false, '[ Loading ]');
  playBtn.textContent = '[ Pause ]';
  muteBtn.textContent = '[ Mute ]';
  videoDialog.showModal();
  // focus the video itself, so no link opens with a focus ring
  videoFrame.setAttribute('tabindex', '-1');
  videoFrame.focus({ preventScroll: true });
  expandPlayer();
  withYouTube(() => {
    fullPlayer = new YT.Player('full-player', {
      host: 'https://www.youtube-nocookie.com',
      videoId,
      playerVars: { autoplay: 1, mute: 1, controls: 0, rel: 0, playsinline: 1, iv_load_policy: 3, fs: 0, disablekb: 1, cc_load_policy: 0 },
      events: {
        onReady: e => {
          e.target.mute();
          e.target.playVideo();
          showProgress();
          progressTimer = setInterval(showProgress, 250);
        },
        onStateChange: e => {
          const S = YT.PlayerState;
          const p = e.target;
          playBtn.textContent = e.data === S.PLAYING || !primed ? '[ Pause ]' : '[ Play ]';
          if (!primed) {
            if (e.data === S.PLAYING && !primeTimer) {
              primeTimer = setTimeout(() => {
                primed = true;
                p.seekTo(0, true);
                if (!userMuted) p.unMute();
                setLive(true);
              }, 3200);
            }
            return;
          }
          fullEnded = e.data === S.ENDED;
          if (e.data === S.PLAYING) setLive(true);
          else if (e.data === S.PAUSED) setLive(false, '[ Paused ]');
          else if (fullEnded) setLive(false, '[ Play again ]');
        },
      },
    });
  });
}

function togglePlay() {
  if (!fullPlayer || !fullPlayer.getPlayerState || !primed) return;
  if (fullEnded) {
    fullPlayer.seekTo(0, true);
    fullPlayer.playVideo();
  } else if (fullPlayer.getPlayerState() === YT.PlayerState.PLAYING) {
    fullPlayer.pauseVideo();
  } else {
    fullPlayer.playVideo();
  }
}

// A click on the video itself plays or pauses it, like a plain video
videoFrame.addEventListener('click', togglePlay);

// [ View on YouTube ] opens the video at the current moment and pauses it here
document.getElementById('video-youtube').addEventListener('click', event => {
  const link = event.currentTarget;
  const t = primed && fullPlayer && fullPlayer.getCurrentTime ? Math.floor(fullPlayer.getCurrentTime()) : 0;
  link.href = `https://www.youtube.com/watch?v=${VIDEO_ID}${t ? `&t=${t}s` : ''}`;
  if (fullPlayer && fullPlayer.pauseVideo && primed) fullPlayer.pauseVideo();
});

document.querySelectorAll('.video-facade').forEach(button => {
  button.addEventListener('click', () => openFullPreview(button.dataset.videoId));
});

playBtn.addEventListener('click', togglePlay);

muteBtn.addEventListener('click', () => {
  if (!fullPlayer || !fullPlayer.isMuted) return;
  userMuted = !userMuted;
  muteBtn.textContent = userMuted ? '[ Unmute ]' : '[ Mute ]';
  // While the first hidden seconds run it stays muted; the choice applies after
  if (!primed) return;
  if (userMuted) fullPlayer.mute();
  else fullPlayer.unMute();
});

// The label says what a click will do
document.addEventListener('fullscreenchange', () => {
  fullBtn.textContent = document.fullscreenElement ? '[ Exit full screen ]' : '[ Full screen ]';
});

fullBtn.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (playerStage.requestFullscreen) playerStage.requestFullscreen().catch(() => {});
});

function seekTo(clientX) {
  if (!fullPlayer || !fullPlayer.getDuration || !primed) return;
  const box = seekTrack.getBoundingClientRect();
  const p = clamp((clientX - box.left) / box.width, 0, 1);
  fullPlayer.seekTo(p * fullPlayer.getDuration(), true);
  showProgress();
}

seekTrack.addEventListener('pointerdown', event => {
  seekTrack.setPointerCapture(event.pointerId);
  seekTo(event.clientX);
  const move = e => seekTo(e.clientX);
  seekTrack.addEventListener('pointermove', move);
  seekTrack.addEventListener('pointerup', () => seekTrack.removeEventListener('pointermove', move), { once: true });
});

seekTrack.addEventListener('keydown', event => {
  if (!fullPlayer || !fullPlayer.getCurrentTime || !primed) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  fullPlayer.seekTo(fullPlayer.getCurrentTime() + (event.key === 'ArrowRight' ? 5 : -5), true);
  showProgress();
});

document.getElementById('video-close').addEventListener('click', () => collapsePlayer());

// ---------------------------------------------------------------
// The player grows out of the home screen video and shrinks back into it
// ---------------------------------------------------------------

const heroMedia = hero.querySelector('.hero-media');
const EXPAND = { duration: 750, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' };
const POSTER_RATIO = 2857 / 1800;
let collapsing = false;

// The transform that lays the player's still frame exactly over the video
// pane on the home screen, or null when the pane is off screen
function paneTransform() {
  const p = heroMedia.getBoundingClientRect();
  if (p.right <= 0 || p.left >= window.innerWidth || p.bottom <= 0 || p.top >= window.innerHeight) return null;
  const f = videoFrame.getBoundingClientRect();
  if (!f.width || !f.height) return null;
  // where the still sits inside the player (contained, centred)
  let w = f.width;
  let h = w / POSTER_RATIO;
  if (h > f.height) {
    h = f.height;
    w = h * POSTER_RATIO;
  }
  const s = p.width / w;
  // scale about the frame's top left, then move the still onto the pane
  const tx = p.left - f.left - ((f.width - w) / 2) * s;
  const ty = p.top - f.top - ((f.height - h) / 2) * s;
  return `translate(${tx}px, ${ty}px) scale(${s})`;
}

function fadeChrome(show, timing) {
  videoDialog.querySelectorAll('.video-close, .video-youtube, .player-bar').forEach(el => {
    el.animate(show
      ? [{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }]
      : [{ opacity: 1 }, { opacity: 0, offset: 0.3 }, { opacity: 0 }], { ...timing, fill: show ? 'none' : 'forwards' });
  });
}

function expandPlayer() {
  if (reducedMotion.matches || !videoDialog.animate) return;
  const from = paneTransform();
  if (!from) return;
  videoFrame.animate([{ transform: from }, { transform: 'none' }], EXPAND);
  videoDialog.animate([{ backgroundColor: 'rgba(0, 0, 0, 0)' }, { backgroundColor: '#000' }], EXPAND);
  fadeChrome(true, EXPAND);
}

function collapsePlayer() {
  if (!videoDialog.open || collapsing) return;
  const to = !reducedMotion.matches && videoDialog.animate && !document.fullscreenElement ? paneTransform() : null;
  if (!to) {
    videoDialog.close();
    return;
  }
  collapsing = true;
  videoFrame.classList.remove('is-live');
  const timing = { ...EXPAND, duration: 620, fill: 'forwards' };
  const anim = videoFrame.animate([{ transform: 'none' }, { transform: to }], timing);
  const bg = videoDialog.animate([{ backgroundColor: '#000' }, { backgroundColor: 'rgba(0, 0, 0, 0)' }], timing);
  fadeChrome(false, timing);
  anim.onfinish = () => {
    videoDialog.close();
    anim.cancel();
    bg.cancel();
    videoDialog.querySelectorAll('.video-close, .video-youtube, .player-bar').forEach(el => el.getAnimations().forEach(a => a.cancel()));
    collapsing = false;
  };
}

// Esc shrinks it back too
videoDialog.addEventListener('cancel', event => {
  event.preventDefault();
  collapsePlayer();
});

// Parallax: over the home screen video the picture drifts gently against
// the pointer and eases back to rest when it leaves
let par = { x: 0, y: 0, tx: 0, ty: 0, z: 1, tz: 1 };
let parFrame = null;

function parTick() {
  par.x += (par.tx - par.x) * 0.08;
  par.y += (par.ty - par.y) * 0.08;
  par.z += (par.tz - par.z) * 0.08;
  heroMedia.style.setProperty('--px', `${par.x.toFixed(2)}px`);
  heroMedia.style.setProperty('--py', `${par.y.toFixed(2)}px`);
  heroMedia.style.setProperty('--pz', par.z.toFixed(4));
  const moving = Math.abs(par.tx - par.x) + Math.abs(par.ty - par.y) + Math.abs(par.tz - par.z) * 100 > 0.05;
  parFrame = moving ? requestAnimationFrame(parTick) : null;
}

window.addEventListener('pointermove', event => {
  if (event.pointerType === 'touch' || !horizontal || reducedMotion.matches) return;
  const b = heroMedia.getBoundingClientRect();
  const inside = event.clientX >= b.left && event.clientX <= b.right && event.clientY >= b.top && event.clientY <= b.bottom;
  if (inside) {
    const nx = (event.clientX - b.left) / b.width - 0.5;
    const ny = (event.clientY - b.top) / b.height - 0.5;
    // the frame is scaled down at first, so move in its own units
    const unit = b.width / heroMedia.offsetWidth;
    par.tx = (-nx * 28) / unit;
    par.ty = (-ny * 18) / unit;
    par.tz = 1.045;
  } else {
    par.tx = 0;
    par.ty = 0;
    par.tz = 1;
  }
  if (!parFrame) parFrame = requestAnimationFrame(parTick);
}, { passive: true });

// Phones and tablets: the video is its own block, so a tap on it opens the full preview
hero.querySelector('.hero-media').addEventListener('click', () => {
  if (!horizontal && !videoDialog.open) follower.click();
});

videoDialog.addEventListener('close', () => {
  clearInterval(progressTimer);
  clearTimeout(primeTimer);
  primeTimer = null;
  if (fullPlayer && fullPlayer.destroy) fullPlayer.destroy();
  fullPlayer = null;
  videoFrame.replaceChildren();
  if (document.fullscreenElement) document.exitFullscreen();
  if (bgPlayer && bgPlayer.playVideo && heroVisible && wantsBackgroundVideo()) bgPlayer.playVideo();
});

// ---------------------------------------------------------------
// Entry loader: the percentage follows real loading (the page, fonts,
// the first image), then the logo flies from the centre to the top bar
// ---------------------------------------------------------------

const loader = document.getElementById('loader');
const loaderPct = document.getElementById('loader-pct');
const loaderMark = document.getElementById('loader-mark');

function finishLoader() {
  measure();
  const barLogo = document.querySelector('.bar-logo');
  root.classList.add('is-handing-off');
  root.classList.remove('is-loading');
  loader.classList.add('is-leaving');

  const done = () => {
    root.classList.remove('is-handing-off');
    root.classList.add('is-ready');
    loader.remove();
  };
  if (reducedMotion.matches) {
    done();
    return;
  }
  const from = loaderMark.getBoundingClientRect();
  const to = barLogo.getBoundingClientRect();
  const scale = to.width / from.width;
  loaderMark.style.transition = 'transform 0.95s cubic-bezier(0.16, 1, 0.3, 1)';
  loaderMark.style.transform = `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scale})`;
  let finished = false;
  const once = () => {
    if (finished) return;
    finished = true;
    done();
  };
  loaderMark.addEventListener('transitionend', once, { once: true });
  setTimeout(once, 1300);
}

(function runLoader() {
  if (!root.classList.contains('is-loading') || !loader) {
    root.classList.add('is-ready');
    return;
  }
  let goal = 10;
  let shown = 0;
  const reach = v => { goal = Math.max(goal, v); };
  if (document.readyState !== 'loading') reach(30);
  else document.addEventListener('DOMContentLoaded', () => reach(30));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => reach(60));
  const poster = hero.querySelector('.hero-poster img');
  if (poster.complete) reach(85);
  else {
    poster.addEventListener('load', () => reach(85));
    poster.addEventListener('error', () => reach(85));
  }
  if (document.readyState === 'complete') reach(100);
  else window.addEventListener('load', () => reach(100));
  setTimeout(() => reach(100), 6000); // never keep anyone waiting longer than this

  const tick = () => {
    shown = Math.min(goal, shown + Math.max(0.6, (goal - shown) * 0.12));
    loaderPct.textContent = String(Math.floor(shown)).padStart(2, '0');
    if (shown >= 100) {
      setTimeout(finishLoader, 180);
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();

// ---------------------------------------------------------------
// FAQ: opening slides the bottom divider down to reveal the answer,
// closing slides it back up
// ---------------------------------------------------------------

document.querySelectorAll('.install-details').forEach(details => {
  const summary = details.querySelector('summary');
  const body = details.querySelector('.install-details-body');
  if (!summary || !body) return;
  let anim = null;
  summary.addEventListener('click', event => {
    if (reducedMotion.matches || !body.animate) return;
    event.preventDefault();
    if (anim) anim.cancel();
    const opening = !details.open;
    if (opening) details.open = true;
    const full = body.scrollHeight;
    const from = opening ? 0 : body.getBoundingClientRect().height;
    const to = opening ? full : 0;
    anim = body.animate(
      [{ height: `${from}px`, opacity: opening ? 0 : 1 }, { height: `${to}px`, opacity: opening ? 1 : 0 }],
      { duration: 520, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' },
    );
    anim.onfinish = () => {
      anim = null;
      if (!opening) details.open = false;
    };
  });
});

// The video, the swatches and the sliders stay out of the Tab order and
// never show a focus ring; they still work with the mouse and touch
document.querySelectorAll('.video-facade, .player-track, .swatch, .radius-slider, .radius-stops button')
  .forEach(el => el.setAttribute('tabindex', '-1'));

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

// Set on the Customise panel, not the page, so the choice stays on this screen
const customisePanel = document.getElementById('customise');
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
    customisePanel.style.setProperty('--accent', val);
    if (accentVal) accentVal.textContent = val;
    if (accentChannelVal) accentChannelVal.textContent = val.replace(/,\s*/g, ' ');
  });
});

const slider = document.getElementById('radius-slider');
const radiusVal = document.querySelector('.radius-val');
const radiusDisplay = document.querySelector('.radius-display');
const stopButtons = document.querySelectorAll('.radius-stops button');
const SNAP_STOPS = [...stopButtons].map(b => Number(b.dataset.val));

// Shows a radius value everywhere except the slider's own position
function applyRadius(val) {
  const px = `${val}px`;
  customisePanel.style.setProperty('--radius', px);
  if (radiusVal) radiusVal.textContent = px;
  if (radiusDisplay) radiusDisplay.textContent = px;
  slider.setAttribute('aria-valuetext', px);
  stopButtons.forEach(b => b.classList.toggle('active', Number(b.dataset.val) === val));
}

// Puts the thumb at any point, fractions included, while it glides
function placeThumb(v) {
  slider.value = v;
  slider.style.setProperty('--f', String(v / 24));
}

function setRadius(val) {
  applyRadius(val);
  placeThumb(val);
}

function snap(raw) {
  const near = SNAP_STOPS.find(stop => Math.abs(raw - stop) <= 1);
  return near === undefined ? raw : near;
}

// Dragging, like the scroll marker: the thumb lags a little behind the
// pointer and glides after it, is pulled onto the presets near them, and
// settles on a whole value when let go.
let thumbAt = 12;
let thumbTarget = 12;
let thumbFrame = null;
let dragging = false;

function valueAt(clientX) {
  const box = slider.getBoundingClientRect();
  const thumb = 14;
  return clamp((clientX - box.left - thumb / 2) / (box.width - thumb), 0, 1) * 24;
}

function thumbTick() {
  thumbAt += (thumbTarget - thumbAt) * (dragging ? 0.22 : 0.18);
  const done = !dragging && Math.abs(thumbTarget - thumbAt) < 0.01;
  if (done) thumbAt = thumbTarget;
  placeThumb(thumbAt);
  applyRadius(Math.round(snap(thumbAt)));
  thumbFrame = done ? null : requestAnimationFrame(thumbTick);
  if (done) setRadius(thumbTarget);
}

function glideThumb(target) {
  thumbTarget = target;
  if (reducedMotion.matches) {
    thumbAt = target;
    setRadius(Math.round(snap(target)));
    return;
  }
  if (!thumbFrame) thumbFrame = requestAnimationFrame(thumbTick);
}

if (slider) {
  // Fractional positions while gliding; whole steps for the keyboard
  slider.step = 'any';
  slider.addEventListener('keydown', event => {
    const keys = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -24, End: 24 };
    if (!(event.key in keys)) return;
    event.preventDefault();
    const base = Math.round(thumbTarget);
    const next = clamp(base + keys[event.key], 0, 24);
    glideThumb(next);
  });
  slider.addEventListener('pointerdown', event => {
    event.preventDefault();
    slider.focus({ preventScroll: true });
    slider.setPointerCapture(event.pointerId);
    dragging = true;
    slider.classList.add('is-grabbing');
    glideThumb(snap(valueAt(event.clientX)));
  });
  slider.addEventListener('pointermove', event => {
    if (!dragging) return;
    glideThumb(snap(valueAt(event.clientX)));
  });
  const release = () => {
    if (!dragging) return;
    dragging = false;
    slider.classList.remove('is-grabbing');
    glideThumb(Math.round(snap(thumbTarget)));
  };
  slider.addEventListener('pointerup', release);
  slider.addEventListener('pointercancel', release);
  // Native input (assistive tech) still works
  slider.addEventListener('input', () => {
    if (dragging) return;
    const v = Math.round(snap(Number(slider.value)));
    thumbAt = thumbTarget = v;
    setRadius(v);
  });
  stopButtons.forEach(b => b.addEventListener('click', () => glideThumb(Number(b.dataset.val))));
  thumbAt = thumbTarget = Number(slider.value);
  setRadius(thumbAt);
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