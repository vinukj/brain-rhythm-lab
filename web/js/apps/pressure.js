// Pressure Test: mental maths with a countdown, or a Stroop colour sprint.
import { on } from '../bus.js';
import { BAND, bandRatios, engagementOf, formatRatio, settings, visitor } from '../store.js';
import { appFrame, bandPens, boardList, card, countRing, h, scoreEntry, sleep, stripPanel, wavePanel } from '../ui.js';
import { buzzer, countBeep, good, tick } from '../audio.js';

const REGION_REST = 'rgba(25,130,196,.10)';
const REGION_WORK = 'rgba(215,38,61,.12)';

export function mount(root, ctx) {
  const engVal = h('span', { class: 'val' }, '×1.0');
  const readout = h('div', {}, h('h3', {}, 'Mental effort'),
    h('div', { class: 'readout' }, engVal, h('span', { class: 'lbl' }, 'beta against', h('br'), 'alpha + theta')));
  const strip = stripPanel('Your rhythms against your baseline', {
    seconds: 75, min: 0.33, max: 4,
    series: [
      { key: 'theta', label: 'Theta', color: BAND.theta.color },
      { key: 'alpha', label: 'Alpha', color: BAND.alpha.color },
      { key: 'beta', label: 'Beta', color: BAND.beta.color, width: 3 },
    ],
  }, true);
  const pens = bandPens();
  const wave = wavePanel(4);
  const frame = appFrame({ onBack: () => ctx.go('menu'), title: 'Pressure Test', sub: 'What effort does to your waves', rail: [readout, strip.el, h('div', {}, h('h3', {}, 'All rhythms against your baseline'), pens.el), wave.el] });
  root.append(frame.root);
  const overlay = h('div', { class: 'overlay' });
  const stage = h('div', { style: { position: 'absolute', inset: 0 } });
  frame.body.append(stage, overlay);

  // Every band frame, stamped, so each interval can be averaged afterwards.
  const log = [];
  const offBands = on('bands', (f) => {
    const r = bandRatios(f);
    if (!r) return;
    const eng = engagementOf(f.sp) / visitor.baseline.engagement;
    engVal.textContent = formatRatio(eng);
    strip.chart.push({ ...r, eng });
    if (!f.artifact) {
      const raw = Object.fromEntries(Object.keys(f.p).map((k) => [k, f.p[k] / visitor.baseline.p[k]]));
      log.push({ t: performance.now(), r: raw, eng: engagementOf(f.p) / visitor.baseline.engagement });
    }
  });

  let abort = new AbortController();
  const cleanups = [];

  function chooser() {
    abort.abort();
    abort = new AbortController();
    cleanups.splice(0).forEach((fn) => fn());
    stage.replaceChildren();
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, 'Pick your pressure'),
      h('p', {}, 'Both tests push your working memory against a clock. Watch beta, the fast rhythm of active thinking, climb on the chart while alpha drops.'),
      h('div', { class: 'choices' },
        h('button', { class: 'choice', type: 'button', onclick: () => runMath() },
          h('strong', {}, 'Mental maths'), h('span', {}, `Three sums to solve in your head, ${settings.mathSeconds} s each.`)),
        h('button', { class: 'choice', type: 'button', onclick: () => runStroop() },
          h('strong', {}, 'Stroop sprint'), h('span', {}, `Name the ink colour, not the word, for ${settings.stroopSeconds} s. Wrong answers buzz.`)))));
  }

  // ---------------------------------------------------------------- maths
  async function runMath() {
    const signal = abort.signal;
    overlay.replaceChildren();
    strip.chart.clear();
    const questions = makeQuestions();
    const results = [];
    const restRegions = [];
    try {
      for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        // rest
        const restStart = performance.now();
        const rest = strip.chart.region(REGION_REST, 'rest');
        stage.replaceChildren(h('div', { class: 'math-wrap' },
          h('p', { class: 'cue' }, i === 0 ? 'Get ready' : 'Breathe out', h('small', {}, `Question ${i + 1} of 3 in 5 seconds. Relax your face.`))));
        await sleep(5000, signal);
        strip.chart.endRegion(rest);
        restRegions.push([restStart, performance.now()]);

        // question
        const ring = countRing(130);
        const input = h('input', { inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'Your answer', placeholder: '?' });
        const hint = h('p', { class: 'note' }, 'Work it out in your head, type the answer and press Enter.');
        stage.replaceChildren(h('div', { class: 'math-wrap' }, ring.el, h('div', { class: 'math-q' }, q.text), input, hint));
        input.focus();
        const start = performance.now();
        const work = strip.chart.region(REGION_WORK, `Q${i + 1}`);
        const answer = await new Promise((resolve, reject) => {
          const total = settings.mathSeconds * 1000;
          let lastSec = null;
          const timer = setInterval(() => {
            const left = total - (performance.now() - start);
            const sec = Math.ceil(left / 1000);
            ring.set(left / total, String(Math.max(0, sec)), sec <= 5);
            if (sec !== lastSec && sec <= 5 && sec > 0) tick();
            lastSec = sec;
            if (left <= 0) { clearInterval(timer); resolve(null); }
          }, 100);
          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && input.value.trim()) { clearInterval(timer); resolve(Number(input.value.trim())); }
          });
          signal.addEventListener('abort', () => { clearInterval(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
        });
        const end = performance.now();
        strip.chart.endRegion(work);
        const correct = answer === q.answer;
        if (correct) good(); else { buzzer(); strip.chart.mark('#d7263d'); }
        results.push({ q, answer, correct, seconds: (end - start) / 1000, start, end });
        stage.replaceChildren(h('div', { class: 'math-wrap' },
          h('div', { class: `verdict ${correct ? 'up' : 'down'}` }, answer == null ? 'Time’s up' : correct ? 'Correct' : 'Not quite'),
          h('div', { class: 'math-q', style: { fontSize: 'clamp(50px, 6vw, 90px)' } }, `${q.text} = ${q.answer}`)));
        await sleep(2500, signal);
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      throw err;
    }
    mathResults(results, restRegions);
  }

  function mathResults(results, restRegions) {
    strip.chart.freeze();
    const restLog = log.filter((s) => restRegions.some(([a, b]) => s.t >= a && s.t <= b));
    const rows = [
      { label: 'Resting between questions', stats: averages(restLog), extra: '' },
      ...results.map((r, i) => ({
        label: `Q${i + 1}  ${r.q.text}`,
        stats: averages(log.filter((s) => s.t >= r.start + 1500 && s.t <= r.end)),
        extra: `${r.correct ? '✓' : '✗'} ${r.seconds.toFixed(1)} s`,
      })),
    ];
    const score = results.filter((r) => r.correct).length;
    stage.replaceChildren();
    overlay.replaceChildren(card(() => ctx.go('menu'), { style: { maxWidth: '900px' } },
      h('h2', {}, `${score} of 3 correct`),
      h('p', {}, 'Each row averages your waves during that question, against your resting baseline. Mental arithmetic usually lifts beta and frontal theta and pushes alpha down.'),
      resultsTable(rows),
      h('p', { class: 'note' }, 'Frowning and jaw tension also add to beta, so a relaxed face gives a cleaner reading.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn big', type: 'button', onclick: () => { strip.chart.frozenAt = null; runMath(); } }, 'New questions'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { strip.chart.frozenAt = null; runStroop(); } }, 'Try the Stroop sprint'))));
  }

  // ---------------------------------------------------------------- stroop
  const INKS = [
    { word: 'RED', color: '#d7263d' },
    { word: 'BLUE', color: '#1982c4' },
    { word: 'GREEN', color: '#2b8a57' },
    { word: 'YELLOW', color: '#e8b100' },
  ];

  async function runStroop() {
    const signal = abort.signal;
    strip.chart.clear();
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, 'Name the ink, not the word'),
      h('p', {}, 'A colour word appears in a different coloured ink. Press the button that names the ink colour, or use keys 1 to 4 from left to right. The word itself will try to trick you.'),
      h('p', {}, 'After a short warm-up the buttons shuffle every time, so read them. You get less time with every right answer. Wrong or late answers buzz.'),
      h('div', { class: 'word-keys', style: { pointerEvents: 'none' } }, INKS.map((ink, i) => h('button', { tabindex: '-1' }, h('span', {}, String(i + 1)), ink.word))),
      h('div', { class: 'row' }, h('button', { class: 'btn big', type: 'button', onclick: () => go() }, 'Start'))));

    async function go() {
      overlay.replaceChildren();
      try {
        for (const n of [3, 2, 1]) {
          stage.replaceChildren(h('div', { class: 'math-wrap' }, h('div', { class: 'math-q' }, String(n))));
          countBeep();
          await sleep(800, signal);
        }
        countBeep(true);
        await play(signal);
      } catch (err) {
        if (err.name !== 'AbortError') throw err;
      }
    }
  }

  function play(signal) {
    return new Promise((resolve, reject) => {
      const duration = settings.stroopSeconds * 1000;
      const word = h('div', { class: 'stroop-word' });
      const bar = h('div');
      const clock = h('div', { class: 'clock' });
      const scoreEl = h('div', { class: 'clock', style: { fontSize: '28px' } });
      // Answer buttons are colour NAMES in plain ink. Matching a coloured swatch
      // to the ink needs no reading, so there would be no Stroop conflict.
      let order = [0, 1, 2, 3]; // which colour each slot (left to right) names
      const labels = order.map(() => h('b'));
      const buttons = order.map((_, slot) => h('button', { type: 'button', onclick: () => answer(order[slot]) }, h('span', {}, String(slot + 1)), labels[slot]));
      const relabel = () => order.forEach((ink, slot) => {
        labels[slot].textContent = INKS[ink].word;
        buttons[slot].setAttribute('aria-label', INKS[ink].word.toLowerCase());
      });
      const shuffle = () => {
        const prev = order.join();
        do {
          for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
        } while (order.join() === prev);
        relabel();
      };
      relabel();
      const wrap = h('div', { class: 'stroop-wrap' },
        h('div', { class: 'stroop-center' }, word),
        h('div', { class: 'deadline' }, bar),
        h('div', { class: 'word-keys' }, buttons));
      stage.replaceChildren(wrap, h('div', { style: { position: 'absolute', top: '12px', right: '20px', textAlign: 'right' } }, clock, scoreEl));

      const t0 = performance.now();
      const stats = { correct: 0, wrong: 0, late: 0, rts: [], warmEnd: 0 };
      let item = null;
      let count = 0;
      let warm = strip.chart.region(REGION_REST, 'warm-up');
      let pressure = null;

      const next = () => {
        count++;
        const congruent = count <= 6 || Math.random() < 0.2;
        if (count === 7) {
          strip.chart.endRegion(warm);
          stats.warmEnd = performance.now();
          pressure = strip.chart.region(REGION_WORK, 'pressure');
        }
        const ink = Math.floor(Math.random() * 4);
        let w = ink;
        if (!congruent) while (w === ink) w = Math.floor(Math.random() * 4);
        if (count > 6) shuffle(); // warm-up keeps a fixed order so the controls can be learned
        // Reading the buttons takes longer than matching swatches did, so the floor is a little higher.
        const limit = Math.max(1.3, 2.8 - 0.06 * stats.correct) * 1000;
        item = { ink, shown: performance.now(), limit };
        word.textContent = INKS[w].word;
        word.style.color = INKS[ink].color;
      };
      const fail = () => {
        buzzer();
        strip.chart.mark('#d7263d');
        wrap.classList.remove('flash-bad'); word.classList.remove('shake');
        void wrap.offsetWidth;
        wrap.classList.add('flash-bad'); word.classList.add('shake');
      };
      function answer(i) {
        if (!item) return;
        const rt = performance.now() - item.shown;
        if (i === item.ink) { stats.correct++; stats.rts.push(rt); tick(); } else { stats.wrong++; fail(); }
        next();
      }
      const onKey = (e) => {
        const slot = ['1', '2', '3', '4'].indexOf(e.key); // keys follow the on-screen order
        if (slot >= 0) answer(order[slot]);
      };
      window.addEventListener('keydown', onKey);
      next();

      const timer = setInterval(() => {
        const now = performance.now();
        const left = duration - (now - t0);
        clock.textContent = `${Math.max(0, Math.ceil(left / 1000))} s`;
        clock.classList.toggle('hot', left < 10000);
        scoreEl.textContent = `${stats.correct} right`;
        if (item) {
          const frac = 1 - (now - item.shown) / item.limit;
          bar.style.width = `${Math.max(0, frac) * 100}%`;
          if (frac <= 0) { stats.late++; fail(); next(); }
        }
        if (left <= 0) {
          stop();
          strip.chart.endRegion(pressure || warm);
          stroopResults(stats, t0, now);
          resolve();
        }
      }, 30);
      function stop() {
        clearInterval(timer);
        window.removeEventListener('keydown', onKey);
        item = null;
      }
      cleanups.push(stop);
      signal.addEventListener('abort', () => { stop(); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
    });
  }

  function stroopResults(stats, t0, t1) {
    strip.chart.freeze();
    const warm = averages(log.filter((s) => s.t >= t0 && s.t <= stats.warmEnd));
    const press = averages(log.filter((s) => s.t >= stats.warmEnd + 1500 && s.t <= t1));
    const score = Math.max(0, stats.correct * 10 - (stats.wrong + stats.late) * 5);
    const meanRt = stats.rts.length ? stats.rts.reduce((a, b) => a + b, 0) / stats.rts.length / 1000 : null;
    const boardBox = h('div', {}, boardList('stroop'));
    const entryRow = scoreEntry('stroop', score, visitor.name, (entry) => boardBox.replaceChildren(boardList('stroop', entry)));
    stage.replaceChildren();
    overlay.replaceChildren(card(() => ctx.go('menu'), { style: { maxWidth: '920px' } },
      h('h2', {}, `${score} points`),
      h('p', {}, `${stats.correct} right, ${stats.wrong} wrong, ${stats.late} too slow${meanRt ? `, ${meanRt.toFixed(2)} s per answer` : ''}. Below: your waves in the easy warm-up compared with the pressure phase.`),
      resultsTable([
        { label: 'Warm-up (word and ink match)', stats: warm, extra: '' },
        { label: 'Pressure (word and ink clash)', stats: press, extra: '' },
      ]),
      h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', alignItems: 'start' } },
        entryRow,
        boardBox),
      h('div', { class: 'row' },
        h('button', { class: 'btn big', type: 'button', onclick: () => { strip.chart.frozenAt = null; runStroop(); } }, 'Play again'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { strip.chart.frozenAt = null; runMath(); } }, 'Try mental maths'))));
  }

  chooser();
  return () => {
    abort.abort();
    cleanups.forEach((fn) => fn());
    offBands(); strip.destroy(); pens.destroy(); wave.destroy();
  };
}

// ---------------------------------------------------------------- helpers
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

function makeQuestions() {
  const a1 = rand(13, 49); const b1 = rand(4, 9);
  const a2 = rand(120, 290); const b2 = rand(37, 98); const c2 = rand(14, 59);
  const a3 = rand(13, 29); const b3 = rand(11, 19);
  return [
    { text: `${a1} × ${b1}`, answer: a1 * b1 },
    { text: `${a2} − ${b2} + ${c2}`, answer: a2 - b2 + c2 },
    { text: `${a3} × ${b3}`, answer: a3 * b3 },
  ];
}

/** Geometric-mean ratio per band and for engagement over a list of samples. */
function averages(samples) {
  if (!samples.length) return null;
  const out = {};
  for (const key of ['theta', 'alpha', 'beta']) {
    out[key] = Math.exp(samples.reduce((s, x) => s + Math.log(x.r[key]), 0) / samples.length);
  }
  out.eng = Math.exp(samples.reduce((s, x) => s + Math.log(x.eng), 0) / samples.length);
  return out;
}

function resultsTable(rows) {
  const cell = (v, upIsUp = true) => {
    if (v == null) return h('td', { class: 'num' }, '–');
    const cls = v > 1.1 ? (upIsUp ? 'up' : 'down') : v < 0.9 ? (upIsUp ? 'down' : 'up') : '';
    return h('td', { class: `num ${cls}` }, formatRatio(v));
  };
  return h('table', { class: 'results' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, ''), h('th', {}, 'Theta'), h('th', {}, 'Alpha'), h('th', {}, 'Beta'), h('th', {}, 'Effort'))),
    h('tbody', {}, rows.map((r) => h('tr', {},
      h('td', {}, r.label), h('td', {}, r.extra),
      cell(r.stats?.theta), cell(r.stats?.alpha), cell(r.stats?.beta), cell(r.stats?.eng)))));
}
