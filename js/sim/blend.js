/* GENERATED from SimBot a35f43c by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/blend.js.
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  require('./kinematics.js');
  module.exports = S;
}
const { fk, origin, LIMITS } = S;

// Corner blending: what a CNT termination does to the path.
//
// FINE means the arm stops on the point. CNT means it does not -- the
// controller starts the next move before finishing this one and the corner is
// rounded off. How much depends on the CNT value and on how fast the arm is
// going: the same CNT100 cuts ten times the corner at ten times the speed,
// which is why a program that looked fine jogged in T1 can hit something in
// AUTO. Nothing else in here showed that difference; the two drew identically.
//
// That is the reason this exists, rather than the look of it. A blended corner
// is always cut to the INSIDE of the turn, so corners-as-corners is the safe
// answer for anything on the outside of one and the wrong answer for anything
// on the inside. Inside-corner contact is exactly what CNT causes, and it was
// the one kind of crash this tool could not see.
//
// It runs as a pass over the finished segment list, not inside the
// interpreter. A blend needs to know where the NEXT move goes, and that is not
// knowable until the program has run: branches, calls and registers all decide
// it. A controller solves that with lookahead because it is executing. Here
// the whole path already exists by the time this runs, which is strictly more
// than lookahead has.
//
// The corner is a quadratic Bezier from a point back along the incoming leg,
// through the taught point as its control point, to a point forward along the
// outgoing leg. That is not arbitrary smoothing. A quadratic Bezier has a
// constant second derivative, so it IS the constant-acceleration path between
// two constant velocities -- the primitive a controller builds a corner from.
// Trimming the two legs in proportion to the two speeds makes the velocity
// continuous through the corner in direction and in magnitude.
//
// It is interpolated in joint space rather than in Cartesian. For two linear
// moves that makes the drawn corner close to, but not exactly, the Cartesian
// parabola, and the difference is small beside the size of the corner itself.
// In exchange there is no IK to fail and no way for the blend to flip the arm
// into another solution halfway round -- worth more here than the last
// fraction of a millimetre. What gets reported is measured from the path that
// is actually drawn, so the number stays honest either way.

// The blend time at CNT100, in seconds. The one number in here that is not
// derived from something the program says.
//
// It stands in for the acceleration model this tool does not have: a
// controller sizes a corner from how fast it can change velocity, and nothing
// here knows that. Everything else follows from it -- a trim distance is just
// speed times half of this.
//
// 0.4 s puts a CNT100 corner at 2000 mm/sec roughly 400 mm off the point,
// which is the right order for a machine this size. It is a starting value,
// not a measurement. It is also the kind that CAN be measured, and with the
// Live panel there is a way: drive one CNT100 corner on the real robot and
// watch the position through it. Until someone does, read a reported corner
// as an order of magnitude rather than as a number.
const CNT100_SECONDS = 0.4;

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Cumulative TCP distance along a sample list. The samples are already dense
// -- 10 mm or 2 degrees apart -- so summing the straight lines between them
// is the arc length to well inside anything that gets drawn.
function arcLengths(samples) {
  const out = [0];
  for (let i = 1; i < samples.length; i++) {
    out.push(out[i - 1] + dist(samples[i - 1].p, samples[i].p));
  }
  return out;
}

function tcpLength(samples) {
  const lens = arcLengths(samples);
  return lens[lens.length - 1];
}

// The joint vector and the segment fraction a given distance along the path,
// interpolated between the two samples it falls between.
function at(samples, lens, want) {
  const total = lens[lens.length - 1];
  const d = Math.min(Math.max(want, 0), total);
  let i = 1;
  while (i < lens.length - 1 && lens[i] < d) i++;
  const span = lens[i] - lens[i - 1];
  const u = span > 1e-9 ? (d - lens[i - 1]) / span : 0;
  const a = samples[i - 1], b = samples[i];
  return {
    j: a.j.map((v, k) => v + (b.j[k] - v) * u),
    f: a.f + (b.f - a.f) * u,
  };
}

const bezier = (a, c, b, t) => a.map((v, i) =>
  (1 - t) * (1 - t) * v + 2 * t * (1 - t) * c[i] + t * t * b[i]);

// CNT0 is not a blend. It is the pendant's way of saying "as close to FINE as
// continuous motion gets", and a zero-width corner is the honest drawing of it.
function cntOf(seg) {
  // The segment's own term is the one the move ran with (CNT R[5] resolves
  // per pass); the step's term is the fallback for callers that build
  // segments by hand.
  const term = seg.term || (seg.step && seg.step.term);
  if (!term || term.type !== 'CNT' || !Number.isFinite(term.value)) return 0;
  return Math.max(0, Math.min(100, term.value));
}

function limitsHit(samples) {
  const set = new Set();
  for (const s of samples) {
    s.j.forEach((v, k) => {
      if (v < LIMITS[k][0] - 1e-6 || v > LIMITS[k][1] + 1e-6) set.add(k + 1);
    });
  }
  return set;
}

// Rounds every CNT corner in the list, in place. Returns how many it made.
function blendCorners(segments, warnings = [], opts = {}) {
  const seconds = Number.isFinite(opts.seconds) ? opts.seconds : CNT100_SECONDS;
  if (!(seconds > 0) || !segments || segments.length < 2) return 0;

  // Speeds come from the ORIGINAL geometry, captured before anything is
  // trimmed. A move with a corner at each end would otherwise read its own
  // shortened path as a slower move and cut the second corner too little.
  const speed = segments.map((s) => tcpLength(s.samples) / Math.max(s.duration, 1e-6));

  let made = 0;
  for (let i = 0; i < segments.length - 1; i++) {
    const a = segments[i], b = segments[i + 1];
    const cnt = cntOf(a);
    if (!cnt || a.samples.length < 2 || b.samples.length < 2) continue;

    // Only a corner the arm actually travels through. If the next move does
    // not start where this one ended, something moved the arm in between and
    // there is no corner here to cut.
    const corner = a.samples[a.samples.length - 1];
    if (dist(corner.p, b.samples[0].p) > 1e-6) continue;

    const lensA = arcLengths(a.samples), lensB = arcLengths(b.samples);
    const totalA = lensA[lensA.length - 1], totalB = lensB[lensB.length - 1];

    const half = seconds * (cnt / 100) / 2;
    let dA = speed[i] * half, dB = speed[i + 1] * half;
    // Half a leg is the most either side can give up, or two corners on a
    // short move would eat each other. A controller shortens a blend the same
    // way, which is why CNT100 between two short moves barely rounds at all.
    const clamped = dA > totalA / 2 + 1e-9 || dB > totalB / 2 + 1e-9;
    dA = Math.min(dA, totalA / 2);
    dB = Math.min(dB, totalB / 2);
    if (dA < 1e-3 || dB < 1e-3) continue;

    const from = at(a.samples, lensA, totalA - dA);
    const to = at(b.samples, lensB, dB);

    // A sample every couple of degrees of joint swing, and never fewer than
    // four, so the handover below has somewhere to land.
    const swing = Math.max(...corner.j.map((v, k) =>
      Math.abs(v - from.j[k]) + Math.abs(to.j[k] - v)));
    const steps = Math.max(4, Math.ceil(swing / 2));

    // The number worth reporting is the CLOSEST the path gets to the point,
    // not the furthest: "it misses P[12] by 180 mm" is the question someone
    // looking at a corner is asking. The furthest point of a blend is just
    // where it starts, which is the trim distance and says nothing.
    const along = (t) => {
      const j = bezier(from.j, corner.j, to.j, t);
      const p = origin(fk(j, a.utoolPose));
      return { t, j, p, d: dist(p, corner.p) };
    };

    // The corner is handed from one move to the next at the point of closest
    // approach, so that "the end of this move" is the arm as near its taught
    // point as the rounding lets it get, and the first sample of the next
    // move is that same point. The middle of the curve (t = 0.5) is NOT that
    // place unless both legs were trimmed alike: a long fast move into a
    // short slow one trims hundreds of millimetres on one side and one on
    // the other, and the midpoint then sits most of the way back along the
    // long leg while the path passes within a millimetre of the point just
    // before the next move begins. A coarse scan finds the nearest sample,
    // a golden-section search between its neighbours finds the point.
    const scan = [];
    for (let k = 0; k <= steps; k++) scan.push(along(k / steps));
    let near = 0;
    scan.forEach((s, k) => { if (s.d < scan[near].d) near = k; });
    let lo = scan[Math.max(near - 1, 0)].t, hi = scan[Math.min(near + 1, steps)].t;
    const G = (Math.sqrt(5) - 1) / 2;
    let x1 = along(hi - G * (hi - lo)), x2 = along(lo + G * (hi - lo));
    for (let n = 0; n < 60 && hi - lo > 1e-7; n++) {
      if (x1.d < x2.d) { hi = x2.t; x2 = x1; x1 = along(hi - G * (hi - lo)); }
      else { lo = x1.t; x1 = x2; x2 = along(lo + G * (hi - lo)); }
    }
    // Both ends of the curve stay off the handover (the curve is always
    // nearer the point somewhere inside than at either trim), so each move
    // keeps at least one sample of the corner.
    const tHand = Math.min(Math.max((x1.d < x2.d ? x1 : x2).t, 1e-6), 1 - 1e-6);

    // The samples are then laid out evenly on each side of the handover, as
    // near to the same spacing as whole steps allow, rather than the found
    // point being dropped in among evenly spaced ones: the pace pass takes
    // second differences over each move's samples, and one sample close
    // beside another reads as an acceleration spike that is not on the path.
    // A corner into a move a few millimetres long gets a tail of two samples
    // a hair apart, which is what is left of it.
    const nH = Math.max(1, Math.round(steps * tHand)), nT = Math.max(1, Math.round(steps * (1 - tHand)));
    const arc = [];
    for (let k = 0; k <= nH; k++) arc.push(along(k === nH ? tHand : tHand * k / nH));
    for (let k = 1; k <= nT; k++) arc.push(along(k === nT ? 1 : tHand + (1 - tHand) * k / nT));
    let deviation = Infinity;
    for (const s of arc) if (s.d < deviation) deviation = s.d;

    // Time moves with the handover. The corner is one constant-acceleration
    // curve, so the arm's time through it runs linearly with t, and the
    // handover comes t* of the way through the corner's time -- not at the
    // end of the first move's share of it, which is where the two differ
    // whenever the legs were trimmed unevenly. So the first move ends later
    // by exactly the time it takes to reach the closest point, the second
    // starts later by the same amount, and the total is untouched. Every
    // kept sample's f is restated against its move's new duration, so no
    // sample moves in absolute time; the whole corner then has the one
    // velocity it should, with no kink at the handover.
    const halfA = (1 - from.f) * a.duration, halfB = to.f * b.duration;
    const T = halfA + halfB, tau = tHand * T;
    const durA = a.duration - halfA + tau, durB = b.duration + halfA - tau;

    const headA = [], tailB = [];
    for (const s of arc) {
      if (s.t <= tHand) headA.push({ f: (from.f * a.duration + s.t * T) / durA, j: s.j, p: s.p });
      if (s.t >= tHand) {
        tailB.push({ f: (s.t - tHand) * T / durB, j: s.j,
          p: b.utoolPose === a.utoolPose ? s.p : origin(fk(s.j, b.utoolPose)) });
      }
    }

    const beforeA = limitsHit(a.samples), beforeB = limitsHit(b.samples);
    const keptA = a.samples.filter((s, k) => lensA[k] <= totalA - dA);
    const keptB = b.samples.filter((s, k) => lensB[k] >= dB);
    for (const s of keptA) s.f = s.f * a.duration / durA;
    for (const s of keptB) s.f = (halfA - tau + s.f * b.duration) / durB;
    a.samples = keptA.concat(headA);
    b.samples = tailB.concat(keptB);
    a.duration = durA; a.t1 = a.t0 + durA;
    b.duration = durB; b.t0 = a.t1;

    for (const [seg, before] of [[a, beforeA], [b, beforeB]]) {
      const after = limitsHit(seg.samples);
      const fresh = [...after].filter((n) => !before.has(n));
      if (fresh.length) {
        warnings.push(`${seg.program} line ${seg.lineNo}: cutting the CNT${cnt}`
          + ` corner takes J${fresh.join(', J')} past the travel limit`);
      }
      seg.limitHits = [...after];
    }

    a.blend = { cnt, mm: deviation, clamped };
    made++;
  }
  return made;
}

Object.assign(S, { CNT100_SECONDS, tcpLength, blendCorners });
})(typeof window !== 'undefined' ? window : globalThis);
