"use strict";

const vertex = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

function scrollGuardHeight(height) {
  return Math.ceil(height * .55);
}

function sizePageCanvas(canvas, width, sceneHeight) {
  const ratio = Math.min(window.devicePixelRatio, 2, 3840 / width, 3840 / sceneHeight);
  const rasterWidth = Math.max(1, Math.round(width * ratio));
  const rasterHeight = Math.max(1, Math.round(sceneHeight * ratio));
  if (canvas.width !== rasterWidth) canvas.width = rasterWidth;
  if (canvas.height !== rasterHeight) canvas.height = rasterHeight;
  canvas.style.height = `${sceneHeight}px`;
}

// Start the graphics driver right after first paint without blocking initial
// layout; canvas sizing runs once layout() measures the page.
const pageContext = (async () => {
  const canvas = document.querySelector("#radiance-page");
  if (!canvas || matchMedia("(forced-colors: active)").matches) return null;
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  return canvas.getContext("webgl2", { alpha: false, antialias: false });
})();

function finalizeProgram(gl, program, shaders) {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const logs = shaders.map(s => gl.getShaderInfoLog(s)).filter(Boolean);
    const linkLog = gl.getProgramInfoLog(program);
    if (linkLog) logs.push(linkLog);
    for (const s of shaders) gl.deleteShader(s);
    gl.deleteProgram(program);
    throw new Error(logs.join("\n") || "Program link failed");
  }
  for (const s of shaders) gl.deleteShader(s);
  const uniforms = new Map();
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let index = 0; index < count; index++) {
    const { name } = gl.getActiveUniform(program, index);
    uniforms.set(name, gl.getUniformLocation(program, name));
  }
  return { program, uniforms };
}

function startProgram(gl, fragment, vertexSource = vertex, feedback) {
  const program = gl.createProgram();
  const shaders = [];
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    shaders.push(shader);
  }
  if (feedback) gl.transformFeedbackVaryings(program, feedback, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  return { program, shaders };
}

async function createProgramsAsync(gl, specs) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  // Submit all links before checking their status so the browser can work in parallel.
  const pending = specs.map(([fragment, vertexSource = vertex, feedback]) =>
    startProgram(gl, fragment, vertexSource, feedback));
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const nextPoll = () => new Promise(resolve => setTimeout(resolve, 12));
  try {
    if (parallel) {
      let remaining = pending;
      while (remaining.length) {
        remaining = remaining.filter(({ program }) => !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR));
        if (!remaining.length) break;
        await nextPoll();
        if (gl.isContextLost()) throw new Error("WebGL context lost during shader compilation");
      }
      return pending.map(({ program, shaders }) => finalizeProgram(gl, program, shaders));
    }
    const compiled = [];
    for (const { program, shaders } of pending) {
      // LINK_STATUS can block without the extension. Allow a frame between checks.
      await nextFrame();
      if (gl.isContextLost()) throw new Error("WebGL context lost during shader compilation");
      compiled.push(finalizeProgram(gl, program, shaders));
    }
    return compiled;
  } catch (error) {
    for (const { program, shaders } of pending) {
      for (const shader of shaders) {
        if (gl.isShader(shader)) gl.deleteShader(shader);
      }
      if (gl.isProgram(program)) gl.deleteProgram(program);
    }
    throw error;
  }
}

function uniforms(gl, compiled, values) {
  gl.useProgram(compiled.program);
  const locs = compiled.uniforms;
  for (const name in values) {
    const location = locs.get(name);
    if (!location) continue;
    const spec = values[name];
    switch (spec[0]) {
      case "1i": gl.uniform1i(location, spec[1]); break;
      case "1f": gl.uniform1f(location, spec[1]); break;
      case "2i": gl.uniform2i(location, spec[1], spec[2]); break;
      case "2f": gl.uniform2f(location, spec[1], spec[2]); break;
      case "3f": gl.uniform3f(location, spec[1], spec[2], spec[3]); break;
      case "4f": gl.uniform4f(location, spec[1], spec[2], spec[3], spec[4]); break;
      case "2fv": gl.uniform2fv(location, spec[1]); break;
      case "3fv": gl.uniform3fv(location, spec[1]); break;
      case "4fv": gl.uniform4fv(location, spec[1]); break;
      default: gl["uniform" + spec[0]](location, ...spec.slice(1));
    }
  }
}

function createTarget(gl, width, height, format = gl.RGBA8, filter = gl.LINEAR, check = true) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const buffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  if (check && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Incomplete framebuffer");
  return { width, height, texture, buffer };
}

function drawTo(gl, target, width, height) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.viewport(0, 0, width, height);
}

const precision = `#version 300 es
precision highp float;
precision highp int;
out vec4 color;
`;

const sampleField = `
vec4 probe(sampler2D field, ivec2 grid, int directions, vec2 uv, int ray) {
  vec2 p = clamp(uv * vec2(grid) - .5,vec2(0),vec2(grid-1));
  ivec2 a = ivec2(p);
  ivec2 b = min(a+1,grid-1);
  vec2 f = fract(p);
  vec4 top = mix(texelFetch(field,ivec2(a.x*directions+ray,a.y),0),
                 texelFetch(field,ivec2(b.x*directions+ray,a.y),0),f.x);
  vec4 bottom = mix(texelFetch(field,ivec2(a.x*directions+ray,b.y),0),
                    texelFetch(field,ivec2(b.x*directions+ray,b.y),0),f.x);
  return mix(top,bottom,f.y);
}
`;
