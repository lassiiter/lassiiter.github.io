"use strict";

(() => {
  const width = 640;
  const height = 352;
  const element = id => document.getElementById(id);
  const context = id => element(id).getContext("2d");
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function polygon(context, points, fill, stroke) {
    context.beginPath();
    points.forEach(([x, y], i) => i ? context.lineTo(x, y) : context.moveTo(x, y));
    context.closePath();
    if (fill) {
      context.fillStyle = fill;
      context.fill();
    }
    if (stroke) {
      context.strokeStyle = stroke;
      context.stroke();
    }
  }

  function line(context, points, color, weight = 1) {
    context.lineWidth = weight;
    context.strokeStyle = color;
    context.beginPath();
    points.forEach(([x, y], i) => i ? context.lineTo(x, y) : context.moveTo(x, y));
    context.stroke();
  }

  function dot(context, x, y, radius, color) {
    context.fillStyle = color;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }

  function drawLabel(context, text, x, y, color = "#b5bdc6") {
    context.font = "12px Consolas, monospace";
    context.fillStyle = color;
    context.fillText(text, x, y);
  }

  function glow(context, x, y, radius, inner, outer = "#0000") {
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(1, outer);
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  const nameView = context("name-view");
  const lampControl = element("name-lamp");
  const projector = document.createElement("canvas");
  projector.width = width;
  projector.height = height;
  const shadow = projector.getContext("2d");
  const shards = [
    [[-20,-20],[230,-20],[261,132],[212,190],[247,262],[207,373],[-20,373]],
    [[230,-20],[421,-20],[394,123],[423,173],[384,249],[425,373],[207,373],[247,262],[212,190],[261,132]],
    [[421,-20],[660,-20],[660,373],[425,373],[384,249],[423,173],[394,123]],
  ];
  let nameFrame = 0;

  function drawName() {
    const context = nameView;
    const offset = (+lampControl.value - 50) / 50;
    const lampX = 320 + offset * 246;
    context.fillStyle = "#131d26";
    context.fillRect(0, 0, width, height);
    polygon(context, [[22,39],[618,39],[594,290],[46,290]], "#24313b", "#4f6770");
    context.save();
    polygon(context, [[23,40],[617,40],[593,289],[47,289]]);
    context.clip();
    const wall = context.createRadialGradient(lampX, 150, 15, lampX, 158, 425);
    wall.addColorStop(0, "#f7ddad");
    wall.addColorStop(.48, "#b9ac8b");
    wall.addColorStop(1, "#4a5a5e");
    context.fillStyle = wall;
    context.fillRect(20, 37, 600, 255);
    for (let x = 28; x < 620; x += 55) line(context, [[x,40],[x,289]], "#30373a26");
    for (let y = 41; y < 290; y += 40) line(context, [[22,y],[616,y]], "#30373a26");
    shadow.clearRect(0, 0, width, height);
    shards.forEach((shape, i) => {
      // The lamp slides parallel to the receiver. Each occluder is at a different depth.
      const magnification = [1.30, 1.84, 2.45][i];
      shadow.save();
      shadow.translate(offset * 110 * (1 - magnification), offset * [59,-57,31][i]);
      polygon(shadow, shape);
      shadow.clip();
      shadow.font = "italic bold 128px Georgia, serif";
      shadow.textAlign = "center";
      shadow.fillStyle = "#141723";
      shadow.fillText("tristan", 320, 215, 478);
      shadow.restore();
    });
    context.drawImage(projector, 0, 0);
    context.restore();

    polygon(context, [[46,290],[594,290],[640,352],[0,352]], "#18242c", "#536068");
    line(context, [[50,313],[590,313]], "#697c82");
    for (let x = 54; x < 595; x += 29) line(context, [[x,309],[x,317]], "#85959a");
    shards.forEach((_, i) => {
      const x = 208 + i * 113;
      line(context, [[lampX,317],[x,293]], "#f8bf7355");
      polygon(context, [[x-8,290],[x-2,262],[x+9,271],[x+8,291]], "#333e48", "#a39d82");
    });
    glow(context, lampX, 318, 44, "#e7a664b8");
    dot(context, lampX, 318, 4.2, "#ffe7b8");
    element("name-status").value = Math.abs(offset) < .018 ? "Aligned" : "Fragments";
  }

  lampControl.addEventListener("input", () => {
    cancelAnimationFrame(nameFrame);
    drawName();
  });
  element("name-align").addEventListener("click", () => {
    cancelAnimationFrame(nameFrame);
    const start = +lampControl.value;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let began;
    function align(time) {
      began ??= time;
      const progress = reduced ? 1 : Math.min(1, (time - began) / 850);
      lampControl.value = Math.round(start + (50 - start) * (1 - (1 - progress) ** 3));
      drawName();
      if (progress < 1) nameFrame = requestAnimationFrame(align);
    }
    nameFrame = requestAnimationFrame(align);
  });
  drawName();

  const building = context("cutaway-view");
  const depth = element("cutaway-depth");
  const floors = [
    { name: "Worlds", color: "#70c8d6", details: "Quest environments" },
    { name: "Tools", color: "#ecc386", details: "Geometry Nodes Bridge" },
    { name: "Shaders", color: "#b7a4f2", details: "OpenGL / Shadle" },
  ];

  function drawCutaway() {
    const context = building;
    const destination = +depth.value / 100 * 402;
    context.fillStyle = "#151a26";
    context.fillRect(0, 0, width, height);
    const sky = context.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#27384e");
    sky.addColorStop(1, "#141823");
    context.fillStyle = sky;
    context.fillRect(0, 0, width, height);
    context.save();
    context.translate(0, -destination);
    for (let i = 0; i < floors.length; i++) {
      const y = 69 + 201 * i;
      const floor = floors[i];
      const fade = context.createLinearGradient(110, y, 490, y + 145);
      fade.addColorStop(0, i === 0 ? "#202f3c" : i === 1 ? "#3a302d" : "#2b2a42");
      fade.addColorStop(1, "#151c29");
      polygon(context, [[95,y],[472,y],[472,y+163],[95,y+163]], fade, "#51617a");
      polygon(context, [[472,y],[509,y-31],[509,y+133],[472,y+163]], "#1b2838", "#65728a");
      polygon(context, [[95,y+163],[472,y+163],[509,y+133],[130,y+133]], "#313a4d", "#67728a");
      polygon(context, [[95,y+163],[472,y+163],[472,y+174],[95,y+174]], "#151c28", "#46556a");
      line(context, [[113,y+27],[285,y+27]], floor.color, 2);
      glow(context, 147, y + 43, 81, floor.color + "70");
      for (let x = 112; x < 350; x += 28) line(context, [[x,y+35],[x,y+117]], "#7184963e");
      context.font = "36px Georgia, serif";
      context.fillStyle = "#f0eee1";
      context.fillText(floor.name, 126, y + 88);
      drawLabel(context, floor.details, 129, y + 111, floor.color);
      for (let j = 0; j < 7; j++) {
        const x = 347 + j * 14;
        const step = y + 146 - 9 * j;
        line(context, [[x,step],[x+14,step],[x+14,step-9]], "#d9bb82", 1.35);
        line(context, [[x,step+3],[x+12,step+3]], "#d5b17a45");
      }
    }
    const shaft = context.createLinearGradient(448, 0, 505, 0);
    shaft.addColorStop(0, "#edbb8200");
    shaft.addColorStop(.45, "#f3c68638");
    shaft.addColorStop(1, "#dbb56c00");
    polygon(context, [[450,38],[486,24],[486,639],[450,663]], shaft);
    line(context, [[462,27],[462,650]], "#f1c68995", 1.5);
    context.restore();

    const active = clamp(Math.round((destination + 26) / 201), 0, floors.length - 1);
    line(context, [[550,76],[550,273]], "#6a8393");
    floors.forEach((floor, i) => {
      const y = 76 + i * 98.5;
      dot(context, 550, y, active === i ? 4 : 2, floor.color);
      drawLabel(context, floor.name, 563, y + 4, active === i ? "#fff4d7" : "#9ba6b7");
    });
    element("cutaway-room").value = floors[active].name;
  }
  depth.addEventListener("input", drawCutaway);
  drawCutaway();

  function bounds(x, y, w, h) {
    return { x, y, w, h };
  }

  function lightAt(x, y, color, power) {
    return { x, y, color, power };
  }

  function occluded(startX, startY, endX, endY, blocks) {
    const dx = endX - startX;
    const dy = endY - startY;
    for (const block of blocks) {
      let near = 0;
      let far = .9999;
      if (Math.abs(dx) < .0001) {
        if (startX < block.x || startX > block.x + block.w) continue;
      } else {
        const left = (block.x - startX) / dx;
        const right = (block.x + block.w - startX) / dx;
        near = Math.max(near, Math.min(left, right));
        far = Math.min(far, Math.max(left, right));
      }
      if (Math.abs(dy) < .0001) {
        if (startY < block.y || startY > block.y + block.h) continue;
      } else {
        const top = (block.y - startY) / dy;
        const bottom = (block.y + block.h - startY) / dy;
        near = Math.max(near, Math.min(top, bottom));
        far = Math.min(far, Math.max(top, bottom));
      }
      if (near < far) return true;
    }
    return false;
  }

  function irradiance(sample, x, y) {
    const dx = sample.x - x;
    const dy = sample.y - y;
    return sample.power / (1 + (dx * dx + dy * dy) / 6100);
  }

  function lightingRenderer(id) {
    const context = element(id).getContext("2d");
    const buffer = document.createElement("canvas");
    buffer.width = 160;
    buffer.height = 88;
    const paint = buffer.getContext("2d");
    const pixels = paint.createImageData(buffer.width, buffer.height);
    return (samples, blocks, style = [12, 17, 29]) => {
      for (let cy = 0; cy < buffer.height; cy++) {
        for (let cx = 0; cx < buffer.width; cx++) {
          const px = (cx + .5) * width / buffer.width;
          const py = (cy + .5) * height / buffer.height;
          let red = 0;
          let green = 0;
          let blue = 0;
          for (const source of samples) {
            if (occluded(source.x, source.y, px, py, blocks)) continue;
            const energy = irradiance(source, px, py);
            red += energy * source.color[0];
            green += energy * source.color[1];
            blue += energy * source.color[2];
          }
          const offset = (cy * buffer.width + cx) * 4;
          const grain = (cx * 1421 + cy * 7919) % 13 / 13 * 2.4;
          pixels.data[offset] = style[0] + 208 * (1 - Math.exp(-red)) + grain;
          pixels.data[offset + 1] = style[1] + 208 * (1 - Math.exp(-green)) + grain;
          pixels.data[offset + 2] = style[2] + 208 * (1 - Math.exp(-blue)) + grain;
          pixels.data[offset + 3] = 255;
        }
      }
      paint.putImageData(pixels, 0, 0);
      context.drawImage(buffer, 0, 0, width, height);
      for (let x = 0; x < width; x += 32) line(context, [[x,0],[x,height]], "#090f1666");
      for (let y = 0; y < height; y += 32) line(context, [[0,y],[width,y]], "#090f1666");
      for (const block of blocks) {
        const { x, y, w, h } = block;
        const surface = context.createLinearGradient(x, y, x+w, y+h);
        surface.addColorStop(0, "#30384b");
        surface.addColorStop(1, "#141a27");
        context.fillStyle = surface;
        context.fillRect(x, y, w, h);
        context.lineWidth = 1;
        context.strokeStyle = "#7b8d9b";
        context.strokeRect(x+.5, y+.5, w-1, h-1);
        line(context, [[x+2,y+h-2],[x+w-2,y+h-2]], "#080e16");
      }
      return context;
    };
  }

  const typeLights = [
    { label: "Worlds", x: 111, color: [.10, .75, 1], css: "#8cf0ff" },
    { label: "Tools", x: 320, color: [1, .53, .18], css: "#ffd293" },
    { label: "Shaders", x: 529, color: [.68, .29, 1], css: "#d8a9ff" },
  ];
  const titleBlocks = [bounds(114, 136, 64, 54), bounds(276, 109, 15, 156), bounds(368, 192, 74, 59), bounds(502, 125, 22, 75)];
  const titleRenderer = lightingRenderer("type-view");
  const typeButtons = [...document.querySelectorAll("[data-title-light]")];

  function glyphSamples(text, center, color) {
    const stencil = document.createElement("canvas");
    stencil.width = 192;
    stencil.height = 54;
    const context = stencil.getContext("2d", { willReadFrequently: true });
    context.font = "38px Georgia, serif";
    context.textAlign = "center";
    context.fillText(text, 96, 41);
    const rgba = context.getImageData(0, 0, 192, 54).data;
    const hits = [];
    for (let x = 0; x < 192; x += 2) {
      for (let y = 0; y < 54; y += 2) {
        if (rgba[(y * 192 + x) * 4 + 3] > 180) hits.push([x, y]);
      }
    }
    return Array.from({ length: 14 }, (_, i) => {
      const [x, y] = hits[Math.floor((i + .5) * hits.length / 14)];
      return lightAt(center + (x - 96) * 1.38, 20 + y * .66, color, .17);
    });
  }

  const titleSamples = typeLights.map(light => glyphSamples(light.label, light.x, light.color));
  function lightTitle(index) {
    const active = typeLights[index];
    const context = titleRenderer(titleSamples[index], titleBlocks);
    line(context, [[31,76],[609,76]], "#8796aa83");
    typeButtons.forEach((button, i) => {
      button.setAttribute("aria-pressed", String(i === index));
      button.style.color = i === index ? active.css : "";
      button.style.textShadow = i === index ? "0 0 14px " + active.css : "";
    });
  }
  typeButtons.forEach((button, index) => {
    button.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") lightTitle(index); });
    button.addEventListener("focus", () => lightTitle(index));
    button.addEventListener("click", () => lightTitle(index));
  });
  lightTitle(0);

  const bounceRenderer = lightingRenderer("bounce-view");
  const bounceLamp = element("bounce-lamp");
  const bounceToggle = element("bounce-toggle");
  const bounceBlocks = [bounds(346, 40, 19, 181), bounds(279, 272, 115, 13), bounds(466, 125, 35, 42)];
  function drawBounce() {
    const lamp = lightAt(76 + 2.28 * Number(bounceLamp.value), 126, [1, .84, .63], 2.4);
    const sources = [];
    for (let i = 0; i < 5; i++) {
      sources.push(lightAt(lamp.x + (i - 2) * 2.7, lamp.y, lamp.color, lamp.power / 5));
    }
    const bouncing = bounceToggle.getAttribute("aria-pressed") === "true";
    if (bouncing) {
      for (let i = 0; i < 7; i++) {
        const x = 286 + 16 * i;
        const y = 269;
        if (!occluded(lamp.x, lamp.y, x, y, bounceBlocks)) {
          const receive = irradiance(lamp, x, y);
          sources.push(lightAt(x, y, [.06, .38, 1], receive * .70));
        }
      }
    }
    const context = bounceRenderer(sources, bounceBlocks);
    line(context, [[281,272],[393,272]], bouncing ? "#71a5ff" : "#355483", 3);
    dot(context, lamp.x, lamp.y, 4.2, "#fff0c8");
    drawLabel(context, "COBALT PANEL", 283, 307, "#acd0ff");
    drawLabel(context, "RECESSED ROOM", 452, 94, "#b4c4db");
  }
  bounceLamp.addEventListener("input", drawBounce);
  bounceToggle.addEventListener("click", () => {
    const active = bounceToggle.getAttribute("aria-pressed") === "true";
    bounceToggle.setAttribute("aria-pressed", String(!active));
    drawBounce();
  });
  drawBounce();

  const seam = element("seam-split");
  const level = element("seam-cascade");
  const seamView = document.querySelector(".seam-view");
  const debug = context("seam-debug");
  const seamLamp = [.686, .40];
  const architectureBoxes = [
    [.37,.685,.012,.23], [.38,.23,.012,.145], [.59,.335,.20,.012],
    [.73,.655,.013,.26], [.9,.7,.155,.013], [1.145,.7,.1,.013],
    [1.02,.42,.013,.14], [1.24,.38,.055,.04], [.57,.548,.052,.044],
    [.22,.727,.042,.054],
  ];
  const planarX = x => x / 1.5 * width;
  const planarY = y => height * (1 - y);
  const seamBlocks = architectureBoxes.map(([x, y, halfWidth, halfHeight]) =>
    bounds(planarX(x-halfWidth), planarY(y+halfHeight), planarX(halfWidth*2), halfHeight*height*2));
  try {
    const render = createCascades(element("seam-beauty"));
    render(seamLamp, false);
  } catch {
    lightingRenderer("seam-beauty")([
      lightAt(planarX(seamLamp[0]), planarY(seamLamp[1]), [1,.38,.12], 2),
      lightAt(planarX(1.272), planarY(.837), [.12,.58,1], 1.3),
      lightAt(planarX(.58), planarY(.139), [.52,.21,1], 1.1),
    ], seamBlocks);
    element("seam-status").textContent = "Lighting preview";
  }

  function drawProbes() {
    const cascade = Number(level.value);
    const columns = 40 >> cascade;
    const rows = 24 >> cascade;
    const count = 8 * 4 ** cascade;
    const [start, end] = [[0,.055],[.055,.21],[.21,.65],[.65,2.1]][cascade];
    debug.fillStyle = "#101d2b";
    debug.fillRect(0, 0, width, height);
    debug.save();
    debug.globalAlpha = .28;
    const center = [width / 2, height / 2];
    glow(debug, ...center, 295, "#3878ad");
    debug.restore();
    for (const block of seamBlocks) {
      debug.fillStyle = "#2e4657";
      debug.fillRect(block.x, block.y, block.w, block.h);
      debug.strokeStyle = "#76a2ac";
      debug.strokeRect(block.x + .5, block.y + .5, block.w-1, block.h-1);
    }
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        dot(debug, (column+.5)/columns*width, (row+.5)/rows*height, cascade > 1 ? 2.3 : 1.6, "#6fc7d6");
      }
    }
    const ox = Math.floor(columns*.72)/columns*1.5 + .75/columns;
    const oy = Math.floor(rows*.46)/rows + .5/rows;
    const rayStep = Math.max(1, count / 16);
    for (let i = 0; i < count; i += rayStep) {
      const angle = (i + .5) / count * Math.PI * 2;
      const x = Math.cos(angle);
      const y = Math.sin(angle);
      line(debug, [[planarX(ox),planarY(oy)],[planarX(ox+x*start),planarY(oy+y*start)]], "#f9d29e32");
      line(debug, [[planarX(ox+x*start),planarY(oy+y*start)],[planarX(ox+x*end),planarY(oy+y*end)]], "#fed5a19b");
    }
    dot(debug, planarX(ox), planarY(oy), 4, "#f9d49c");
    debug.fillStyle = "#0d1621d9";
    debug.fillRect(409, 13, 214, 27);
    drawLabel(debug, columns + " × " + rows + " probes / " + count + " rays", 420, 30, "#daece9");
  }

  function splitAt(value) {
    seam.value = value;
    seamView.style.setProperty("--seam", seam.value + "%");
    seamView.dataset.side = seam.value === "0" ? "debug" : seam.value === "100" ? "beauty" : "";
  }
  function splitFromPointer(event) {
    const box = seamView.getBoundingClientRect();
    splitAt(clamp((event.clientX-box.left)/box.width*100, 0, 100));
  }
  seam.addEventListener("input", () => splitAt(seam.value));
  seamView.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    seamView.setPointerCapture(event.pointerId);
    splitFromPointer(event);
  });
  seamView.addEventListener("pointermove", event => {
    if (seamView.hasPointerCapture(event.pointerId)) splitFromPointer(event);
  });
  level.addEventListener("change", drawProbes);
  drawProbes();
  splitAt(seam.value);

  const pinCanvas = element("pinned-view");
  const pinRenderer = lightingRenderer("pinned-view");
  const pinStatus = element("pinned-status");
  const addButton = element("add-light");
  const clearButton = element("reset-lights");
  const pins = [];
  const pinColors = [
    { value: [.15,.73,1], css: "#7de3ff" },
    { value: [.86,.25,.87], css: "#ffa5ee" },
    { value: [.31,1,.62], css: "#9dffcb" },
    { value: [1,.48,.16], css: "#ffbf8c" },
    { value: [.37,.45,1], css: "#aeb7ff" },
  ];
  const pinBlocks = [bounds(193,82,20,117), bounds(273,127,83,59), bounds(398,201,119,17), bounds(457,63,37,45)];
  const placements = [[146,217],[384,88],[550,244],[92,93],[280,272]];
  let cursor = [527, 122];
  let pinFrame = 0;

  function drawPins() {
    pinFrame = 0;
    const sources = [lightAt(...cursor,[1,.67,.32],1.6), ...pins.map(pin => lightAt(pin.x,pin.y,pin.color.value,1.57))];
    const context = pinRenderer(sources, pinBlocks, [12,17,25]);
    for (const pin of pins) {
      glow(context, pin.x, pin.y, 23, pin.color.css + "70");
      dot(context,pin.x,pin.y,4,pin.color.css);
    }
    glow(context, ...cursor, 24, "#ffd38a70");
    dot(context, ...cursor, 3.1, "#ffedc5");
  }

  function queuePins() {
    if (!pinFrame) pinFrame = requestAnimationFrame(drawPins);
  }

  function placePin(x, y) {
    if (pins.length >= pinColors.length) return;
    const blocked = pinBlocks.some(box => x >= box.x && x <= box.x+box.w && y >= box.y && y <= box.y+box.h);
    if (blocked) return;
    pins.push({ x, y, color: pinColors[pins.length] });
    pinStatus.value = pins.length + " of " + pinColors.length + " pinned";
    addButton.disabled = pins.length === pinColors.length;
    queuePins();
  }

  function pinPoint(event) {
    const rect = pinCanvas.getBoundingClientRect();
    return [(event.clientX - rect.left) / rect.width * width, (event.clientY - rect.top) / rect.height * height];
  }
  pinCanvas.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse") return;
    cursor = pinPoint(event);
    queuePins();
  });
  pinCanvas.addEventListener("click", event => placePin(...pinPoint(event)));
  addButton.addEventListener("click", () => {
    if (pins.length < placements.length) placePin(...placements[pins.length]);
  });
  clearButton.addEventListener("click", () => {
    pins.length = 0;
    addButton.disabled = false;
    pinStatus.value = "0 of " + pinColors.length + " pinned";
    queuePins();
  });
  drawPins();
})();
