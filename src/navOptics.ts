import {createNavSpring, heldScale} from "./navSpring";

// A local inverse lens. The offscreen source only contains the current buttons,
// never page pixels. CSS composites the live page beneath the transparent ink.
const scale = 2;
const pad = 8;
// Keep the green ray on the original surface. Shorter wavelengths deviate
// further, but only on the steep shoulder. Limit the spread on thin type.
const inkSpread = .16;
const redRatio = .82;
// The backdrop has already been softened by the bar. It can tolerate a
// wider separation than the much finer text and SVG strokes.
const backdropSpread = 8;
export const backdropRays = {red: 18 - backdropSpread * redRatio, green: 18, blue: 18 + backdropSpread};
const clamp = (n: number) => Math.max(0, Math.min(1, n));
function smooth(n: number) {
  const t = clamp(n);
  return t * t * (3 - 2 * t);
}

function field(width: number, height: number) {
  const w = Math.round((width + 2 * pad) * scale), h = Math.round(height * scale);
  const offsets = new Float32Array(w * h * 3);
  const radius = height / 2, segment = (width - height) / 2;
  // Distance from the capsule's medial segment gives the surface normal.
  // A shallow crown grows into a steeper shoulder, then rejoins the original
  // image continuously across the lip. Dispersion follows the same normal.
  for (let j = 0, k = 0; j < h; j++) {
    const y = (j + .5 - h / 2) / scale;
    for (let i = 0; i < w; i++) {
      const x = (i + .5 - w / 2) / scale;
      const nx = Math.sign(x) * Math.max(0, Math.abs(x) - segment);
      const r = Math.sqrt(nx * nx + y * y);
      const depth = radius - r;
      const aperture = smooth((depth + pad) / 14);
      const shoulder = smooth((20 - depth) / 15);
      const bend = shoulder * 4.1 / Math.max(1, r);
      offsets[k++] = -scale * aperture * (.072 * x + bend * nx);
      offsets[k++] = -scale * aperture * (.09 * y + .88 * bend * y);
      // Match the strong preview's Float32 rounding before sampling.
      offsets[k++] = shoulder * inkSpread;
    }
  }
  return { w, h, offsets };
}

// NavIcon uses currentColor paths with optional groups, opacity and evenodd
// fills. Read the mounted variant, including its actual viewBox and CSS size.
function paintButton(ctx: CanvasRenderingContext2D, button: HTMLButtonElement, bounds: DOMRect) {
  const svg = button.querySelector("svg")!;
  const rect = svg.getBoundingClientRect(), box = svg.viewBox.baseVal;
  const style = getComputedStyle(button);
  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = style.color;
  ctx.translate(rect.x - bounds.x, rect.y - bounds.y);
  ctx.scale(rect.width / box.width, rect.height / box.height);
  ctx.translate(-box.x, -box.y);
  for (const path of svg.querySelectorAll("path")) {
    const pen = getComputedStyle(path);
    const outline = new Path2D(path.getAttribute("d")!);
    ctx.globalAlpha = Number(pen.opacity);
    if (pen.fill !== "none") ctx.fill(outline, pen.fillRule as CanvasFillRule);
    if (pen.stroke !== "none") {
      ctx.lineWidth = parseFloat(pen.strokeWidth);
      ctx.lineCap = pen.strokeLinecap as CanvasLineCap;
      ctx.lineJoin = pen.strokeLinejoin as CanvasLineJoin;
      ctx.stroke(outline);
    }
  }
  ctx.restore();
  const text = button.querySelector("span")!;
  const label = text.getBoundingClientRect();
  ctx.fillStyle = style.color;
  ctx.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text.textContent!, label.x + label.width / 2 - bounds.x, label.y + label.height / 2 - bounds.y);
}

// Sample premultiplied ink, so a thin stroke never acquires the colour of a
// transparent neighbour. Pack coverage and intensity to avoid per-pixel GC.
function sample(data: Uint8ClampedArray, stride: number, x: number, y: number, channel: number) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const p = iy * stride + ix * 4, q = p + stride;
  const a = data[p + 3] * (1 - fx) * (1 - fy), b = data[p + 7] * fx * (1 - fy);
  const c = data[q + 3] * (1 - fx) * fy, d = data[q + 7] * fx * fy;
  const intensity = a * data[p + channel] + b * data[p + 4 + channel] +
    c * data[q + channel] + d * data[q + 4 + channel];
  return (Math.round(a + b + c + d) << 16) | Math.round(intensity);
}

function warp(source: ImageData, output: ImageData, map: ReturnType<typeof field>,
              center: number, sx: number, sy: number, power: number) {
  const { w, h, offsets } = map;
  const { data, width } = source, stride = width * 4;
  const dest = output.data;
  dest.set(data);
  // Inverse-transform each output pixel into the original optical field.
  // Interpolate the field, never the rendered labels or a previous frame.
  const origin = center * scale - w * sx / 2;
  const left = sx === 1 ? Math.round(origin) : origin;
  const start = Math.max(0, Math.ceil(left)), end = Math.min(width, left + (w - 1) * sx);
  const row = w * 3;
  for (let y = 1; y < h - 1; y++) {
    const fy = (y - h / 2) / sy + h / 2;
    if (fy < 0 || fy >= h - 1) continue;
    const iy = Math.floor(fy), ty = fy - iy;
    for (let x = start; x < end; x++) {
      const fx = (x - left) / sx, ix = Math.floor(fx), tx = fx - ix;
      const k = iy * row + ix * 3, j = k + row, p = y * stride + x * 4;
      const tl = (1 - tx) * (1 - ty), tr = tx * (1 - ty), bl = (1 - tx) * ty, br = tx * ty;
      const dx = (offsets[k]*tl + offsets[k+3]*tr + offsets[j]*bl + offsets[j+3]*br) * power * sx;
      const dy = (offsets[k+1]*tl + offsets[k+4]*tr + offsets[j+1]*bl + offsets[j+4]*br) * power * sy;
      const split = offsets[k+2]*tl + offsets[k+5]*tr + offsets[j+2]*bl + offsets[j+5]*br;
      const u = x + dx, v = y + dy;
      if (u < 2 || u >= width - 3 || v < 2 || v >= h - 3) continue;
      const r = sample(data, stride, u - dx * split * redRatio, v - dy * split * redRatio, 0);
      const g = sample(data, stride, u, v, 1);
      const b = sample(data, stride, u + dx * split, v + dy * split, 2);
      const a = Math.max(r, g, b) >>> 16;
      dest[p + 3] = a;
      if (!a) continue;
      dest[p] = (r & 65535) / a;
      dest[p + 1] = (g & 65535) / a;
      dest[p + 2] = (b & 65535) / a;
    }
  }
}

// The browser samples its own backdrop. Give the compositor just a small
// surface-normal map, generated once per geometry, never per pointer event.
function backdrop(nav: HTMLElement, map: ReturnType<typeof field>) {
  if (!("chrome" in window) || !CSS.supports("backdrop-filter", "url(#nav-surface)")) return;
  const surface = document.createElement("canvas");
  surface.width = map.w - 2 * pad * scale;
  surface.height = map.h;
  const ctx = surface.getContext("2d");
  if (!ctx) return;
  const pixels = ctx.createImageData(surface.width, surface.height);
  for (let j = 0, p = 0; j < map.h; j++) {
    for (let i = 0; i < surface.width; i++) {
      const k = (j * map.w + i + pad * scale) * 3;
      pixels.data[p++] = 128 + map.offsets[k] * 10;
      pixels.data[p++] = 128 + map.offsets[k + 1] * 10;
      // B carries a colourless mask for the compositor, not a visible tint.
      pixels.data[p++] = 255 * map.offsets[k + 2] / inkSpread;
      pixels.data[p++] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  // Percentages here can resolve against the SVG defs' zero-sized viewport.
  const image = nav.querySelector("feImage")!;
  const lens = getComputedStyle(nav, "::before");
  image.setAttribute("width", lens.width);
  image.setAttribute("height", lens.height);
  image.setAttribute("href", surface.toDataURL());
  nav.dataset.surface = "";
}

export function createOptics(nav: HTMLElement) {
  const prefs = matchMedia("(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (forced-colors: active)");
  const device = navigator as Navigator & {deviceMemory?: number};
  if (!window.Path2D || (device.deviceMemory ?? 8) <= 2 || (device.hardwareConcurrency || 8) <= 2) return;
  const canvas = nav.querySelector("canvas")!;
  const buttons = [...nav.querySelectorAll("button")];
  let frame = 0, release = 0, slow = 0, disabled = false, cooldownUntil = 0;
  let tapTimer = 0, contact = 0;
  let spring = createNavSpring();
  let geometry: ReturnType<typeof prepare> | undefined;
  let source: ImageData | undefined, selected = -1;

  function prepare(bounds: DOMRect, lens: CSSStyleDeclaration) {
    canvas.width = Math.round(bounds.width * scale);
    canvas.height = Math.round(bounds.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    const buffer = document.createElement("canvas");
    buffer.width = canvas.width;
    buffer.height = canvas.height;
    const ink = buffer.getContext("2d", {willReadFrequently: true})!;
    ink.scale(scale, scale);
    const map = field(parseFloat(lens.width) * heldScale.x, bounds.height);
    const output = ctx.createImageData(canvas.width, canvas.height);
    backdrop(nav, map);
    return { ctx, ink, map, output };
  }

  function clear() {
    cancelAnimationFrame(frame);
    window.clearTimeout(tapTimer);
    tapTimer = contact = 0;
    frame = release = 0;
    // Retain the source ink/geometry for the next interaction at this size.
    nav.removeAttribute("data-refracting");
    nav.removeAttribute("data-pressed");
    nav.style.removeProperty("--nav-offset");
    nav.style.removeProperty("--nav-scale");
    spring = createNavSpring();
  }
  function draw() {
    frame = 0;
    const now = performance.now();
    if (disabled || now < cooldownUntil || prefs.matches || document.hidden) return clear();
    const start = now;
    const power = release ? 1 - smooth((start - release) / 220) : 1;
    if (!power) return clear();
    try {
      // Interrupt an unfinished return before reading the new lens position.
      if (!release && !nav.hasAttribute("data-pressed")) nav.dataset.pressed = "";
      const bounds = nav.getBoundingClientRect(), lens = getComputedStyle(nav, "::before");
      if (!geometry || canvas.width !== Math.round(bounds.width * scale) || canvas.height !== Math.round(bounds.height * scale)) {
        geometry = prepare(bounds, lens);
        source = undefined;
      }
      const {ctx, ink, map, output} = geometry;
      const lit = buttons.findIndex(b => b.dataset.lit);
      if (!source || lit !== selected) {
        ink.clearRect(0, 0, bounds.width, bounds.height);
        for (const button of buttons) paintButton(ink, button, bounds);
        source = ink.getImageData(0, 0, canvas.width, canvas.height);
        selected = lit;
      }
      const width = parseFloat(lens.width);
      const target = parseFloat(lens.left) + width / 2;
      const pose = spring(start, target, !release, nav.hasAttribute("data-dragging"));
      // Keep the rim inside the screen gutter even on a fast edge flick.
      const half = width * pose.x / 2;
      const center = Math.min(bounds.width + 8 - half, Math.max(half - 8, target + pose.offset));
      nav.style.setProperty("--nav-offset", (center - target) + "px");
      nav.style.setProperty("--nav-scale", pose.x + "," + pose.y);
      const warpStart = performance.now();
      warp(source, output, map, center, pose.x / heldScale.x, pose.y / heldScale.y, power);
      ctx.putImageData(output, 0, 0);
      const warpMs = performance.now() - warpStart;
      nav.dataset.refracting = "";
      slow = warpMs > 14 ? slow + 1 : 0;
      if (slow >= 3) { cooldownUntil = performance.now() + 3000; slow = 0; clear(); }
      else if (release || pose.moving) schedule();
    } catch {
      // Missing or lost canvas, restricted readback, unsupported SVG, etc.
      disabled = true;
      clear();
    }
  }
  function schedule() {
    if (!frame && !disabled && performance.now() >= cooldownUntil && !prefs.matches) frame = requestAnimationFrame(draw);
  }
  function disable() { disabled = true; clear(); }
  function settle(tap = false) {
    window.clearTimeout(tapTimer);
    if (disabled || performance.now() < cooldownUntil || prefs.matches || document.hidden) return clear();
    // A tap may finish before the first frame. Keep the press visible briefly
    // without a paint loop. A new contact always supersedes this timeout.
    const remaining = contact + 115 - performance.now();
    contact = 0;
    if (tap && remaining > 0) {
      tapTimer = window.setTimeout(settle, remaining);
      return;
    }
    if (!nav.hasAttribute("data-refracting")) return clear();
    nav.removeAttribute("data-pressed");
    release = performance.now();
    schedule();
  }
  // The first press used to construct the entire optical field, image map and
  // backing canvases on the same frame as navigation. Prepare once during idle;
  // resize changes still rebuild during draw, with no cached invalid geometry.
  let idle = 0, timer = 0;
  const warm = () => {
    idle = timer = 0;
    if (geometry || contact || disabled || prefs.matches || document.hidden) return;
    try {
      const bounds = nav.getBoundingClientRect();
      const lens = getComputedStyle(nav, "::before");
      if (bounds.width > 0 && bounds.height > 0 && parseFloat(lens.width) > 0) geometry = prepare(bounds,lens);
    } catch { /* draw() handles missing canvas or unsupported rendering */ }
  };
  if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(warm,{timeout:1000});
  else timer = window.setTimeout(warm,160);
  prefs.addEventListener?.("change", clear);
  canvas.addEventListener("contextlost", disable);
  return {
    move() {
      window.clearTimeout(tapTimer);
      if (!contact) contact = performance.now();
      release = 0;
      schedule();
    },
    settle,
    dispose() {
      if(idle)window.cancelIdleCallback?.(idle);
      window.clearTimeout(timer);
      prefs.removeEventListener?.("change", clear);
      canvas.removeEventListener("contextlost", disable);
      clear();
    }
  };
}
