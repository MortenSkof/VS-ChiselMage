/* ChiselMage stair designer — browser wiring (v2.17).
 *
 * Bridges the pure geometry in js/stairs.js to the workspace UI: source card
 * entry, live knob → rebuild → 3D preview (MCView), the materials legend with
 * searchable replace + confirm recap, and the VS WorldEdit schematic download.
 * DOM-only; all logic lives in js/stairs.js (node-tested).
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    palette: null,          // block-palette.json entries
    byCode: {},             // code (game:-prefixed) -> entry
    model: null,            // last Stairs.build result
    preview: null,          // last preview payload
    lastJson: null,         // serialized schematic of the last build
    lastStats: null,
    rebuilding: false,
    pending: false,
    pickingRole: null       // 'main' | 'rail' | 'tread' while the picker is open
  };

  var ROLES = [
    { id: 'main', label: 'Main', hint: 'treads, risers, landing, underside' },
    { id: 'rail', label: 'Railing accent', hint: 'posts, rails, balustrade' },
    { id: 'tread', label: 'Tread nosing accent', hint: 'front edge of every tread' }
  ];

  /* ------------------------------------------------------------ palette */
  function loadPalette() {
    return fetch('block-palette.json').then(function (r) { return r.json(); })
      .then(function (data) {
        state.palette = (data.blocks || []).map(function (b) {
          var code = b.code.indexOf(':') < 0 ? 'game:' + b.code : b.code;
          var e = { name: b.name, code: code, color: b.color || '#888888', category: b.category || '' };
          state.byCode[code] = e;
          return e;
        });
        renderMatRows();
        rebuild();
      })
      .catch(function (err) {
        console.error('palette load failed', err);
        if ($('stMatHint')) $('stMatHint').textContent = 'palette failed to load';
      });
  }

  function colorFor(code) {
    var e = state.byCode[code];
    return e ? e.color : '#888888';
  }
  function nameFor(code) {
    var e = state.byCode[code];
    return e ? e.name : code.replace(/^game:/, '');
  }

  /* ------------------------------------------------------------- spec */
  function readSpec() {
    return {
      shape: $('stShape').value,
      orientation: $('stOrient').value,
      going: +$('stGoing').value,
      chunky: $('stChunky').checked,
      width: +$('stWidth').value,
      rise: +$('stRise').value,
      landingDepth: +$('stLanding').value,
      headroom: +($('stHeadroom') ? $('stHeadroom').value : 4),
      widthMode: $('stWidthMode').value,
      underside: $('stUnderside').value,
      railStyle: $('stRailStyle').value,
      railLeft: $('stRailLeft').checked,
      railRight: $('stRailRight').checked,
      nosing: $('stNosing').checked,
      mats: {
        main: $('stMatMain').dataset.code || 'game:stonebricks-andesite',
        rail: $('stMatRail').dataset.code || 'game:planks-oak',
        tread: $('stMatTread').dataset.code || 'game:planks-oak'
      }
    };
  }

  /* ----------------------------------------------------------- rebuild */
  function rebuild() {
    if (state.rebuilding) { state.pending = true; return; }
    state.rebuilding = true;
    var spec;
    try { spec = readSpec(); } catch (e) { state.rebuilding = false; return; }
    var model, exp, pv;
    try {
      model = Stairs.build(spec);
      exp = Stairs.toSchematic(model);
      pv = Stairs.preview(model);
    } catch (err) {
      state.rebuilding = false;
      $('st3dEmpty').innerHTML = '<div class="big">⚠️</div>' + String(err.message || err);
      $('st3dEmpty').style.display = 'block';
      $('st3dHost').style.display = 'none';
      $('stExportSchem').disabled = true;
      var badge = $('stReadyBadge');
      badge.textContent = 'WAITING';
      badge.classList.remove('ready');
      if (state.pending) { state.pending = false; setTimeout(rebuild, 50); }
      return;
    }
    state.model = model; state.preview = pv;
    state.lastJson = JSON.stringify(exp.schematic);
    state.lastStats = exp.stats;

    $('st3dEmpty').style.display = 'none';
    $('st3dHost').style.display = 'block';
    $('stExportSchem').disabled = false;

    updateHints(model, exp);
    renderMatRows();
    var colors = {};
    model.codes.forEach(function (c, i) { colors[i] = colorFor(c); });
    MCView.show('st3d', {
      size: pv.size, blocks: pv.blocks, kind: pv.kind, matIdx: pv.matIdx,
      microMap: pv.microMap, showMicro: $('stShowMicro').checked, colors: colors
    }, { onDone: function (total) {
      $('st3dHud').textContent = total + ' cubes drawn';
    } });
    state.rebuilding = false;
    if (state.pending) { state.pending = false; setTimeout(rebuild, 50); }
  }

  function updateHints(model, exp) {
    var stats = exp.stats;
    var s = model.spec;
    $('stShapeHint').textContent = { straight: 'straight', L: 'L-turn', U: 'U-turn',
      switchback: 'switchback tower' }[s.shape];
    $('stDimHint').textContent = s.width + ' wide · rise ' + s.rise + (s.chunky ? ' · chunky' : ' · half-steps');
    $('stRailHint').textContent = s.railStyle === 'none' ? 'none'
      : (s.railStyle === 'posts' ? 'posts + rail' : 'balustrade');
    $('stLandingRow').style.display = s.shape === 'straight' ? 'none' : 'block';
    var sb = s.shape === 'switchback';
    if ($('stHeadroomRow')) $('stHeadroomRow').style.display = sb ? 'block' : 'none';
    if ($('stHeadroomHint')) $('stHeadroomHint').style.display = sb ? 'block' : 'none';
    $('stWidthNote').textContent = s.widthMode === 'clear' ? '(rails extra: R W W W R)'
      : '(rails inclusive: R+W … +R)';
    $('stGoing').disabled = s.chunky;
    $('stUndersideHint').textContent = s.chunky && s.underside === 'rims'
      ? 'Rims are a chiseled feature — chunky full-block steps use the solid angled underside instead.'
      : s.underside === 'rims'
      ? 'Rims: stringer beams one per ~3 blocks of walking width (outer ones flush under the rails), ½ block thick along the tread line — closed at the beams, open and airy underneath between them.'
      : s.underside === 'solid'
      ? 'Solid: the space below the treads fills to the tread-bottom line, giving a flat angled surface from the side.'
      : 'Open: treads only — light but see-through from the side.';
    $('stSourceContext').textContent = s.shape + ' · ' + model.size[0] + '×' + model.size[2] +
      ' plan · rise ' + s.rise;
    $('stExportSize').textContent = model.size.join('×') + ' · ' +
      Math.round(stats.jsonBytes / 1024) + ' KiB';
    $('stStatsSummary').textContent = stats.blocks + ' blocks · ' + stats.chiselOps +
      ' chisel ops · ' + stats.materials + ' materials · walking rise per step ' +
      (s.chunky ? '1 block (jump)' : '0.5 block (slab)');
    var cards = [
      ['Size', model.size.join(' × ')],
      ['Blocks', stats.blocks],
      ['Chiseled', stats.chiseledCells],
      ['Chisel ops', stats.chiselOps]
    ];
    $('stStatsCards').innerHTML = cards.map(function (c) {
      return '<div class="stat-card"><div class="stat-card-label">' + c[0] +
             '</div><div class="stat-card-value">' + c[1] + '</div></div>';
    }).join('');
    var items = [
      { ok: true, text: s.shape + ' staircase · width ' + s.width + ' (' + s.widthMode +
        ') · rise ' + s.rise + ' blocks' },
      { ok: true, text: s.chunky ? 'Chunky 1-block steps — needs jumping or a stepup mod'
                                 : 'Chiseled half-steps — 0.5 m rise, walkable unmodded' },
      { ok: true, text: 'Going ' + s.going + ' block/step · rails: ' + s.railStyle +
        (s.railStyle !== 'none' ? (s.railLeft ? ' left' : '') + (s.railRight ? ' right' : '') : '') },
      { ok: true, text: 'Underside: ' + (s.underside === 'rims'
          ? 'stringer beams, ' + state.model.rimCount + ' rim' + (state.model.rimCount === 1 ? '' : 's')
          : s.underside === 'solid' ? 'flat angled surface' : 'open, treads only') +
        ' · landing depth ' + s.landingDepth },
      { ok: true, text: sb
        ? 'Switchback tower: headroom ' + s.headroom + ' blocks at crossings (gap ' +
          (s.headroom + 0.5) + ' m with half-steps) — repeats in the same footprint'
        : 'Landing depth ' + s.landingDepth + ' blocks' },
      { ok: stats.jsonBytes <= 200 * 1024,
        warn: stats.jsonBytes > 200 * 1024,
        text: stats.jsonBytes > 200 * 1024
          ? (stats.jsonBytes / 1024).toFixed(0) + ' KiB — use server-side WorldEdit (client dialog limit ~200 KiB).'
          : (stats.jsonBytes / 1024).toFixed(0) + ' KiB — within the approximate client dialog limit.' }
    ];
    $('stPreflight').innerHTML = items.map(function (item) {
      return '<li class="' + (item.warn ? 'warn' : item.ok ? 'ok' : '') + '">' + item.text + '</li>';
    }).join('');
    var badge = $('stReadyBadge');
    badge.textContent = 'READY';
    badge.classList.add('ready');
    badge.classList.remove('busy');
    $('stExportSchem').disabled = false;
  }

  /* ------------------------------------------------- materials legend */
  function renderMatRows() {
    if (!state.palette) return;
    var spec = readSpec();
    var counts = state.model ? Stairs.roleRecap(state.model) : [0, 0, 0];
    ROLES.forEach(function (role) {
      var host = $('stMat' + role.id.charAt(0).toUpperCase() + role.id.slice(1));
      if (!host) return;
      var code = spec.mats[role.id];
      var slot = state.model ? state.model.slotOf[code] : null;
      var count = slot !== null && slot !== undefined ? counts[slot] : 0;
      host.dataset.code = code;
      host.innerHTML =
        '<span class="st-mat-chip" style="background:' + colorFor(code) + '"></span>' +
        '<span class="st-mat-info"><div class="st-mat-role">' + role.label +
        ' <span style="color:var(--dim)">· ' + role.hint + '</span></div>' +
        '<div class="st-mat-name">' + nameFor(code) +
        ' <span class="st-mat-count">(' + count + ' blocks)</span></div></span>' +
        '<button type="button" class="secondary small st-mat-change" data-role="' + role.id +
        '">Change</button>';
    });
  }

  function openPicker(role) {
    state.pickingRole = role;
    $('stMatPicker').style.display = 'block';
    $('stMatSearch').value = '';
    renderMatList('');
    $('stMatSearch').focus();
  }
  function closePicker() {
    state.pickingRole = null;
    $('stMatPicker').style.display = 'none';
    $('stMatList').innerHTML = '';
  }
  function renderMatList(q) {
    var ql = String(q || '').toLowerCase();
    var items = state.palette.filter(function (b) {
      return !ql || b.name.toLowerCase().indexOf(ql) >= 0 ||
             b.code.toLowerCase().indexOf(ql) >= 0 ||
             b.category.toLowerCase().indexOf(ql) >= 0;
    }).slice(0, 300);
    $('stMatList').innerHTML = items.map(function (b) {
      return '<div class="st-mat-item" data-code="' + b.code + '">' +
             '<span class="st-mat-chip" style="background:' + b.color + '"></span>' +
             '<span>' + b.name + '</span>' +
             '<span style="color:var(--dim);font-size:.68rem;margin-left:auto">' +
             b.category + '</span></div>';
    }).join('') || '<div class="hint" style="padding:8px">No match</div>';
  }

  function applyMaterialChange(role, newCode) {
    var spec = readSpec();
    var oldCode = spec.mats[role];
    if (oldCode === newCode) { closePicker(); return; }
    var roleLabel = { main: 'Main material', rail: 'Railing accent', tread: 'Tread nosing accent' }[role];
    var counts = state.model ? Stairs.roleRecap(state.model) : [0, 0, 0];
    var slot = state.model ? state.model.slotOf[oldCode] : null;
    var count = slot !== null && slot !== undefined ? counts[slot] : 0;
    var roleNote = {
      main: 'every tread, riser, landing block and underside fill',
      rail: 'every post, rail beam and balustrade wall',
      tread: 'the nosing edge of every tread'
    }[role];
    var ok = confirm(
      roleLabel + ': ' + nameFor(oldCode) + ' → ' + nameFor(newCode) + '\n\n' +
      'Replaces the material on ' + roleNote + ' — about ' + count +
      ' blocks currently use ' + nameFor(oldCode) + (slot !== null && spec.mats.rail === oldCode &&
      spec.mats.tread === oldCode && role !== 'main' ? ' (shared by two roles)' : '') + '.\n\n' +
      'The staircase rebuilds with the new material.');
    if (!ok) return;
    // dataset rows are the source of truth for readSpec()
    $('stMat' + role.charAt(0).toUpperCase() + role.slice(1)).dataset.code = newCode;
    closePicker();
    rebuild();
  }

  /* ----------------------------------------------------------- export */
  function downloadSchematic() {
    if (!state.lastJson) return;
    var s = state.model.spec;
    var base = 'stairs-' + s.shape + '-w' + s.width + '-h' + s.rise +
               (s.chunky ? '-chunky' : '');
    var fname = window.MCFilename
      ? window.MCFilename.forExport(base, 1)
      : base + '-' + Date.now().toString(36) + '.json';
    var blob = new Blob([state.lastJson], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = fname;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 200);
  }

  /* ------------------------------------------------------------ entry */
  function activateCard() {
    if (window.CMStudio && typeof window.CMStudio.openWorkflow === 'function') {
      window.CMStudio.openWorkflow('stairs');   // studio owns navigation
      return;
    }
    ['choiceImage', 'choiceText', 'choiceEyesore', 'choiceMinecraft', 'choiceParts', 'choiceBuild']
      .forEach(function (id) { if ($(id)) $(id).classList.remove('active'); });
    var own = $('choiceStairs') || $('partStairs');
    if (own) own.classList.add('active');
    ['imageControls', 'textControls', 'eyesoreControls', 'buildControls', 'mcControls']
      .forEach(function (id) { if ($(id)) $(id).style.display = 'none'; });
    if (typeof setWizardMode === 'function') setWizardMode('stairs');
    goStep(2);
    requestAnimationFrame(rebuild);
  }

  function wire() {
    var card = $('choiceStairs') || $('partStairs');
    if (!card) return;
    card.onclick = activateCard;

    // knob events: select/number -> change+input, checkbox -> change
    var ids = ['stShape', 'stOrient', 'stGoing', 'stChunky', 'stWidth', 'stRise',
               'stLanding', 'stHeadroom', 'stWidthMode', 'stUnderside', 'stRailStyle',
               'stRailLeft', 'stRailRight', 'stNosing'];
    var deb = null;
    function queueRebuild() {
      if (deb) clearTimeout(deb);
      deb = setTimeout(rebuild, 150);
    }
    ids.forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('change', queueRebuild);
      el.addEventListener('input', queueRebuild);
    });
    $('stRiseQuick').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-rise]');
      if (!b) return;
      $('stRise').value = b.dataset.rise;
      queueRebuild();
    });

    // materials legend + picker (delegated — rows re-render)
    $('stSide').addEventListener('click', function (e) {
      var change = e.target.closest('.st-mat-change');
      if (change) { openPicker(change.dataset.role); return; }
      var item = e.target.closest('.st-mat-item');
      if (item && state.pickingRole) {
        applyMaterialChange(state.pickingRole, item.dataset.code);
        return;
      }
      if (state.pickingRole && !e.target.closest('#stMatPicker')) closePicker();
    });
    $('stMatSearch').addEventListener('input', function () {
      renderMatList(this.value);
    });
    $('stMatSearch').addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closePicker();
      if (e.key === 'Enter') {
        var first = $('stMatList').querySelector('.st-mat-item');
        if (first && state.pickingRole) applyMaterialChange(state.pickingRole, first.dataset.code);
      }
    });

    $('stShowMicro').addEventListener('change', function () {
      if (state.preview && state.model) {
        var colors = {};
        state.model.codes.forEach(function (c, i) { colors[i] = colorFor(c); });
        MCView.show('st3d', {
          size: state.preview.size, blocks: state.preview.blocks,
          kind: state.preview.kind, matIdx: state.preview.matIdx,
          microMap: state.preview.microMap, showMicro: this.checked, colors: colors
        }, { onDone: function (total) { $('st3dHud').textContent = total + ' cubes drawn'; } });
      }
    });

    $('stExportSchem').onclick = downloadSchematic;
    $('stBackToStart').onclick = function () { goStep(1); };

    loadPalette();
  }

  window.StairsUI = Object.freeze({
    rebuild: function () { rebuild(); },
    status: function () {
      if (!state.lastStats) return null;
      var s = state.model.spec;
      return 'Stairs workspace · ' + s.shape + ' · rise ' + s.rise + ' · ' +
             state.lastStats.blocks + ' blocks · current schematic ready.';
    }
  });

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
