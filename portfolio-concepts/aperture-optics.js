"use strict";

const canvas = document.querySelector("#optics");
const ctx = canvas.getContext("2d");
const experiment = document.querySelector("#experiment");
const adjust = document.querySelector("#adjust");
const reading = document.querySelector("#reading");
const first = document.querySelector("#first");
const second = document.querySelector("#second");
const tabs = [...document.querySelectorAll("[data-demo]")].filter(element => element.tagName === "A");
const settings = {
  shadow: {
    title: "One sculpture, two shadows",
    description: "Sweep the light through 90° to see one fixed sculpture cast two different silhouettes.",
    method: "Both silhouettes constrain the same set of voxels. Each frame projects those voxels along the selected light direction onto the receiver.",
    label: "Light angle", min: 0, max: 90, value: 0, step: 1,
    presets: ["Name", "Emblem"], stops: [0, 90],
  },
  caustic: {
    title: "A lens that focuses a name",
    description: "Move the receiver through the focal plane. The colored rays separate, then concentrate into a name.",
    method: "Each glass facet has a computed surface normal. The demo uses Snell’s law at that surface to trace three wavelength bands. The illuminated letters are formed by the rays landing on the receiver.",
    label: "Receiver distance", min: 22, max: 145, value: 100, step: 1,
    presets: ["Defocus", "Focus"], stops: [36, 100],
  },
};

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const textGrid = { width: 216, height: 46 };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let demo = "shadow";
let frame = 0;
let transition;
let sceneWidth = 0;
let sceneHeight = 0;

function layer(width, height) {
  const surface = document.createElement("canvas");
  surface.width = width;
  surface.height = height;
  return surface.getContext("2d");
}

function namePixels() {
  const { width, height } = textGrid;
  const ink = layer(width, height);
  ink.font = '900 34px "Arial Black", Arial, sans-serif';
  ink.textAlign = "center";
  ink.textBaseline = "alphabetic";
  const name = "Tristan Lassiter";
  const metrics = ink.measureText(name);
  const baseline = (height + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) * .5;
  ink.fillText(name, width * .5, baseline, width - 10);
  return ink.getImageData(0, 0, width, height);
}

const textMask = namePixels();
const shadowMask = layer(936, 184);
const grain = layer(110, 110);
const grainImage = grain.createImageData(110, 110);
let noiseState = 3677;
for (let i = 0; i < grainImage.data.length; i += 4) {
  noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
  const value = noiseState >>> 24;
  grainImage.data[i] = grainImage.data[i + 1] = grainImage.data[i + 2] = value;
  grainImage.data[i + 3] = 66;
}
grain.putImageData(grainImage, 0, 0);
const grainPattern = ctx.createPattern(grain.canvas, "repeat");

function sculpt() {
  const { width, height } = textGrid;
  const rows = Array.from({ length: height }, (_, y) => {
    const row = [];
    for (let x = 0; x < width; x++) {
      if (textMask.data[(y * width + x) * 4 + 3] > 112) row.push(x - width * .5);
    }
    return row;
  });
  const top = rows.findIndex(row => row.length);
  const bottom = rows.findLastIndex(row => row.length);
  const blocks = [];
  for (let row = top; row <= bottom; row++) {
    const xs = rows[row];
    if (!xs.length) continue;
    const level = (row - top) / (bottom - top);
    const edge = 42 * Math.min(level, 1 - level) * 2;
    const facet = edge * (.42 + .22 * Math.sin(level * Math.PI));
    const ys = [...new Set([-edge, -facet, facet, edge].flatMap(center =>
      [-2, -1, 0, 1, 2].map(offset => Math.round(center) + offset)))].sort((a, b) => a - b);
    const phase = Math.floor((Math.sin(row * .28) + 1) * 1.8);
    const z = row - (top + bottom) * .5;
    // Cover each requested column on both projections of this slice.
    for (let i = 0; i < xs.length; i++) {
      const y = ys[(Math.floor(i * ys.length / xs.length) + phase) % ys.length];
      blocks.push([xs[i], y, z]);
    }
    for (let i = 0; i < ys.length; i++) {
      blocks.push([xs[Math.floor(i * xs.length / ys.length)], ys[i], z]);
    }
  }
  return blocks.sort((a, b) => a[0] * .20 + a[1] - b[0] * .20 - b[1]);
}

const sculpture = sculpt();

let lens;

function line(x1, y1, x2, y2, stroke, width = 1) {
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function glow(x, y, radiusX, radiusY, stops) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(radiusX, radiusY);
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  for (const [stop, color] of stops) light.addColorStop(stop, color);
  ctx.fillStyle = light;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

function mark(title, x, y) {
  ctx.fillStyle = "#afbdbe";
  ctx.font = '11px "Consolas", monospace';
  ctx.fillText(title, x, y);
}

function layout() {
  const w = sceneWidth, h = sceneHeight;
  const narrow = w / h < 1.55;
  const receiver = narrow
    ? { x: w * .045, y: h * .10, w: w * .91, h: h * .57 }
    : { x: w * .338, y: h * .11, w: w * .623, h: h * .78 };
  const bench = narrow
    ? { x: w * .10, y: h * .81, w: w * .8, h: h * .20 }
    : { x: w * .041, y: h * .54, w: w * .262, h: h * .48 };
  return { w, h, narrow, receiver, bench };
}

function screen(receiver, warm) {
  const { x, y, w, h } = receiver;
  ctx.fillStyle = warm ? "#262429" : "#101b23";
  ctx.fillRect(x, y, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  glow(x + w * .5, y + h * .52, w * .81, h * .87, warm
    ? [[0, "#e8bc89"], [.23, "#b18a68"], [.55, "#67515a"], [1, "#29252c00"]]
    : [[0, "#2d5056"], [.34, "#20323e"], [.70, "#16252e"], [1, "#0c141a00"]]);
  const tile = Math.max(22, w / 13);
  for (let gx = x + w * .5 % tile; gx < x + w; gx += tile) {
    line(gx, y, gx, y + h, "#0b101b36", 1.6);
  }
  for (let gy = y + h * .5 % tile; gy < y + h; gy += tile) {
    line(x, gy, x + w, gy, "#0b101b36", 1.6);
  }
}

function finishScreen({ x, y, w, h }) {
  ctx.restore();
  ctx.strokeStyle = "#a9b3b24f";
  ctx.lineWidth = 1;
  ctx.strokeRect(x + .5, y + .5, w - 1, h - 1);
  mark("PROJECTION SURFACE", x, y - 11);
}

function drawShadow(angle, receiver) {
  const rad = angle * Math.PI / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const middle = shadowMask.canvas.width * .5;
  shadowMask.clearRect(0, 0, shadowMask.canvas.width, shadowMask.canvas.height);
  shadowMask.fillStyle = "#171524";
  for (const [x, y, z] of sculpture) {
    shadowMask.fillRect(middle + (x * c + y * s) * 4, 92 + z * 4, (c + s) * 4 + .12, 4.12);
  }
  const width = receiver.w * .97;
  const height = width * textGrid.height / 234;
  const x = receiver.x + (receiver.w - width) * .5;
  const y = receiver.y + (receiver.h - height) * .5;
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.filter = "blur(0.65px)";
  ctx.globalAlpha = .78;
  ctx.drawImage(shadowMask.canvas, x, y, width, height);
  ctx.restore();
}

function drawCaster(angle, bench) {
  const { x, y, w, h } = bench;
  const cx = x + w * .53, cy = y + h * .035;
  const rx = w * .40, ry = h * .36;
  const a = Math.PI * (1.02 + angle / 180);
  const lx = cx + Math.cos(a) * rx, ly = cy + Math.sin(a) * ry;
  const size = w / 226;
  ctx.strokeStyle = "#c1ac8a2e";
  ctx.setLineDash([3, 5]);
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  const beam = ctx.createLinearGradient(lx, ly, cx, cy);
  beam.addColorStop(0, "#fddba354");
  beam.addColorStop(1, "#edb37015");
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(lx, ly);
  ctx.lineTo(cx + w * .32, cy - h * .18);
  ctx.lineTo(cx + w * .29, cy + h * .20);
  ctx.closePath();
  ctx.fill();
  glow(cx, cy, w * .73, h * .62, [[0, "#c778422f"], [1, "#c7784200"]]);
  for (const [gx, gy, gz] of sculpture) {
    const px = cx + (gx * .69 + gy * .57) * size;
    const py = cy + (gz * 1.28 + gy * .24 - gx * .15) * size;
    const reflection = .5 + .5 * Math.sin(gx * .21 + gy * .18 + gz * .55 + a);
    ctx.fillStyle = reflection > .76 ? "#c49066" : reflection > .35 ? "#7d5646" : "#42343a";
    ctx.fillRect(px, py, size * 1.75, size * 1.57);
  }
  glow(lx, ly, 23, 23, [[0, "#ffe6a6d4"], [.18, "#ffc48065"], [1, "#ffc48000"]]);
  ctx.fillStyle = "#fff0c6";
  ctx.fillRect(lx - 2, ly - 2, 4, 4);
}

function drawCaustic(focus, receiver) {
  lens ??= window.createApertureCaustic({ mask: textMask });
  const field = lens.render(focus);
  const width = receiver.w * 1.035;
  const height = width * field.height / field.width;
  const x = receiver.x + (receiver.w - width) * .5;
  const y = receiver.y + (receiver.h - height) * .5;
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.filter = "blur(11px)";
  ctx.globalAlpha = .59;
  ctx.drawImage(field, x, y, width, height);
  ctx.filter = "blur(2.3px)";
  ctx.globalAlpha = .48;
  ctx.drawImage(field, x, y, width, height);
  ctx.filter = "none";
  ctx.globalAlpha = 1;
  ctx.drawImage(field, x, y, width, height);
  ctx.restore();
}

function drawLens(focus, bench) {
  const depth = focus * lens.focusDistance;
  const { x, y, w, h } = bench;
  const left = x + w * .08, glass = x + w * .40;
  const plate = x + w * (.59 + .36 * focus / 1.45);
  const vertical = h * .88;
  const halfHeight = h * .36;
  const shade = ctx.createLinearGradient(glass - 8, y, glass + 9, y);
  shade.addColorStop(0, "#5db6b657");
  shade.addColorStop(.61, "#b8e7d5a8");
  shade.addColorStop(1, "#126d8594");
  glow(glass, y, w * .49, h * .77, [[0, "#2c80802f"], [1, "#2c808000"]]);
  for (const { y: entry, directions } of lens.sections) {
    const sy = y + entry * vertical;
    line(left, sy, glass, sy, "#c6ffef57");
    const colors = ["#fe8e6b53", "#aeeec17a", "#78bbff61"];
    for (const [channel, ray] of directions.entries()) {
      if (!ray) continue;
      line(glass, sy, plate, y + (entry + ray[1] * depth) * vertical, colors[channel]);
    }
  }
  ctx.fillStyle = "#9bbcbb72";
  ctx.fillRect(left - 3, y - halfHeight * .85, 3, halfHeight * 1.7);
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.moveTo(glass - 7, y - halfHeight);
  for (let i = 0; i <= 20; i++) {
    ctx.lineTo(glass + 4 + Math.sin(i * .72) * 3, y - halfHeight + i * halfHeight * .1);
  }
  ctx.lineTo(glass - 7, y + halfHeight);
  ctx.closePath();
  ctx.fill();
  line(glass - 7, y - halfHeight, glass - 7, y + halfHeight, "#8fc6b8c9");
  line(plate, y - halfHeight * 1.13, plate, y + halfHeight * 1.13, "#bcdfd698");
}

function render() {
  if (!sceneWidth || !sceneHeight) return;
  const { w, h, narrow, receiver, bench } = layout();
  const isShadow = demo === "shadow";
  const value = settings[demo].value;
  ctx.fillStyle = "#0d1319";
  ctx.fillRect(0, 0, w, h);
  glow(w * .57, h * .48, w * .81, h * .72, isShadow
    ? [[0, "#684c4163"], [1, "#684c4100"]]
    : [[0, "#215a676e"], [1, "#215a6700"]]);
  if (!narrow) line(w * .32, h * .12, w * .32, h * .88, "#798d9238");
  screen(receiver, isShadow);
  if (isShadow) drawShadow(value, receiver);
  else drawCaustic(value / 100, receiver);
  finishScreen(receiver);
  if (isShadow) drawCaster(value, bench);
  else drawLens(value / 100, bench);
  mark(isShadow ? "CASTER & LIGHT" : "LENS & RECEIVER", bench.x, narrow ? h * .735 : h * .245);
  ctx.save();
  ctx.globalCompositeOperation = "soft-light";
  ctx.globalAlpha = .57;
  ctx.fillStyle = grainPattern;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function syncControls() {
  const { value, stops } = settings[demo];
  adjust.value = Math.round(value);
  reading.value = demo === "shadow" ? `${Math.round(value)}°` : `${(value / 100).toFixed(2)}× focal distance`;
  first.setAttribute("aria-pressed", String(Math.abs(value - stops[0]) < .5));
  second.setAttribute("aria-pressed", String(Math.abs(value - stops[1]) < .5));
}

function drawFrame(time) {
  frame = 0;
  if (transition) {
    transition.start ??= time;
    const amount = clamp((time - transition.start) / 760, 0, 1);
    const eased = amount * amount * (3 - 2 * amount);
    settings[demo].value = transition.from + (transition.to - transition.from) * eased;
    if (amount === 1) transition = undefined;
    else requestDraw();
  }
  syncControls();
  render();
}

function requestDraw() {
  if (!frame) frame = requestAnimationFrame(drawFrame);
}

function selectDemo() {
  transition = undefined;
  demo = location.hash === "#caustic" ? "caustic" : "shadow";
  const setting = settings[demo];
  experiment.dataset.demo = demo;
  for (const tab of tabs) {
    if (tab.dataset.demo === demo) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  document.querySelector("#demo-title").textContent = setting.title;
  document.querySelector("#description").textContent = setting.description;
  document.querySelector("#method").textContent = setting.method;
  document.querySelector("#adjust-label").textContent = setting.label;
  adjust.min = setting.min;
  adjust.max = setting.max;
  adjust.step = setting.step;
  first.textContent = setting.presets[0];
  second.textContent = setting.presets[1];
  first.parentElement.setAttribute("aria-label", setting.label + " presets");
  canvas.setAttribute("aria-label", setting.title);
  requestDraw();
}

adjust.addEventListener("input", () => {
  transition = undefined;
  settings[demo].value = adjust.valueAsNumber;
  requestDraw();
});
for (const [index, button] of [first, second].entries()) {
  button.addEventListener("click", () => {
    const { value, stops } = settings[demo];
    if (reduceMotion.matches) settings[demo].value = stops[index];
    else transition = { from: value, to: stops[index] };
    requestDraw();
  });
}
window.addEventListener("hashchange", selectDemo);
new ResizeObserver(([entry]) => {
  sceneWidth = entry.contentRect.width;
  sceneHeight = entry.contentRect.height;
  const ratio = Math.min(2, window.devicePixelRatio);
  canvas.width = Math.round(sceneWidth * ratio);
  canvas.height = Math.round(sceneHeight * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  requestDraw();
}).observe(canvas);
selectDemo();
