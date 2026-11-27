"use strict";

(() => {
  const canvas = document.querySelector("#optics");
  if (!canvas) return;
  const status = document.querySelector("#stage-status");
  const beamAngle = document.querySelector("#beam-angle");
  const glassAngle = document.querySelector("#glass-angle");
  const fogDensity = document.querySelector("#fog-density");
  const play = document.querySelector("#play");
  const shutter = document.querySelector("#shutter");
  const modeButtons = [...document.querySelectorAll("[data-mode]")];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const settings = { mode: "both", shutter: true, playing: !motion.matches, manual: false };

  const chamber = `
uniform float time;
uniform float aim;
uniform float tilt;
uniform float fog;
uniform bool glass;
uniform bool shutter;
const vec2 extent=vec2(2.12,1.);
const vec3 whiteLight=vec3(1.,.93,.78);
const vec4 receiver=vec4(2.015,.52,.027,.36);

struct Pane { vec2 center; vec2 halfSize; float angle; vec3 absorption; vec3 color; };
Pane pane(int i) {
  if(i==0) return Pane(vec2(.721,.693),vec2(.025,.201),.31+tilt*.77,vec3(49.,6.,1.4),vec3(.12,.76,1.));
  if(i==1) return Pane(vec2(.928,.398),vec2(.025,.167),-.29+tilt*.83,vec3(1.7,42.,12.),vec3(1.,.14,.49));
  return Pane(vec2(1.105,.551),vec2(.025,.112),.22-tilt*.78,vec3(2.,11.,47.),vec3(1.,.60,.11));
}
vec4 gate() { return vec4(.414,.606+.018*sin(time*.8),.016,.057); }
vec2 lamp() { return vec2(.116,.51+aim*.103); }
mat2 rotated(float a) {
  float c=cos(a), s=sin(a);
  return mat2(c,s,-s,c);
}
vec2 segmentBox(vec2 start, vec2 direction, vec2 halfSize) {
  vec2 inverse=mix(vec2(-1.),vec2(1.),greaterThanEqual(direction,vec2(0.)))/max(abs(direction),1e-6);
  vec2 center=-start*inverse;
  vec2 span=halfSize*abs(inverse);
  return vec2(max(0.,max(center.x-span.x,center.y-span.y)),min(center.x+span.x,center.y+span.y));
}
float depthInBox(vec2 hits, float end) { return max(0.,min(end,hits.y)-hits.x); }
float boxDistance(vec2 p, vec2 halfSize) {
  vec2 d=abs(p)-halfSize;
  return length(max(d,vec2(0.)))+min(0.,max(d.x,d.y));
}
vec3 filterRay(vec2 start, vec2 direction, float end) {
  if(!glass) return vec3(1.);
  vec3 absorption=vec3(0.);
  for(int i=0;i<3;i++) {
    Pane slab=pane(i);
    mat2 local=rotated(-slab.angle);
    vec2 hits=segmentBox(local*(start-slab.center),local*direction,slab.halfSize);
    absorption+=slab.absorption*depthInBox(hits,end);
  }
  return exp(-absorption);
}
vec3 beamAt(vec2 p, int samples) {
  vec2 origin=lamp();
  float dx=p.x-origin.x;
  if(dx<.001) return vec3(0.);
  float slope=.092+aim*.188;
  float aperture=.053;
  float width=aperture+dx*.157;
  float axial=abs(p.y-origin.y-dx*slope);
  if(axial>width) return vec3(0.);
  vec3 sum=vec3(0.);
  for(int i=0;i<9;i++) {
    if(i>=samples) break;
    float offset=(float(i)+.5)/float(samples)*2.-1.;
    vec2 start=origin+vec2(0.,aperture*offset);
    vec2 delta=p-start;
    float distance=length(delta);
    vec2 direction=delta/distance;
    float angle=abs(delta.y/dx-slope);
    float weight=1.-smoothstep(.067,.154,angle);
    if(weight<.001) continue;
    vec4 blade=gate();
    if(shutter && depthInBox(segmentBox(start-blade.xy,direction,blade.zw),distance)>0.) continue;
    sum+=weight*filterRay(start,direction,distance);
  }
  return whiteLight*sum/float(samples)*(1.75/(1.+dx*.87))*smoothstep(.001,.023,dx);
}
`;

  const transport = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 radianceOut;
layout(location=1) out vec4 transmissionOut;
` + chamber + sampleField + `
uniform sampler2D parent;
uniform sampler2D parentTransmission;
uniform ivec2 grid;
uniform ivec2 parentGrid;
uniform vec2 interval;
uniform int directions;
uniform bool mergeParent;
const float tau=6.28318530718;

float entry(vec2 hits, float limit) { return hits.x<hits.y ? min(hits.x,limit) : limit; }
void main() {
  ivec2 pixel=ivec2(gl_FragCoord.xy);
  int ray=pixel.x%directions;
  vec2 origin=(vec2(pixel.x/directions,pixel.y)+.5)/vec2(grid)*extent;
  float angle=(float(ray)+.5)*tau/float(directions);
  vec2 direction=vec2(cos(angle),sin(angle));
  vec2 start=origin+direction*interval.x;
  float span=interval.y-interval.x;
  float stopAt=span;
  vec3 emitted=vec3(0.);
  float emitter=entry(segmentBox(start-lamp(),direction,vec2(.012,.054)),span);
  if(emitter<stopAt) {
    stopAt=emitter;
    emitted=whiteLight*.8;
  }
  float rightWall=entry(segmentBox(start-receiver.xy,direction,receiver.zw),span);
  if(rightWall<stopAt) {
    stopAt=rightWall;
    emitted=beamAt(start+direction*rightWall-vec2(.004,0.),3)*.55;
  }
  vec4 blade=gate();
  if(shutter) {
    float block=entry(segmentBox(start-blade.xy,direction,blade.zw),span);
    if(block<stopAt) { stopAt=block; emitted=vec3(0.); }
  }
  vec3 transmission=filterRay(start,direction,stopAt)*exp(-stopAt*fog*.39);
  vec3 radiance=emitted*transmission;
  if(stopAt<span) transmission=vec3(0.);

  if(mergeParent && stopAt>=span) {
    vec3 outerRadiance=vec3(0.);
    vec3 outerTransmission=vec3(0.);
    int parentDirections=directions*4;
    for(int child=0;child<4;child++) {
      int index=ray*4+child;
      float parentAngle=(float(index)+.5)*tau/float(parentDirections);
      vec2 parentDir=vec2(cos(parentAngle),sin(parentAngle));
      vec2 shifted=(origin+(direction-parentDir)*interval.y)/extent;
      outerRadiance+=probe(parent,parentGrid,parentDirections,shifted,index).rgb;
      outerTransmission+=probe(parentTransmission,parentGrid,parentDirections,shifted,index).rgb;
    }
    radiance+=transmission*outerRadiance*.25;
    transmission*=outerTransmission*.25;
  }
  radianceOut=vec4(radiance,1.);
  transmissionOut=vec4(transmission,1.);
}
`;

  const integrateField = precision + `
uniform sampler2D field;
void main() {
  ivec2 cell=ivec2(gl_FragCoord.xy);
  vec3 sum=vec3(0.);
  for(int i=0;i<8;i++) sum+=texelFetch(field,ivec2(cell.x*8+i,cell.y),0).rgb;
  color=vec4(sum*.125,1.);
}
`;

  const present = precision + chamber + `
uniform vec2 raster;
uniform sampler2D field;
uniform sampler2D label;

float hash(vec2 p) { return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
float noise(vec2 p) {
  vec2 base=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(base),hash(base+vec2(1.,0.)),f.x),mix(hash(base+vec2(0.,1.)),hash(base+vec2(1.)),f.x),f.y);
}
float haze(vec2 p) {
  vec2 q=p*vec2(4.5,9.2)+vec2(-time*.112,time*.060);
  float warp=noise(q*.64+5.7);
  q.y+=warp*2.1;
  float density=.54*noise(q)+.28*noise(q*2.18+time*.048)+.13*noise(q*4.5)+.05*noise(q*9.2);
  return .16+.96*smoothstep(.16,.84,density);
}
float dust(vec2 p) {
  vec2 q=p*vec2(67.,58.)+vec2(-time*.59,time*.26);
  vec2 cell=floor(q);
  vec2 center=vec2(.19)+vec2(hash(cell),hash(cell+17.))* .62;
  float spot=1.-smoothstep(.024,.091,length(fract(q)-center));
  return spot*smoothstep(.63,1.,hash(cell+6.));
}
float line(float p, float at, float width) {
  return 1.-smoothstep(width,width+.0015,abs(p-at));
}
float boxMask(vec2 p, vec4 box) { return 1.-smoothstep(-.0012,.0012,boxDistance(p-box.xy,box.zw)); }

void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 p=uv*extent;
  vec3 bounced=texture(field,uv).rgb;
  vec3 incident=fog>0. ? beamAt(p,9) : vec3(0.);
  float vignette=1.-.62*smoothstep(.28,.89,length((uv-.5)*vec2(1.04,1.)));
  float floorEdge=smoothstep(.846,.853,p.y)+1.-smoothstep(.137,.148,p.y);
  vec3 surface=vec3(.012,.016,.030)*vignette+bounced*(.21+floorEdge*.43);
  surface+=floorEdge*vec3(.012,.017,.027);
  vec2 grid=abs(fract(p*vec2(9.,7.))-.5);
  float panelSeam=smoothstep(.479,.498,max(grid.x,grid.y));
  surface*=1.-panelSeam*(.17+.36*floorEdge);

  float rail=line(p.y,.153,.003)+line(p.y,.163,.001)+line(p.y,.844,.002);
  surface+=rail*(vec3(.030,.038,.056)+bounced*.40);
  float inset=boxMask(p,vec4(1.65,.517,.406,.269));
  surface=mix(surface,surface*1.26+vec3(.007,.011,.017),inset);
  vec3 projection=p.x>1.21 ? beamAt(p-vec2(.019,.009),9) : vec3(0.);
  surface+=inset*projection*.136;
  float frame=exp(-abs(boxDistance(p-vec2(1.65,.517),vec2(.405,.269)))*710.);
  surface+=frame*(vec3(.039,.043,.055)+projection*.071);
  float ruler=step(.95,fract(p.x*33.))*line(p.y,.230,.006)*step(1.25,p.x)*step(p.x,2.02);
  surface+=ruler*(vec3(.058,.066,.086)+projection*.12);

  vec2 word=(p-vec2(1.305,.402))/vec2(.684,.252);
  if(all(greaterThan(word,vec2(0.))) && all(lessThan(word,vec2(1.)))) {
    float glyph=texture(label,vec2(word.x,1.-word.y)).a;
    surface+=glyph*(vec3(.027,.032,.044)+projection*1.24+bounced*.13);
  }

  if(fog>0.) {
    float mask=smoothstep(.15,.24,p.y)*(1.-smoothstep(.77,.88,p.y));
    surface+=mask*fog*(incident*(haze(p)*.97+dust(p)*.27)+bounced*.11);
  }

  if(glass) {
    for(int i=0;i<3;i++) {
      Pane slab=pane(i);
      vec2 local=rotated(-slab.angle)*(p-slab.center);
      float d=boxDistance(local,slab.halfSize);
      float face=1.-smoothstep(-.002,.002,d);
      if(d>.042) continue;
      float edge=exp(-abs(d)*390.);
      float facet=smoothstep(-slab.halfSize.x,slab.halfSize.x,local.x);
      float streak=exp(-abs(local.x+slab.halfSize.x*.53)*129.);
      float band=exp(-abs(local.x-slab.halfSize.x*.68)*255.);
      float fleck=.68+.26*noise(local*vec2(135.,67.))+.06*cos(local.y*330.+local.x*71.);
      vec3 upstream=beamAt(p-vec2(.075,0.),5);
      float hit=max(upstream.r,max(upstream.g,upstream.b));
      vec3 reflection=slab.color*(.10+hit*.34);
      vec3 tinted=surface*(.48+.39*facet)+reflection*(.28+.30*streak+.19*band)*fleck;
      surface=mix(surface,tinted,face*.88);
      surface+=edge*(slab.color*(.12+.24*hit)+vec3(.051,.059,.079));
      surface+=exp(-abs(d)*53.)*slab.color*hit*.042;
      float mount=boxMask(local,vec4(0.,-slab.halfSize.y-.013,slab.halfSize.x+.009,.013));
      surface=mix(surface,vec3(.057,.065,.085)+reflection*.12,mount);
    }
  }

  if(shutter) {
    vec4 blade=gate();
    float shape=boxMask(p,blade);
    float edge=exp(-abs(boxDistance(p-blade.xy,blade.zw))*755.);
    float hinge=exp(-length(p-blade.xy-vec2(0.,blade.w-.009))*440.);
    surface=mix(surface,vec3(.031,.035,.047)+bounced*.25,shape);
    surface+=edge*vec3(.086,.098,.126)+hinge*vec3(.16,.18,.21);
  }

  vec2 lens=p-lamp();
  float housing=boxMask(lens,vec4(-.035,0.,.078,.086));
  float trim=exp(-abs(boxDistance(lens+vec2(.035,0.),vec2(.078,.086)))*540.);
  surface=mix(surface,vec3(.031,.036,.052)+bounced*.49,housing);
  surface+=trim*vec3(.085,.097,.129);
  float opening=boxMask(lens,vec4(.010,0.,.007,.055));
  float core=boxMask(lens,vec4(.014,0.,.0034,.052));
  float flare=exp(-length(lens*vec2(1.3,.77))*35.);
  float streak=exp(-abs(lens.y)*140.-abs(lens.x)*14.);
  surface+=whiteLight*(opening*.81+core*3.+flare*.34+streak*.083);

  vec3 mapped=pow(1.-exp(-surface*1.55),vec3(.86));
  mapped+=(hash(gl_FragCoord.xy)-.5)*.013;
  color=vec4(mapped,1.);
}
`;

  function createTexture(gl, width, height, filtering) {
    const value = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, value);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filtering);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filtering);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return value;
  }

  function makeLabel(gl) {
    const word = document.createElement("canvas");
    word.width = 512;
    word.height = 189;
    const ink = word.getContext("2d");
    ink.font = "italic 167px Georgia, serif";
    ink.fillStyle = "white";
    ink.textAlign = "center";
    ink.textBaseline = "middle";
    ink.fillText("tristan", 256, 103, 488);
    const texture = createTexture(gl, word.width, word.height, gl.LINEAR);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, word);
    return texture;
  }

  function buildRenderer() {
    const gl = setup(canvas);
    const trace = createProgram(gl, transport);
    const integrate = createProgram(gl, integrateField);
    const resolve = createProgram(gl, present);
    const columns = Math.min(48, Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / 512) * 8);
    const rows = 24;
    const ranges = [[0, .094], [.094, .30], [.30, .85], [.85, 2.56]];
    const passes = ranges.map((interval, i) => {
      const grid = [columns >> i, rows >> i];
      const directions = 8 * 4 ** i;
      const pass = createTarget(gl, grid[0] * directions, grid[1]);
      const transmission = createTexture(gl, pass.width, pass.height, gl.NEAREST);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, transmission, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error("Incomplete cascade buffer");
      return { ...pass, transmission, grid, directions, interval };
    });
    const average = createTarget(gl, columns, rows);
    const empty = createTarget(gl, 1, 1);
    const word = makeLabel(gl);

    function bind(unit, texture) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }

    return values => {
      for (let i = passes.length - 1; i >= 0; i--) {
        const pass = passes[i];
        const parent = passes[i + 1];
        drawTo(gl, pass.buffer, pass.width, pass.height);
        bind(0, parent?.texture ?? empty.texture);
        bind(1, parent?.transmission ?? empty.texture);
        uniforms(gl, trace, {
          ...values,
          parent: ["1i", 0], parentTransmission: ["1i", 1], grid: ["2i", ...pass.grid],
          parentGrid: ["2i", ...(parent?.grid ?? [1, 1])], interval: ["2f", ...pass.interval],
          directions: ["1i", pass.directions], mergeParent: ["1i", Number(Boolean(parent))],
        });
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      drawTo(gl, average.buffer, average.width, average.height);
      bind(0, passes[0].texture);
      uniforms(gl, integrate, { field: ["1i", 0] });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      drawTo(gl, null, canvas.width, canvas.height);
      bind(0, average.texture);
      bind(1, word);
      uniforms(gl, resolve, { ...values, field: ["1i", 0], label: ["1i", 1], raster: ["2f", canvas.width, canvas.height] });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  }

  let render;
  let frame = 0;
  const frameInterval = 1000 / 36;
  let time = 0;
  let previous;
  let dragging;
  let visible = true;

  function schedule() {
    if (!frame && visible && !document.hidden && render) frame = requestAnimationFrame(draw);
  }

  function draw(now) {
    frame = 0;
    if (!render || !visible || document.hidden) return;
    if (settings.playing && previous !== undefined) {
      const elapsed = now - previous;
      if (elapsed < frameInterval - 2) {
        schedule();
        return;
      }
      time += Math.min(.12, elapsed / 1000);
    }
    previous = now;
    const sweep = .26 * Math.sin(time * .72);
    render({
      time: ["1f", time],
      aim: ["1f", Number(beamAngle.value) / 100 + (settings.manual ? 0 : sweep)],
      tilt: ["1f", Number(glassAngle.value) / 100],
      fog: ["1f", settings.mode === "glass" ? 0 : Number(fogDensity.value) / 100],
      glass: ["1i", Number(settings.mode !== "fog")],
      shutter: ["1i", Number(settings.shutter)],
    });
    if (settings.playing) schedule();
  }

  function resize() {
    const { width, height } = canvas.parentElement.getBoundingClientRect();
    const scale = Math.min(1.15, 1240 / width, 650 / height);
    const rasterWidth = Math.max(1, Math.round(width * scale));
    const rasterHeight = Math.max(1, Math.round(height * scale));
    if (rasterWidth !== canvas.width) canvas.width = rasterWidth;
    if (rasterHeight !== canvas.height) canvas.height = rasterHeight;
    schedule();
  }

  function setMode(mode) {
    settings.mode = mode;
    for (const button of modeButtons) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    glassAngle.disabled = mode === "fog";
    fogDensity.disabled = mode === "glass";
    schedule();
  }

  function setPlaying(playing) {
    settings.playing = playing;
    previous = undefined;
    play.setAttribute("aria-pressed", String(playing));
    play.textContent = playing ? "Pause motion" : "Play motion";
    schedule();
  }

  function start() {
    try {
      render = buildRenderer();
      resize();
      status.hidden = true;
      document.body.classList.add("optics-ready");
      schedule();
    } catch (error) {
      console.warn(error);
      status.hidden = false;
      status.textContent = "Live lighting requires WebGL 2.";
    }
  }

  for (const button of modeButtons) button.addEventListener("click", () => setMode(button.dataset.mode));
  beamAngle.addEventListener("input", () => { settings.manual = true; schedule(); });
  glassAngle.addEventListener("input", schedule);
  fogDensity.addEventListener("input", schedule);
  shutter.addEventListener("click", () => {
    settings.shutter = !settings.shutter;
    shutter.setAttribute("aria-pressed", String(settings.shutter));
    schedule();
  });
  play.addEventListener("click", () => setPlaying(!settings.playing));
  motion.addEventListener("change", event => setPlaying(!event.matches));

  function aimAt(event) {
    const { left, width } = canvas.getBoundingClientRect();
    beamAngle.value = String(Math.round(((event.clientX - left) / width * 2 - 1) * 100));
    settings.manual = true;
    schedule();
  }

  canvas.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || !render) return;
    dragging = event.pointerId;
    canvas.setPointerCapture(dragging);
    aimAt(event);
  });
  canvas.addEventListener("pointermove", event => { if (event.pointerId === dragging) aimAt(event); });
  canvas.addEventListener("lostpointercapture", () => { dragging = undefined; });
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    render = undefined;
    previous = undefined;
    document.body.classList.remove("optics-ready");
    status.hidden = false;
    status.textContent = "The lighting renderer is unavailable.";
  });
  canvas.addEventListener("webglcontextrestored", start);
  new ResizeObserver(resize).observe(canvas.parentElement);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    previous = undefined;
    schedule();
  }).observe(canvas);
  document.addEventListener("visibilitychange", () => { previous = undefined; schedule(); });

  setPlaying(settings.playing);
  start();
})();
