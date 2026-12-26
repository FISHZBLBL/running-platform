export const heldScale = {x: 1.06, y: 1.035};

// Closed-form damped oscillator. Velocities are in units/second, so a slow
// paint or a high-refresh display doesn't change the timing of a rebound.
type Spring = { x: number; v: number };
function advance(s: Spring, target: number, dt: number, decay: number, frequency: number) {
  const delta = s.x - target;
  const envelope = Math.exp(-decay * dt);
  const c = Math.cos(frequency * dt), t = Math.sin(frequency * dt) / frequency;
  s.x = target + envelope * (delta * c + (s.v + decay * delta) * t);
  s.v = envelope * (s.v * c - (decay * s.v + (decay * decay + frequency * frequency) * delta) * t);
}
const limit = (x: number, max: number) => Math.min(max, Math.max(-max, x));

export function createNavSpring() {
  const lift = { x: 0, v: 0 }, strain = { x: 0, v: 0 }, center = { x: 0, v: 0 };
  let last: number | undefined, previous = 0, speed = 0, pressed = false;

  return function step(now: number, target: number, down: boolean, dragging: boolean) {
    const first = last === undefined;
    const elapsed = (now - (last ?? now)) / 1000;
    const dt = Math.min(.05, Math.max(0, elapsed));
    // An uninterrupted hold can sleep between inputs. Don't integrate its
    // entire idle time as if the next movement had started back then.
    const tick = elapsed > .075 || first ? 1 / 60 : dt;
    last = now;
    if (first) previous = center.x = target;
    if (down !== pressed) {
      if (down) {
        // A small flattening impulse before the crown rises.
        strain.v += 1.85;
        lift.v = Math.max(0, lift.v);
      } else {
        center.v = limit(center.v, 280);
        strain.v -= 1.45;
      }
      pressed = down;
    }
    const velocity = dragging ? limit((target - previous) / Math.max(.008, tick), 2200) : 0;
    previous = target;
    speed += (velocity - speed) * (1 - Math.exp(-tick * 47));
    advance(lift, down ? 1 : 0, tick, down ? 22 : 21, down ? 33 : 30);
    advance(strain, dragging ? .108 * Math.tanh(Math.abs(speed) / 970) : 0, tick, 28, 41);

    if (dragging) {
      // Follow the finger directly. Only the trailing edge lags, at most
      // about half the extra width. Reversing direction unloads the strain.
      center.x = target - 4.6 * Math.tanh(speed / 960);
      center.v = speed;
    } else {
      // A tap redirected mid-return inherits the existing pose and momentum.
      advance(center, target, tick, 36, 25);
    }
    const moving = Math.abs(lift.x - 1) > .006 || Math.abs(lift.v) > .35 ||
      Math.abs(strain.x) > .0015 || Math.abs(strain.v) > .08 ||
      Math.abs(center.x - target) > .12 || Math.abs(center.v) > 5 || Math.abs(speed) > 10;
    if (down && !moving) {
      lift.x = 1;
      center.x = target;
      speed = lift.v = strain.x = strain.v = center.v = 0;
    }
    const stretch = limit(strain.x, .118);
    return {
      offset: center.x - target,
      x: heldScale.x + .21 * (lift.x - 1) + stretch,
      y: heldScale.y + .225 * (lift.x - 1) - .59 * stretch,
      moving
    };
  };
}
