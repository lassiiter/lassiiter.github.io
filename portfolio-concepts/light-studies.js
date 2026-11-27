"use strict";

const vertex = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

function setup(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
  if (!gl) throw new Error("WebGL 2 unavailable");
  gl.bindVertexArray(gl.createVertexArray());
  return gl;
}

function createProgram(gl, fragment, vertexSource = vertex, feedback) {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  if (feedback) gl.transformFeedbackVaryings(program, feedback, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  const uniforms = new Map();
  for (let index = 0; index < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); index++) {
    const { name } = gl.getActiveUniform(program, index);
    uniforms.set(name, gl.getUniformLocation(program, name));
  }
  return { program, uniforms };
}

function uniforms(gl, compiled, values) {
  gl.useProgram(compiled.program);
  for (const [name, [type, ...args]] of Object.entries(values)) {
    gl["uniform" + type](compiled.uniforms.get(name), ...args);
  }
}

function createTarget(gl, width, height, format = gl.RGBA8) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const buffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Incomplete framebuffer");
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

const architecture = `
uniform vec2 lamp;
const vec2 scale = vec2(1.5,1.0);
float box(vec2 p, vec2 center, vec2 halfSize) {
  vec2 d = abs(p-center)-halfSize;
  return length(max(d,0.0))+min(max(d.x,d.y),0.0);
}
float walls(vec2 p) {
  float d = -box(p,vec2(.75,.5),vec2(.675,.415));
  d=min(d,box(p,vec2(.37,.685),vec2(.012,.23)));
  d=min(d,box(p,vec2(.38,.23),vec2(.012,.145)));
  d=min(d,box(p,vec2(.59,.335),vec2(.20,.012)));
  d=min(d,box(p,vec2(.73,.655),vec2(.013,.26)));
  d=min(d,box(p,vec2(.9,.7),vec2(.155,.013)));
  d=min(d,box(p,vec2(1.145,.7),vec2(.1,.013)));
  d=min(d,box(p,vec2(1.02,.42),vec2(.013,.14)));
  d=min(d,box(p,vec2(1.24,.38),vec2(.055,.04)));
  d=min(d,box(p,vec2(.57,.548),vec2(.052,.044)));
  d=min(d,box(p,vec2(.22,.727),vec2(.042,.054)));
  return d;
}
vec4 source(vec2 p) {
  vec3 d = vec3(length(p-lamp)-.039,
    box(p,vec2(1.272,.837),vec2(.068,.019)),
    box(p,vec2(.58,.139),vec2(.062,.021)));
  if (d.x<d.y && d.x<d.z) return vec4(1.0,.36,.09,d.x);
  if (d.y<d.z) return vec4(.085,.54,1.0,d.y);
  return vec4(.45,.15,.89,d.z);
}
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

const cascadeTransport = `
uniform sampler2D parent;
uniform ivec2 grid;
uniform ivec2 parentGrid;
uniform vec2 interval;
uniform int directions;
uniform bool mergeParent;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  int ray = pixel.x % directions;
  vec2 uv = (vec2(pixel.x/directions,pixel.y)+.5)/vec2(grid);
  float theta=(float(ray)+.5)*6.2831853/float(directions);
  vec2 dir=vec2(cos(theta),sin(theta));
  vec2 origin=fieldToWorld(uv);
  float t=interval.x;
  for (int step=0; step<38; step++) {
    if(t>=interval.y) break;
    vec2 p=origin+dir*t;
    float wall=walls(p);
    vec4 light=source(p);
    if(light.a<.0013 && light.a<wall) { color=vec4(light.rgb,0); return; }
    if(wall<.0013) { color=vec4(0); return; }
    t+=max(.0013,min(wall,light.a));
  }
  if (!mergeParent) { color=vec4(0,0,0,1); return; }
  int count=directions*4;
  vec4 further=vec4(0);
  for(int child=0;child<4;child++) {
    int index=ray*4+child;
    float parentAngle=(float(index)+.5)*6.2831853/float(count);
    vec2 parentDir=vec2(cos(parentAngle),sin(parentAngle));
    vec2 shiftedOrigin=worldToField(origin+(dir-parentDir)*interval.y);
    further += probe(parent,parentGrid,count,shiftedOrigin,index)*.25;
  }
  color=further;
}
`;

const cascadeShader = precision + architecture + sampleField + `
vec2 fieldToWorld(vec2 uv) { return uv*scale; }
vec2 worldToField(vec2 point) { return point/scale; }
` + cascadeTransport;

const architecturePresent = precision + architecture + sampleField + `
uniform sampler2D field;
uniform vec2 resolution;
vec3 illumination(vec2 p) {
  vec3 total=vec3(0);
  for (int i=0;i<8;i++) total += probe(field,ivec2(40,24),8,p/scale,i).rgb;
  return total*.125;
}
float noise(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main() {
  vec2 p=gl_FragCoord.xy/resolution*scale;
  float border=-box(p,vec2(.75,.5),vec2(.675,.415));
  float edge=walls(p);
  float grain=(noise(gl_FragCoord.xy)-.5)*.035;
  vec2 tile=abs(fract(p*18.)-.5);
  float seams=smoothstep(.469,.493,max(tile.x,tile.y));
  vec3 radiance=illumination(p);
  vec3 floorColor=vec3(.028,.032,.052)*(1.-.45*seams);
  vec3 lit=floorColor+pow(radiance,vec3(.60))*vec3(1.20,1.21,1.54)*(1.-seams*.23);
  float wallMask=1.-smoothstep(-.001,.0008,edge);
  vec3 wallColor=vec3(.14,.18,.23)+pow(radiance,vec3(.64))*vec3(.94,.88,1.12);
  wallColor+=vec3(.43,.54,.63)*exp(-abs(edge)*690.);
  lit=mix(lit,wallColor,wallMask);
  if (border<-.008) {
    vec2 tick=abs(fract(p*20.)-.5);
    lit=vec3(.012,.015,.025)+vec3(.055,.069,.084)*step(.462,tick.x)*step(.462,tick.y);
    lit+=vec3(.12,.16,.22)*exp(-abs(border+.014)*330.);
  }
  vec4 s=source(p);
  float glow=exp(-max(0.,s.a)*39.);
  lit+=s.rgb*glow*.31;
  lit=mix(lit,min(vec3(1),s.rgb*1.15+.30),1.-smoothstep(-.001,.001,s.a));
  float rings=(1.-smoothstep(.0003,.0015,abs(length(p-lamp)-.058)))*.5;
  lit+=vec3(.98,.66,.36)*rings;
  color=vec4(lit+grain,1);
}
`;

function createCascades(canvas) {
  const gl = setup(canvas);
  const calculate = createProgram(gl, cascadeShader);
  const present = createProgram(gl, architecturePresent);
  const levels = [[0, .055], [.055, .21], [.21, .65], [.65, 2.1]].map((interval, i) => {
    const grid = [40 >> i, 24 >> i];
    const directions = 8 * (4 ** i);
    return { ...createTarget(gl, grid[0] * directions, grid[1]), grid, directions, interval };
  });
  const empty = createTarget(gl, 1, 1);

  return (lamp, nearestOnly) => {
    for (let i = levels.length - 1; i >= 0; i--) {
      if (nearestOnly && i > 0) continue;
      const level = levels[i];
      const parent = levels[i + 1];
      const merge = Boolean(parent && !nearestOnly);
      drawTo(gl, level.buffer, level.width, level.height);
      gl.bindTexture(gl.TEXTURE_2D, merge ? parent.texture : empty.texture);
      uniforms(gl, calculate, {
        parent: ["1i", 0], lamp: ["2f", ...lamp], interval: ["2f", ...level.interval],
        grid: ["2i", ...level.grid], parentGrid: ["2i", ...(parent?.grid ?? [1, 1])],
        directions: ["1i", level.directions], mergeParent: ["1i", Number(merge)],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    drawTo(gl, null, canvas.width, canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, levels[0].texture);
    uniforms(gl, present, { field: ["1i", 0], lamp: ["2f", ...lamp], resolution: ["2f", canvas.width, canvas.height] });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

const photonVertex = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 tilt;
uniform bool dispersion;
uniform bool namePattern;
uniform highp sampler2D facetTargets;
uniform vec3 pointerField;
uniform vec2 lensShifts[3];
uniform bool inspect;
uniform float samplePosition;
out vec3 spectrum;
out vec4 rayAtLens;
out vec3 rayAtReceiver;
out vec2 rayOnScreen;
float rand(uint v) {
  v ^= v >> 16;
  v *= 0x7feb352du;
  v ^= v >> 15;
  v *= 0x846ca68bu;
  v ^= v >> 16;
  return float(v) / 4294967295.;
}
vec3 wavelength(float t) {
  return clamp(1.45-abs(t*4.-vec3(3.45,2.1,.72)),0.,1.);
}
struct PhotonPath {
  vec3 start;
  vec3 exitPoint;
  vec2 hit;
  bool transmitted;
};
PhotonPath traceInterfaces(vec2 origin, vec3 normal, float thickness, float ior, vec2 lightTilt) {
  vec3 incident=normalize(vec3(lightTilt,-1.));
  vec3 glass=refract(incident,normal,1./ior);
  vec2 localExit=origin+glass.xy*thickness/max(-glass.z,.05);
  vec3 entryPoint=vec3(origin,thickness);
  vec3 exitPoint=vec3(localExit,0.);
  vec3 exitRay=refract(glass,vec3(0,0,1),ior);
  bool transmitted=glass.z<0. && exitRay.z<-.00001;
  vec2 hit=transmitted ? localExit+exitRay.xy*2.2/-exitRay.z : localExit;
  return PhotonPath(entryPoint,exitPoint,hit,transmitted);
}
void projectPath(PhotonPath path, vec2 screen) {
  rayAtLens=vec4(path.start.xz,path.exitPoint.xz);
  rayAtReceiver=vec3(path.hit,path.transmitted ? 1. : 0.);
  rayOnScreen=screen;
  gl_Position=vec4(path.transmitted ? screen : vec2(3.),0.,1.);
}
vec2 avoidPointer(vec2 hit) {
  if (pointerField.z <= 0.) return hit;
  vec2 delta=hit-pointerField.xy;
  float distance=length(delta);
  float influence=1.-smoothstep(.08,.68,distance);
  vec2 away=normalize(delta+vec2(.00001,0.));
  vec2 tangent=vec2(-away.y,away.x);
  return hit+(away*.34+tangent*.083*influence)*influence*pointerField.z;
}
void traceName(uint id, float t) {
  const float designIor=1.52;
  const float thickness=.14;
  const float distance=2.2;
  const ivec2 grid=ivec2(128,64);
  ivec2 facet=inspect ? ivec2(int(round(samplePosition*127.)),34)
                      : ivec2(gl_VertexID % grid.x, (gl_VertexID / grid.x) % grid.y);
  vec2 facetSize=vec2(2.25,1.15)/vec2(grid);
  vec2 origin=(vec2(facet)+.5)*facetSize-vec2(1.125,.575);
  vec3 facetTarget=texelFetch(facetTargets,facet,0).xyz;
  vec2 target=facetTarget.xy;

  // Aim the central wavelength at this facet's receiver position.
  float axialSpan=distance+thickness/designIor;
  vec3 aim=normalize(vec3(target-origin,-axialSpan));
  vec3 internalAim=refract(aim,vec3(0,0,1),1./designIor);
  vec3 entranceNormal=normalize(vec3(0,0,-1)-designIor*internalAim);
  float ior=dispersion ? designIor+.085*(.5-t) : designIor;
  vec2 jitter=inspect ? vec2(0.) : (vec2(rand(id+13u),rand(id+17u))-.5)*facetSize;
  int lens=facet.x*3/grid.x;
  PhotonPath path=traceInterfaces(origin+jitter+lensShifts[lens],entranceNormal,thickness,ior,tilt*.40);
  path.hit=avoidPointer(path.hit);
  projectPath(path,path.hit*vec2(.65,.87));
  gl_PointSize=3.5;
  float bands=.49+.51*pow(.5+.5*cos(target.x*8.-target.y*17.+2.2*sin(target.x*5.)),2.);
  spectrum=(dispersion ? wavelength(t) : vec3(.62,.66,.76))*.024*bands*facetTarget.z;
}
void main() {
  uint id=uint(gl_VertexID)*3u;
  float t=inspect ? (gl_VertexID==0 ? .90 : gl_VertexID==1 ? .52 : .10) : rand(id+3u);
  if (namePattern) { traceName(id,t);return; }
  float angle=rand(id+1u)*6.2831853;
  float radius=sqrt(rand(id+2u));
  vec2 p=vec2(cos(angle),sin(angle))*radius;
  if (inspect) {
    p=vec2(mix(-.86,.86,samplePosition),.14);
    radius=length(p);
    angle=atan(p.y,p.x);
  }
  float ior=1.46+(dispersion ? .155*(1.-t)*(1.-t) : 0.07);
  float a=6.6*radius+1.12*cos(3.*angle);
  float b=5.2*p.x+2.8*p.y;
  float height=.40-.21*dot(p,p)+.063*cos(a)+.038*cos(b);
  vec2 radial=vec2(cos(angle),sin(angle));
  vec2 tangent=vec2(-radial.y,radial.x);
  vec2 slope=-.42*p-.063*sin(a)*(6.6*radial-3.36*sin(3.*angle)*tangent/max(.19,radius))
             -.038*sin(b)*vec2(5.2,2.8);
  PhotonPath path=traceInterfaces(p,normalize(vec3(-slope,1.)),height,ior,tilt);
  vec2 receiver=mat2(.88,-.47,.47,.88)*path.hit;
  projectPath(path,receiver*vec2(.65,.87)+vec2(.01,-.03));
  gl_PointSize=4.1;
  spectrum=(dispersion ? wavelength(t) : vec3(.54,.58,.68))*.043*pow(max(0.,1.-radius*.52),2.);
}
`;

const photonFragment = precision + `
in vec3 spectrum;
void main() {
  vec2 p=gl_PointCoord*2.-1.;
  color=vec4(spectrum * max(0.,1.-dot(p,p)),0.);
}
`;

const photonPresent = precision + `
uniform sampler2D photons;
uniform vec2 resolution;
float hash(vec2 p) {return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main() {
  vec2 uv=gl_FragCoord.xy/resolution;
  vec2 p=uv-.5;
  vec3 traced=texture(photons,uv).rgb*.40;
  traced+=(texture(photons,uv+vec2(1.5,0.)/resolution).rgb
          +texture(photons,uv-vec2(1.5,0.)/resolution).rgb
          +texture(photons,uv+vec2(0.,1.5)/resolution).rgb
          +texture(photons,uv-vec2(0.,1.5)/resolution).rgb)*.15;
  vec3 halo=vec3(0);
  vec2 stepSize=1./resolution;
  for(int i=0;i<10;i++){
    float a=float(i)*2.39996;
    float r=(1.+float(i)*.67)*1.9;
    halo+=texture(photons,uv+vec2(cos(a),sin(a))*r*stepSize).rgb*.1;
  }
  vec3 stone=vec3(.037,.030,.038);
  stone+=vec3(.020,.011,.011)*sin(p.x*24.-p.y*19.+4.*sin(p.x*8.+p.y*7.));
  stone+=vec3(.11,.066,.075)*exp(-6.*length(p-vec2(.025,.025)));
  float grain=(hash(gl_FragCoord.xy)-.5)*.065;
  vec3 glow=vec3(1.)-exp(-traced*3.65-halo*.85);
  glow=pow(glow,vec3(1.06));
  vec3 image=stone+glow+grain*.45;
  image*=1.-.53*smoothstep(.25,.7,length(p*vec2(1.,.75)));
  color=vec4(image,1);
}
`;

function sampleWeightedTargets(samples, count) {
  const totalWeight = samples.reduce((sum, sample) => sum + sample.weight, 0);
  let index = 0;
  let cumulative = samples[0].weight;
  const points = Array.from({ length: count }, (_, sampleIndex) => {
    const threshold = (sampleIndex + .5) / count * totalWeight;
    while (cumulative < threshold && index < samples.length - 1) {
      index++;
      cumulative += samples[index].weight;
    }
    return samples[index].point;
  });
  return { points, totalWeight };
}

function createFacetTargets(gl) {
  const width = 780;
  const height = 520;
  const mask = document.createElement("canvas");
  mask.width = width;
  mask.height = height;
  const pen = mask.getContext("2d", { willReadFrequently: true });
  const name = "tristan";
  pen.font = "italic bold 208px Georgia, serif";
  const measure = pen.measureText(name);
  const textHeight = measure.actualBoundingBoxAscent + measure.actualBoundingBoxDescent;
  pen.translate(width / 2, (height - textHeight) / 2 + measure.actualBoundingBoxAscent);
  pen.scale(width * .79 / measure.width, 1);
  pen.textAlign = "center";
  pen.fillText(name, 0, 0);
  const rgba = pen.getImageData(0, 0, width, height).data;
  const lensSamples = [[], [], []];
  let coverage = 0;
  for (let x = 0; x < width; x += 2) {
    for (let y = 0; y < height; y += 2) {
      const alpha = rgba[(y * width + x) * 4 + 3] / 255;
      if (alpha < .35) continue;
      coverage += alpha;
      const px = 2 * x / width - 1;
      const py = 2 * y / height - 1;
      const phase = 10.7 * px + 10 * py + 1.8 * Math.sin(12 * px - 10 * py)
        + 1.05 * Math.sin(19 * px + 17 * py) + .55 * Math.sin(41 * px - 18 * py);
      const weights = lensSamples.map((_, i) =>
        Math.max(0, .65 + Math.cos(phase + i * 2 * Math.PI / 3)) ** 1.55);
      const combined = weights[0] + weights[1] + weights[2];
      const point = [x, y];
      lensSamples.forEach((samples, i) => {
        if (weights[i]) samples.push({ point, weight: alpha * weights[i] / combined });
      });
    }
  }

  // Shared strokes divide their energy among lenses before mapping facets to each mask.
  const columns = 128;
  const rows = 64;
  const data = new Float32Array(columns * rows * 4);
  lensSamples.forEach((samples, i) => {
    const first = Math.ceil(i * columns / lensSamples.length);
    const end = Math.ceil((i + 1) * columns / lensSamples.length);
    const samplesPerColumn = rows * 3;
    const { points, totalWeight } = sampleWeightedTargets(samples, (end - first) * samplesPerColumn);
    const power = totalWeight / coverage * columns / (end - first);
    for (let column = first; column < end; column++) {
      const begin = (column - first) * samplesPerColumn;
      const band = points.slice(begin, begin + samplesPerColumn).sort((a, b) => b[1] - a[1]);
      for (let row = 0; row < rows; row++) {
        const [x, y] = band[row * 3 + 1];
        const offset = (row * columns + column) * 4;
        data[offset] = (2 * (x + .5) / width - 1) / .65;
        data[offset + 1] = (1 - 2 * (y + .5) / height) / .87;
        data[offset + 2] = power;
      }
    }
  });
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, columns, rows);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, columns, rows, gl.RGBA, gl.FLOAT, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return texture;
}

function createRaySampler(gl) {
  const program = createProgram(gl, photonFragment, photonVertex, ["rayAtLens", "rayAtReceiver", "rayOnScreen"]);
  const playback = gl.createTransformFeedback();
  const data = new Float32Array(27);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, buffer);
  gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, data.byteLength, gl.DYNAMIC_READ);
  gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);

  return values => {
    uniforms(gl, program, values);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, playback);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffer);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, 3);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, buffer);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, data);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
    return [0, 9, 18].map(index => ({
      entryX: data[index],
      entryZ: data[index + 1],
      exitX: data[index + 2],
      exitZ: data[index + 3],
      hitX: data[index + 4],
      transmitted: Boolean(data[index + 6]),
      clipX: data[index + 7],
      clipY: data[index + 8],
    }));
  };
}

function drawRayInspector(paths, tilt, screen) {
  const diagram = document.querySelector("#ray-view");
  const context = diagram.getContext("2d");
  const result = document.querySelector("#ray-result");
  const markers = [...document.querySelectorAll(".ray-marker")];
  const hues = ["#ff8a79", "#b9f693", "#91b7ff"];
  const entry = paths[0].entryX;
  const incoming = entry - tilt * .6;
  const points = [incoming, ...paths.flatMap(ray => [ray.entryX, ray.exitX, ray.hitX])];
  const min = Math.min(...points);
  const max = Math.max(...points);
  const spread = Math.max(.13, max - min);
  const center = (min + max) / 2;
  const x = value => diagram.width * (.5 + .70 * (value - center) / spread);
  const y = z => 146 - 235 * (z - paths[0].exitZ);
  const entryY = y(paths[0].entryZ);
  const receiverY = 265;
  const start = center - spread * .66;
  const end = center + spread * .66;

  function stroke(points, color, width) {
    context.strokeStyle = color;
    context.lineWidth = width;
    context.beginPath();
    points.forEach(([px, py], index) => index ? context.lineTo(px, py) : context.moveTo(px, py));
    context.stroke();
  }

  context.clearRect(0, 0, diagram.width, diagram.height);
  const glass = context.createLinearGradient(0, entryY, 0, 146);
  glass.addColorStop(0, "#6aa1c33d");
  glass.addColorStop(1, "#6aa1c313");
  context.fillStyle = glass;
  const top = [[x(start), entryY], [x(end), entryY]];
  const bottom = [[x(start), 146], [x(end), 146]];
  context.beginPath();
  context.moveTo(...top[0]);
  context.lineTo(...top[1]);
  context.lineTo(...bottom[1]);
  context.lineTo(...bottom[0]);
  context.closePath();
  context.fill();
  stroke(top, "#57616e", 1.5);
  stroke(bottom, "#57616e", 1.5);
  stroke([[28, receiverY], [diagram.width - 28, receiverY]], "#57616e", 1.5);
  stroke([[x(incoming), 25], [x(entry), entryY]], "#fff0c6", 4);
  const separation = paths[0].transmitted && paths[2].transmitted
    ? Math.hypot((paths[0].clipX - paths[2].clipX) * screen.width / 2,
                 (paths[0].clipY - paths[2].clipY) * screen.height / 2)
    : null;
  const combined = separation !== null && separation < .05;

  paths.forEach((ray, index) => {
    const color = combined ? "#fff0c6" : hues[index];
    const path = [[x(ray.entryX), y(ray.entryZ)], [x(ray.exitX), y(ray.exitZ)]];
    if (ray.transmitted) path.push([x(ray.hitX), receiverY]);
    stroke(path, color, 3.2);
    const marker = markers[index];
    marker.hidden = !ray.transmitted || (combined && index !== 1) || Math.abs(ray.clipX) > 1 || Math.abs(ray.clipY) > 1;
    marker.style.left = ((ray.clipX + 1) * 50) + "%";
    marker.style.top = ((1 - ray.clipY) * 50) + "%";
    marker.style.setProperty("--ray", color);

    if (ray.transmitted) {
      context.fillStyle = color;
      context.beginPath();
      context.arc(x(ray.hitX), receiverY, 4, 0, Math.PI * 2);
      context.fill();
    }
  });
  const count = paths.filter(ray => ray.transmitted).length;
  if (count < paths.length) {
    result.textContent = (paths.length - count) + (count === 2 ? " sample undergoes" : " samples undergo") + " total internal reflection at the exit surface.";
  } else if (combined) {
    result.textContent = "All three wavelengths land at the same point.";
  } else {
    result.textContent = "Red and blue land " + separation.toFixed(1) + " pixels apart on the render target.";
  }
}

const separatedLenses = [[-.17, .48], [.08, -.42], [.16, .19]];

function createCaustics(canvas) {
  const gl = setup(canvas);
  const trace = createProgram(gl, photonFragment, photonVertex);
  const present = createProgram(gl, photonPresent);
  const field = createTarget(gl, canvas.width, canvas.height);
  const nameTargets = createFacetTargets(gl);
  const sampleRays = createRaySampler(gl);

  return (tilt, dispersion, namePattern, samplePosition, alignment, pointerField) => {
    gl.bindTexture(gl.TEXTURE_2D, nameTargets);
    const inputs = {
      tilt: ["2f", ...tilt], dispersion: ["1i", Number(dispersion)],
      namePattern: ["1i", Number(namePattern)], facetTargets: ["1i", 0],
      "lensShifts[0]": ["2fv", separatedLenses.flatMap(shift => shift.map(distance => distance * (1 - alignment)))],
      pointerField: ["3f", ...pointerField],
    };
    if (samplePosition !== undefined) {
      const paths = sampleRays({ ...inputs, inspect: ["1i", 1], samplePosition: ["1f", samplePosition] });
      drawRayInspector(paths, tilt[0] * (namePattern ? .4 : 1), canvas);
    }
    drawTo(gl, field.buffer, field.width, field.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    uniforms(gl, trace, { ...inputs, inspect: ["1i", 0], samplePosition: ["1f", 0] });
    gl.drawArrays(gl.POINTS, 0, 260000);
    gl.disable(gl.BLEND);
    drawTo(gl, null, canvas.width, canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, field.texture);
    uniforms(gl, present, { photons: ["1i", 0], resolution: ["2f", canvas.width, canvas.height] });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

function createAlignmentControls(panel, rayResult, render) {
  const input = panel.querySelector("input");
  const button = panel.querySelector("button");
  const status = panel.querySelector("output");
  const elements = [...panel.querySelectorAll(".lens-element")];
  let alignment = 1;
  let frame = 0;
  let from = 0;
  let elapsed = 0;
  let previousTime;
  let lastPaint = 0;

  function update(value) {
    alignment = value;
    const percent = value === 1 ? 100 : Math.floor(value * 100);
    input.value = percent;
    status.textContent = percent === 100 ? "Aligned" : percent + "% aligned";
    elements.forEach((element, index) => {
      const [x, y] = separatedLenses[index];
      element.style.setProperty("--dx", (1 - value) * x * 35 + "px");
      element.style.setProperty("--dy", -(1 - value) * y * 36 + "px");
    });
    render();
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    previousTime = undefined;
    button.textContent = "Play assembly";
    button.setAttribute("aria-pressed", "false");
    rayResult?.setAttribute("aria-live", "polite");
  }

  function animate(time) {
    if (previousTime !== undefined) elapsed += Math.min(time - previousTime, 100);
    previousTime = time;
    const progress = Math.min(1, elapsed / (2200 * (1 - from)));
    if (time - lastPaint >= 42 || progress === 1) {
      const eased = progress * progress * (3 - 2 * progress);
      update(progress === 1 ? 1 : from + (1 - from) * eased);
      lastPaint = time;
    }
    if (progress === 1) stop();
    else frame = requestAnimationFrame(animate);
  }

  input.addEventListener("input", () => {
    stop();
    update(Number(input.value) / 100);
  });
  button.addEventListener("click", () => {
    if (frame) {
      stop();
      return;
    }
    from = alignment === 1 ? 0 : alignment;
    elapsed = 0;
    button.textContent = "Pause assembly";
    button.setAttribute("aria-pressed", "true");
    rayResult?.setAttribute("aria-live", "off");
    update(from);
    frame = requestAnimationFrame(animate);
  });

  return {
    get value() { return alignment; },
    show(visible) {
      panel.hidden = !visible;
      if (!visible) stop();
    },
    preview() {
      const query = new URLSearchParams(location.search);
      if ((query.has("assemble") || query.has("animate"))
          && !matchMedia("(prefers-reduced-motion: reduce)").matches) button.click();
    },
  };
}

function createPointerField(canvas, render) {
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let x = 0;
  let y = 0;
  let strength = 0;
  let target = 0;
  let lastTime;

  function pointAt(event) {
    const bounds = canvas.getBoundingClientRect();
    const scale = Math.max(bounds.width / canvas.width, bounds.height / canvas.height);
    x = ((event.clientX - bounds.left - bounds.width / 2) * 2) / (canvas.width * scale * .65);
    y = ((bounds.height / 2 - event.clientY + bounds.top) * 2) / (canvas.height * scale * .87);
    target = 1;
    render();
  }

  function clear() {
    target = 0;
    render();
  }

  canvas.addEventListener("pointerenter", event => {
    if (event.pointerType !== "touch") pointAt(event);
  });
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    if (event.pointerType === "touch") canvas.setPointerCapture(event.pointerId);
    pointAt(event);
  });
  canvas.addEventListener("pointermove", event => {
    if (event.pointerType !== "touch" || canvas.hasPointerCapture(event.pointerId)) pointAt(event);
  });
  canvas.addEventListener("pointerup", event => {
    if (event.pointerType === "touch") clear();
  });
  canvas.addEventListener("pointerleave", clear);
  canvas.addEventListener("pointercancel", clear);
  window.addEventListener("blur", clear);

  return {
    sample(time) {
      const interval = lastTime === undefined ? 16 : Math.max(0, Math.min(45, time - lastTime));
      lastTime = time;
      strength = reduceMotion.matches ? target : strength + (target - strength) * (1 - Math.exp(-interval / 48));
      if (Math.abs(target - strength) < .015) {
        strength = target;
        lastTime = undefined;
      }
      return [x, y, strength];
    },
    get settling() { return strength !== target; },
  };
}

function install({ key, create, initial, point, slider, initialMode, labels, patternControl, inspector, alignmentPanel }) {
  const canvas = document.querySelector("#" + key + "-view");
  if (!canvas) return;
  const viewport = canvas.closest(".viewport");
  const sliderInput = document.querySelector("#" + key + "-control");
  const modeButton = document.querySelector("#" + key + "-mode");
  const status = document.querySelector("#" + key + "-status");
  const markers = viewport.querySelector(".ray-markers");
  const sample = inspector?.querySelector("input");
  let position = initial;
  let mode = initialMode;
  let frame = 0;
  let available = false;
  let draw;
  const alignment = alignmentPanel && createAlignmentControls(alignmentPanel, inspector?.querySelector("#ray-result"), render);
  const pointer = canvas.hasAttribute("data-pointer-repel") ? createPointerField(canvas, render) : null;
  const namePattern = () => patternControl?.value !== "freeform";

  function unavailable() {
    available = false;
    viewport.classList.remove("ready");
    viewport.classList.add("failed");
    if (sliderInput) sliderInput.disabled = true;
    if (modeButton) modeButton.disabled = true;
    if (patternControl) {
      patternControl.value = "name";
      patternControl.disabled = true;
    }
    if (inspector) {
      inspector.hidden = true;
      markers.hidden = true;
    }
    alignment?.show(false);
    status.textContent = "Live rendering needs WebGL 2. A still is shown.";
  }

  function render() {
    if (!available || frame) return;
    frame = requestAnimationFrame(time => {
      frame = 0;
      const samplePosition = inspector?.open ? Number(sample.value) / 100 : undefined;
      draw(position, mode, namePattern(), samplePosition, alignment?.value ?? 1, pointer?.sample(time) ?? [0, 0, 0]);
      viewport.classList.add("ready");
      if (pointer?.settling) render();
    });
  }

  try {
    draw = create(canvas);
    available = true;
    alignment?.show(namePattern());
    if (inspector) {
      inspector.hidden = false;
      if (new URLSearchParams(location.search).has("inspect")) inspector.open = true;
      markers.hidden = !inspector.open;
    }
    render();
  } catch (error) {
    console.error(error);
    unavailable();
    return;
  }

  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    cancelAnimationFrame(frame);
    frame = 0;
    unavailable();
  });
  canvas.addEventListener("webglcontextrestored", () => {
    try {
      draw = create(canvas);
      available = true;
      viewport.classList.remove("failed");
      if (sliderInput) sliderInput.disabled = false;
      if (modeButton) modeButton.disabled = false;
      alignment?.show(namePattern());
      if (patternControl) patternControl.disabled = false;
      if (inspector) {
        inspector.hidden = false;
        markers.hidden = !inspector.open;
      }
      status.textContent = "";
      render();
    } catch (error) {
      console.error(error);
      unavailable();
    }
  });

  function move(event) {
    const bounds = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, 1 - (event.clientY - bounds.top) / bounds.height));
    position = point(x, y);
    if (sliderInput) sliderInput.value = Math.round(x * 100);
    render();
  }

  if (!pointer) {
    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary) return;
      canvas.setPointerCapture(event.pointerId);
      move(event);
    });
    canvas.addEventListener("pointermove", event => {
      if (canvas.hasPointerCapture(event.pointerId)) move(event);
    });
  }
  sliderInput?.addEventListener("input", () => {
    position = slider(Number(sliderInput.value) / 100);
    render();
  });
  modeButton?.addEventListener("click", () => {
    mode = !mode;
    modeButton.setAttribute("aria-pressed", String(mode));
    modeButton.textContent = labels[Number(mode)];
    render();
  });
  patternControl?.addEventListener("change", () => {
    alignment?.show(namePattern());
    canvas.setAttribute("aria-label", patternControl.value === "name"
      ? "Interactive spectral caustics forming the name tristan"
      : "Interactive freeform caustic pattern from rippled glass");
    render();
  });
  inspector?.addEventListener("toggle", () => {
    markers.hidden = !inspector.open || inspector.hidden;
    if (inspector.open && !inspector.hidden) render();
  });
  sample?.addEventListener("input", render);

  alignment?.preview();
}

install({
  key: "cascade", create: createCascades, initial: [.508, .50],
  point: (x, y) => [.13 + x * 1.18, .14 + y * .70],
  slider: x => [.13 + x * 1.18, .50],
  initialMode: false, labels: ["Show near cascade", "Show all cascades"],
});
install({
  key: "caustic", create: createCaustics, initial: [0, 0],
  point: (x, y) => [(x - .5) * .48, (y - .5) * .44],
  slider: x => [(x - .5) * .48, 0],
  initialMode: true, labels: ["Dispersion off", "Dispersion on"],
  patternControl: document.querySelector("#caustic-pattern"),
  inspector: document.querySelector("#ray-inspector"),
  alignmentPanel: document.querySelector("#lens-alignment"),
});
