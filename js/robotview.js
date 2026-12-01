/* RobotView — a canvas 2D wireframe of lines, dots and coordinate triads in 3D.
 *
 * Knows nothing about FANUC or about the arm: js/simkit.js turns a pose into
 * the geometry this draws, so this file is only projection and a mouse. It
 * replaces SimBot's three.js viewer, which stays in SimBot.
 *
 * geometry = {
 *   fit:    { center: [x, y, z], radius },        // what the camera frames; stable across updates
 *   floor:  { z },                                // optional grid at this height
 *   lines:  [{ pts: [[x, y, z], ...], color, w, dash }],
 *   dots:   [{ p, color, r, label }],
 *   triads: [{ o, x, y, z, len, label, dim }],    // origin + unit axes, drawn len long
 *   note:   'text drawn in the corner'
 * }
 * color is a name — arm, warn, path, ref, muted — mapped to the page theme.
 *
 * The camera lives in this module, not in the canvas: the page rebuilds its
 * panes with innerHTML = '' on every render, and the view must come back
 * looking where it was. Nothing runs at load.
 */
(function (global) {
  'use strict';

  var cam = { yaw: -0.75, pitch: 0.5, zoom: 1, px: 0, py: 0 };   // world Z up; yaw about Z, pitch tilts down
  var PRESETS = { Iso: [-0.75, 0.5], Top: [0, 1.5707], Front: [0, 0], Side: [1.5707, 0] };
  var AXIS_COLORS = { x: '#d9534f', y: '#3fa76a', z: '#4a8ee0' };

  /* World point -> canvas. Orthographic, so a length means the same thing
   * everywhere on screen. `view` = { cx, cy, k (px per mm), center }. */
  function project(c, p, view) {
    var dx = p[0] - view.center[0], dy = p[1] - view.center[1], dz = p[2] - view.center[2];
    var cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
    var x1 = dx * cy - dy * sy, y1 = dx * sy + dy * cy;
    // looking down from above and in front: what is farther (larger y1) sits higher on screen
    var up = dz * cp + y1 * sp;
    return { x: view.cx + (x1 + c.px) * view.k, y: view.cy - (up + c.py) * view.k, d: y1 * cp - dz * sp };
  }

  function viewFor(c, geom, w, h) {
    var fit = geom.fit || { center: [0, 0, 0], radius: 1000 };
    return { cx: w / 2, cy: h / 2, k: Math.min(w, h) / (1.8 * fit.radius) * c.zoom, center: fit.center };
  }

  function themeOf(el) {
    var cs = global.getComputedStyle ? global.getComputedStyle(el) : null;
    var v = function (n, d) { var s = cs && cs.getPropertyValue(n).trim(); return s || d; };
    return {
      ink: v('--ink', '#222'), muted: v('--muted', '#777'), line: v('--line', '#ccc'),
      arm: v('--accent', '#1f6fce'), warn: v('--warn', '#a03d26'), path: v('--on', '#2e7d43'),
      ref: v('--lbl', '#b57e00'), bg: v('--code-bg', '#fff')
    };
  }

  function draw(canvas, geom, theme) {
    var ctx = canvas.getContext('2d');
    var dpr = canvas.__dpr || 1, w = canvas.width / dpr, h = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    var view = viewFor(cam, geom, w, h);
    var P = function (p) { return project(cam, p, view); };
    var col = function (n) { return theme[n] || theme.muted; };

    // floor grid
    if (geom.floor) {
      var R = Math.ceil((geom.fit ? geom.fit.radius : 1000) / 500) * 500, z = geom.floor.z;
      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.line;
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      for (var g = -R; g <= R; g += 500) {
        var a = P([g, -R, z]), b = P([g, R, z]), c = P([-R, g, z]), d = P([R, g, z]);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    (geom.lines || []).forEach(function (l) {
      if (!l.pts || l.pts.length < 2) return;
      ctx.strokeStyle = col(l.color);
      ctx.lineWidth = l.w || 2;
      ctx.lineJoin = 'round';
      ctx.setLineDash(l.dash || []);
      ctx.beginPath();
      l.pts.forEach(function (p, i) { var q = P(p); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
      ctx.stroke();
    });
    ctx.setLineDash([]);

    ctx.font = '11px ui-monospace, Consolas, monospace';
    (geom.triads || []).forEach(function (t) {
      var o = P(t.o);
      ctx.globalAlpha = t.dim ? 0.55 : 1;
      ctx.lineWidth = t.dim ? 1.5 : 2.5;
      ['x', 'y', 'z'].forEach(function (k) {
        var e = P([t.o[0] + t[k][0] * t.len, t.o[1] + t[k][1] * t.len, t.o[2] + t[k][2] * t.len]);
        ctx.strokeStyle = AXIS_COLORS[k];
        ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(e.x, e.y); ctx.stroke();
      });
      ctx.globalAlpha = 1;
      if (t.label) { ctx.fillStyle = theme.ink; ctx.fillText(t.label, o.x + 5, o.y - 5); }
    });

    (geom.dots || []).forEach(function (d) {
      var q = P(d.p);
      ctx.fillStyle = col(d.color);
      ctx.beginPath(); ctx.arc(q.x, q.y, d.r || 3, 0, 6.2832); ctx.fill();
      if (d.label) { ctx.fillStyle = theme.ink; ctx.fillText(d.label, q.x + 6, q.y + 4); }
    });

    if (geom.note) {
      ctx.fillStyle = theme.muted;
      ctx.fillText(geom.note, 8, h - 8);
    }
  }

  /* Put a view in `host`. `getGeometry()` is asked on every redraw, so the
   * caller can hand back something fresh (a Live pose) without remounting.
   * Returns { redraw, destroy }. */
  function mount(host, getGeometry) {
    var doc = host.ownerDocument;
    var canvas = doc.createElement('canvas');
    canvas.className = 'rv-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Robot wireframe: drag to orbit, click then wheel to zoom, double-click to reset');
    canvas.setAttribute('tabindex', '0');
    canvas.title = 'Drag to orbit (shift-drag pans). Click the view, then the wheel zooms. Double-click resets.';
    host.appendChild(canvas);

    var tools = doc.createElement('div');
    tools.className = 'rv-tools';
    Object.keys(PRESETS).forEach(function (name) {
      var b = doc.createElement('button');
      b.className = 'btn subtle'; b.textContent = name; b.type = 'button';
      b.addEventListener('click', function () { cam.yaw = PRESETS[name][0]; cam.pitch = PRESETS[name][1]; cam.px = cam.py = 0; redraw(); });
      tools.appendChild(b);
    });
    host.appendChild(tools);

    var geom = null, ro = null, drag = null, dead = false, wasConnected = false;

    function size() {
      var dpr = global.devicePixelRatio || 1;
      var w = Math.max(80, host.clientWidth), h = Math.max(80, host.clientHeight);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      }
      canvas.__dpr = dpr;
    }

    function redraw() {
      if (dead) return;
      if (!host.isConnected) { if (wasConnected) destroy(); return; }   // not in the page yet, or gone
      wasConnected = true;
      size();
      geom = getGeometry() || { lines: [], note: '' };
      draw(canvas, geom, themeOf(host));
    }

    function destroy() { dead = true; if (ro) ro.disconnect(); }

    canvas.addEventListener('pointerdown', function (e) {
      try { canvas.focus({ preventScroll: true }); } catch (x) { /* no focus */ }
      drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
      try { canvas.setPointerCapture(e.pointerId); } catch (x) { /* synthetic event */ }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.pan) {
        var k = viewFor(cam, geom || {}, canvas.width / (canvas.__dpr || 1), canvas.height / (canvas.__dpr || 1)).k;
        cam.px += dx / k; cam.py -= dy / k;
      } else {
        // grab the model: dragging right swings its near side to the right
        cam.yaw += dx * 0.01;
        cam.pitch = Math.max(-1.5707, Math.min(1.5707, cam.pitch + dy * 0.01));
      }
      redraw();
    });
    var end = function () { drag = null; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    canvas.addEventListener('wheel', function (e) {
      // the page scrolls past the view; the wheel only zooms once the view has been clicked
      if (doc.activeElement !== canvas) return;
      e.preventDefault();
      cam.zoom = Math.max(0.3, Math.min(8, cam.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
      redraw();
    }, { passive: false });
    canvas.addEventListener('dblclick', function () { reset(); redraw(); });

    if (global.ResizeObserver) { ro = new global.ResizeObserver(function () { redraw(); }); ro.observe(host); }
    redraw();
    return { redraw: redraw, destroy: destroy };
  }

  function reset() { cam.yaw = PRESETS.Iso[0]; cam.pitch = PRESETS.Iso[1]; cam.zoom = 1; cam.px = cam.py = 0; }

  var api = {
    mount: mount, draw: draw, project: project, viewFor: viewFor, camera: cam, reset: reset, PRESETS: PRESETS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.RobotView = api;
})(typeof window !== 'undefined' ? window : globalThis);
