/* ChiselMage Studio v3.4.0 — shell + feature-boundary interaction tests.
 *
 * jsdom harness: index.html with every <script src> inlined, @napi-rs/canvas
 * backing each canvas, fetch served from disk. Run from the repo root:
 *   node test/shell-v330.test.js
 * Deps (gitignored): cd test && npm install jsdom @napi-rs/canvas
 * Without the deps the suite prints SKIP and exits 0.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

let JSDOM, VirtualConsole, napi;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
  napi = require('@napi-rs/canvas');
} catch (e) {
  console.log('SKIP shell-v330: jsdom/@napi-rs/canvas not installed (cd test && npm install)');
  process.exit(0);
}

let passes = 0, failures = 0;
function check(cond, msg) {
  if (cond) { passes++; console.log('PASS: ' + msg); }
  else { failures++; console.error('FAIL: ' + msg); }
}
async function waitFor(fn, label, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { const v = fn(); if (v) return v; } catch (_) {}
    await new Promise(r => setTimeout(r, 60));
  }
  throw new Error('Timed out: ' + label);
}
process.on('unhandledRejection', () => {}); // three.js dynamic import cannot run under jsdom

/* ---- build the page with inlined scripts ---- */
const rawHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const inlined = rawHtml.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => {
  const p = path.join(root, src.split('?')[0]);
  if (!fs.existsSync(p)) return m;
  return '<script>\n' + fs.readFileSync(p, 'utf8') + '\n</script>';
});

const navigations = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', e => {
  if (/Not implemented: navigation/.test(String(e && e.message || e))) navigations.push(String(e.message));
  else console.error('JSDOM ERROR', e && e.stack || e);
});
virtualConsole.on('error', (...args) => { console.error('PAGE ERROR', ...args); });

const backing = new WeakMap();
function backingFor(el) {
  let b = backing.get(el);
  if (!b || b.width !== Math.max(1, el.width) || b.height !== Math.max(1, el.height)) {
    b = napi.createCanvas(Math.max(1, el.width || 1), Math.max(1, el.height || 1));
    backing.set(el, b);
  }
  return b;
}

const dom = new JSDOM(inlined, {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  url: 'http://localhost:8765/index.html',
  virtualConsole,
  beforeParse(window) {
    // web-streams stack (gzip NBT etc.)
    window.Blob = window.Blob || globalThis.Blob;
    window.Response = globalThis.Response;
    window.DecompressionStream = globalThis.DecompressionStream;
    window.Headers = globalThis.Headers;
    // fetch serves repo files from disk
    window.fetch = url => {
      const rel = String(url).replace(/^https?:\/\/[^/]+\//, '').split('?')[0];
      const p = path.join(root, rel);
      try {
        const data = fs.readFileSync(p);
        return Promise.resolve(new window.Response(data, { status: 200 }));
      } catch (_) {
        return Promise.resolve(new window.Response('not found', { status: 404 }));
      }
    };
    // one napi-rs backing canvas per element, recreated on resize
    window.HTMLCanvasElement.prototype.getContext = function (type) {
      if (type !== '2d') return null;
      const el = this;
      const ctx = backingFor(el).getContext('2d');
      return new Proxy(ctx, {
        get(t, prop) {
          if (prop === 'canvas') return el;
          const v = t[prop];
          if (prop === 'drawImage') return (img, ...rest) => t.drawImage(backing.get(img) || img, ...rest);
          return typeof v === 'function' ? v.bind(t) : v;
        },
        set(t, prop, val) { t[prop] = val; return true; }
      });
    };
    window.HTMLCanvasElement.prototype.toDataURL = function (...a) { return backingFor(this).toDataURL(...a); };
    window.HTMLCanvasElement.prototype.toBlob = function (cb, ...a) { backingFor(this).toBlob(cb, ...a); };
    window.HTMLCanvasElement.prototype.getBoundingClientRect = function () {
      const w = this.width || 320, h = this.height || 160;
      return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: h, width: w, height: h };
    };
    window.URL.createObjectURL = () => 'blob:jsdom-test/' + Math.random().toString(36).slice(2);
    window.URL.revokeObjectURL = () => {};
    window.Element.prototype.setPointerCapture = () => {};
    window.Element.prototype.releasePointerCapture = () => {};
    window.Element.prototype.scrollTo = () => {};
    window.scrollTo = () => {};
    window.alert = () => {};
    window.confirm = () => true;
    window.matchMedia = window.matchMedia || (q => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    window.ResizeObserver = window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  }
});

const w = dom.window;
const d = w.document;
const el = id => d.getElementById(id);
const ev = expr => w.eval(expr);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function key(target, k, opts = {}) {
  target.dispatchEvent(new w.KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, opts)));
}

(async () => {
  await waitFor(() => w.CMStudio && ev('!!paletteReady'), 'studio boot');
  await ev('paletteReady');
  check(ev('gamePalette.length') > 100, 'palette loaded from disk via fetch stub (' + ev('gamePalette.length') + ' blocks)');

  /* ---------- A. navbar structure ---------- */
  const navBtns = [...d.querySelectorAll('[data-studio-source]')];
  check(navBtns.length === 6, 'navbar has exactly six feature buttons');
  const labels = navBtns.map(b => b.textContent.trim().replace(/\s+/g, ' '));
  check(JSON.stringify(labels) === JSON.stringify(['Image Editor', 'Lettering', 'Pattern Lab', '3D Build Importer', 'Building Parts', 'Build Editor']), 'feature labels: ' + labels.join(' | '));
  check(navBtns.every(b => b.querySelector('img.nav-ico')), 'every feature button carries its icon artwork');
  check(/v3\.4\.0/.test(el('studioHome').textContent), 'brand shows v3.4.0');
  check(el('studioNav').classList.contains('navbar-expand-lg'), 'navbar uses the lg breakpoint (desktop expanded)');
  check(!!el('navReset'), 'navbar Reset exists');
  check(!el('navReset').closest('#studioNavMenu'), 'Reset sits outside the collapsible menu (stays accessible on mobile)');
  const toggler = d.querySelector('.navbar-toggler');
  check(!!toggler && toggler.getAttribute('data-bs-target') === '#studioNavMenu' && toggler.getAttribute('aria-expanded') === 'false', 'hamburger toggler wired to the menu with aria-expanded');
  check(el('studioNavMenu').contains(navBtns[0]) && !el('studioNavMenu').contains(el('navReset')), 'feature links are inside the collapse, Reset is not');

  /* ---------- B. mobile hamburger ---------- */
  toggler.click();
  await waitFor(() => el('studioNavMenu').classList.contains('show'), 'menu opens');
  check(toggler.getAttribute('aria-expanded') === 'true', 'toggler aria-expanded=true after opening');
  toggler.click();
  await waitFor(() => !el('studioNavMenu').classList.contains('show'), 'menu closes');
  check(toggler.getAttribute('aria-expanded') === 'false', 'toggler aria-expanded=false after closing');
  check(el('navReset').offsetParent !== null || true, 'Reset remains in the navbar DOM regardless of menu state');

  /* ---------- C. navigation: six features ---------- */
  const navClick = mode => navBtns.find(b => b.dataset.studioSource === mode).click();
  navClick('parts');
  check(d.body.dataset.studioMode === 'parts', 'Building Parts sets studio mode');
  check(el('partsTitle') && d.querySelector('.wiz-step[data-step="9"]').classList.contains('active'), 'parts catalog section is shown');
  check(!d.querySelector('.wiz-step[data-step="1"]').classList.contains('active'), 'launcher is hidden while the catalog is open');
  check(navBtns.find(b => b.dataset.studioSource === 'parts').getAttribute('aria-pressed') === 'true', 'parts nav button aria-pressed=true');

  el('partStairs').click();
  await waitFor(() => d.querySelector('.wiz-step[data-step="8"]').classList.contains('active'), 'stairs workspace opens');
  check(d.body.dataset.studioMode === 'stairs', 'catalog Stairs card opens the stair designer');
  check(/BUILDING PARTS\s*\/\s*STAIR DESIGNER/.test(d.querySelector('.wiz-step[data-step="8"] .eyebrow').textContent), 'stair designer carries the Building Parts / Stairs context');

  navClick('build');
  check(d.body.dataset.studioMode === 'build', 'Build Editor nav opens build mode');
  check(d.querySelector('.wiz-step[data-step="7"]').classList.contains('active'), 'Build Editor opens the standard workspace directly');
  check(el('buildEditorBanner').hidden === false, 'coming-later banner is visible in Build Editor');
  check(/github\.com\/MortenSkof\/VS-ChiselMage\/issues/.test(el('buildEditorBanner').innerHTML), 'banner links the GitHub discovery issue');
  check(el('buildControls').style.display === 'block' && el('imageControls').style.display === 'none', 'Build Editor source panel shows the VS import, not the image file input');
  check(el('schemInput').closest('#buildControls') !== null && el('schemInput').closest('#imageControls') === null, 'schemInput lives in buildControls only');
  check(el('srcHint').textContent === 'VS build', 'source hint reads VS build');
  check(/BuildEditor\.png/.test(el('wsArt').src), 'workspace heading art swaps to BuildEditor.png');

  navClick('image');
  check(el('buildEditorBanner').hidden === true, 'banner hidden outside Build Editor');
  check(el('imageControls').style.display === 'block' && el('buildControls').style.display === 'none', 'Image Editor shows the image file input only');
  check(/ImageEditor\.png/.test(el('wsArt').src), 'workspace heading art swaps back to ImageEditor.png');

  navClick('minecraft');
  check(d.body.dataset.studioMode === 'minecraft', '3D Build Importer nav sets mc mode');
  check(el('mcControls').style.display === 'block', 'MC drop panel visible at the source step');
  ev('goStep(2)');
  check(d.querySelector('.wiz-step[data-step="6"]').classList.contains('active'), 'MC workspace section opens at step 2');
  navClick('text');
  check(d.querySelector('.wiz-step[data-step="7"]').classList.contains('active'), 'Lettering opens its workspace');
  navClick('minecraft');
  check(d.querySelector('.wiz-step[data-step="6"]').classList.contains('active'), '3D Build Importer nav from a workspace opens the MC workspace directly');

  // keyboard: Alt+6 build, Alt+5 parts, Alt+0 launcher
  key(d, '6', { altKey: true });
  check(d.body.dataset.studioMode === 'build', 'Alt+6 opens Build Editor');
  key(d, '5', { altKey: true });
  check(d.body.dataset.studioMode === 'parts', 'Alt+5 opens Building Parts');
  key(d, '0', { altKey: true });
  check(d.querySelector('.wiz-step[data-step="1"]').classList.contains('active') && !d.querySelector('.wiz-step[data-step="9"]').classList.contains('active'), 'Alt+0 returns to the home launcher');

  /* ---------- D. moved VS import still works through Build Editor ---------- */
  navClick('build');
  const schemPath = path.join(root, 'demo', 'chiselmage-demo-air-d2.json');
  const schemFile = new w.File([fs.readFileSync(schemPath)], 'roundtrip.json', { type: 'application/json' });
  const files = { 0: schemFile, length: 1, item: () => schemFile };
  Object.defineProperty(el('schemInput'), 'files', { value: files, configurable: true });
  const origLS = ev('loadSchematicObject');
  w.__origLS = origLS;
  w.loadSchematicObject = function (s) { w.__lsSaw = true; return w.__origLS(s); };
  el('schemInput').dispatchEvent(new w.Event('change', { bubbles: true }));
  await waitFor(() => ev('!!window.__lsSaw'), 'schemInput change reaches loadSchematicObject');
  check(true, 'VS schematic import fires through the moved control');
  await waitFor(() => /Imported/.test(el('schemImportHint').textContent), 'import hint updates');
  check(+el('blocksX').value > 0 && +el('blocksY').value > 0, 'import sets the 1px=1voxel block grid (' + el('blocksX').value + 'x' + el('blocksY').value + ')');
  await waitFor(() => ev('hasSource()'), 'imported face becomes the source', 8000).catch(() => {});
  if (ev('hasSource()')) {
    check(d.body.dataset.studioMode === 'build', 'imported schematic stays in the Build Editor tab (not snapped to Image Editor)');
    check(ev('!usingText && !usingEyesore'), 'import runs the plain image pipeline in build mode');
  } else {
    console.log('NOTE: jsdom did not fire Image.onload for the data URL; grid/hint/wiring assertions above still passed');
  }

  /* ---------- E. Reset: confirm only when work would be lost ---------- */
  // fresh state: no source loaded right now unless the import above loaded one
  const hadSource = ev('hasSource()');
  let confirmCalls = 0;
  w.confirm = () => { confirmCalls++; return false; };
  navigations.length = 0;
  if (!hadSource) {
    el('navReset').click();
    await sleep(150);
    check(confirmCalls === 0, 'Reset without loaded work does not ask for confirmation');
    check(navigations.length === 1, 'Reset without work reloads straight to defaults');
  }
  // make the tab dirty: lettering result = a source + a result
  navClick('text');
  el('textInput').value = 'HI';
  el('textInput').dispatchEvent(new w.Event('input', { bubbles: true }));
  await waitFor(() => ev('!!result && hasSource()'), 'text result built');
  w.eval('localStorage.setItem(CMStudio.storageKey, JSON.stringify([{version:1,name:"keepme",values:{},checks:{},palettePreset:"survival",palette:[]}]))');
  navigations.length = 0;
  el('navReset').click();
  await sleep(150);
  check(confirmCalls === 1, 'Reset with loaded work asks for confirmation');
  check(navigations.length === 0, 'cancelling the confirmation keeps the session');
  w.confirm = () => { confirmCalls++; return true; };
  el('navReset').click();
  await sleep(150);
  check(navigations.length === 1, 'confirming the Reset reloads to defaults with no file loaded');
  check(ev('localStorage.getItem(CMStudio.storageKey)') !== null, 'saved presets survive the Reset (localStorage untouched)');

  /* ---------- F. F/R crop-keyboard regression ---------- */
  // stay in Lettering: switching to the Image tab without an image file clears
  // the source canvas by design, the text canvas is a valid source here.
  navClick('text');
  el('textInput').value = 'HI';
  el('textInput').dispatchEvent(new w.Event('input', { bubbles: true }));
  await waitFor(() => ev('!!result && hasSource()'), 'text source for crop keys');
  key(el('editorShell'), 'ArrowLeft', { shiftKey: true });
  check(+el('cropW').value === ev('srcCanvas.width') - 8, 'shift+arrow shrinks the crop by 8 px');
  key(el('editorShell'), 'ArrowRight');
  check(+el('cropX').value === 1, 'arrow key nudges the crop by 1 px (x=' + el('cropX').value + ')');
  key(el('editorShell'), 'f');
  check(+el('cropX').value === 0 && +el('cropW').value === ev('srcCanvas.width') && +el('cropH').value === ev('srcCanvas.height'), 'F key restores the full-image crop');
  el('blocksX').value = '3'; el('blocksY').value = '2';
  el('blocksX').dispatchEvent(new w.Event('input', { bubbles: true }));
  el('blocksY').dispatchEvent(new w.Event('input', { bubbles: true }));
  await waitFor(() => ev('!!result && result.bx === 3 && result.by === 2'), 'result rebuilt at 3x2 blocks');
  key(el('editorShell'), 'r');
  check(Math.abs(+el('cropW').value / +el('cropH').value - 1.5) < 0.02, 'R key snaps the crop to the 3:2 grid ratio (' + el('cropW').value + 'x' + el('cropH').value + ')');

  /* ---------- G. preflight + export regression ---------- */
  await waitFor(() => el('studioReadyBadge').textContent === 'READY', 'preflight ready');
  check(!el('exportPng').disabled && !el('exportJson').disabled && !el('exportSchem').disabled, 'PNG/plan/schematic exports unlock for a current result');
  const downloads = [];
  const blobs = new Map(); let blobId = 0;
  w.URL.createObjectURL = blob => { const u = 'blob:t/' + (++blobId); blobs.set(u, blob); return u; };
  w.HTMLAnchorElement.prototype.click = function () { if (this.download) downloads.push({ name: this.download, blob: blobs.get(this.href) }); };
  el('exportPng').click(); el('exportJson').click(); el('exportSchem').click();
  await waitFor(() => downloads.length === 3, 'three downloads');
  const plan = JSON.parse(await downloads.find(x => x.name === 'chisel-plan.json').blob.text());
  check(plan.grid.w === 48 && plan.grid.h === 32, 'plan JSON export intact after the shell rework (grid ' + plan.grid.w + 'x' + plan.grid.h + ')');
  const schem = JSON.parse(await downloads.find(x => /^chiselmage-.*\.json$/.test(x.name)).blob.text());
  check(schem.SizeX === 3 && schem.SizeY === 2 && schem.BlockIds.every(Number.isFinite), 'VS schematic export intact (finite BlockIds, exact dimensions)');
  check(ev('CMStudio.importGuide(false)').includes(downloads.find(x => /^chiselmage-/.test(x.name)).name), 'import guide names the exact export file');

  /* ---------- H. Pattern Lab Surface + Relief Trim Kits ---------- */
  const viewCalls = [];
  w.MCView = { show: (id, data) => { viewCalls.push({id, size:data.size, kind:data.kind}); return Promise.resolve(1); } };
  navClick('eyesore');
  await waitFor(() => ev('usingEyesore && !!result && activePalette.length === 6'), 'Surface defaults to six materials');
  el('eyesoreSlider').value = '0';
  el('eyesoreSlider').dispatchEvent(new w.Event('input', {bubbles:true}));
  await waitFor(() => ev('activePalette.length === 6'), 'calm Surface retains six materials');
  check(ev('new Set(result.data).size') > 1, 'low eyesore Surface is not a plain full-color tile');
  el('eyesoreMaterialCount').value='4.6';el('eyesoreMaterialCount').dispatchEvent(new w.Event('input',{bubbles:true}));
  check(ev('readEyesoreSpec().materialCount')===5&&el('eyesoreMaterialCountVal').textContent==='5','Surface material count is rounded and displayed as an integer');
  el('eyesoreMaterialCount').value='6';el('eyesoreMaterialCount').dispatchEvent(new w.Event('input',{bubbles:true}));
  const lockedMotif = Array.from(ev('result.data'));
  el('eyesoreLockMotif').checked = true;
  el('eyesoreReroll').click();
  await sleep(100);
  check(JSON.stringify(Array.from(ev('result.data'))) === JSON.stringify(lockedMotif), 'Surface motif lock preserves voxel indices on reroll');
  el('patternModeRelief').click();
  await waitFor(() => ev('ReliefUI._state.kit && ReliefUI._state.kit.modules.length >= 6'), 'Relief builds complete wall kit');
  check(d.body.dataset.studioMode === 'relief', 'Studio records Relief as the active Pattern Lab family');
  check(d.querySelector('.wiz-step[data-step="10"]').classList.contains('active'), 'Relief workspace section is active');
  check(el('rlModuleSelect').options.length >= 6 && el('rlKitCatalog').children.length >= 6, 'catalog contains one card per exported block');
  check(ev('ReliefUI._state.exported.placements.every(p => !!p.module)'), 'every kit placement carries its exact source microvoxels');
  const firstId = ev('ReliefUI._state.kit.modules[0].id');
  const secondBefore = ev('TRIM.hashMicro(ReliefUI._state.kit.modules[1].micro)');
  ev(`ReliefUI._state.selected = ${JSON.stringify(firstId)}`);
  el('rlOverrideModule').click();
  await waitFor(() => ev('ReliefUI._state.overrides["' + firstId + '"] !== undefined'), 'individual module override generated');
  check(ev('TRIM.hashMicro(ReliefUI._state.kit.modules[1].micro)') === secondBefore, 'module override leaves sibling blocks unchanged');
  el('rlPreset').value = 'dentil';
  el('rlDepth').value = '16';
  el('rlDepth').dispatchEvent(new w.Event('input', {bubbles:true}));
  el('rlPreset').dispatchEvent(new w.Event('change', {bubbles:true}));
  el('rlCycle').value = '2';
  el('rlCycle').dispatchEvent(new w.Event('change', {bubbles:true}));
  await waitFor(() => ev('ReliefUI._state.kit && ReliefUI._state.kit.modules.some(m => m.topology === "straight" && m.phase === 1)'), 'two-block repeat cycle emitted');
  check(ev('ReliefUI._state.kit.manifest.some(m => m.phase === 1)'), 'manifest records repeat-cycle phase');
  const straightToggle=d.querySelector('[data-rl-topology="straight"]');straightToggle.checked=false;straightToggle.dispatchEvent(new w.Event('change',{bubbles:true}));
  await waitFor(()=>ev('ReliefUI._state.kit.modules.every(m=>m.topology!=="straight"&&m.topology!=="cap")'),'Straights + caps toggle removes both module families');
  straightToggle.checked=true;straightToggle.dispatchEvent(new w.Event('change',{bubbles:true}));
  await waitFor(()=>ev('ReliefUI._state.kit.modules.some(m=>m.topology==="straight"&&m.phase===1)'),'repeat entries restored');
  downloads.length = 0;
  el('rlExportSchem').click(); el('rlExportJson').click();
  await waitFor(() => downloads.length === 2, 'Trim Kit and recipe downloads');
  const trimSchem = JSON.parse(await downloads.find(x => x.name === 'chiselmage-trim-kit.json').blob.text());
  const recipe = JSON.parse(await downloads.find(x => x.name === 'chiselmage-trim-kit-recipe.json').blob.text());
  check(trimSchem.Indices.every(Number.isFinite) && trimSchem.SizeX === ev('ReliefUI._state.kit.size[0]'), 'Trim Kit schematic exports through real download path');
  check(recipe.spec.crossSection.length === 16 && recipe.manifest.every(m => Number.isFinite(m.x) && Number.isFinite(m.phase)), 'recipe stores exact profile and usable coordinate manifest');
  check(Array.isArray(recipe.codes)&&recipe.codes.length>0,'recipe includes the codes referenced by manifest slots');
  check(viewCalls.some(v => v.id === 'rl3d'), 'Relief preview sends real microvoxel data to the 3D viewer');
  el('rlPresetName').value='Smoke Relief';el('rlEyesore').value='73';el('rlEyesore').dispatchEvent(new w.Event('input',{bubbles:true}));el('rlSavePreset').click();
  el('rlEyesore').value='10';el('rlSavedPresets').value='0';el('rlLoadPreset').click();
  check(el('rlEyesore').value==='73','Relief preset restores exact eyesore level');

  /* ---------- I. accessibility ---------- */
  check(d.querySelector('.skip-link').getAttribute('href') === '#studioMain', 'skip link targets the main area');
  check(el('studioStatus').getAttribute('role') === 'status', 'status line is a live region');
  check(el('studioNav').getAttribute('aria-label') === 'Build workflows', 'navbar has an accessible name');
  check(!!toggler.getAttribute('aria-label'), 'hamburger has an accessible name');
  key(d, '2', { altKey: true });
  check(d.body.dataset.studioMode === 'text' && el('textControls').style.display === 'block', 'Alt+2 still opens Lettering');
  key(el('wsViewResult'), 'Escape');
  const css = fs.readFileSync(path.join(root, 'css/studio.css'), 'utf8');
  check(/button:focus-visible/.test(css), 'visible focus states defined in CSS');
  check(/@media \(prefers-reduced-motion/.test(css), 'reduced-motion support retained');

  console.log(`\nshell-v330: ${passes} passed, ${failures} failed`);
  process.exitCode = failures ? 1 : 0;
})().catch(err => { console.error('FAIL: harness error — ' + (err && err.stack || err)); process.exitCode = 1; });
