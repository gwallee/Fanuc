/* GENERATED from SimBot 14599f4+uncommitted by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/pace.js.
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  require('./kinematics.js');
  module.exports = S;
}
const { SPEEDS } = S;

// Speed and acceleration along the drawn path.
//
// motion.js gives each move one constant speed and no ramps. That is stated
// plainly there and nothing in here changes it. What this module does is read
// the path that model produced, which is a different and answerable question:
// given these points at these times, how fast is the tool going at each one,
// and how hard is its velocity turning?
//
// Three things come out of that, and they are worth keeping apart, because
// they are trustworthy to three different degrees.
//
// 1. MEASURED -- the tangential speed and the magnitude of dv/dt, differenced
//    from the samples that are actually drawn. Inside a straight L move at
//    constant speed this is the commanded speed and zero acceleration, which
//    is exactly what the model claims. Inside a J move the TCP speed genuinely
//    varies: the joints move linearly in angle and the tool does not, so the
//    tool sweeps fastest where it is furthest out. That variation is real
//    geometry, not an artefact, and it is the thing a J move hides. Round a
//    CNT corner the path is a quadratic Bezier, whose second derivative is
//    constant -- so a blended corner has a genuine, finite acceleration and
//    two corners can be compared.
//
// 2. DEMANDED -- at each join between two moves the model steps from one
//    velocity to another instantly. A controller cannot. The size of that step
//    is a fact about the path, not about the model: a 1500 mm/sec reversal is
//    a 1500 mm/sec reversal however you time it. So each join is reported as a
//    velocity change and a turn angle, with the acceleration it would need
//    over a stated ramp time. Read it as a ranking of which joins are the hard
//    ones, not as a claim about what the controller does.
//
// 3. REACHABLE -- with a ramp time, a move too short to finish accelerating
//    never reaches its commanded speed. That is the usual reason a program does
//    not get faster when the speeds in it are raised, and it follows from the
//    length and the speed alone. Reported per move, and never fed back into
//    the plan's own timings, which stay as motion.js computed them.
//
// The ramp time is the same unmeasured constant the corner rounding rests on
// (CNT100_SECONDS in blend.js, 0.4 s), for the same reason: a controller sizes
// a corner from how fast it can change velocity, so the corner time and the
// ramp time are the same quantity seen twice. Anything derived from it is an
// order of magnitude, and it is one number, in one place, that a measurement
// off a real robot would replace.

// Seconds from standstill to commanded speed. See the note above: this is the
// one figure in here that is a guess rather than a reading.
const DEFAULT_RAMP_SECONDS = 0.4;

const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vmag = (v) => Math.hypot(v[0], v[1], v[2]);
const vdist = (a, b) => vmag(vsub(a, b));

// FINE means the arm stops on the point; CNT means it carries on through. The
// segment's own term is the one the move ran with, since CNT R[5] resolves per
// pass; the step's term is the fallback for segments built by hand.
function termIsFine(seg) {
  const t = seg.term || (seg.step && seg.step.term);
  return !t || t.type === 'FINE';
}

// A move whose speed is a time -- L P[1] 2sec -- has its duration commanded
// rather than derived, so asking whether it reaches its speed is meaningless.
function timeCommanded(seg) {
  const u = seg.speed && seg.speed.unit;
  return u === 'sec' || u === 'msec';
}

// Absolute time of each sample. `f` is the fraction of the move, and blending
// leaves it monotonic within a segment but can leave two samples on the same
// f -- the trim point and the first point of the corner can coincide -- so
// every difference taken below has to tolerate a zero gap.
function sampleTimes(seg) {
  const dur = Math.max(seg.duration, 1e-9);
  return seg.samples.map((s) => seg.t0 + s.f * dur);
}

// Central difference at sample i, widening the stencil until the two ends
// are separated in time. Returns null only when the whole segment is one
// instant, which a zero-length move with a commanded time can be.
function spanAround(t, i, n) {
  let a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
  while (t[b] - t[a] <= 1e-9) {
    if (a === 0 && b === n - 1) return null;
    if (a > 0) a--;
    if (b < n - 1) b++;
  }
  return { a, b, dt: t[b] - t[a] };
}

// Per-sample speed, acceleration and axis load for one move, written onto the
// samples so the trace can colour by any of them without a second pass.
//
// `v` is mm/sec at the tool centre point. `a` is the magnitude of the rate of
// change of the velocity VECTOR, mm/sec^2, so a turn at constant speed counts
// -- which is the whole point of looking at it on a path. `axisPct` is the
// fastest axis at that instant as a percentage of its own maximum, which is
// the number that says whether a move is speed-limited by an axis rather than
// by the Cartesian cap.
function annotateSegment(seg, axisSpeeds) {
  const ss = seg.samples;
  const n = ss.length;
  if (!n) return;
  const t = sampleTimes(seg);

  // Velocity vectors first; acceleration differences them again.
  const vel = new Array(n).fill(null);
  const rate = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const sp = spanAround(t, i, n);
    if (!sp) continue;
    const d = vsub(ss[sp.b].p, ss[sp.a].p);
    vel[i] = [d[0] / sp.dt, d[1] / sp.dt, d[2] / sp.dt];
    rate[i] = ss[sp.b].j.map((v, k) => (v - ss[sp.a].j[k]) / sp.dt);
  }

  for (let i = 0; i < n; i++) {
    const s = ss[i];
    s.v = vel[i] ? vmag(vel[i]) : 0;

    let acc = 0;
    const sp = spanAround(t, i, n);
    if (sp && vel[sp.a] && vel[sp.b]) acc = vmag(vsub(vel[sp.b], vel[sp.a])) / sp.dt;
    s.a = acc;

    let pct = 0, worst = 0;
    if (rate[i]) {
      rate[i].forEach((r, k) => {
        const cap = axisSpeeds[k] > 0 ? axisSpeeds[k] : SPEEDS[k];
        const p = cap > 0 ? Math.abs(r) / cap * 100 : 0;
        if (p > pct) { pct = p; worst = k + 1; }
      });
    }
    s.axisPct = pct;
    s.axisWorst = worst;
  }

  // Arc length of the drawn path, which is what the plan divided by to get a
  // speed, and what a blended corner genuinely shortens.
  let mm = 0;
  const travel = new Array(ss[0].j.length).fill(0);
  for (let i = 1; i < n; i++) {
    mm += vdist(ss[i - 1].p, ss[i].p);
    for (let k = 0; k < travel.length; k++) {
      travel[k] += Math.abs(ss[i].j[k] - ss[i - 1].j[k]);
    }
  }

  // What set this move's duration, in the units it was set in: millimetres for
  // a linear or circular move, degrees of the axis that paced it for a joint
  // move. The ramp model below works on that quantity, so a short J move is
  // judged by the angle it has to turn and not by how far the tool happened to
  // travel while it turned. Measured off the samples rather than off the two
  // endpoints, so a trimmed corner reports the path that is actually drawn.
  let amount = mm, unit = 'mm', pacedBy = 0;
  if (seg.type === 'J') {
    unit = 'deg';
    amount = 0;
    let worstTime = -1;
    travel.forEach((deg, k) => {
      const cap = axisSpeeds[k] > 0 ? axisSpeeds[k] : SPEEDS[k];
      const took = cap > 0 ? deg / cap : 0;
      if (took > worstTime) { worstTime = took; pacedBy = k + 1; amount = deg; }
    });
  }

  // Walked rather than spread: a long move can carry a few hundred samples and
  // Math.max(...array) passes every one as an argument, which is a stack to
  // run out of for no gain.
  let vMax = 0, vMin = Infinity, aMax = 0, axisPct = 0, axisWorst = 0;
  for (const sample of ss) {
    if (sample.v > vMax) vMax = sample.v;
    if (sample.v < vMin) vMin = sample.v;
    if (sample.a > aMax) aMax = sample.a;
    if (sample.axisPct > axisPct) { axisPct = sample.axisPct; axisWorst = sample.axisWorst; }
  }

  seg.pace = {
    mm,
    amount, unit, pacedBy,
    vMean: seg.duration > 0 ? mm / seg.duration : 0,
    vMax,
    vMin: Number.isFinite(vMin) ? vMin : 0,
    aMax,
    axisPct,
    axisWorst,
    // Velocity vectors at the two ends, which is what a join is made of.
    vIn: vel[0] || [0, 0, 0],
    vOut: vel[n - 1] || [0, 0, 0],
    fine: termIsFine(seg),
    timed: timeCommanded(seg),
  };
}

// Fills in `v`, `a`, `axisPct` on every sample and `pace` on every segment.
// Run after blending, because blending reshapes the samples a corner is made
// of and the corner is the most interesting thing on the path to measure.
function annotatePace(segments, axisSpeeds = SPEEDS) {
  for (const seg of segments) annotateSegment(seg, axisSpeeds);
  return segments;
}

// A trapezoidal speed profile over `amount` units, given the constant speed
// the plan used and a time to reach it. Returns what the move would actually
// peak at and how long it would take.
//
// Nothing here is fed back into the plan. It answers one question -- is this
// move long enough to reach the speed written on it -- and the answer depends
// only on the length, the speed and the ramp.
//
// Which reduces further than it looks. Both ramps together consume cmd * ramp,
// and cmd is amount / duration, so the move reaches its speed exactly when
// duration >= ramp: the length and the speed cancel out. A move the plan times
// at less than the ramp cannot reach the speed on it, whether it is a
// millimetre at walking pace or a metre at full tilt. That is the whole of it,
// and it is why raising the speeds in a program full of short moves changes
// almost nothing.
function rampProfile(amount, duration, ramp = DEFAULT_RAMP_SECONDS) {
  const cmd = duration > 0 ? amount / duration : 0;
  if (!(ramp > 0) || !(amount > 0) || !(cmd > 0)) {
    return { cmd, peak: cmd, reaches: true, seconds: duration, accel: 0 };
  }
  const accel = cmd / ramp;
  // Both ramps together consume cmd * ramp, whatever the cruise is.
  if (amount >= cmd * ramp) {
    return { cmd, peak: cmd, reaches: true, seconds: amount / cmd + ramp, accel };
  }
  const peak = Math.sqrt(accel * amount);
  return { cmd, peak, reaches: false, seconds: 2 * peak / accel, accel };
}

// Every place the path hands over from one move to the next, with the
// velocity change that handover needs.
//
// A join only exists where the next move starts where this one ended. If
// something moved the arm in between -- a jump to another program, an
// unreachable target drawn as a joint move -- there is no corner there and
// reporting one would be an invention.
//
// FINE and CNT are different events. FINE stops on the point, so the demand is
// the whole of the incoming speed shed and the whole of the outgoing speed
// built again. CNT carries through, so the demand is the vector difference:
// two moves at the same speed in the same direction demand nothing, and a
// reversal demands twice the speed.
function junctions(segments, ramp = DEFAULT_RAMP_SECONDS) {
  const out = [];
  for (let i = 0; i < segments.length - 1; i++) {
    const a = segments[i], b = segments[i + 1];
    if (!a.pace || !b.pace || !a.samples.length || !b.samples.length) continue;
    const endA = a.samples[a.samples.length - 1].p;
    if (vdist(endA, b.samples[0].p) > 1e-6) continue;

    const va = a.pace.vOut, vb = b.pace.vIn;
    const sa = vmag(va), sb = vmag(vb);
    const fine = a.pace.fine;
    const dv = fine ? sa + sb : vmag(vsub(vb, va));

    // The turn is what you can see on the picture; the velocity change is what
    // it costs. They part company when the speeds differ, which is exactly the
    // case worth catching: a straight-through join between a 2000 mm/sec air
    // move and a 50 mm/sec approach turns through nothing and still demands
    // every bit of 1950.
    let turn = 0;
    if (sa > 1e-6 && sb > 1e-6) {
      const cos = (va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]) / (sa * sb);
      turn = Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
    }

    out.push({
      index: i, from: a, to: b,
      at: endA.slice(),
      fine, dv, turn, vIn: sa, vOut: sb,
      accel: ramp > 0 ? dv / ramp : Infinity,
      blend: a.blend || null,
    });
  }
  return out;
}

// The largest value a run reaches, for saying when a fixed scale has been run
// past.
//
// The scale itself is NOT taken from the run. It is the machine's own figure,
// so a colour means the same speed in every program -- which is the whole use
// of colouring by speed: two programs, or the same one before and after an
// edit, have to be comparable by eye. A scale fitted to each run makes its own
// fastest move red whether that move is quick or crawling.
//
// The move it happened on comes back with it, because the number alone can be
// read as an alarm that is not one. $SPEEDLIM is a cap on CARTESIAN motion: a
// linear move is held to it, and a joint move is timed from its axis rates and
// is not. So a J move above the cap is the arm working exactly as the
// controller would drive it -- swing J1 near full reach and the tool goes as
// fast as the geometry carries it -- while an L move above it is worth
// looking at. Those want opposite reactions, and only the move says which.
//
// Walked rather than collected into an array: a long run holds tens of
// thousands of samples and none of them need to be anywhere for this.
function pacePeak(segments, pick) {
  let value = 0, seg = null;
  for (const s of segments) {
    for (const sample of s.samples) {
      const v = pick(sample);
      if (Number.isFinite(v) && v > value) { value = v; seg = s; }
    }
  }
  return { value, seg };
}

// What the run would cost with ramps at every point, which is the other end of
// the bracket from the plan's own total. The plan assumes the arm is at speed
// the instant a move begins, so it is a floor; this assumes it stops dead on
// every point, so it is a ceiling. A real cycle time with CNT corners in it
// sits between the two, and knowing both is worth more than a single number
// that is confidently wrong.
function rampedTotal(segments, ramp = DEFAULT_RAMP_SECONDS) {
  let seconds = 0, short = 0;
  for (const seg of segments) {
    if (!seg.pace) { seconds += seg.duration; continue; }
    if (seg.pace.timed) { seconds += seg.duration; continue; }
    const p = rampProfile(seg.pace.amount, seg.duration, ramp);
    seconds += p.seconds;
    if (!p.reaches) short++;
  }
  return { seconds, short };
}

Object.assign(S, { DEFAULT_RAMP_SECONDS, annotatePace, rampProfile, junctions, pacePeak, rampedTotal });
})(typeof window !== 'undefined' ? window : globalThis);
