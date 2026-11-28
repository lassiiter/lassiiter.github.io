"use strict";

function createWorldInterface(gl, requestRender) {
  const layers = 5;
  const scratch = document.createElement("canvas");
  const brush = scratch.getContext("2d");
  const layerTexture = gl.createTexture();
  const overlayTexture = gl.createTexture();
  const footprints = new Int32Array(layers).fill(-1);
  const panelSelector = "[data-scene-panel], .optics-caption, figcaption, .light-chamber, .foot, .probe-seam span, #placement-hint, #placement-status, .skip";
  const controlSelector = "button, input[type='range'], select, summary, .action, .version-link";
  const dividerSelector = ".lab > a, .roles > div + div, .swatches";
  const fixedSelector = ".light-tools, .probe-seam, .skip";
  const palette = { metal: "#172930", edge: "#57757d", active: "#8dd5dd", warm: "#f0b382" };
  let world = [], overlay = [], values = [];
  let dirty = true;
  let viewWidth = 0, viewHeight = 0, ratio = 0, slice = 0, width = 0, sliceHeight = 0, overlayHeight = 0;
  let valueSignature = "";

  function invalidate() {
    dirty = true;
    requestRender();
  }

  const observer = new MutationObserver(records => {
    if (records.some(({ target }) => target.nodeName !== "CANVAS")) invalidate();
  });
  const onHover = event => {
    const target = event.target.closest?.("a, button, summary, input, select");
    if (target && !target.contains(event.relatedTarget instanceof Node ? event.relatedTarget : null)) invalidate();
  };
  observer.observe(document.body, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ["class", "open", "hidden", "disabled", "aria-pressed", "style"],
  });
  document.addEventListener("focusin", invalidate);
  document.addEventListener("focusout", invalidate);
  document.addEventListener("pointerover", onHover);
  document.addEventListener("pointerout", onHover);
  document.addEventListener("input", invalidate);

  function boundsFor(rect, offset) {
    return { x: rect.left, y: rect.top + offset, w: rect.width, h: rect.height };
  }

  function visible(element) {
    if (element.closest("[hidden], .optics-name, script, style, option")) return false;
    const disclosure = element.closest("details:not([open])");
    if (disclosure && element.closest("summary")?.parentElement !== disclosure) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility === "visible";
  }

  function measure(scroll) {
    world = [];
    overlay = [];
    values = [];
    const locate = element => element.closest(fixedSelector) ? [overlay, 0] : [world, scroll];
    for (const element of document.querySelectorAll(panelSelector + ", " + controlSelector)) {
      if (!visible(element) || (element.id === "placement-status" && !element.textContent)) continue;
      const [records, offset] = locate(element);
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const type = element.tagName;
      const style = getComputedStyle(element);
      const kind = element.matches(panelSelector) ? "panel"
        : element.matches(".swatches button") ? "swatch"
        : type === "INPUT" ? "range"
        : type === "SELECT" ? "select"
        : type === "SUMMARY" ? "summary"
        : "button";
      const active = element.getAttribute("aria-pressed") === "true";
      const focus = element.matches(":focus-visible");
      const hover = element.matches(":hover");
      records.push({ ...boundsFor(rect, offset), kind, style, element, active, focus, hover });
      if (kind === "range" || kind === "select") values.push(element);
    }
    for (const element of document.querySelectorAll(dividerSelector)) {
      if (!visible(element)) continue;
      const [records, offset] = locate(element);
      const { x, y, w, h } = boundsFor(element.getBoundingClientRect(), offset);
      if (element.matches(".swatches")) records.push({ kind: "divider", x: x + w - 1, y: y + 5, w: 1, h: h - 10 });
      else records.push({ kind: "divider", x, y: element.matches("a") ? y + h - 1 : y, w, h: 1 });
    }

    const inspector = document.querySelector("#probe-seam");
    if (visible(inspector)) {
      const rect = inspector.getBoundingClientRect();
      overlay.unshift({ kind: "seam", x: rect.left + rect.width / 2, y: 0, w: 1, h: viewHeight });
    }

    const focused = document.activeElement;
    if (focused.matches(":focus-visible") && !focused.matches(controlSelector) && visible(focused)) {
      const [records, offset] = locate(focused);
      records.push({ kind: "focus", ...boundsFor(focused.getBoundingClientRect(), offset) });
    }

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!node.textContent.trim() || !visible(parent)) continue;
      const [records, offset] = locate(parent);
      const style = getComputedStyle(parent);
      const line = [];
      for (const word of node.textContent.matchAll(/\S+/g)) {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const rect = range.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const last = line.at(-1);
        if (last && Math.abs(last.top - rect.top) < 1 && rect.left >= last.left) {
          last.end = word.index + word[0].length;
          last.right = rect.right;
        } else {
          line.push({ start: word.index, end: word.index + word[0].length, top: rect.top, left: rect.left, right: rect.right, height: rect.height });
        }
      }
      const anchor = parent.closest("a");
      const underline = getComputedStyle(anchor ?? parent).textDecorationLine.includes("underline");
      const opacity = parent.closest("button:disabled, label:has(input:disabled), select:disabled") ? .5 : 1;
      for (const run of line) {
        let text = node.textContent.slice(run.start, run.end).replace(/\s+/g, " ");
        if (style.textTransform === "uppercase") text = text.toUpperCase();
        if (style.textTransform === "lowercase") text = text.toLowerCase();
        records.push({
          kind: "text", x: run.left, y: run.top + offset, w: run.right - run.left, h: run.height,
          text, style, underline, opacity, inkColor: parent.matches(".skip") ? "#fae2c8" : style.color,
        });
      }
    }
    footprints.fill(-1);
  }

  function box(x, y, w, h, radius, fill, edge) {
    if (w <= 0 || h <= 0) return;
    brush.beginPath();
    brush.roundRect(x, y, w, h, radius);
    if (fill) { brush.fillStyle = fill; brush.fill(); }
    if (edge) { brush.lineWidth = 1; brush.strokeStyle = edge; brush.stroke(); }
  }

  function textRun(record) {
    const { style, text, x, y, w, h, underline, opacity, inkColor } = record;
    brush.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    brush.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
    const metrics = brush.measureText(text);
    const size = parseFloat(style.fontSize);
    const asc = metrics.fontBoundingBoxAscent ?? size * .8;
    const desc = metrics.fontBoundingBoxDescent ?? size * .2;
    const baseline = y + (h + asc - desc) * .5;
    brush.globalAlpha = opacity ?? 1;
    brush.fillStyle = inkColor ?? style.color;
    brush.fillText(text, x, baseline, w);
    if (underline) brush.fillRect(x, baseline + Math.max(2, size * .15), w, Math.max(1, size * .055));
    brush.globalAlpha = 1;
  }

  function draw(record) {
    const { kind, x, y, w, h, element, active, focus, hover } = record;
    if (kind === "text") { textRun(record); return; }
    if (kind === "seam") {
      brush.fillStyle = palette.active;
      brush.fillRect(x, y, w, h);
      return;
    }
    if (kind === "divider") {
      brush.fillStyle = "#607f88a0";
      brush.fillRect(x, y, w, h);
      return;
    }
    if (kind === "focus") {
      box(x - 3, y - 3, w + 6, h + 6, 2, null, palette.warm);
      return;
    }
    const edge = focus ? palette.warm : (active || hover) ? palette.active : palette.edge;
    if (kind === "panel") {
      const finish = brush.createLinearGradient(0, y, 0, y + h);
      const project = element.matches(".project");
      finish.addColorStop(0, project ? "#24384180" : "#243841d9");
      finish.addColorStop(.12, project ? "#18262e69" : "#18262edf");
      finish.addColorStop(1, project ? "#111b264e" : "#111b26d9");
      box(x + .5, y + .5, w - 1, h - 1, 2, element.matches(".light-chamber") ? null : finish, "#526f78b5");
    } else if (kind === "swatch") {
      box(x + 2, y + 3, w - 4, h - 6, 2, active ? "#334d55" : palette.metal, edge);
      brush.beginPath();
      brush.arc(x + w / 2, y + h / 2, 4.4, 0, 2 * Math.PI);
      brush.fillStyle = element.style.getPropertyValue("--swatch");
      brush.fill();
    } else if (kind === "range") {
      const position = (Number(element.value) - Number(element.min)) / (Number(element.max) - Number(element.min));
      const cy = y + h / 2;
      box(x + 4, cy - 2, w - 8, 4, 2, "#17252d", palette.edge);
      box(x + 4, cy - 1, (w - 8) * position, 2, 1, palette.active);
      box(x + (w - 8) * position, cy - 5, 8, 10, 2, palette.warm, focus ? "#fbecd0" : "#683f23");
    } else if (kind === "summary") {
      const cy = y + h / 2;
      const open = element.parentElement.open;
      brush.beginPath();
      if (open) {
        brush.moveTo(x + 1, cy - 2.5); brush.lineTo(x + 9, cy - 2.5); brush.lineTo(x + 5, cy + 2.5);
      } else {
        brush.moveTo(x + 2, cy - 4); brush.lineTo(x + 8, cy); brush.lineTo(x + 2, cy + 4);
      }
      brush.fillStyle = edge;
      brush.fill();
      if (focus) box(x - 2, y - 2, w + 4, h + 4, 2, null, edge);
    } else {
      box(x + .5, y + .5, w - 1, h - 1, 2, active ? "#2a454e" : "#182731", edge);
      if (kind === "select") {
        const text = element.selectedOptions[0]?.textContent ?? "";
        textRun({ ...record, x: x + 6, w: w - 19, text });
        brush.beginPath();
        brush.moveTo(x + w - 13, y + h / 2 - 2); brush.lineTo(x + w - 5, y + h / 2 - 2); brush.lineTo(x + w - 9, y + h / 2 + 2);
        brush.fillStyle = palette.active;
        brush.fill();
      }
    }
  }

  function raster(records, imageHeight, top, height, padding) {
    scratch.width = width;
    scratch.height = imageHeight;
    const scaleY = (imageHeight - padding * 2) / height;
    brush.setTransform(width / viewWidth, 0, 0, scaleY, 0, padding - top * scaleY);
    for (const record of records) {
      if (record.y + record.h >= top - 2 && record.y <= top + height + 2) draw(record);
    }
  }

  function update(cssWidth, cssHeight, scroll, sceneTop, sceneHeight) {
    const nextRatio = Math.min(devicePixelRatio, 2, 2460 / cssWidth, 1800 / cssHeight);
    if (viewWidth !== cssWidth || viewHeight !== cssHeight || ratio !== nextRatio) {
      viewWidth = cssWidth;
      viewHeight = cssHeight;
      ratio = nextRatio;
      slice = Math.max(360, Math.ceil(viewHeight * .6));
      width = Math.round(viewWidth * ratio);
      sliceHeight = Math.round(slice * ratio) + 2;
      overlayHeight = Math.round(viewHeight * ratio);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, layerTexture);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, width, sliceHeight, layers, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, overlayTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, overlayHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      dirty = true;
    }
    const signature = values.map(control => control.value).join(" ");
    if (signature !== valueSignature) dirty = true;
    if (dirty) {
      measure(scroll);
      raster(overlay, overlayHeight, 0, viewHeight, 0);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, overlayTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
      valueSignature = values.map(control => control.value).join(" ");
      dirty = false;
    }
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, layerTexture);
    const lastSlice = Math.ceil((sceneTop + sceneHeight) / slice) - 1;
    for (let i = Math.floor(sceneTop / slice); i <= lastSlice; i++) {
      const index = i % layers;
      if (footprints[index] === i) continue;
      raster(world, sliceHeight, i * slice, slice, 1);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, width, sliceHeight, 1, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
      footprints[index] = i;
    }
    gl.activeTexture(gl.TEXTURE0);
    return { slice, padding: 1 / sliceHeight };
  }

  function disconnect() {
    observer.disconnect();
    document.removeEventListener("focusin", invalidate);
    document.removeEventListener("focusout", invalidate);
    document.removeEventListener("pointerover", onHover);
    document.removeEventListener("pointerout", onHover);
    document.removeEventListener("input", invalidate);
  }

  return { update, invalidate, disconnect };
}
