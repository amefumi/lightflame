#!/usr/bin/env node
/* LightFlame test runner.
 *
 *   node tests/run.js [--browsers=chromium,firefox] [--samples=DIR] [--no-samples]
 *                     [--node-only] [--flamegraph=DIR] [--perf-script=FILE,...] [--out=DIR]
 *
 * 1. Unit tests in Node (core only; SVG tests need a DOMParser and are skipped).
 * 2. Unit tests inside lightflame.html in each browser (Playwright).
 * 3. Acceptance tests AT-01 … AT-09 and AT-11 through the real UI, opened from
 *    file:// (and, for AT-11, from a fake https origin served from the repo).
 * 4. AT-10: every .svg/.folded in samples/ against tests/oracle.py, plus paired
 *    folded/SVG comparisons and timings.
 * 5. perf script input (the fixture, plus any --perf-script files): offsets
 *    against tests/perfscript_oracle.py and, with --flamegraph, the call tree
 *    against stackcollapse-perf.pl itself.
 * Every network request is blocked; Bootlin is stubbed so links can be checked offline.
 * Writes tests/output/report.json and report.md. Exit code 1 on any failure.
 *
 * SPDX-License-Identifier: MIT
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const HTML = path.join(ROOT, 'lightflame.html');
const FIX = path.join(__dirname, 'fixtures');
const HARNESS = fs.readFileSync(path.join(__dirname, 'harness.js'), 'utf8');
// A fake https origin answered from the repository files, to test the page as
// it runs on GitHub Pages without any real network access.
const SERVED_ORIGIN = 'https://lightflame.test/';
const MIME = { '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.folded': 'text/plain', '.perf': 'text/plain', '.md': 'text/plain', '.png': 'image/png' };
const UNIT = fs.readFileSync(path.join(__dirname, 'unit.test.js'), 'utf8');

function parseArgs(argv) {
  const a = {
    browsers: ['chromium', 'firefox'],
    samples: path.join(ROOT, 'samples'),
    out: path.join(__dirname, 'output'),
    flamegraph: process.env.FLAMEGRAPH_DIR || '',
    perfScripts: [],
    noSamples: false,
    nodeOnly: false,
  };
  for (const arg of argv) {
    const i = arg.indexOf('=');
    const k = arg.replace(/^--/, '').slice(0, i < 0 ? undefined : i - 2);
    const v = i < 0 ? '' : arg.slice(i + 1);
    if (k === 'browsers') a.browsers = v.split(',').filter(Boolean);
    else if (k === 'samples') a.samples = path.resolve(v);
    else if (k === 'no-samples') a.noSamples = true;
    else if (k === 'node-only') a.nodeOnly = true;
    else if (k === 'flamegraph') a.flamegraph = path.resolve(v);
    else if (k === 'perf-script') a.perfScripts.push(...v.split(',').filter(Boolean).map((f) => path.resolve(f)));
    else if (k === 'out') a.out = path.resolve(v);
    else {
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 19).join('\n'));
      process.exit(k === 'help' ? 0 : 2);
    }
  }
  return a;
}

const fixturePath = (name) => path.join(FIX, name);

function readFixtures(args) {
  const out = {};
  for (const f of fs.readdirSync(FIX)) {
    if (f.endsWith('.py')) continue;
    out[f] = fs.readFileSync(fixturePath(f), 'utf8');
  }
  // Optional: a real flamegraph.pl SVG generated from the AT-07 stacks.
  const fg = args.flamegraph && path.join(args.flamegraph, 'flamegraph.pl');
  if (fg && fs.existsSync(fg)) {
    const r = spawnSync('perl', [fg, '--minwidth', '10', fixturePath('at07.folded')], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.includes('<svg')) {
      out['generated/flamegraph-pl.svg'] = r.stdout;
      out['generated/flamegraph-pl.folded'] = out['at07.folded'];
    } else {
      console.warn('flamegraph.pl failed:', r.stderr);
    }
  }
  return out;
}

function extractScript(html, id) {
  const open = '<script id="' + id + '">';
  const s = html.indexOf(open);
  const e = html.indexOf('</script>', s);
  if (s < 0 || e < 0) throw new Error('script #' + id + ' not found in lightflame.html');
  return html.slice(s + open.length, e);
}

/* ------------------------------------------------------------------ */

async function runNodeUnit(fixtures) {
  const core = extractScript(fs.readFileSync(HTML, 'utf8'), 'lightflame-core');
  const sandbox = { console, TextEncoder, TextDecoder, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(HARNESS, sandbox, { filename: 'harness.js' });
  vm.runInContext(core, sandbox, { filename: 'lightflame-core' });
  sandbox.LF_FIXTURES = fixtures;
  vm.runInContext(UNIT, sandbox, { filename: 'unit.test.js' });
  return vm.runInContext('LFTest.run()', sandbox);
}

/* ------------------------------------------------------------------ */

const ctxColor = { user: [96, 165, 250], syscall: [74, 222, 128], hardirq: [248, 113, 113], softirq: [251, 146, 60], kernel: [192, 132, 252], unknown: [148, 163, 184] };

function makeEnv(browserName, context) {
  const external = [];
  const served = [];
  const bootlin = [];
  const pageErrors = [];
  return { browserName, context, external, served, bootlin, pageErrors };
}

async function freshPage(env) {
  const page = await env.context.newPage();
  page.on('pageerror', (e) => env.pageErrors.push(env.browserName + ': ' + e.message));
  page.on('console', (m) => {
    // Firefox logs DOMParser errors for malformed XML; that is the expected path for bad SVGs.
    if (m.type() === 'error' && !/XML Parsing Error/.test(m.text())) env.pageErrors.push(env.browserName + ' console: ' + m.text());
  });
  page.on('dialog', (d) => {
    env.pageErrors.push('dialog opened: ' + d.message());
    d.dismiss().catch(() => {});
  });
  await page.goto(pathToFileURL(HTML).href);
  await page.waitForFunction(() => !!window.LightFlameApp);
  return page;
}

async function openFile(page, file) {
  const before = await page.evaluate(() => LightFlameApp.state.importSeq);
  await page.setInputFiles('#file-input', file);
  await page.waitForFunction((b) => LightFlameApp.state.importSeq > b, before, { timeout: 60000 });
  return page.evaluate(() => {
    const s = LightFlameApp.state;
    return { ok: !s.error, error: s.error && s.error.message, details: s.error && s.error.details, file: s.profile && s.profile.fileName };
  });
}

async function doSearch(page, q, exact) {
  await page.setChecked('#search-exact', !!exact);
  await page.fill('#search-input', q);
  await page.press('#search-input', 'Enter');
  await page.waitForFunction((q) => {
    const r = LightFlameApp.state.search.result;
    return r && r.query === q.trim();
  }, q);
}

const zoomInfo = (page) =>
  page.evaluate(() => {
    const s = LightFlameApp.state;
    const z = s.flame.zoom;
    const v = LightFlameApp.views().flameView;
    let drawnFull = false;
    if (z && s.view === 'flame') {
      const row = v.rows[v.rowIndexOf(z.depth)] || [];
      drawnFull = row.some((h) => h.node === z && h.x0 === 0 && Math.abs(h.x1 - v.width) < 1);
    }
    return {
      view: s.view,
      path: z ? LightFlame.pathOf(z).map((n) => n.name).join(';') : '',
      ctx: z && z.c ? z.c.ctx : null,
      selected: s.flame.selected ? LightFlame.pathOf(s.flame.selected).map((n) => n.name).join(';') : '',
      drawnFull,
    };
  });

/** Sample the canvas pixel near the left edge of a drawn frame. */
const framePixel = (page, pathStr) =>
  page.evaluate((pathStr) => {
    const v = LightFlameApp.views().flameView;
    const p = LightFlameApp.state.profile;
    const n = p.nodes.find((x) => x.depth && LightFlame.pathOf(x).map((y) => y.name).join(';') === pathStr);
    if (!n) return null;
    const row = v.rows[v.rowIndexOf(n.depth)] || [];
    const hit = row.find((h) => h.node === n && !h.gap);
    if (!hit) return null;
    const dpr = window.devicePixelRatio || 1;
    const d = v.canvas.getContext('2d').getImageData(Math.round((hit.x0 + 1.5) * dpr), Math.round((v.rowY(v.rowIndexOf(n.depth)) + 7) * dpr), 1, 1).data;
    return [d[0], d[1], d[2]];
  }, pathStr);

const near = (a, b) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= 3);

/* ------------------------------------------------------------------ */

function readManifest() {
  const f = path.join(ROOT, 'samples', 'index.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}

/** samples/index.json must list exactly the sample files, with correct sizes. */
function checkManifest() {
  const rec = { id: 'samples/index.json', title: 'Sample manifest matches samples/', status: 'pass', failures: [], notes: [] };
  const dir = path.join(ROOT, 'samples');
  const m = readManifest();
  if (!m) {
    rec.status = 'skip';
    rec.notes.push('no samples/index.json');
    return rec;
  }
  const files = fs.readdirSync(dir).filter((f) => /\.(svg|folded|perf)$/.test(f)).sort();
  const listed = (m.samples || []).map((x) => x.file).sort();
  if (JSON.stringify(files) !== JSON.stringify(listed)) rec.failures.push('files ' + JSON.stringify(files) + ' vs listed ' + JSON.stringify(listed));
  for (const x of m.samples || []) {
    const f = path.join(dir, x.file);
    if (!fs.existsSync(f)) continue;
    if (fs.statSync(f).size !== x.bytes) rec.failures.push(x.file + ': bytes ' + x.bytes + ' != ' + fs.statSync(f).size);
    const format = x.file.endsWith('.svg') ? 'svg' : x.file.endsWith('.perf') ? 'perf-script' : 'folded';
    if (x.format !== format) rec.failures.push(x.file + ': wrong format');
    if (!x.description) rec.failures.push(x.file + ': no description');
  }
  rec.notes.push(listed.length + ' samples listed');
  if (rec.failures.length) rec.status = 'fail';
  return rec;
}

/** The LightFlame core in a Node sandbox (no DOM). */
function loadCore() {
  const sandbox = { console, TextEncoder, TextDecoder };
  vm.createContext(sandbox);
  vm.runInContext(extractScript(fs.readFileSync(HTML, 'utf8'), 'lightflame-core'), sandbox, { filename: 'lightflame-core' });
  return sandbox.LightFlame;
}

/**
 * perf script input, checked outside the viewer: self-by-offset weights
 * against tests/perfscript_oracle.py, and (with --flamegraph) the call tree
 * against stackcollapse-perf.pl. The only allowed differences from
 * `stackcollapse-perf.pl --kernel` are the deliberate ones: kernel-module
 * frames are annotated _[k], [vdso]/[vsyscall] frames are not.
 */
function perfScriptChecks(args) {
  const LF = loadCore();
  // The fixture, every perf script sample in samples/, and any --perf-script files.
  const samplesDir = path.join(ROOT, 'samples');
  const samplePerf = fs.existsSync(samplesDir) ? fs.readdirSync(samplesDir).filter((f) => f.endsWith('.perf')).sort().map((f) => path.join(samplesDir, f)) : [];
  const files = [fixturePath('perf-script.perf'), ...samplePerf, ...args.perfScripts];
  const collapse = args.flamegraph && path.join(args.flamegraph, 'stackcollapse-perf.pl');
  const haveCollapse = collapse && fs.existsSync(collapse);
  const out = [];
  for (const file of files) {
    const rec = { id: 'perf script ' + path.basename(file), title: 'perf script input', status: 'pass', failures: [], notes: [] };
    try {
      const text = fs.readFileSync(file, 'utf8');
      const t0 = Date.now();
      const p = LF.importText(path.basename(file), text);
      const ms = Date.now() - t0;
      rec.notes.push(fmtN(text.length) + ' bytes, ' + fmtN(p.stats.samples) + ' samples, ' + fmtN(p.stats.nodes) + ' frames, parsed in ' + ms + ' ms (Node)');
      // Every sample's weight is attributed to exactly one offset (or "none").
      let bad = 0;
      for (const n of p.nodes) {
        let sum = 0;
        if (n.hot) for (const e of n.hot.values()) sum += e.none + Array.from(e.w.values()).reduce((a, b) => a + b, 0);
        if (sum !== n.self) bad++;
      }
      if (bad) rec.failures.push(bad + ' frame(s) whose offsets do not add up to their self weight');

      // Offsets against the independent oracle (C-identifier symbols).
      const r = spawnSync('python3', [path.join(__dirname, 'perfscript_oracle.py'), file], { encoding: 'utf8', maxBuffer: 1 << 28 });
      if (r.status !== 0) rec.failures.push('perfscript_oracle.py failed: ' + r.stderr.split('\n').slice(-2).join(' '));
      else {
        const want = new Map(JSON.parse(r.stdout).offsets.map(([s, d, o, w]) => [s + '\u0000' + d + '\u0000' + o, w]));
        const got = new Map();
        for (const n of p.nodes) {
          if (!n.hot) continue;
          // e.sym is the function the offsets count from (for inlined code, the containing one).
          for (const e of n.hot.values()) {
            if (!/^[A-Za-z_][\w.]*$/.test(e.sym)) continue;
            for (const [off, w] of e.w) {
              const k = e.sym + '\u0000' + e.dso + '\u0000' + off;
              got.set(k, (got.get(k) || 0) + w);
            }
          }
        }
        let diff = 0;
        const ex = [];
        for (const k of new Set([...want.keys(), ...got.keys()])) {
          if (want.get(k) !== got.get(k)) {
            diff++;
            if (ex.length < 3) ex.push(k.replace(/\u0000/g, ' ') + ': oracle ' + want.get(k) + ', viewer ' + got.get(k));
          }
        }
        if (diff) rec.failures.push(diff + ' (symbol, dso, offset) weights differ from perfscript_oracle.py: ' + ex.join('; '));
        else rec.notes.push(fmtN(want.size) + ' (symbol, dso, offset) self weights match perfscript_oracle.py');
      }

      if (haveCollapse) {
        const fold = (extra) => {
          const c = spawnSync('perl', [collapse, ...extra, file], { encoding: 'utf8', maxBuffer: 1 << 30 });
          return c.stdout.trim() ? LF.importText('collapsed.folded', c.stdout) : null;
        };
        const plain = fold([]);
        if (!plain) {
          rec.notes.push('stackcollapse-perf.pl folded nothing (perf script without call chains); tree comparison skipped');
        } else {
          const weights = (q, strip) => {
            const m = new Map();
            for (const n of q.nodes) {
              if (!n.depth) continue;
              const k = LF.pathOf(n).map((x) => (strip ? LF.splitAnnotation(x.name).base : x.name)).join('\u0001');
              const e = m.get(k) || [0, 0];
              e[0] += n.total;
              e[1] += n.self;
              m.set(k, e);
            }
            return m;
          };
          const a = weights(p, true);
          const b = weights(plain, false);
          let diff = 0;
          for (const k of new Set([...a.keys(), ...b.keys()])) if (JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k))) diff++;
          if (diff) rec.failures.push(diff + ' path(s) differ from stackcollapse-perf.pl (annotations removed)');
          else rec.notes.push('all ' + fmtN(b.size) + ' paths and weights equal stackcollapse-perf.pl');
          // Annotation differences against --kernel must come from module or vDSO frames.
          const kern = fold(['--kernel']);
          const dsos = new Map();
          for (const m of text.matchAll(/^\s+\w+\s+(.+?)(?:\+0x[0-9a-f]+)? \((.*)\)\s*$/gm)) {
            if (!dsos.has(m[1])) dsos.set(m[1], new Set());
            dsos.get(m[1]).add(m[2]);
          }
          const annotated = (q) => new Set(Array.from(q.symbolIndex.keys()).filter((x) => x.endsWith('_[k]')).map((x) => x.slice(0, -4)));
          const ours = annotated(p);
          const theirs = annotated(kern);
          const from = (name, test) => {
            const inner = /^\[(.+)\]$/.exec(name);
            const ds = dsos.get(name) || (inner ? new Set(Array.from(dsos.values()).flatMap((s) => Array.from(s)).filter((d) => d.replace(/.*\//, '') === inner[1])) : new Set());
            return Array.from(ds).some(test);
          };
          const onlyOurs = Array.from(ours).filter((x) => !theirs.has(x));
          const onlyTheirs = Array.from(theirs).filter((x) => !ours.has(x));
          const badOurs = onlyOurs.filter((x) => !from(x, (d) => /\.ko(\.(xz|gz|zst))?$/.test(d)));
          const badTheirs = onlyTheirs.filter((x) => !from(x, (d) => /^\[(vdso|vdso32|vdsox32|vsyscall|vectors|uprobes|heap|stack)\]$|^\[anon/.test(d)));
          if (badOurs.length || badTheirs.length) rec.failures.push('unexpected _[k] differences from stackcollapse-perf.pl --kernel: ' + badOurs.concat(badTheirs).slice(0, 5).join(', '));
          else rec.notes.push('_[k] differs from --kernel only on ' + onlyOurs.length + ' module and ' + onlyTheirs.length + ' vDSO symbol(s), as intended');
        }
      } else {
        rec.notes.push('stackcollapse-perf.pl comparison needs --flamegraph=DIR');
      }
    } catch (e) {
      rec.failures.push('exception: ' + String(e.message).split('\n')[0]);
    }
    if (rec.failures.length) rec.status = 'fail';
    out.push(rec);
  }
  return out;
}
const fmtN = (n) => n.toLocaleString('en-US');

async function acceptance(env) {
  const results = [];
  const manifest = readManifest();
  const fx = fixturePath;

  async function at(id, title, fn) {
    const rec = { id, title, browser: env.browserName, status: 'pass', failures: [], notes: [] };
    const t = {
      ok: (c, m) => {
        if (!c) rec.failures.push(m);
      },
      eq: (a, b, m) => {
        if (JSON.stringify(a) !== JSON.stringify(b)) rec.failures.push(m + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
      },
      note: (m) => rec.notes.push(m),
    };
    const externalBefore = env.external.length;
    const errorsBefore = env.pageErrors.length;
    let page;
    try {
      page = await freshPage(env);
      await fn(page, t);
      const stray = await page.evaluate(() => {
        const text = ['#profile-info', '#banners', '.sidebar', '#sandwich-center', '.graph-toolbar'].map((q) => (document.querySelector(q) || {}).innerText || '').join('\n');
        const m = /\b(null|undefined|NaN)\b|\[object [A-Za-z]+\]/.exec(text);
        return m ? text.slice(Math.max(0, m.index - 40), m.index + 20) : '';
      });
      t.ok(!stray, 'no stray null/undefined/NaN/[object …] in the UI: …' + stray + '…');
    } catch (e) {
      rec.failures.push('exception: ' + String(e.message).split('\n')[0]);
    }
    if (env.external.length > externalBefore) rec.failures.push('unexpected network requests: ' + env.external.slice(externalBefore).join(', '));
    if (env.pageErrors.length > errorsBefore) rec.failures.push('page errors: ' + env.pageErrors.slice(errorsBefore).join(' | '));
    if (rec.failures.length) rec.status = 'fail';
    if (page) await page.close();
    results.push(rec);
  }

  await at('AT-01', 'Load the example and search for shared', async (page, t) => {
    const r = await openFile(page, fx('example.folded'));
    t.ok(r.ok, 'import succeeds');
    t.eq(await page.textContent('#info-total'), 'Total 100 samples', 'total weight shown');
    t.ok(/Folded stacks/.test(await page.textContent('#info-format')), 'input format shown');
    t.ok((await page.textContent('#profile-info')).includes('example.folded'), 'filename shown');
    await doSearch(page, 'shared');
    const w = await page.$$eval('#search-results .result .r-w', (els) => els.map((e) => e.textContent));
    t.eq(w, ['40 · 40.00%', '25 · 25.00%', '20 · 20.00%'], 'three paths in descending order');
    const sum = await page.textContent('#search-summary');
    t.ok(/3 paths/.test(sum), 'result count shown: ' + sum);
    t.ok(/85\.00%/.test(sum), 'coverage 85% shown: ' + sum);
    t.note(sum.trim());
  });

  await at('AT-02', 'Jump to the SoftIRQ, then the HardIRQ occurrence', async (page, t) => {
    await openFile(page, fx('example.folded'));
    await doSearch(page, 'shared');
    await page.click('#search-results .result:nth-child(2) .result-main');
    let z = await zoomInfo(page);
    t.eq([z.path, z.ctx, z.selected === z.path, z.drawnFull], ['ksoftirqd;handle_softirqs;net_rx_action;shared', 'softirq', true, true], 'SoftIRQ occurrence focused');
    t.ok((await page.textContent('#details-body')).includes('SoftIRQ'), 'details show SoftIRQ');
    t.eq(await page.$$eval('#search-results .result', (e) => e.length), 3, 'results stay open');
    t.ok(await page.$eval('#search-results .result:nth-child(2)', (e) => e.classList.contains('active')), 'active row marked');
    await page.click('#search-results .result:nth-child(3) .result-main');
    z = await zoomInfo(page);
    t.eq([z.path, z.ctx, z.drawnFull], ['app;asm_common_interrupt;__handle_irq_event_percpu;shared', 'hardirq', true], 'HardIRQ occurrence focused');
    await page.click('#back-btn');
    z = await zoomInfo(page);
    t.eq(z.path, 'ksoftirqd;handle_softirqs;net_rx_action;shared', 'Back returns to the previous view');
    await page.click('#reset-btn');
    z = await zoomInfo(page);
    t.eq(z.path, '', 'Reset shows the whole profile');
  });

  await at('AT-03', 'Aggregate shared from the 25-weight result', async (page, t) => {
    await openFile(page, fx('example.folded'));
    await doSearch(page, 'shared');
    await page.click('#search-results .result:nth-child(2) .result-main');
    await page.click('#search-results .result:nth-child(2) .r-agg');
    const s = await page.evaluate(() => {
      const st = LightFlameApp.state;
      const a = st.sandwich.agg;
      return { view: st.view, total: a.total, callers: a.callers.children.map((c) => [c.name, c.total]), callees: a.callees.children.map((c) => [c.name, c.total]) };
    });
    t.eq(s.view, 'sandwich', 'sandwich view open');
    t.eq(s.total, 85, 'center 85');
    t.eq(s.callers, [['send', 40], ['net_rx_action', 25], ['__handle_irq_event_percpu', 20]], 'immediate callers');
    t.eq(s.callees, [['free', 35], ['copy', 30], ['ack', 20]], 'callees');
    t.ok((await page.textContent('#center-total')).startsWith('85 · 85.00% of profile'), 'center weight and share shown');
    t.eq(await page.$$eval('#occurrences-list .result', (e) => e.length), 3, 'individual paths listed');
    await page.click('#tab-flame');
    const z = await zoomInfo(page);
    t.eq([z.view, z.path], ['flame', 'ksoftirqd;handle_softirqs;net_rx_action;shared'], 'zoom preserved on return');
    t.eq(await page.inputValue('#search-input'), 'shared', 'search preserved');
    t.eq(await page.$$eval('#search-results .result', (e) => e.length), 3, 'results preserved');
    await page.click('#search-results .result:nth-child(1) .r-agg');
    await page.click('#back-btn');
    t.eq((await zoomInfo(page)).view, 'flame', 'Back leaves the sandwich');
  });

  await at('AT-04', 'Context coloring', async (page, t) => {
    await openFile(page, fx('example.folded'));
    await page.click('#color-context');
    await doSearch(page, 'shared');
    const chips = await page.$$eval('#search-results .ctx-chip', (e) => e.map((x) => x.textContent.trim()));
    t.eq(chips, ['System call', 'SoftIRQ', 'HardIRQ'], 'occurrence contexts');
    const paths = ['app;do_syscall_64;send;shared', 'ksoftirqd;handle_softirqs;net_rx_action;shared', 'app;asm_common_interrupt;__handle_irq_event_percpu;shared', 'app;other'];
    await page.click('#search-clear');
    await page.waitForTimeout(50);
    const px = [];
    for (const p of paths) px.push(await framePixel(page, p));
    t.ok(near(px[0], ctxColor.syscall), 'syscall color drawn ' + JSON.stringify(px[0]));
    t.ok(near(px[1], ctxColor.softirq), 'SoftIRQ color drawn ' + JSON.stringify(px[1]));
    t.ok(near(px[2], ctxColor.hardirq), 'HardIRQ color drawn ' + JSON.stringify(px[2]));
    t.ok(near(px[3], ctxColor.unknown), 'app;other unknown color ' + JSON.stringify(px[3]));
    await doSearch(page, 'other', true);
    await page.click('#search-results .result:nth-child(1) .result-main');
    t.ok((await page.textContent('#details-body')).includes('Unknown'), 'app;other labeled Unknown');
    await doSearch(page, 'shared');
    await page.click('#search-results .result:nth-child(1) .r-agg');
    const c = await page.textContent('#center-contexts');
    t.ok(/Mixed/.test(c) && /System call 40/.test(c) && /HardIRQ 20/.test(c) && /SoftIRQ 25/.test(c), 'aggregate shows all three weights: ' + c);
    t.ok((await page.textContent('#legend-body')).includes('System call'), 'legend shown');
    await page.click('#color-standard');
    await page.click('#tab-flame');
    const std = await framePixel(page, 'app;other');
    t.ok(!near(std, ctxColor.unknown), 'standard colors restored');
  });

  await at('AT-05', 'Choose v6.6 and open net_rx_action in Bootlin', async (page, t) => {
    await openFile(page, fx('example.folded'));
    await page.fill('#bootlin-version', 'v6.6');
    await doSearch(page, 'net_rx_action', true);
    await page.click('#search-results .result:nth-child(1) .result-main');
    const want = 'https://elixir.bootlin.com/linux/v6.6/ident/net_rx_action';
    t.eq(await page.textContent('#bootlin-url'), want, 'generated URL');
    t.eq(await page.getAttribute('#bootlin-open', 'href'), want, 'link target');
    t.eq(await page.getAttribute('#bootlin-open', 'target'), '_blank', 'opens a new tab');
    t.ok(/noopener/.test(await page.getAttribute('#bootlin-open', 'rel')), 'noopener');
    const [popup] = await Promise.all([env.context.waitForEvent('page'), page.click('#bootlin-open')]);
    await popup.waitForLoadState('domcontentloaded').catch(() => {});
    t.eq(popup.url(), want, 'new tab URL');
    await popup.close();
    t.eq(await page.evaluate(() => LightFlameApp.state.profile.fileName), 'example.folded', 'profile stays open');
    t.eq((await zoomInfo(page)).path, 'ksoftirqd;handle_softirqs;net_rx_action', 'view unchanged');
    t.eq(await page.inputValue('#bootlin-version'), 'v6.6', 'version stays visible');
    await page.fill('#bootlin-version', '6.6;rm');
    t.ok(await page.isVisible('#version-error'), 'invalid version explained');
    t.eq(await page.textContent('#bootlin-url'), want, 'invalid version not used');
    await page.fill('#bootlin-symbol', 'tcp_ack');
    await page.fill('#bootlin-version', 'v6.1');
    t.eq(await page.textContent('#bootlin-url'), 'https://elixir.bootlin.com/linux/v6.1/ident/tcp_ack', 'manual lookup survives a version change');
    await page.fill('#bootlin-symbol', 'not a symbol');
    t.eq(await page.getAttribute('#bootlin-open', 'aria-disabled'), 'true', 'invalid manual symbol disables the link');
    t.note('Bootlin request was answered by a local stub: ' + env.bootlin.slice(-1)[0]);
  });

  await at('AT-06', 'Recursion: root;f;f;leaf 7 and root;f 3', async (page, t) => {
    await openFile(page, fx('recursion.folded'));
    await doSearch(page, 'f', true);
    t.eq(await page.$$eval('#search-results .result .r-w', (e) => e.map((x) => x.textContent)), ['10 · 100.00%', '7 · 70.00%'], 'both occurrences found');
    t.ok((await page.textContent('#search-summary')).includes('100.00%'), 'coverage counts samples once');
    t.ok((await page.textContent('#search-results .result:nth-child(2)')).includes('nested'), 'nested occurrence marked');
    await page.click('#search-results .result:nth-child(1) .r-agg');
    const s = await page.evaluate(() => {
      const a = LightFlameApp.state.sandwich.agg;
      return { total: a.total, self: a.self, callees: a.callees.children.map((c) => [c.name, c.total, c.children.map((d) => [d.name, d.total])]) };
    });
    t.eq(s, { total: 10, self: 3, callees: [['f', 7, [['leaf', 7]]]] }, 'aggregate f');
    t.ok((await page.textContent('#center-total')).includes('self 3'), 'samples ending at the center shown');
  });

  await at('AT-07', 'SVG with shuffled groups, truncated label, 100 vs 90', async (page, t) => {
    const r = await openFile(page, fx('shuffled.svg'));
    t.ok(r.ok, 'import succeeds');
    t.ok((await page.textContent('#svg-notice')).includes('Reconstructed from SVG'), 'persistent notice');
    t.ok((await page.textContent('#info-format')).includes('FlameGraph SVG'), 'format shown');
    t.eq(await page.textContent('#info-total'), 'Total 1,250 samples', 'total from title');
    const LONG = 'parent_function_with_a_rather_long_name_for_truncation';
    await doSearch(page, LONG);
    t.eq(await page.$$eval('#search-results .result', (e) => e.length), 1, 'full title searchable');
    await page.click('#search-results .result:nth-child(1) .result-main');
    const d = await page.evaluate(() => {
      const n = LightFlameApp.state.flame.selected;
      const v = LightFlameApp.views().flameView;
      const gaps = v.rows.flat().filter((h) => h.gap && h.node === n);
      return { path: LightFlame.pathOf(n).map((x) => x.name).join(';'), total: n.total, self: n.self, kids: n.children.map((c) => [c.name, c.total]), gapDrawn: gaps.length === 1 };
    });
    t.eq(d, { path: 'main;' + LONG, total: 100, self: 10, kids: [['child_a', 60], ['child_b', 30]], gapDrawn: true }, 'child paths and remainder');
    const det = await page.textContent('#details-body');
    t.ok(/Self \/ unresolved10 \(0\.80%\)/.test(det.replace(/\s+/g, '')) || det.includes('Self / unresolved'), 'Self / unresolved labeled');
    t.ok(det.includes('10 (0.80%)'), 'remaining 10 shown');
    await doSearch(page, 'push_back');
    t.eq(await page.$$eval('#search-results .r-sym', (e) => e.map((x) => x.textContent)), ['std::vector<int>::push_back(int const&)'], 'escaped characters decoded');
  });

  await at('AT-08', 'User, syscall, nested interrupt, sibling', async (page, t) => {
    await openFile(page, fx('contexts.folded'));
    const base = 'proc;main;work;entry_SYSCALL_64_after_hwframe;do_syscall_64;__x64_sys_read;ksys_read';
    const want = {
      'proc;main': 'user',
      'proc;main;work': 'user',
      'proc;main;compute': 'user',
      [base]: 'syscall',
      [base + ';asm_common_interrupt']: 'hardirq',
      [base + ';asm_common_interrupt;common_interrupt;__common_interrupt;handle_edge_irq;handle_irq_event;__handle_irq_event_percpu;nic_irq_handler']: 'hardirq',
      [base + ';vfs_read']: 'syscall',
      [base + ';vfs_read;copy_to_user']: 'syscall',
    };
    const got = await page.evaluate((keys) => {
      const p = LightFlameApp.state.profile;
      const out = {};
      for (const n of p.nodes) {
        const k = LightFlame.pathOf(n).map((x) => x.name).join(';');
        if (keys.includes(k)) out[k] = n.c.ctx;
      }
      return out;
    }, Object.keys(want));
    for (const k of Object.keys(want)) t.eq(got[k], want[k], k.split(';').slice(-1)[0]);
    await page.click('#color-context');
    await page.waitForTimeout(50);
    t.ok(near(await framePixel(page, 'proc;main'), ctxColor.user), 'user color');
    t.ok(near(await framePixel(page, base + ';vfs_read'), ctxColor.syscall), 'sibling returns to syscall color');
    t.ok(near(await framePixel(page, base + ';asm_common_interrupt'), ctxColor.hardirq), 'interrupt color');
    await doSearch(page, 'work', true);
    await page.click('#search-results .result:nth-child(1) .result-main');
    t.ok((await page.textContent('#details-body')).includes('Caller of syscall entry'), 'inferred rule is named');
  });

  await at('AT-09', 'Empty, malformed, invalid and scripted inputs', async (page, t) => {
    const reqBefore = env.external.length;
    let r = await openFile(page, fx('empty.folded'));
    t.ok(!r.ok && /empty/.test(r.error), 'empty file explained: ' + r.error);
    t.ok(await page.isVisible('#error-banner'), 'error banner shown');
    r = await openFile(page, fx('malformed.svg'));
    t.ok(!r.ok && /Malformed XML/.test(r.error), 'malformed XML explained: ' + r.error);
    r = await openFile(page, fx('invalid.folded'));
    t.ok(!r.ok && /No valid folded stack lines/.test(r.error), 'invalid folded explained: ' + r.error);
    t.ok((await page.textContent('#error-banner')).includes('line 1: missing weight'), 'line numbers shown');
    r = await openFile(page, fx('not-a-flamegraph.svg'));
    t.ok(!r.ok && /No flame graph frames/.test(r.error), 'unsupported SVG explained: ' + r.error);
    t.eq(await page.evaluate(() => LightFlameApp.state.profile), null, 'no empty graph presented');
    r = await openFile(page, fx('script.svg'));
    t.ok(r.ok, 'SVG with active content still opens as data');
    await page.waitForTimeout(300);
    t.eq(await page.evaluate(() => window.__lfInjected), undefined, 'no imported script ran');
    t.eq(await page.evaluate(() => document.querySelectorAll('img, iframe, foreignObject, image, svg').length), 0, 'imported markup never mounted');
    t.ok((await page.textContent('#warnings-body')).includes('Active SVG content ignored'), 'active content reported');
    await doSearch(page, 'onerror');
    t.eq(await page.textContent('#search-results .r-sym'), "<img src=x onerror=window.__lfInjected='xss'>", 'label rendered as text');
    r = await openFile(page, fx('invalid.folded'));
    t.ok(!r.ok, 'invalid file after a valid one');
    t.eq(await page.evaluate(() => LightFlameApp.state.profile.fileName), 'script.svg', 'previous profile kept on failure');
    t.ok((await page.textContent('#error-banner')).includes('still open'), 'user told the old profile is still open');
    r = await openFile(page, fx('partial-invalid.folded'));
    t.ok(r.ok, 'partially invalid file opens');
    const warn = await page.textContent('#warnings-body');
    t.ok(/5 invalid lines were not imported/.test(warn) && warn.includes('line 6:'), 'skipped lines reported by number');
    r = await openFile(page, fx('example.folded'));
    t.ok(r.ok, 'a subsequent valid file opens');
    t.ok(!(await page.isVisible('#error-banner')), 'error cleared');
    // Drag and drop: two files are refused, one file opens.
    const drop = (files) =>
      page.evaluate((files) => {
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(new File([f.text], f.name, { type: 'text/plain' }));
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, files);
    let seq = await page.evaluate(() => LightFlameApp.state.importSeq);
    await drop([{ name: 'a.folded', text: 'a 1\n' }, { name: 'b.folded', text: 'b 1\n' }]);
    await page.waitForFunction((s) => LightFlameApp.state.importSeq > s, seq);
    t.ok((await page.textContent('#error-message')).includes('exactly one file'), 'multiple dropped files refused');
    seq = await page.evaluate(() => LightFlameApp.state.importSeq);
    await drop([{ name: 'dropped.folded', text: 'x;y 4\n' }]);
    await page.waitForFunction((s) => LightFlameApp.state.importSeq > s, seq);
    t.eq(await page.evaluate(() => [LightFlameApp.state.profile.fileName, LightFlameApp.state.profile.total]), ['dropped.folded', 4], 'drag and drop import');
    t.eq(env.external.length - reqBefore, 0, 'no network traffic');
  });

  await at('AT-11', 'Example button: random sample when served, built-in example from disk', async (page, t) => {
    const seqOf = () => page.evaluate(() => LightFlameApp.state.importSeq);
    const clickExample = async () => {
      const seq = await seqOf();
      await page.click('#example-btn');
      await page.waitForFunction((s) => LightFlameApp.state.importSeq > s, seq, { timeout: 60000 });
      return page.evaluate(() => {
        const s = LightFlameApp.state;
        return { file: s.profile && s.profile.fileName, error: s.error && s.error.message, notice: s.notice };
      });
    };
    let st = await clickExample();
    t.eq(st.file, 'example.folded', 'opened from disk: built-in example');
    t.ok(/Opened from disk/.test(st.notice || ''), 'explains why: ' + st.notice);
    t.ok(await page.isVisible('#example-notice'), 'notice shown');
    if (!manifest) {
      t.note('no samples/index.json: served check not run');
      return;
    }
    const servedBefore = env.served.length;
    await page.goto(SERVED_ORIGIN);
    await page.waitForURL(/lightflame\.html$/);
    await page.waitForFunction(() => !!window.LightFlameApp);
    const names = manifest.samples.map((x) => x.file);
    const seen = [];
    for (let i = 0; i < 3; i++) {
      st = await clickExample();
      t.ok(names.includes(st.file), 'loaded a listed sample: ' + st.file);
      t.ok(!st.error, 'no import error: ' + st.error);
      t.ok(/^Random example: /.test(st.notice || '') && st.notice.includes(st.file), 'notice names the sample: ' + st.notice);
      if (seen.length) t.ok(st.file !== seen[seen.length - 1], 'next click loads a different sample');
      seen.push(st.file);
    }
    t.ok(env.served.slice(servedBefore).some((u) => u.endsWith('/samples/index.json')), 'manifest fetched from the same origin');
    t.note('site root redirected to lightflame.html; picked ' + seen.join(', '));
  });

  await at('AT-12', 'perf script: self by offset, scope, faddr2line lines', async (page, t) => {
    const rowsOf = (sel) => page.$$eval(sel + ' tbody tr', (trs) => trs.map((tr) => [(tr.cells[0].firstElementChild || tr.cells[0]).textContent.trim(), (tr.cells[1].textContent.match(/[\d.]+%/) || [''])[0]]));
    const r = await openFile(page, fx('perf-script.perf'));
    t.ok(r.ok, 'import succeeds: ' + r.error);
    t.eq(await page.textContent('#info-format'), 'perf script · 19 samples · _[k]', 'format and sample count');
    t.eq(await page.textContent('#info-total'), 'Total 1,432 cycles:P', 'periods of the first event are the weights');
    t.ok((await page.textContent('#warnings-body')).includes('Only cycles:P samples are shown'), 'skipped event reported');
    await doSearch(page, 'net_devmem_put_net_iov', true);
    t.eq(await page.$$eval('#search-results .result .r-w', (e) => e.map((x) => x.textContent)), ['850 · 59.36%', '150 · 10.47%'], 'both paths found');
    await page.click('#search-results .result:nth-child(1) .result-main');
    let sum = await page.textContent('#hot-summary');
    t.ok(sum.includes('Self 1,000 cycles:P (69.83% of profile) over all 2 paths, sampled at 5 offsets'), 'whole-function summary: ' + sum);
    t.eq(await rowsOf('#hot-table'), [['+0x1f', '79.00%'], ['+0x0', '8.00%'], ['+0xe', '6.40%'], ['+0x24', '4.20%'], ['+0x12', '2.40%']], 'offsets by weight');
    t.eq(await page.$$eval('#hot-plot .hs-bar', (e) => e.length), 5, 'one bar per offset');
    await page.hover('#hot-plot .hs-bar');
    t.eq(await page.textContent('#tooltip .tip-name'), 'net_devmem_put_net_iov+0x1f', 'bar tooltip names the offset');
    await page.click('#hot-scope-path');
    sum = await page.textContent('#hot-summary');
    t.ok(sum.includes('Self 850') && sum.includes('on this path'), 'path scope: ' + sum);
    t.eq((await rowsOf('#hot-table'))[0], ['+0x1f', '81.18%'], 'path scope weights');
    await page.click('#hot-scope-function');
    const want = './scripts/faddr2line vmlinux net_devmem_put_net_iov+0x1f net_devmem_put_net_iov+0x0 net_devmem_put_net_iov+0xe net_devmem_put_net_iov+0x24 net_devmem_put_net_iov+0x12';
    t.eq(await page.inputValue('#hot-cmd'), want, 'faddr2line command');
    await page.click('#hot-copy');
    const copied = await page
      .waitForFunction(() => /^(Copied|Select and copy it)$/.test(document.getElementById('hot-copy').textContent), null, { timeout: 5000 })
      .then(() => true, () => false);
    t.ok(copied, 'copy gives feedback');
    const f2l = fs.readFileSync(fx('faddr2line-devmem.txt'), 'utf8');
    await page.fill('#hot-paste', f2l);
    await page.click('#hot-apply');
    t.eq(await rowsOf('#hot-lines'), [['net/core/devmem.c:354', '92.00%'], ['net/core/devmem.c:353', '8.00%']], 'hot lines of the function');
    t.ok((await page.textContent('#hot-table')).includes('via __refcount_sub_and_test'), 'inline chain shown per offset');
    t.eq(await page.textContent('.hs-axis span:last-child'), '+0x90 (end)', 'function size from faddr2line');
    await page.fill('#bootlin-version', 'v6.6');
    t.eq(await page.getAttribute('#hot-lines a.hs-src-link', 'href'), 'https://elixir.bootlin.com/linux/v6.6/source/net/core/devmem.c#L354', 'source line links follow the Bootlin version');
    t.eq(await page.getAttribute('#hot-lines a.hs-src-link', 'rel'), 'noopener noreferrer', 'link rel');
    await page.click('#hot-table tbody tr:nth-child(3)');
    t.ok(await page.$eval('#hot-plot .hs-bar[data-off="14"]', (e) => e.classList.contains('sel')), 'selecting a row marks its bar');
    await page.click('#hot-scope-path');
    t.eq(await rowsOf('#hot-lines'), [['net/core/devmem.c:354', '92.94%'], ['net/core/devmem.c:353', '7.06%']], 'pasted lines follow the scope');
    await page.click('#hot-scope-function');
    t.ok(!(await page.isVisible('#hot-paste')), 'the faddr2line section folds away once lines are shown');
    await page.click('#hot-src summary');
    await page.fill('#hot-paste', f2l.replace(/\/0x90:/g, '/0x20:'));
    await page.click('#hot-apply');
    const warnText = await page.$$eval('#hot-block .hs-msg.warn-text', (e) => e.filter((x) => x.offsetParent !== null).map((x) => x.textContent).join(' '));
    t.ok(warnText.includes('beyond the end'), 'a different build is detected and the warning is visible: ' + warnText);
    await page.click('#hot-src summary');
    await page.click('#hot-clear');
    t.eq(await page.$('#hot-lines'), null, 'lines cleared');
    await page.click('#aggregate-btn');
    t.ok((await page.textContent('#hot-summary')).includes('Self 1,000'), 'sandwich center shows the whole function');
    t.eq(await page.$('#hot-scope-path'), null, 'no path scope in the sandwich');
    await doSearch(page, 'mlx5e_poll_rx_cq', true);
    await page.click('#search-results .result:nth-child(1) .result-main');
    t.ok((await page.textContent('.hs-dso')).includes('mlx5_core.ko'), 'module binary shown');
    t.ok((await page.inputValue('#hot-cmd')).startsWith('./scripts/faddr2line drivers/net/ethernet/mellanox/mlx5/core/mlx5_core.ko mlx5e_poll_rx_cq+0x13f'), 'module object file in the build tree');
    await openFile(page, fx('example.folded'));
    await doSearch(page, 'copy', true);
    await page.click('#search-results .result:nth-child(1) .result-main');
    t.ok((await page.textContent('#hot-block')).includes('Open perf script output'), 'folded input explains what is needed');
  });

  await at('AT-13', 'Samples menu and ?sample= links', async (page, t) => {
    t.ok(!(await page.isVisible('#sample-select')), 'no Samples menu when opened from disk');
    if (!manifest) {
      t.note('no samples/index.json: served check not run');
      return;
    }
    const loadedAfter = (before) => page.waitForFunction((b) => LightFlameApp.state.importSeq > b && !LightFlameApp.state.exampleLoading, before, { timeout: 60000 });
    const perf = manifest.samples.find((x) => x.file.endsWith('.perf'));
    const svg = manifest.samples.find((x) => x.file.endsWith('.svg'));
    await page.goto(SERVED_ORIGIN + 'lightflame.html');
    await page.waitForSelector('#sample-select', { state: 'visible' });
    const opts = await page.$$eval('#sample-select option', (o) => o.map((x) => x.value).filter(Boolean));
    t.eq(opts.slice().sort(), manifest.samples.map((x) => x.file).sort(), 'the menu lists every sample');
    t.eq(await page.$$eval('#sample-select optgroup', (g) => g.map((x) => x.label)), ['perf script (Self by offset)', 'Folded stacks', 'FlameGraph SVG'], 'grouped by format');
    const seq = await page.evaluate(() => LightFlameApp.state.importSeq);
    await page.selectOption('#sample-select', perf.file);
    await loadedAfter(seq);
    const st = await page.evaluate(() => ({ file: LightFlameApp.state.profile.fileName, format: LightFlameApp.state.profile.format, notice: LightFlameApp.state.notice, menu: document.getElementById('sample-select').value, url: location.href }));
    t.eq([st.file, st.format, st.menu], [perf.file, 'perf-script', ''], 'the chosen sample loads and the menu resets');
    t.ok((st.notice || '').startsWith('Sample: ' + perf.file), 'notice names the sample: ' + st.notice);
    t.eq(st.url, SERVED_ORIGIN + 'lightflame.html?sample=' + perf.file, 'the address names the sample');
    // A shared link to the site root opens that sample.
    await page.goto(SERVED_ORIGIN + '?sample=' + encodeURIComponent(svg.file));
    await page.waitForURL(/lightflame\.html\?sample=/);
    const opened = await page
      .waitForFunction((f) => window.LightFlameApp && LightFlameApp.state.profile && LightFlameApp.state.profile.fileName === f, svg.file, { timeout: 60000 })
      .then(() => true, () => false);
    t.ok(opened, 'a ?sample= link to the site root opens ' + svg.file);
    const own = await openFile(page, fx('example.folded'));
    t.ok(own.ok, 'own file opens');
    t.eq(await page.evaluate(() => location.search), '', 'opening your own file removes ?sample= from the address');
    // An unknown name is explained and loads nothing.
    await page.goto(SERVED_ORIGIN + 'lightflame.html?sample=nope.folded');
    const explained = await page
      .waitForFunction(() => window.LightFlameApp && /no sample named/i.test(LightFlameApp.state.notice || ''), null, { timeout: 30000 })
      .then(() => true, () => false);
    t.ok(explained, 'an unknown sample name is explained');
    t.eq(await page.evaluate(() => LightFlameApp.state.profile), null, 'nothing is loaded for an unknown name');
  });

  return results;
}

/* ------------------------------------------------------------------ */

async function samplesSuite(env, expectations, samplesDir) {
  const out = [];
  for (const e of expectations) {
    const rec = { file: e.file, browser: env.browserName, status: 'pass', failures: [], notes: [], expected: e, observed: {} };
    const t = {
      ok: (c, m) => {
        if (!c) rec.failures.push(m);
      },
      eq: (a, b, m) => {
        if (JSON.stringify(a) !== JSON.stringify(b)) rec.failures.push(m + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
      },
    };
    const errorsBefore = env.pageErrors.length;
    const extBefore = env.external.length;
    let page;
    try {
      page = await freshPage(env);
      const wall0 = Date.now();
      const r = await openFile(page, path.join(samplesDir, e.file));
      rec.observed.wallImportMs = Date.now() - wall0;
      t.ok(r.ok, 'import: ' + (r.error || ''));
      const info = await page.evaluate(() => {
        const s = LightFlameApp.state;
        const p = s.profile;
        return { format: p.format, total: p.total, nodes: p.stats.nodes, stats: p.stats, timing: s.lastImport, ctx: p.contextSummary, warnings: p.warnings.map((w) => w.level + ': ' + w.message) };
      });
      Object.assign(rec.observed, info);
      t.eq(info.total, e.total, 'total');
      t.eq(info.nodes, e.distinctPaths, 'frames (distinct paths)');

      await page.fill('#search-input', e.symbol);
      await page.setChecked('#search-exact', true);
      const searchMs = await page.evaluate(() => {
        const t0 = performance.now();
        LightFlameApp.runSearch();
        return performance.now() - t0;
      });
      const sr = await page.evaluate(() => {
        const r = LightFlameApp.state.search.result;
        const ctx = {};
        for (const n of r.results) ctx[n.c.ctx] = (ctx[n.c.ctx] || 0) + n.total;
        return { n: r.results.length, top: r.results.slice(0, 3).map((n) => [LightFlame.pathOf(n).map((x) => x.name).join(';'), n.total]), coverage: r.coverage, outermost: r.outermost, ctx };
      });
      rec.observed.searchMs = searchMs;
      rec.observed.search = sr;
      t.eq(sr.n, e.paths, 'search path count');
      t.eq(sr.top, e.top, 'top paths and weights');
      t.eq(sr.coverage, e.coverage, 'coverage');
      if (e.expectedContext) {
        const bad = Object.keys(sr.ctx).filter((k) => k !== e.expectedContext);
        t.ok(!bad.length, 'every ' + e.symbol + ' occurrence is ' + e.expectedContext + ' (got ' + JSON.stringify(sr.ctx) + ')');
      }

      await page.click('#search-results .result:nth-child(1) .result-main');
      const z = await zoomInfo(page);
      t.eq([z.path, z.drawnFull], [e.top[0][0], true], 'first result focused and revealed');

      if (e.bootlin) {
        await page.fill('#bootlin-version', 'v6.6');
        t.eq(await page.textContent('#bootlin-url'), e.bootlin, 'Bootlin URL');
      }

      const aggMs = await page.evaluate((sym) => {
        const t0 = performance.now();
        LightFlameApp.openSandwich(sym);
        return performance.now() - t0;
      }, e.symbol);
      const agg = await page.evaluate(() => {
        const a = LightFlameApp.state.sandwich.agg;
        return { total: a.total, callers: a.callers.children.slice(0, 5).map((c) => [c.name, c.total]), callees: a.callees.children.slice(0, 5).map((c) => [c.name, c.total]), ctxW: a.ctxW, callerNodes: a.callerNodes, calleeNodes: a.calleeNodes };
      });
      rec.observed.aggregateMs = aggMs;
      rec.observed.aggregate = agg;
      t.eq(agg.total, e.coverage, 'aggregate center');
      t.eq(agg.callers, e.callers, 'immediate callers');
      t.eq(agg.callees, e.callees, 'immediate callees');

      await page.click('#color-context');
      const drawMs = await page.evaluate(() => {
        LightFlameApp.showFlame();
        LightFlameApp.resetZoom();
        const v = LightFlameApp.views().flameView;
        const t0 = performance.now();
        v.draw();
        return performance.now() - t0;
      });
      rec.observed.fullDrawMs = drawMs;
      t.eq((await zoomInfo(page)).path, '', 'Reset shows the whole profile');
      await page.click('#back-btn');
      t.eq((await zoomInfo(page)).path, e.top[0][0], 'Back after reset returns to the focused occurrence');
    } catch (err) {
      rec.failures.push('exception: ' + String(err.message).split('\n')[0]);
    }
    if (env.pageErrors.length > errorsBefore) rec.failures.push('page errors: ' + env.pageErrors.slice(errorsBefore).join(' | '));
    if (env.external.length > extBefore) rec.failures.push('network requests: ' + env.external.slice(extBefore).join(', '));
    if (rec.failures.length) rec.status = 'fail';
    if (page) await page.close();
    out.push(rec);
  }
  return out;
}

/** Compare paired inputs from the same capture inside the page (Chromium). */
async function pairedComparisons(env, samplesDir, files) {
  const out = [];
  const stems = new Map();
  for (const f of files) {
    const m = /^(.*)\.(svg|folded)$/.exec(f);
    if (!m) continue;
    if (!stems.has(m[1])) stems.set(m[1], {});
    stems.get(m[1])[m[2]] = f;
  }
  const page = await freshPage(env);
  for (const [stem, pair] of stems) {
    if (!pair.svg || !pair.folded) continue;
    const f = fs.readFileSync(path.join(samplesDir, pair.folded), 'utf8');
    const s = fs.readFileSync(path.join(samplesDir, pair.svg), 'utf8');
    const res = await page.evaluate(
      ({ f, s }) => {
        const LF = window.LightFlame;
        const pf = LF.importText('a.folded', f);
        const ps = LF.importText('a.svg', s, { domParser: new DOMParser() });
        const key = (n) => LF.pathOf(n).map((x) => x.name).join('\u0001');
        const fm = new Map();
        for (const n of pf.nodes) if (n.depth) fm.set(key(n), n);
        let matched = 0;
        let missing = 0;
        let mismatch = 0;
        let unresolvedOk = 0;
        let unresolvedBad = 0;
        let ctxAgree = 0;
        let ctxDiffer = 0;
        let omittedWeight = 0;
        const diffs = [];
        for (const n of ps.nodes) {
          if (!n.depth) continue;
          const fn = fm.get(key(n));
          if (!fn) {
            missing++;
            continue;
          }
          matched++;
          if (fn.total !== n.total) mismatch++;
          const visible = new Set(n.children.map((c) => c.name));
          let hidden = fn.self;
          for (const c of fn.children) if (!visible.has(c.name)) hidden += c.total;
          if (hidden === n.self) unresolvedOk++;
          else unresolvedBad++;
          omittedWeight += hidden - fn.self;
          if (fn.c.ctx === n.c.ctx) ctxAgree++;
          else {
            ctxDiffer++;
            if (diffs.length < 5) diffs.push(n.name + ': folded ' + fn.c.ctx + ' / svg ' + n.c.ctx);
          }
        }
        return { totalsEqual: pf.total === ps.total, foldedFrames: pf.nodes.length - 1, svgFrames: ps.nodes.length - 1, matched, missing, mismatch, unresolvedOk, unresolvedBad, ctxAgree, ctxDiffer, diffs, omittedPct: (100 * omittedWeight) / ps.total, svgWarnings: ps.warnings.map((w) => w.message) };
      },
      { f, s }
    );
    out.push(Object.assign({ stem, folded: pair.folded, svg: pair.svg }, res));
  }
  // Kernel-annotated vs plain folded of the same capture.
  for (const k of files.filter((x) => x.endsWith('.kernel.folded'))) {
    const plain = k.replace(/\.kernel\.folded$/, '.folded');
    if (!files.includes(plain)) continue;
    const res = await page.evaluate(
      ({ a, b }) => {
        const LF = window.LightFlame;
        const pk = LF.importText('k.folded', a);
        const pp = LF.importText('p.folded', b);
        const strip = (n) => LF.pathOf(n).map((x) => LF.splitAnnotation(x.name).base).join('\u0001');
        const pm = new Map();
        for (const n of pp.nodes) if (n.depth) pm.set(strip(n), n);
        let same = 0;
        let differ = 0;
        const moves = {};
        for (const n of pk.nodes) {
          if (!n.depth) continue;
          const o = pm.get(strip(n));
          if (!o) continue;
          if (o.c.ctx === n.c.ctx) same++;
          else {
            differ++;
            const t = o.c.ctx + '→' + n.c.ctx;
            moves[t] = (moves[t] || 0) + n.self;
          }
        }
        return { totalsEqual: pk.total === pp.total, framesEqual: pk.nodes.length === pp.nodes.length, same, differ, selfWeightMoves: moves, kernelSummary: pk.contextSummary, plainSummary: pp.contextSummary, total: pk.total };
      },
      { a: fs.readFileSync(path.join(samplesDir, k), 'utf8'), b: fs.readFileSync(path.join(samplesDir, plain), 'utf8') }
    );
    out.push(Object.assign({ stem: k, kernel: k, plain, kind: 'annotation' }, res));
  }
  await page.close();
  return out;
}

/* ------------------------------------------------------------------ */

function summarize(list) {
  const c = { pass: 0, fail: 0, skip: 0 };
  for (const r of list) c[r.status]++;
  return c;
}

function writeReport(args, report) {
  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(path.join(args.out, 'report.json'), JSON.stringify(report, null, 1));
  const L = [];
  const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : String(n));
  L.push('# LightFlame test report', '');
  L.push('Generated ' + report.generated + ' on ' + report.env.os + ', Node ' + report.env.node + '.', '');
  L.push('Browsers: ' + Object.entries(report.env.browsers).map(([k, v]) => k + ' ' + v).join(', ') + '.', '');
  L.push('## Unit tests', '', '| Environment | Pass | Fail | Skip |', '|---|---|---|---|');
  for (const [k, v] of Object.entries(report.unit)) {
    const s = summarize(v);
    L.push('| ' + k + ' | ' + s.pass + ' | ' + s.fail + ' | ' + s.skip + ' |');
  }
  const fails = Object.entries(report.unit).flatMap(([k, v]) => v.filter((r) => r.status === 'fail').map((r) => k + ': ' + r.name + ' — ' + r.error));
  if (fails.length) L.push('', 'Failures:', '', ...fails.map((f) => '- ' + f));
  const skips = Object.entries(report.unit).flatMap(([k, v]) => v.filter((r) => r.status === 'skip').map((r) => k + ': ' + r.name + ' (' + r.reason + ')'));
  if (skips.length) L.push('', 'Skipped:', '', ...skips.map((f) => '- ' + f));
  L.push('', '## Repository checks', '');
  for (const r of report.repo || []) L.push('- ' + r.id + ': ' + r.status.toUpperCase() + ' — ' + r.failures.concat(r.notes).join('; '));
  L.push('', '## Acceptance tests', '', '| ID | Test | Browser | Result | Notes |', '|---|---|---|---|---|');
  for (const r of report.acceptance) {
    L.push('| ' + r.id + ' | ' + r.title + ' | ' + r.browser + ' | ' + r.status.toUpperCase() + ' | ' + r.failures.concat(r.notes).join('; ').replace(/\|/g, '\\|') + ' |');
  }
  if (report.samples.length) {
    L.push('', '## AT-10 · Samples', '');
    L.push('Expectations come from tests/oracle.py, which reads folded lines or SVG titles and geometry independently of the viewer.', '');
    L.push('| File | Format | Size | Expected total | Frames | Symbol | Paths exp/obs | Coverage exp/obs | Callers/callees | Context | Result | Browser | Import ms | Search ms | Aggregate ms | Full draw ms |');
    L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const r of report.samples) {
      const e = r.expected;
      const o = r.observed;
      const s = o.search || {};
      const a = o.aggregate || {};
      L.push(
        '| ' + [
          e.file,
          e.format,
          fmt(e.bytes),
          fmt(e.total),
          fmt(o.nodes),
          '`' + e.symbol + '`',
          e.paths + ' / ' + s.n,
          fmt(e.coverage) + ' / ' + fmt(s.coverage),
          JSON.stringify(a.callers || []) === JSON.stringify(e.callers) && JSON.stringify(a.callees || []) === JSON.stringify(e.callees) ? 'match' : 'differ',
          s.ctx ? Object.entries(s.ctx).map(([k, v]) => k + ' ' + (100 * v / (s.coverage || 1)).toFixed(0) + '%').join(', ') : '',
          r.status.toUpperCase() + (r.failures.length ? ': ' + r.failures.join('; ').replace(/\|/g, '\\|') : ''),
          r.browser,
          o.timing ? o.timing.totalMs.toFixed(0) : '',
          o.searchMs !== undefined ? o.searchMs.toFixed(1) : '',
          o.aggregateMs !== undefined ? o.aggregateMs.toFixed(1) : '',
          o.fullDrawMs !== undefined ? o.fullDrawMs.toFixed(1) : '',
        ].join(' | ') + ' |'
      );
    }
    L.push('', '### Import notes per file', '');
    const seen = new Set();
    for (const r of report.samples) {
      if (seen.has(r.file)) continue;
      seen.add(r.file);
      L.push('- **' + r.file + '**: ' + ((r.observed.warnings || []).join(' / ') || 'none'));
    }
  }
  if (report.paired.length) {
    L.push('', '### Paired inputs from the same capture', '');
    for (const p of report.paired) {
      if (p.kind === 'annotation') {
        L.push('- `' + p.kernel + '` vs `' + p.plain + '`: totals equal ' + p.totalsEqual + ', frame counts equal ' + p.framesEqual + '; same context on ' + fmt(p.same) + ' frames, different on ' + fmt(p.differ) + ' (self weight moved: ' + JSON.stringify(p.selfWeightMoves) + ').');
      } else {
        L.push('- `' + p.svg + '` vs `' + p.folded + '`: totals equal ' + p.totalsEqual + '; ' + fmt(p.svgFrames) + ' SVG frames vs ' + fmt(p.foldedFrames) + ' folded; ' + fmt(p.matched) + ' SVG paths found in folded, ' + p.missing + ' missing, ' + p.mismatch + ' weight mismatches; Self / unresolved equals folded self + omitted children for ' + fmt(p.unresolvedOk) + ' frames (' + p.unresolvedBad + ' differ); weight hidden by omitted narrow frames ' + p.omittedPct.toFixed(3) + '% of the total; contexts agree on ' + fmt(p.ctxAgree) + ', differ on ' + p.ctxDiffer + (p.diffs.length ? ' (' + p.diffs.join('; ') + ')' : '') + '.');
      }
    }
  }
  L.push('', '## Not run', '');
  for (const n of report.notRun) L.push('- ' + n);
  if (!report.notRun.length) L.push('- Nothing was skipped.');
  fs.writeFileSync(path.join(args.out, 'report.md'), L.join('\n') + '\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fixtures = readFixtures(args);
  const report = {
    generated: new Date().toISOString(),
    env: { os: os.type() + ' ' + os.release() + ' ' + os.arch(), node: process.version, browsers: {} },
    unit: {},
    acceptance: [],
    samples: [],
    paired: [],
    notRun: [],
  };
  if (!fixtures['generated/flamegraph-pl.svg']) report.notRun.push('Real flamegraph.pl fixture: pass --flamegraph=DIR (FlameGraph checkout) to include it.');

  report.unit.node = await runNodeUnit(fixtures);
  let failed = report.unit.node.filter((r) => r.status === 'fail').length;
  report.repo = [checkManifest(), ...perfScriptChecks(args)];
  failed += report.repo.filter((r) => r.status === 'fail').length;
  if (!args.flamegraph) report.notRun.push('perf script call trees against stackcollapse-perf.pl: pass --flamegraph=DIR to include it.');

  let sampleFiles = [];
  let expectations = [];
  if (!args.noSamples && fs.existsSync(args.samples)) {
    sampleFiles = fs.readdirSync(args.samples).filter((f) => /\.(svg|folded)$/i.test(f)).sort();
  }
  if (sampleFiles.length && !args.nodeOnly) {
    const r = spawnSync('python3', [path.join(__dirname, 'oracle.py'), args.samples], { encoding: 'utf8', maxBuffer: 64 << 20 });
    if (r.status !== 0) {
      report.notRun.push('AT-10 expectations: tests/oracle.py failed: ' + r.stderr.split('\n').slice(-3).join(' '));
    } else {
      expectations = JSON.parse(r.stdout);
    }
  } else if (args.noSamples) {
    report.notRun.push('AT-10 real-file validation: skipped (--no-samples).');
  } else if (!sampleFiles.length) {
    report.notRun.push('AT-10 real-file validation: no .svg/.folded files in ' + path.relative(ROOT, args.samples) + '/ — pending.');
  }

  if (args.nodeOnly) {
    report.notRun.push('Browser unit tests, acceptance tests and AT-10 (--node-only).');
  } else {
    let pw;
    try {
      pw = require('playwright');
    } catch (e) {
      report.notRun.push('Browser tests: the playwright package is not installed (cd tests && npm install).');
    }
    for (const name of pw ? args.browsers : []) {
      let browser;
      try {
        browser = await pw[name].launch();
      } catch (e) {
        report.notRun.push(name + ': could not launch (' + String(e.message).split('\n')[0] + ').');
        continue;
      }
      report.env.browsers[name] = browser.version();
      const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
      const env = makeEnv(name, context);
      await context.route(/^https?:\/\//, (route) => {
        const u = route.request().url();
        if (u.startsWith(SERVED_ORIGIN)) {
          env.served.push(u);
          const rel = decodeURIComponent(new URL(u).pathname).replace(/^\/+/, '') || 'index.html';
          const file = path.resolve(ROOT, rel);
          if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
          }
          return route.fulfill({ status: 200, contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
        }
        if (u.startsWith('https://elixir.bootlin.com/')) {
          env.bootlin.push(u);
          return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Bootlin stub</title>offline stub' });
        }
        env.external.push(u);
        return route.abort();
      });
      // Browser unit tests inside the real page (its CSP stays active).
      const page = await freshPage(env);
      await page.evaluate((f) => {
        window.LF_FIXTURES = f;
      }, fixtures);
      await page.addScriptTag({ content: HARNESS });
      await page.addScriptTag({ content: UNIT });
      report.unit[name] = await page.evaluate(() => LFTest.run());
      await page.close();
      failed += report.unit[name].filter((r) => r.status === 'fail').length;

      const at = await acceptance(env);
      report.acceptance.push(...at);
      failed += at.filter((r) => r.status === 'fail').length;

      if (expectations.length) {
        const s = await samplesSuite(env, expectations, args.samples);
        report.samples.push(...s);
        failed += s.filter((r) => r.status === 'fail').length;
        if (name === 'chromium') report.paired = await pairedComparisons(env, args.samples, sampleFiles);
      }
      if (env.pageErrors.length) report.notRun.push(name + ' page errors: ' + env.pageErrors.join(' | '));
      await browser.close();
    }
  }

  writeReport(args, report);
  const line = (k, v) => console.log((k + ':').padEnd(22) + v);
  for (const r of report.repo) line(r.id, r.status.toUpperCase() + (r.failures.length ? ': ' + r.failures.join(' | ') : ' (' + r.notes.join('; ') + ')'));
  for (const [k, v] of Object.entries(report.unit)) {
    const s = summarize(v);
    line('unit ' + k, s.pass + ' pass, ' + s.fail + ' fail, ' + s.skip + ' skip');
    for (const r of v.filter((x) => x.status === 'fail')) console.log('   FAIL ' + r.name + ': ' + r.error);
  }
  if (report.acceptance.length) {
    const s = summarize(report.acceptance);
    line('acceptance', s.pass + ' pass, ' + s.fail + ' fail');
    for (const r of report.acceptance.filter((x) => x.status === 'fail')) console.log('   FAIL ' + r.id + ' [' + r.browser + ']: ' + r.failures.join(' | '));
  }
  if (report.samples.length) {
    const s = summarize(report.samples);
    line('samples (AT-10)', s.pass + ' pass, ' + s.fail + ' fail');
    for (const r of report.samples.filter((x) => x.status === 'fail')) console.log('   FAIL ' + r.file + ' [' + r.browser + ']: ' + r.failures.join(' | '));
  }
  for (const n of report.notRun) console.log('not run: ' + n);
  console.log('report: ' + path.relative(process.cwd(), path.join(args.out, 'report.md')));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
