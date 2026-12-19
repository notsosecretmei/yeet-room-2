/**
 * YEET gesture engine
 * -------------------
 * This file is OUR code. It does not look at camera pixels at all.
 *
 *   camera frame --> [MediaPipe Hand Landmarker: finds 21 points on the hand]   (Google, runs in the browser)
 *                         |
 *                         v
 *                 [GestureEngine: decides "pinch", "grab", "throw", "drop"]       (this file)
 *
 * Input each frame: the 21 hand landmarks (or null when no hand is visible).
 * Output: a list of events like grab / move / throw / drop / cancel.
 *
 * Landmark numbers used (MediaPipe hand model):
 *   0 = wrist, 4 = thumb tip, 8 = index fingertip, 9 = middle-finger knuckle,
 *   5, 13, 17 = knuckles of index, ring, pinky (used with 0 and 9 for the palm centre)
 *
 * All distances are measured in "hand sizes" (wrist to middle knuckle), so the
 * gesture feels the same whether you stand close to the laptop or far away.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GestureEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const PALM_POINTS = [0, 5, 9, 13, 17];

  class GestureEngine {
    constructor(opts = {}) {
      this.o = Object.assign(
        {
          pinchOn: 0.30, // thumb-index gap / hand size below this = pinching
          pinchOff: 0.50, // above this = released (the gap between is "hysteresis", it stops flicker)
          grabFrames: 2, // pinch must be seen this many frames in a row before we call it a grab
          throwSpeed: 3.0, // hand sizes per second the palm must travel to count as a throw
          windowMs: 220, // how far back we look to measure speed at the moment of release
          lostGraceMs: 220, // if the hand vanishes mid-throw (motion blur), judge it using the last frames
          sensitivity: 1, // multiplies how easily a throw is detected (slider in the UI)
        },
        opts
      );
      this.reset();
    }

    reset() {
      this.state = 'none'; // none | open | pinch
      this.hist = []; // recent palm samples while pinching: {t, x, y, size}
      this.pinchStreak = 0;
      this.ratioEma = null;
      this.lostAt = null;
      this.debug = { ratio: null, speed: 0, growth: 0, state: 'none' };
    }

    static dist(a, b, aspect) {
      return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
    }

    /** @param landmarks array of 21 {x,y,z} (normalised 0..1) or null
     *  @param t time in ms
     *  @param aspect video width / height */
    update(landmarks, t, aspect = 16 / 9) {
      const ev = [];
      const o = this.o;

      if (!landmarks) {
        if (this.state === 'pinch') {
          if (this.lostAt == null) this.lostAt = t;
          if (t - this.lostAt > o.lostGraceMs) {
            // The hand disappeared while holding something. A fast flick often blurs out of tracking,
            // so judge it by the motion just before it vanished; otherwise cancel.
            const m = this._motion(this.hist.length ? this.hist[this.hist.length - 1].t : t);
            if (m && this._isThrow(m)) ev.push({ type: 'throw', speed: m.speed, dir: m.dir, lost: true });
            else ev.push({ type: 'cancel' });
            this._toState('none');
          }
        } else if (this.state !== 'none') {
          this._toState('none');
          ev.push({ type: 'hand', present: false });
        }
        this.debug.state = this.state;
        return ev;
      }
      this.lostAt = null;

      const lm = landmarks;
      const size = Math.max(1e-4, GestureEngine.dist(lm[0], lm[9], aspect));
      const rawRatio = GestureEngine.dist(lm[4], lm[8], aspect) / size;
      this.ratioEma = this.ratioEma == null ? rawRatio : this.ratioEma * 0.4 + rawRatio * 0.6;
      const ratio = this.ratioEma;
      const pinchPt = { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
      const palm = { x: 0, y: 0 };
      for (const i of PALM_POINTS) { palm.x += lm[i].x / PALM_POINTS.length; palm.y += lm[i].y / PALM_POINTS.length; }

      if (this.state === 'none') {
        this._toState('open');
        ev.push({ type: 'hand', present: true });
      }

      if (this.state === 'open') {
        this.pinchStreak = ratio < o.pinchOn ? this.pinchStreak + 1 : 0;
        if (this.pinchStreak >= o.grabFrames) {
          this._toState('pinch');
          this.hist = [];
          ev.push({ type: 'grab', x: pinchPt.x, y: pinchPt.y });
        }
      }

      if (this.state === 'pinch') {
        this.hist.push({ t, x: palm.x * aspect, y: palm.y, size });
        while (this.hist.length && t - this.hist[0].t > 600) this.hist.shift();
        if (ratio > o.pinchOff) {
          const m = this._motion(t);
          if (m && this._isThrow(m)) ev.push({ type: 'throw', speed: m.speed, dir: m.dir });
          else ev.push({ type: 'drop', speed: m ? m.speed : 0 });
          this._toState('open');
        } else {
          ev.push({ type: 'move', x: pinchPt.x, y: pinchPt.y });
        }
      }

      const m = this._motion(t);
      this.debug = { ratio, speed: m ? m.speed : 0, growth: m ? m.growth : 0, state: this.state };
      return ev;
    }

    _toState(s) {
      this.state = s;
      this.pinchStreak = 0;
      if (s !== 'pinch') this.hist = [];
    }

    /** palm velocity over the last windowMs, in hand-sizes per second */
    _motion(now) {
      const h = this.hist;
      if (h.length < 2) return null;
      const last = h[h.length - 1];
      let first = h[0];
      for (const s of h) { if (last.t - s.t <= this.o.windowMs) { first = s; break; } }
      const dt = (last.t - first.t) / 1000;
      if (dt < 0.04) return null;
      const size = (last.size + first.size) / 2;
      const vx = (last.x - first.x) / dt / size;
      const vy = (last.y - first.y) / dt / size; // negative = moving up the screen
      const growth = (last.size - first.size) / dt / size; // positive = hand coming towards the camera
      const speed = Math.hypot(vx, vy);
      let dir = 'side';
      if (Math.abs(vy) >= Math.abs(vx)) dir = vy < 0 ? 'up' : 'down';
      return { vx, vy, speed, growth, dir };
    }

    _isThrow(m) {
      const need = this.o.throwSpeed / Math.max(0.2, this.o.sensitivity);
      if (m.dir === 'down' && m.growth < need / 2) return false; // dropping, not throwing
      return m.speed >= need || m.growth >= need * 0.6;
    }
  }

  return GestureEngine;
});
