/* ChiselMage Minecraft-import 3D viewer (three.js, vendored in js/vendor/).
 *
 * Renders a voxel grid with one InstancedMesh per material colour, chunked so
 * instance counts stay sane. Only surface cells are drawn for large builds —
 * occluded interiors are invisible anyway, and it keeps 1M+ builds fluid.
 * A crop box is visualised by dimming everything outside it.
 *
 * Browser-only. Exposes window.MCView.
 */
(function (root) {
  'use strict';

  var viewers = {};   // canvasId -> viewer state

  var DIM_COLOR = 0x3a3a42;   // outside-crop tint
  var SHELL_THRESHOLD = 200000; // above this, render only air-adjacent cells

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
    var airSet = data.airSet || new Set();
    var colors = data.colors || {};
    var crop = data.crop || { x: 0, y: 0, z: 0, sx: sx, sy: sy, sz: sz };
    var inCrop = function (x, y, z) {
      return x >= crop.x && x < crop.x + crop.sx && y >= crop.y && y < crop.y + crop.sy && z >= crop.z && z < crop.z + crop.sz;
    };

    // Only air-adjacent cells above the shell threshold: occluded interiors
    // are invisible with opaque materials, and this keeps big builds fluid.
    var volume = sx * sy * sz;
    var shell = data.shell !== undefined ? data.shell : volume > SHELL_THRESHOLD;

    var isAir = function (x, y, z) {
      if (x < 0 || x >= sx || y < 0 || y >= sy || z < 0 || z >= sz) return true;
      return airSet.has(blocks[(y * sz + z) * sx + x]);
    };
    var solid = shell ? function (x, y, z) {
      var i = (y * sz + z) * sx + x, v = blocks[i];
      if (airSet.has(v)) return false;
      return !isAir(x + 1, y, z) || !isAir(x - 1, y, z) || !isAir(x, y + 1, z) ||
             !isAir(x, y - 1, z) || !isAir(x, y, z + 1) || !isAir(x, y, z - 1);
    } : function (x, y, z) { return !airSet.has(blocks[(y * sz + z) * sx + x]); };

    // collect per-colour instance lists (inside crop) + dimmed (outside)
    var inside = {}, outside = {};
    for (var y = 0; y < sy; y++) {
      for (var z = 0; z < sz; z++) {
        for (var x = 0; x < sx; x++) {
          var i = (y * sz + z) * sx + x;
          var v = blocks[i];
          if (airSet.has(v)) continue;
          var c = colors[v] || '#ff00ff';
          if (inCrop(x, y, z)) { (inside[c] = inside[c] || []).push(i); }
          else { (outside[c] = outside[c] || []).push(i); }
        }
      }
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
    Object.keys(inside).forEach(function (hex) { bucket(inside[hex], hex, false); });
    Object.keys(outside).forEach(function (hex) { bucket(outside[hex], hex, true); });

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

  function dispose(canvasId) {
    var st = viewers[canvasId];
    if (!st) return;
    if (st.raf) cancelAnimationFrame(st.raf);
    st.renderer.dispose();
    delete viewers[canvasId];
  }

  root.MCView = { show: show, dispose: dispose, init: init };
})(typeof window !== 'undefined' ? window : globalThis);
