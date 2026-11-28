"use strict";

(() => {
  const layout = document.documentElement.dataset.layout;
  document.querySelector(`[data-layout-option="${layout}"]`).setAttribute("aria-current", "page");

  const glassColors = { blue: [.16, .76, 1], rose: [1, .19, .52], amber: [1, .60, .19] };
  const projectorColors = { blue: [.72, .84, 1], rose: [1, .70, .81], amber: [1, .85, .66] };
  const maxGlass = 7;
  const maxProjectors = 2;

  const glassShader = `
uniform int studyGlassCount;
uniform vec4 studyGlass[${maxGlass}];
uniform vec4 studyGlassFinish[${maxGlass}];

mat2 studyPaneAxes(float angle) {
  float c=cos(angle), s=sin(angle);
  return mat2(c,-s,s,c);
}

vec3 studyGlassTransmission(vec2 start,vec2 delta,float limit) {
  vec2 end=start+delta*limit;
  vec3 extinction=vec3(0.);
  for(int i=0;i<${maxGlass};i++) {
    if(i>=studyGlassCount) break;
    vec4 pane=studyGlass[i], finish=studyGlassFinish[i];
    float reach=pane.z+pane.w;
    if(any(greaterThan(min(start,end),pane.xy+reach)) || any(lessThan(max(start,end),pane.xy-reach))) continue;
    mat2 axes=studyPaneAxes(finish.w);
    float thickness=lengthInside(axes*(start-pane.xy),axes*delta,pane.zw,limit);
    extinction+=thickness*(1.-finish.rgb)*58.;
  }
  return exp(-extinction);
}
`;

  const projectorShader = `
uniform int studyProjectorCount;
uniform vec4 studyProjectors[${maxProjectors}];
uniform vec4 studyAim[${maxProjectors}];
uniform vec3 studyLampColor[${maxProjectors}];

vec3 studyBeamAt(vec2 world) {
  vec3 beam=vec3(0.);
  for(int i=0;i<${maxProjectors};i++) {
    if(i>=studyProjectorCount) break;
    vec4 lamp=studyProjectors[i], aim=studyAim[i];
    vec2 axis=aim.xy;
    vec2 across=vec2(-axis.y,axis.x);
    vec2 offset=world-lamp.xy;
    float travel=dot(offset,axis);
    if(travel<=lamp.z || travel>=aim.z*1.9 || abs(dot(offset,across))>lamp.w+travel*.26) continue;
    float fade=1.-smoothstep(aim.z*.8,aim.z*1.9,travel);
    vec3 visible=vec3(0.);
    const float nodes[5]=float[5](-.90618,-.53847,0.,.53847,.90618);
    const float weights[5]=float[5](.11846,.23931,.28444,.23931,.11846);
    for(int sampleIndex=0;sampleIndex<5;sampleIndex++) {
      vec2 origin=lamp.xy+axis*(lamp.z+.00025)+across*(lamp.w*nodes[sampleIndex]);
      vec2 delta=world-origin;
      float angle=abs(dot(delta,across))/max(.00001,dot(delta,axis));
      float lobe=1.-smoothstep(.075,.26,angle);
      if(lobe>0. && firstWall(origin,inverseDirection(delta))>=.999) {
        visible+=transportThrough(origin,delta,1.)*(weights[sampleIndex]*lobe);
      }
    }
    beam+=studyLampColor[i]*visible*(aim.w*fade/(1.+travel*1.55));
  }
  return beam;
}

vec3 shadeStudyOptics(vec2 world,vec3 surface,vec3 radiance,vec3 beam) {
  if(glassEnabled) {
    for(int i=0;i<${maxGlass};i++) {
      if(i>=studyGlassCount) break;
      vec4 pane=studyGlass[i], finish=studyGlassFinish[i];
      if(length(world-pane.xy)>pane.z+pane.w+.017) continue;
      vec2 local=studyPaneAxes(finish.w)*(world-pane.xy);
      float d=rectangle(local,vec4(0.,0.,pane.zw));
      float face=1.-smoothstep(-.0008,.0011,d);
      float edge=exp(-abs(d)*690.);
      float light=dot(radiance,vec3(.37))+dot(beam,vec3(.24));
      float facet=smoothstep(-pane.z,pane.z,local.x);
      vec3 body=surface*(.55+facet*.37)+finish.rgb*(.018+light*.38);
      surface=mix(surface,body,face*.85);
      surface+=edge*(finish.rgb*(.14+light*.35)+vec3(.018,.027,.04));
    }
  }
  for(int i=0;i<${maxProjectors};i++) {
    if(i>=studyProjectorCount) break;
    vec4 lamp=studyProjectors[i];
    if(length(world-lamp.xy)>lamp.w*1.5+.03) continue;
    vec2 axis=studyAim[i].xy, delta=world-lamp.xy;
    vec2 local=vec2(dot(axis,delta),dot(vec2(-axis.y,axis.x),delta));
    float housing=rectangle(local,vec4(-lamp.z*.6,0.,lamp.z*2.6,lamp.w*1.2));
    float slit=rectangle(local,vec4(lamp.z*.65,0.,lamp.z*.55,lamp.w*.91));
    surface=mix(surface,vec3(.055,.073,.098)+surface*.36,1.-smoothstep(-.001,.001,housing));
    surface+=exp(-abs(housing)*690.)*vec3(.08,.11,.13);
    surface+=studyLampColor[i]*(1.-smoothstep(-.0007,.001,slit));
  }
  return surface;
}
`;

  function measure(unit, scroll) {
    const glass = [], finish = [], projectors = [], aims = [], lamps = [], fixtures = [];
    function worldBox(rect) {
      return [(rect.left + rect.width * .5) / unit, (rect.top + scroll + rect.height * .5) / unit,
        rect.width * .5 / unit, rect.height * .5 / unit];
    }
    for (const pane of document.querySelectorAll("[data-study-glass]")) {
      const rect = pane.getBoundingClientRect();
      if (!rect.width || !rect.height || glass.length === maxGlass) continue;
      glass.push(worldBox(rect));
      finish.push([...glassColors[pane.dataset.studyGlass], Number(pane.dataset.tilt)]);
    }
    for (const projector of document.querySelectorAll("[data-study-projector]")) {
      const rect = projector.getBoundingClientRect();
      if (!rect.width || !rect.height || projectors.length === maxProjectors) continue;
      const housing = worldBox(rect);
      const frame = projector.parentElement.getBoundingClientRect();
      const [ax, ay] = projector.dataset.aim.split(",").map(Number);
      const dx = (frame.left + frame.width * ax) / unit - housing[0];
      const dy = (frame.top + scroll + frame.height * ay) / unit - housing[1];
      const reach = Math.hypot(dx, dy);
      const color = projectorColors[projector.dataset.studyProjector];
      projectors.push(housing);
      aims.push([dx / reach, dy / reach, reach, layout === "gallery" ? .98 : .67]);
      lamps.push(color);
      fixtures.push({ shape: housing, color, kind: 1 });
    }
    const flat = arrays => new Float32Array(arrays.flat());
    const stage = document.querySelector(".optics-stage");
    return {
      apertureShift: Number(getComputedStyle(stage).getPropertyValue("--aperture-shift")),
      fixtures,
      uniforms: {
        studyGlassCount: ["1i", glass.length],
        "studyGlass[0]": ["4fv", flat(glass.length ? glass : [[0, 0, 0, 0]])],
        "studyGlassFinish[0]": ["4fv", flat(finish.length ? finish : [[0, 0, 0, 0]])],
        studyProjectorCount: ["1i", projectors.length],
        "studyProjectors[0]": ["4fv", flat(projectors.length ? projectors : [[0, 0, 0, 0]])],
        "studyAim[0]": ["4fv", flat(aims.length ? aims : [[0, 0, 0, 0]])],
        "studyLampColor[0]": ["3fv", flat(lamps.length ? lamps : [[0, 0, 0]])],
      },
    };
  }

  window.radianceLayoutStudy = { measure, glassShader, projectorShader };
})();
