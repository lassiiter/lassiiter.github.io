"use strict";

(() => {
  const surface = document.querySelector(".page-spectrum");
  if (!surface || matchMedia("(forced-colors: active)").matches) return;

  const spectrumFragment = `#version 300 es
precision highp float;
uniform sampler2D lettering;
uniform vec2 raster;
uniform float pixelScale;
out vec4 color;

vec3 at(vec2 point) {
  vec2 uv=point/raster;
  if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) return vec3(0.);
  return texture(lettering,uv).rgb;
}

float grain(vec2 seed) {
  return fract(sin(dot(seed,vec2(12.9898,78.233)))*43758.5453);
}

void main() {
  vec2 pixel=gl_FragCoord.xy;
  vec2 direction=vec2(1., .042+.035*sin(pixel.y/(105.*pixelScale)))*pixelScale;
  vec3 core=at(pixel);

  // The mask separates display type, reading text, and rules.
  vec3 split=vec3(at(pixel-direction*3.4).r,
                  at(pixel+direction*.35).r,
                  at(pixel+direction*3.9).r);
  vec3 body=vec3(at(pixel-direction*1.6).g, core.g, at(pixel+direction*1.8).g);
  vec3 halo=vec3(0.);
  float atmosphere=0.;
  for(int tap=1;tap<=9;tap++) {
    float span=float(tap);
    float reach=span*span*.83+2.;
    float weight=exp(-span*.32);
    vec3 left=at(pixel-direction*reach);
    vec3 right=at(pixel+direction*reach*1.13);
    vec2 lift=vec2(0., pixelScale*span*.32);
    vec3 beam=vec3(left.r, (left.r+right.r)*.35, right.r);
    beam+=.27*vec3(at(pixel-direction*reach*.51+lift).r, 0.,
                   at(pixel+direction*reach*.54-lift).r);
    halo+=weight*beam;
    atmosphere+=weight*(left.b+right.b);
  }

  float iridescence=sin((pixel.x*.025+pixel.y*.004)/pixelScale)*.5+.5;
  vec3 ruleHue=mix(vec3(.15,.62,1.), vec3(1.,.42,.17),iridescence);
  vec3 rays=split*vec3(.33,.25,.44)+halo*vec3(.098,.056,.114);
  rays+=body*vec3(.22,.12,.29);
  rays+=ruleHue*(core.b*.55+atmosphere*.11);
  float flicker=.68+.55*grain(pixel);
  rays=rays*flicker+vec3(.011,.008,.014)*grain(pixel*1.23);
  color=vec4(clamp(rays,0.,1.),1.);
}
`;

  let gl;
  let program;
  let texture;
  let frame = 0;
  let rasterLimit;
  const mask = document.createElement("canvas");
  const ink = mask.getContext("2d");
  const range = document.createRange();

  function initialize() {
    gl = setup(surface);
    program = createProgram(gl, spectrumFragment);
    texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    rasterLimit = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
  }

  function paintText(origin) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || parent.closest("script, style, canvas, .skip, output, #animate-alignment, [aria-hidden='true'], [role='status']")) continue;
      const collapsed = parent.closest("details:not([open])");
      if (collapsed && !collapsed.querySelector("summary")?.contains(parent)) continue;
      const style = getComputedStyle(parent);
      if (style.visibility !== "visible") continue;
      const words = [...node.data.matchAll(/\S+/g)];
      if (!words.length) continue;

      ink.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
      ink.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
      ink.direction = style.direction;
      ink.fillStyle = parent.closest("h1, h2, h3, .lab-links strong") ? "#f80000" : "#00c000";

      // Individual words retain the DOM's real line breaks when the page wraps.
      for (const token of words) {
        const start = token.index;
        range.setStart(node, start);
        range.setEnd(node, start + token[0].length);
        const rect = range.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const text = style.textTransform === "uppercase" ? token[0].toUpperCase() : token[0];
        const metrics = ink.measureText(text);
        const ascent = metrics.fontBoundingBoxAscent ?? parseFloat(style.fontSize) * .8;
        const descent = metrics.fontBoundingBoxDescent ?? parseFloat(style.fontSize) * .2;
        const baseline = rect.top - origin.top + (rect.height - ascent - descent) * .5 + ascent;
        ink.fillText(text, rect.left - origin.left, baseline, rect.width);
      }
    }
  }

  function paintRules(origin) {
    const lineSelectors = ".mast, .section, .project:not(:first-child), .lab-links a:not(:first-child), .role:not(:first-child), .lens-control, .contact";
    for (const element of document.querySelectorAll(lineSelectors)) {
      const rect = element.getBoundingClientRect();
      if (!rect.height) continue;
      const left = rect.left - origin.left;
      const top = (element.matches(".mast") ? rect.bottom : rect.top) - origin.top;
      const length = Math.min(rect.width, element.matches(".section, .mast, .contact") ? 230 : 105);
      const fade = ink.createLinearGradient(left, top, left + length, top);
      fade.addColorStop(0, "#0000b3");
      fade.addColorStop(.28, "#0000fa");
      fade.addColorStop(1, "#00000000");
      ink.fillStyle = fade;
      ink.fillRect(left, top - 1, length, 2);
    }
  }

  function render() {
    frame = 0;
    const origin = document.body.getBoundingClientRect();
    const scale = Math.min(1, rasterLimit / origin.width, rasterLimit / origin.height, Math.sqrt(4900000 / (origin.width * origin.height)));
    const width = Math.max(1, Math.floor(origin.width * scale));
    const height = Math.max(1, Math.floor(origin.height * scale));
    mask.width = width;
    mask.height = height;
    ink.setTransform(width / origin.width, 0, 0, height / origin.height, 0, 0);
    ink.fillStyle = "#000";
    ink.fillRect(0, 0, origin.width, origin.height);
    paintText(origin);
    paintRules(origin);

    surface.width = width;
    surface.height = height;
    surface.style.height = origin.height + "px";
    drawTo(gl, null, width, height);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
    uniforms(gl, program, { lettering: ["1i", 0], raster: ["2f", width, height], pixelScale: ["1f", scale] });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    surface.hidden = false;
    document.body.classList.add("spectral-rendered");
  }

  function refresh() {
    if (gl && !gl.isContextLost() && !frame) frame = requestAnimationFrame(render);
  }

  try {
    initialize();
  } catch {
    return;
  }
  const layout = new ResizeObserver(refresh);
  layout.observe(document.body);
  document.body.addEventListener("toggle", refresh, true);
  window.addEventListener("resize", refresh);
  document.fonts.ready.then(refresh);
  if (document.readyState !== "complete") window.addEventListener("load", refresh, { once: true });
  surface.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    cancelAnimationFrame(frame);
    frame = 0;
    surface.hidden = true;
    document.body.classList.remove("spectral-rendered");
  });
  surface.addEventListener("webglcontextrestored", () => {
    try {
      initialize();
      refresh();
    } catch {
      surface.hidden = true;
    }
  });
  refresh();
})();
