const film = document.getElementById('film');
const track = document.getElementById('track');
const meter = document.getElementById('meterFill');
const hint = document.getElementById('hint');
const beats = [...document.querySelectorAll('.copy-text')];
const steps = [...document.querySelectorAll('.step')];
const copyLabel = document.getElementById('copyLabel');

const LABELS = ['01 / Whole', '02 / Apart', '03 / Together'];
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Load the clip as a blob so seeking is reliable on every host:
   a range-less server can report an empty seekable range, which freezes currentTime. */
const SRC = 'assets/film.mp4';
fetch(SRC)
  .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('fetch'))))
  .then((b) => { film.src = URL.createObjectURL(b); film.load(); })
  .catch(() => { film.src = SRC; film.load(); });

let duration = 22;
film.addEventListener('loadedmetadata', () => {
  if (isFinite(film.duration) && film.duration > 0) duration = film.duration;
});

/* iOS needs one real play/pause before seeking is allowed */
let primed = false;
function prime(){
  if (primed) return;
  primed = true;
  const p = film.play();
  if (p && p.then) p.then(() => film.pause()).catch(() => {});
}
['touchstart','click','wheel','keydown'].forEach(ev =>
  window.addEventListener(ev, prime, { once: true, passive: true })
);

let target = 0, current = -1, ticking = false;

function progress(){
  const total = track.offsetHeight - window.innerHeight;
  const y = -track.getBoundingClientRect().top;
  return Math.min(1, Math.max(0, total > 0 ? y / total : 0));
}

function paint(p){
  meter.style.width = (p * 100) + '%';

  const beat = p < 0.3 ? 0 : p < 0.64 ? 1 : 2;
  beats.forEach((el, i) => el.classList.toggle('is-on', i === beat));
  copyLabel.textContent = LABELS[beat];

  const marks = [0.1, 0.34, 0.56, 0.78];
  steps.forEach((el, i) => el.classList.toggle('is-on', p > marks[i]));

  hint.style.opacity = p > 0.03 ? '0' : '1';
}

function loop(){
  current += (target - current) * 0.14;
  if (Math.abs(target - current) < 0.0004) current = target;
  if (film.readyState >= 2) {
    const t = current * duration;
    if (Math.abs(film.currentTime - t) > 0.008) {
      try { film.currentTime = t; } catch (e) {}
    }
  }
  paint(current);
  if (current !== target) requestAnimationFrame(loop); else ticking = false;
}

function onScroll(){
  target = progress();
  if (!ticking) { ticking = true; requestAnimationFrame(loop); }
}

if (reduce) {
  const settle = () => { try { film.currentTime = duration * 0.06; } catch (e) {} };
  film.addEventListener('loadedmetadata', settle, { once: true });
  paint(0.06);
} else {
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  onScroll();
  paint(0);
}
