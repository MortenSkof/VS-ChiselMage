/* ChiselMage Minecraft-import 3D viewer (three.js, vendored in js/vendor/).
 *
 * Renders a voxel grid with one InstancedMesh per material colour, chunked so
 * instance counts stay sane. Only surface cells are drawn for large builds —
 * occluded interiors are invisible anyway, and it keeps 1M+ builds fluid.
 * A crop box is visualised by dimming everything outside it.
 *
 * Air is decided per cell either by palette index (data.airSet) or by a
 * parallel kind array (data.kind: 0 air, 1 plain, 2 chiseled) — the VS-result
 * preview uses the kind array. Chiseled blocks render as full cubes in their
 * majority colour by default; with data.showMicro each chiseled block's 16³
 * micro-voxels are drawn as 1/16 cubes instead (air-adjacent + outer-face
 * voxels only, so interior fill is skipped).
 *
 * Browser-only. Exposes window.MCView.
 */
(function (root) {
  'use strict';

  var viewers = {};   // canvasId -> viewer state

  var DIM_COLOR = 0x3a3a42;   // outside-crop tint
  var SHELL_THRESHOLD = 200000; // above this, render only air-adjacent cells
  var AIRVOX = 255;             // micro-voxel air marker (matches mctransform)

  function init(canvasId) {
    if (viewers[canvasId]) return Promise.resolve(viewers[canvasId]);
    return import('./vendor/three.module.min.js').then(function (THREE) {
      return import('./vendor/OrbitControls.js').then(function (OC) {
        var canvas = document.getElementById(canvasId);
        var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        var scene = new THREE.Scene();
        scene.background = new THREE.Color(0x191722);
        var camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10000);
        var controls = new OC.OrbitControls(camera, canvas);
        controls.enableDamping = true;
        controls.dampingFactor = 0.12;

        // three r155+ physical light units: legacy-intensity values read ~pi
        // times too dark — the first render came out as a near-black silhouette
        scene.add(new THREE.HemisphereLight(0xdfe6f0, 0x2a2630, 3.3));
        var sun = new THREE.DirectionalLight(0xffffff, 3.9);
        sun.position.set(1.4, 2.0, 0.9);
        scene.add(sun);
        var grid = new THREE.GridHelper(1, 1, 0x4a4458, 0x302b3d);
        grid.name = 'ground';
        scene.add(grid);

        var group = new THREE.Group();
        scene.add(group);

        var st = {
          canvas: canvas, renderer: renderer, scene: scene, camera: camera,
          controls: controls, grid: grid, group: group, THREE: THREE,
          size: [1, 1, 1], raf: 0
        };
        viewers[canvasId] = st;
        resize(st);
        window.addEventListener('resize', function () { resize(st); });
        return st;
      });
    });
  }

  function resize(st) {
    var w = st.canvas.clientWidth || st.canvas.parentElement.clientWidth || 800;
    var h = st.canvas.clientHeight || 420;
    st.renderer.setSize(w, h, false);
    st.camera.aspect = w / Math.max(1, h);
    st.camera.updateProjectionMatrix();
  }

  function animate(st) {
    if (st.raf) return;
    var loop = function () {
      st.raf = requestAnimationFrame(loop);
      st.controls.update();
      st.renderer.render(st.scene, st.camera);
    };
    loop();
  }

  /* Build instanced meshes. data:
   *   size [sx,sy,sz], blocks Uint32Array (palette idx, x fastest), colors: Map idx->hex,
   *   airSet: Set of idx, crop {x,y,z,sx,sy,sz} (optional)
   * VS-result mode adds:
   *   kind Uint8Array (0 air/1 plain/2 chiseled), matIdx Uint32Array (majority MC idx),
   *   microMap Map(cellIdx -> Uint8Array 4096), showMicro bool
   */
  function build(st, data) {
    var THREE = st.THREE;
    // clear previous meshes
    while (st.group.children.length) {
      var m = st.group.children.pop();
      if (m.geometry) m.geometry.dispose();
      if (m.material) m.material.dispose();
    }
    var sx = data.size[0], sy = data.size[1], sz = data.size[2];
    var blocks = data.blocks;
    var kind = data.kind || null;
    var matIdx = data.matIdx || null;
    var airSet = data.airSet || new Set();
    var colors = data.colors || {};
    var crop = data.crop || { x: 0, y: 0, z: 0, sx: sx, sy: sy, sz: sz };
    var inCrop = function (x, y, z) {
      return x >= crop.x && x < crop.x + crop.sx && y >= crop.y && y < crop.y + crop.sy && z >= crop.z && z < crop.z + crop.sz;
    };

    var airAt = function (i) { return kind ? kind[i] === 0 : airSet.has(blocks[i]); };
    var isAir = function (x, y, z) {
      if (x < 0 || x >= sx || y < 0 || y >= sy || z < 0 || z >= sz) return true;
      return airAt((y * sz + z) * sx + x);
    };

    // Only air-adjacent cells above the shell threshold: occluded interiors
    // are invisible with opaque materials, and this keeps big builds fluid.
    var volume = sx * sy * sz;
    var shell = data.shell !== undefined ? data.shell : volume > SHELL_THRESHOLD;

    var solid = shell ? function (x, y, z) {
      return !isAir(x + 1, y, z) || !isAir(x - 1, y, z) || !isAir(x, y + 1, z) ||
             !isAir(x, y - 1, z) || !isAir(x, y, z + 1) || !isAir(x, y, z - 1);
    } : function () { return true; };

    // collect per-colour instance lists (inside crop) + dimmed (outside)
    var inside = {}, outside = {};
    var microMap = data.microMap || null;
    var showMicro = !!(microMap && data.showMicro);
    var subInside = {};   // hex -> [[cx,cy,cz,mx,my,mz]]
    var microModeCells = 0;
    for (var y = 0; y < sy; y++) {
      for (var z = 0; z < sz; z++) {
        for (var x = 0; x < sx; x++) {
          var i = (y * sz + z) * sx + x;
          if (airAt(i)) continue;
          if (showMicro && kind[i] === 2 && microMap.has(i)) {
            collectMicro(microMap.get(i), x, y, z);
            microModeCells++;
            continue;
          }
          var v = kind ? matIdx[i] : blocks[i];
          var c = colors[v] || '#ff00ff';
          if (inCrop(x, y, z)) { (inside[c] = inside[c] || []).push(i); }
          else { (outside[c] = outside[c] || []).push(i); }
        }
      }
    }

    function collectMicro(mv, cx, cy, cz) {
      for (var my = 0; my < 16; my++)
        for (var mz = 0; mz < 16; mz++)
          for (var mx = 0; mx < 16; mx++) {
            var mvv = mv[(my * 16 + mz) * 16 + mx];
            if (mvv === AIRVOX) continue;
            if (!subVisible(mv, mx, my, mz, cx, cy, cz)) continue;
            var hex = colors[mvv] || '#ff00ff';
            (subInside[hex] = subInside[hex] || []).push([cx, cy, cz, mx, my, mz]);
          }
    }

    function subVisible(mv, mx, my, mz, cx, cy, cz) {
      var dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
      for (var d = 0; d < 6; d++) {
        var nx = mx + dirs[d][0], ny = my + dirs[d][1], nz = mz + dirs[d][2];
        if (nx >= 0 && nx < 16 && ny >= 0 && ny < 16 && nz >= 0 && nz < 16) {
          if (mv[(ny * 16 + nz) * 16 + nx] === AIRVOX) return true;
        } else if (isAir(cx + dirs[d][0], cy + dirs[d][1], cz + dirs[d][2])) {
          return true;   // outer face looks into an air neighbour cell
        }
      }
      return false;
    }

    // decode indices -> coordinates lazily
    function coord(i) {
      var x = i % sx, zr = Math.floor(i / sx) % sz, yr = Math.floor(i / (sx * sz));
      return [x, yr, zr];
    }
    var matCache = {};
    function matFor(hex, dim) {
      var k = hex + (dim ? ':dim' : '');
      if (!matCache[k]) {
        matCache[k] = new THREE.MeshLambertMaterial({
          color: dim ? DIM_COLOR : new THREE.Color(hex)
        });
        if (dim) matCache[k].transparent = true, matCache[k].opacity = 0.22;
      }
      return matCache[k];
    }
    var geo = new THREE.BoxGeometry(1, 1, 1);
    var total = 0;
    var bucket = function (list, hex, dim) {
      if (!list || !list.length) return;
      var mesh = new THREE.InstancedMesh(geo, matFor(hex, dim), list.length);
      var M = new THREE.Matrix4();
      for (var j = 0; j < list.length; j++) {
        var p = coord(list[j]);
        M.makeTranslation(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5);
        mesh.setMatrixAt(j, M);
      }
      mesh.instanceMatrix.needsUpdate = true;
      st.group.add(mesh);
      total += list.length;
    };
    var geoSub = new THREE.BoxGeometry(1 / 16, 1 / 16, 1 / 16);
    var bucketSub = function (list, hex) {
      if (!list || !list.length) return;
      var mesh = new THREE.InstancedMesh(geoSub, matFor(hex, false), list.length);
      var M = new THREE.Matrix4();
      for (var j = 0; j < list.length; j++) {
        var p = list[j];
        M.makeTranslation(p[0] + (p[3] + 0.5) / 16, p[1] + (p[4] + 0.5) / 16, p[2] + (p[5] + 0.5) / 16);
        mesh.setMatrixAt(j, M);
      }
      mesh.instanceMatrix.needsUpdate = true;
      st.group.add(mesh);
      total += list.length;
    };
    Object.keys(inside).forEach(function (hex) { bucket(inside[hex], hex, false); });
    Object.keys(outside).forEach(function (hex) { bucket(outside[hex], hex, true); });
    Object.keys(subInside).forEach(function (hex) { bucketSub(subInside[hex], hex); });

    // frame the model
    var cx = sx / 2, cy = sy / 2, cz = sz / 2;
    st.controls.target.set(cx, cy, cz);
    var r = Math.max(sx, sy, sz);
    st.camera.position.set(cx + r * 1.15, cy + r * 0.95, cz + r * 1.35);
    st.camera.near = r / 200; st.camera.far = r * 20;
    st.camera.updateProjectionMatrix();
    st.controls.update();

    // ground grid sized to the model
    st.scene.remove(st.grid);
    st.grid.geometry.dispose();
    var g = new THREE.GridHelper(Math.max(4, r * 1.6), Math.max(4, Math.round(r / 2)), 0x4a4458, 0x302b3d);
    g.position.set(cx, 0, cz);
    st.grid = g;
    st.scene.add(g);

    return total;
  }

  /* Public: mount data into a viewer canvas.
   * opts: { shell: bool, onDone: fn(total) } */
  function show(canvasId, data, opts) {
    opts = opts || {};
    return init(canvasId).then(function (st) {
      st.size = data.size;
      resize(st);
      var total = build(st, data);
      animate(st);
      if (opts.onDone) opts.onDone(total);
      return total;
    });
  }

  function setView(canvasId, preset) {
    var st = viewers[canvasId];
    if (!st) return false;
    var sx = st.size[0], sy = st.size[1], sz = st.size[2];
    var cx = sx / 2, cy = sy / 2, cz = sz / 2, r = Math.max(sx, sy, sz);
    st.controls.target.set(cx, cy, cz);
    if (preset === 'front') st.camera.position.set(cx, cy + r * 0.15, cz + r * 1.8);
    else if (preset === 'side') st.camera.position.set(cx + r * 1.8, cy + r * 0.15, cz);
    else return false;
    st.camera.near = r / 200; st.camera.far = r * 20;
    st.camera.updateProjectionMatrix(); st.controls.update();
    return true;
  }

  function dispose(canvasId) {
    var st = viewers[canvasId];
    if (!st) return;
    if (st.raf) cancelAnimationFrame(st.raf);
    st.renderer.dispose();
    delete viewers[canvasId];
  }

  root.MCView = { show: show, dispose: dispose, init: init, setView: setView };
})(typeof window !== 'undefined' ? window : globalThis);
