"use strict";

(() => {
  const canvas = document.querySelector("#radiance-page");
  if (!canvas || matchMedia("(forced-colors: active)").matches) return;
  const layoutStudy = window.radianceLayoutStudy;
  let colorStudy = window.radianceColorStudy;
  const flock = window.createRadianceFlock?.();

  const maxEmitters = 36;
  const maxBlockers = Math.max(24, document.querySelectorAll("[data-baffle], [data-aperture-baffle]").length + 1);
  const maxTitleSamples = 9;
  const maxPins = 5;
  const maxPointLights = maxPins + 1 + (flock?.maxLights ?? 0);
  const maxBoidMembers = flock?.maxMembers ?? 1;
  const boidTextureWidth = maxBoidMembers * 2 + 1;
  const pointLightReach = .44;
  const boidFalloffScale = 1.2;
  const boidLightReach = .34;
  const reflectorSamples = 32;
  const maxReflectors = 3;
  const maxGlassPanes = 10;
  const defaultGlass = [[.12, .76, 1], [1, .14, .49], [1, .60, .11]];
  let glassAbsorption;
  const nameMaskSize = [2160, 660];

  const scene = `
uniform vec4 bounds;
uniform vec4 blockers[${maxBlockers}];
uniform int blockerCount;
uniform vec4 emitters[${maxEmitters}];
uniform vec4 emitterColors[${maxEmitters}];
uniform int emitterCount;
uniform vec4 reflectors[${maxReflectors}];
uniform int reflectorCount;
uniform sampler2D reflectorLight;

vec2 fieldToWorld(vec2 uv) { return bounds.xy+uv*bounds.zw; }
vec2 worldToField(vec2 point) { return (point-bounds.xy)/bounds.zw; }

float rectangle(vec2 point, vec4 shape) {
  vec2 offset=abs(point-shape.xy)-shape.zw;
  return length(max(offset,0.))+min(max(offset.x,offset.y),0.);
}
float walls(vec2 point) {
  float distance=4.;
  for(int i=0;i<${maxBlockers};i++) {
    if(i>=blockerCount) break;
    distance=min(distance,rectangle(point,blockers[i]));
  }
  return distance;
}
vec3 reflectedColor(int row, vec4 panel, float x) {
  float u=clamp((x-panel.x)/panel.z*.5+.5,0.,1.)*${reflectorSamples - 1}.;
  int a=int(u);
  int b=min(a+1,${reflectorSamples - 1});
  return mix(texelFetch(reflectorLight,ivec2(a,row),0).rgb,
             texelFetch(reflectorLight,ivec2(b,row),0).rgb,fract(u));
}
vec4 visibleFixture(vec2 point) {
  vec4 nearest=vec4(0.,0.,0.,.11);
  for(int i=0;i<${maxEmitters};i++) {
    if(i>=emitterCount) break;
    if(emitterColors[i].a!=0.) continue;
    float distance=rectangle(point,emitters[i]);
    if(distance<nearest.a) nearest=vec4(emitterColors[i].rgb,distance);
  }
  return nearest;
}
`;


  const segmentQueries = `
uniform sampler2D glyphField;
uniform vec4 glyphBounds;
uniform float glyphTexel;

vec2 inverseDirection(vec2 delta) {
  return mix(vec2(-1.),vec2(1.),greaterThanEqual(delta,vec2(0.)))
    / max(abs(delta),vec2(1e-7));
}
float boxHit(vec2 start, vec2 inverse, vec4 bounds) {
  vec2 center=(bounds.xy-start)*inverse;
  vec2 radius=bounds.zw*abs(inverse);
  vec2 lower=center-radius;
  vec2 upper=center+radius;
  float first=max(0.,max(lower.x,lower.y));
  return first<=min(upper.x,upper.y) ? first : 2.;
}
float firstWall(vec2 start, vec2 inverse) {
  float first=1.;
  for(int i=0;i<${maxBlockers};i++) {
    if(i>=blockerCount) break;
    first=min(first,boxHit(start,inverse,blockers[i]));
  }
  return first;
}

float glyphDistance(vec2 world) {
  if(glyphTexel<=0.) return 4.;
  vec2 local=(world-glyphBounds.xy)/glyphBounds.zw;
  vec2 outside=max(max(-local,local-1.),0.);
  if(any(greaterThan(outside,vec2(0.)))) return length(outside*glyphBounds.zw)+glyphTexel;
  return textureLod(glyphField,local,0.).r*(255.*glyphTexel);
}

float firstGlyph(vec2 start, vec2 delta, float stopAt) {
  if(glyphTexel<=0. || stopAt<=0.) return stopAt;
  vec2 inverse=inverseDirection(delta);
  vec2 a=(glyphBounds.xy-start)*inverse;
  vec2 b=(glyphBounds.xy+glyphBounds.zw-start)*inverse;
  vec2 near=min(a,b), far=max(a,b);
  float t=max(0.,max(near.x,near.y));
  float end=min(stopAt,min(far.x,far.y));
  if(t>=end) return stopAt;
  float rayLength=length(delta);
  if(rayLength<1e-6) return stopAt;
  for(int i=0;i<56;i++) {
    if(t>=end) break;
    float distance=glyphDistance(start+t*delta);
    if(distance<glyphTexel*.4) return t;
    // The grid stores conservative Chebyshev distances. Leave room for filtering.
    t+=max(distance-glyphTexel*.72,glyphTexel*.32)/rayLength;
  }
  return stopAt;
}

float glyphRayVisibility(vec2 floorPoint, vec2 ray) {
  // The stencil sits above the floor. Start at its height along the light ray.
  const float floorToStencil=.12;
  return step(1.,firstGlyph(floorPoint+ray*floorToStencil,ray*(1.-floorToStencil),1.));
}

float glyphVisibility(vec2 world, vec4 lamp, vec2 delta, float distance) {
  if(glyphTexel<=0. || distance<.0001) return 1.;
  vec2 edge=vec2(-delta.y,delta.x)*(lamp.z*.68/distance);
  vec2 low=min(world,lamp.xy-abs(edge));
  vec2 high=max(world,lamp.xy+abs(edge));
  if(any(lessThan(high,glyphBounds.xy)) || any(greaterThan(low,glyphBounds.xy+glyphBounds.zw))) return 1.;
  return .5*glyphRayVisibility(world,delta)
    +.25*(glyphRayVisibility(world,delta-edge)+glyphRayVisibility(world,delta+edge));
}
`;

  const optics = `
uniform vec4 glassPanes[${maxGlassPanes}];
uniform float glassAngles[${maxGlassPanes}];
uniform int glassCount;
uniform bool glassEnabled;
uniform vec4 opticsArea;
uniform vec4 aperture;
uniform float fogDensity;
uniform vec3 beamWhite;
uniform vec3 absorption[${maxGlassPanes}];
uniform vec3 glassTint[${maxGlassPanes}];

mat2 paneAxes(int index) {
  float angle=glassAngles[index];
  float c=cos(angle), s=sin(angle);
  return mat2(c,-s,s,c);
}
float lengthInside(vec2 origin, vec2 delta, vec2 extent, float limit) {
  vec2 inverse=inverseDirection(delta);
  vec2 center=-origin*inverse;
  vec2 radius=extent*abs(inverse);
  vec2 begin=center-radius, end=center+radius;
  return max(0.,min(limit,min(end.x,end.y))-max(0.,max(begin.x,begin.y)))*length(delta);
}
${layoutStudy?.glassShader ?? ""}
vec3 throughGlass(vec2 start, vec2 delta, float limit) {
  if(!glassEnabled || limit<=0.) return vec3(1.);
  vec3 transmission=${layoutStudy ? "studyGlassTransmission(start,delta,limit)" : "vec3(1.)"};
  vec2 end=start+delta*limit;
  vec2 low=min(start,end), high=max(start,end);
  vec3 extinction=vec3(0.);
  for(int i=0;i<${maxGlassPanes};i++) {
    if(i>=glassCount) break;
    vec4 pane=glassPanes[i];
    // The unrotated half-diagonal bounds the pane at any angle.
    float reach=length(pane.zw);
    if(any(lessThan(high,pane.xy-reach)) || any(greaterThan(low,pane.xy+reach))) continue;
    mat2 axes=paneAxes(i);
    float thickness=lengthInside(axes*(start-pane.xy),axes*delta,pane.zw,limit);
    extinction+=thickness*absorption[i];
  }
  return transmission*exp(-extinction*(1.06/opticsArea.z));
}
vec3 transportThrough(vec2 start, vec2 delta, float limit) {
  return throughGlass(start,delta,limit)*exp(-fogDensity*.29*length(delta)*limit);
}
`;

  const shadowIntervals = `
vec2 projectedWall(vec2 world, vec4 wall, vec2 tangent, vec2 normal, float depth) {
  vec2 span=vec2(1e6,-1e6);
  vec2 corners[4];
  for(int i=0;i<4;i++) {
    vec2 direction=vec2((i^(i>>1))&1,i>>1)*2.-1.;
    vec2 local=wall.xy+wall.zw*direction-world;
    corners[i]=vec2(dot(local,tangent),dot(local,normal));
  }
  // Project the rectangle clipped between the receiver and the emitter plane.
  for(int i=0;i<4;i++) {
    vec2 a=corners[i], b=corners[(i+1)%4];
    float low=min(a.y,b.y), high=max(a.y,b.y);
    if(high<.00001 || low>depth) continue;
    if(a.y>=.00001 && a.y<=depth) {
      float x=a.x*depth/a.y;
      span=vec2(min(span.x,x),max(span.y,x));
    }
    if(low<.00001 && high>=.00001) {
      float x=mix(a.x,b.x,(.00001-a.y)/(b.y-a.y))*depth/.00001;
      span=vec2(min(span.x,x),max(span.y,x));
    }
    if(low<=depth && high>depth) {
      float x=mix(a.x,b.x,(depth-a.y)/(b.y-a.y));
      span=vec2(min(span.x,x),max(span.y,x));
    }
  }
  return span;
}

void insertShadow(inout vec2 intervals[${maxBlockers}], inout int count, vec2 span) {
  int index=count;
  for(int i=count-1;i>=0;i--) {
    if(intervals[i].x<=span.x) break;
    intervals[i+1]=intervals[i];
    index=i;
  }
  intervals[index]=span;
  count++;
}
`;

  const projector = `
uniform float beamSlope;
uniform bool prismEnabled;
uniform bool apertureLayout;
uniform bool projectorEnabled;
const float innerBeam=.054;
const float outerBeam=.16;
float beamInner() { return glyphTexel>0. ? .13 : apertureLayout ? .08 : innerBeam; }
float beamOuter() { return glyphTexel>0. ? .28 : apertureLayout ? .24 : outerBeam; }

vec2 apertureShadow(vec2 world, float sourceX, vec4 wall) {
  float left=max(sourceX,wall.x-wall.z);
  float right=min(world.x,wall.x+wall.z);
  if(right<=left) return vec2(1.,-1.);
  vec2 projection=(world.x-sourceX)/max(world.x-vec2(left,right),vec2(.00001));
  vec2 top=(wall.y-wall.w-world.y)*projection;
  vec2 bottom=(wall.y+wall.w-world.y)*projection;
  return (world.y-aperture.y+vec2(min(top.x,top.y),max(bottom.x,bottom.y)))/aperture.w;
}

void insertCut(inout float cuts[14], inout int count, float cut, vec2 bounds) {
  if(cut<=bounds.x || cut>=bounds.y) return;
  int index=count;
  for(int i=count-1;i>=0;i--) {
    if(cuts[i]<=cut) break;
    cuts[i+1]=cuts[i];
    index=i;
  }
  cuts[index]=cut;
  count++;
}

vec3 integrateAperture(vec2 world, float sourceX, float start, float end) {
  float center=(start+end)*.5;
  float radius=(end-start)*.5;
  const float offsets[3]=float[3](-.77459667,0.,.77459667);
  const float weights[3]=float[3](5./9.,8./9.,5./9.);
  vec3 energy=vec3(0.);
  for(int i=0;i<3;i++) {
    vec2 origin=vec2(sourceX,aperture.y+(center+radius*offsets[i])*aperture.w);
    vec2 ray=world-origin;
    float angle=abs(ray.y/ray.x-beamSlope);
    float weight=1.-smoothstep(beamInner(),beamOuter(),angle);
    energy+=weights[i]*weight*transportThrough(origin,ray,1.);
  }
  return energy*radius;
}

vec3 beamAt(vec2 world) {
  float sourceX=aperture.x+aperture.z+.00025;
  float dx=world.x-sourceX;
  if(dx<=.00001) return vec3(0.);
  float travel=length(world-aperture.xy)/(2.*opticsArea.z);
  float fade=1.-smoothstep(.91,1.62,travel);
  if(fade<=0.) return vec3(0.);
  float axis=(world.y-aperture.y-dx*beamSlope)/aperture.w;
  float outer=dx*beamOuter()/aperture.w;
  vec2 lit=vec2(max(-1.,axis-outer),min(1.,axis+outer));
  if(lit.y<=lit.x) return vec3(0.);

  // Project each blocker onto the slit so the penumbra follows its visible length continuously.
  vec2 shadows[${maxBlockers}];
  int count=0;
  for(int i=0;i<${maxBlockers};i++) {
    if(i>=blockerCount) break;
    vec2 span=apertureShadow(world,sourceX,blockers[i]);
    span=vec2(max(lit.x,span.x),min(lit.y,span.y));
    if(span.y<=span.x) continue;
    if(span.x<=lit.x && span.y>=lit.y) return vec3(0.);
    insertShadow(shadows,count,span);
  }

  // Split the integral where the angle falloff or a glass intersection changes shape.
  float cuts[14];
  int cutCount=0;
  float inner=dx*beamInner()/aperture.w;
  insertCut(cuts,cutCount,axis-inner,lit);
  insertCut(cuts,cutCount,axis+inner,lit);
  if(glassEnabled) {
    for(int i=0;i<3;i++) {
      vec4 pane=glassPanes[i];
      mat2 toWorld=transpose(paneAxes(i));
      for(int j=0;j<4;j++) {
        vec2 sign=vec2(j&1,j>>1)*2.-1.;
        vec2 corner=pane.xy+toWorld*(pane.zw*sign);
        if(corner.x<=sourceX || corner.x>=world.x-.00001) continue;
        float offset=(world.y-aperture.y+(corner.y-world.y)*dx/(world.x-corner.x))/aperture.w;
        insertCut(cuts,cutCount,offset,lit);
      }
    }
  }

  vec3 sum=vec3(0.);
  float cursor=lit.x;
  int nextCut=0;
  for(int i=0;i<=${maxBlockers};i++) {
    vec2 shadow=i<count ? shadows[i] : vec2(lit.y);
    float stop=shadow.x;
    while(nextCut<cutCount && cuts[nextCut]<stop) {
      float cut=cuts[nextCut++];
      if(cut>cursor) {
        sum+=integrateAperture(world,sourceX,cursor,cut);
        cursor=cut;
      }
    }
    if(stop>cursor) sum+=integrateAperture(world,sourceX,cursor,stop);
    cursor=max(cursor,shadow.y);
    if(cursor>=lit.y) break;
  }
  // Red through violet across the outgoing fan. Keep the traced aperture
  // and pane attenuation as the envelope for the dispersed beam.
  if(prismEnabled && !apertureLayout && glassEnabled) {
    float split=smoothstep(.31,.60,dx/(2.*opticsArea.z));
    float band=clamp((world.y-aperture.y-dx*beamSlope)/dx/.28+.5,0.,1.);
    float hue=band*.79;
    vec3 spectral=clamp(abs(fract(hue+vec3(0.,.666667,.333333))*6.-3.)-1.,0.,1.);
    sum=mix(sum,spectral*dot(sum,vec3(.333333))*1.65,split);
  }
  // Near-normal projection casts the title onto the floor just behind the stencil.
  float shadow=glyphTexel>0. ? smoothstep(.32,1.35,glyphDistance(world-vec2(.003,.001))/glyphTexel) : 1.;
  return sum*beamWhite*(shadow*.54*fade/(1.+dx*1.4));
}
`;

  const cascade = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 radianceOut;
layout(location=1) out vec4 transmissionOut;
` + scene + segmentQueries + optics + sampleField + `
uniform sampler2D parent;
uniform sampler2D parentTransmission;
uniform ivec2 grid;
uniform ivec2 parentGrid;
uniform vec2 interval;
uniform int directions;
uniform bool mergeParent;
uniform bool refinedMerge;
const float tau=6.28318530718;

struct Interval {
  vec3 radiance;
  vec3 transmission;
};

Interval traceSegment(vec2 start, vec2 end) {
  vec2 delta=end-start;
  vec2 inverse=inverseDirection(delta);
  float stopAt=firstGlyph(start,delta,firstWall(start,inverse));
  float emissiveAt=stopAt;
  vec3 energy=vec3(0.);
  for(int i=0;i<${maxEmitters};i++) {
    if(i>=emitterCount) break;
    float hit=boxHit(start,inverse,emitters[i]);
    if(hit<emissiveAt) { emissiveAt=hit; energy=emitterColors[i].rgb; }
  }
  if(delta.y>1e-6 && stopAt<1.) {
    vec2 hitPoint=start+delta*stopAt;
    for(int i=0;i<${maxReflectors};i++) {
      if(i>=reflectorCount) break;
      vec4 panel=reflectors[i];
      if(abs(hitPoint.y-(panel.y-panel.w))>.00002 || abs(hitPoint.x-panel.x)>panel.z) continue;
      if(stopAt<=emissiveAt) energy=reflectedColor(i,panel,hitPoint.x);
    }
  }
  vec3 transmission=transportThrough(start,delta,emissiveAt);
  return Interval(energy*transmission,transmission*step(1.,emissiveAt));
}

void main() {
  ivec2 pixel=ivec2(gl_FragCoord.xy);
  int ray=pixel.x%directions;
  vec2 origin=fieldToWorld((vec2(pixel.x/directions,pixel.y)+.5)/vec2(grid));
  float angle=(float(ray)+.5)*tau/float(directions);
  vec2 direction=vec2(cos(angle),sin(angle));
  vec2 start=origin+direction*interval.x;
  vec2 end=origin+direction*interval.y;
  Interval merged=Interval(vec3(0.),vec3(0.));
  int parentDirections=directions*4;
  if(!mergeParent || !refinedMerge) {
    merged=traceSegment(start,end);
    if(mergeParent && any(greaterThan(merged.transmission,vec3(0.)))) {
      vec3 incoming=vec3(0.), beyond=vec3(0.);
      for(int child=0;child<4;child++) {
        int index=ray*4+child;
        float angle=(float(index)+.5)*tau/float(parentDirections);
        vec2 aligned=worldToField(end-vec2(cos(angle),sin(angle))*interval.y);
        incoming+=probe(parent,parentGrid,parentDirections,aligned,index).rgb;
        beyond+=probe(parentTransmission,parentGrid,parentDirections,aligned,index).rgb;
      }
      merged.radiance+=merged.transmission*incoming*.25;
      merged.transmission*=beyond*.25;
    }
  } else for(int child=0;child<4;child++) {
    int parentRay=ray*4+child;
    float parentAngle=(float(parentRay)+.5)*tau/float(parentDirections);
    vec2 childDirection=vec2(cos(parentAngle),sin(parentAngle));
    vec2 shifted=worldToField(end-childDirection*interval.y);
    vec2 samplePos=clamp(shifted*vec2(parentGrid)-.5,vec2(0.),vec2(parentGrid-1));
    ivec2 anchor=ivec2(samplePos);
    vec2 weight=fract(samplePos);
    for(int corner=0;corner<4;corner++) {
      ivec2 offset=ivec2(corner&1,corner>>1);
      float wx=offset.x==0 ? 1.-weight.x : weight.x;
      float wy=offset.y==0 ? 1.-weight.y : weight.y;
      if(wx*wy<.0001) continue;
      ivec2 tap=min(anchor+offset,parentGrid-1);
      vec2 parentOrigin=fieldToWorld((vec2(tap)+.5)/vec2(parentGrid));
      Interval bridge=traceSegment(start,parentOrigin+childDirection*interval.y);
      ivec2 cell=ivec2(tap.x*parentDirections+parentRay,tap.y);
      vec3 farRadiance=texelFetch(parent,cell,0).rgb;
      vec3 farTransmission=texelFetch(parentTransmission,cell,0).rgb;
      merged.radiance+=(bridge.radiance+bridge.transmission*farRadiance)*(wx*wy*.25);
      merged.transmission+=bridge.transmission*farTransmission*(wx*wy*.25);
    }
  }
  radianceOut=vec4(merged.radiance,1.);
  transmissionOut=vec4(merged.transmission,1.);
}
`;

  const integrate = precision + `
uniform sampler2D field;
void main() {
  ivec2 cell=ivec2(gl_FragCoord.xy);
  vec3 irradiance=vec3(0.);
  for (int ray=0;ray<8;ray++) irradiance+=texelFetch(field,ivec2(cell.x*8+ray,cell.y),0).rgb;
  color=vec4(irradiance*.125,1.);
}
`;

  const highlightRolloff = `
vec3 compressHighlights(vec3 value,float knee,float ceiling) {
  float peak=max(value.r,max(value.g,value.b));
  float excess=max(0.,peak-knee);
  float room=ceiling-knee;
  float mapped=knee+room*excess/(room+excess);
  return value*min(1.,mapped/max(peak,.00001));
}
`;

  const lightingStorage = `
uniform bool packedLighting;
const float packedRange=6.;
`;

  const resolve = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 color;
layout(location=1) out vec4 nameLight;
` + scene + segmentQueries + shadowIntervals + optics + projector + (layoutStudy?.projectorShader ?? "") + sampleField + highlightRolloff + lightingStorage + `
uniform sampler2D field;
uniform vec2 raster;
uniform vec2 screenSize;
uniform ivec2 baseGrid;
uniform float scrollOffset;
uniform bool refined;
uniform bool showProbes;
uniform ivec2 debugGrid;
uniform float splitPosition;
uniform vec4 nameBounds;
uniform float fogPhase;
uniform vec4 pointSources[${maxPointLights}];
uniform vec3 pointColors[${maxPointLights}];
uniform int pointCount;
uniform int primaryPointCount;
uniform sampler2D boidMembers;
uniform bool clusteredBoids;
uniform vec4 titleBounds;
uniform vec3 titleColor;
uniform vec2 titleSamples[${maxTitleSamples}];
uniform int titleSampleCount;
uniform vec3 floorColor;
uniform vec3 wallColor;
uniform vec3 lightingTint;

vec3 gather(vec2 world, float wallDistance) {
  if(wallDistance<=0.) return vec3(0.);
  vec2 uv=worldToField(world);
  if(!refined) {
    vec3 value=vec3(0.);
    for(int ray=0;ray<8;ray++) value+=probe(field,baseGrid,8,uv,ray).rgb;
    return value*.125;
  }
  ivec2 grid=textureSize(field,0);
  vec2 cellSize=bounds.zw/vec2(grid);
  float footprint=length(cellSize);
  if(wallDistance>=footprint*1.5) return texture(field,uv).rgb;
  vec2 coord=clamp(uv*vec2(grid)-.5,vec2(0.),vec2(grid-1));
  // A wider tent keeps support on the visible side when the wall cuts off
  // the closest probes. Shrink back to ordinary bilinear sampling in open space.
  float radius=mix(1.5,1.,smoothstep(footprint*.5,footprint*1.5,wallDistance));
  ivec2 center=ivec2(floor(coord+.5));
  vec3 value=vec3(0.);
  float total=0.;
  for(int neighbor=0;neighbor<9;neighbor++) {
    ivec2 tap=center+ivec2(neighbor%3,neighbor/3)-1;
    if(any(lessThan(tap,ivec2(0))) || any(greaterThanEqual(tap,grid))) continue;
    vec2 weight=max(vec2(0.),1.-abs(vec2(tap)-coord)/radius);
    float w=weight.x*weight.y;
    if(w<=0.) continue;
    vec2 probeWorld=fieldToWorld((vec2(tap)+.5)/vec2(grid));
    vec2 delta=probeWorld-world;
    if(firstGlyph(world,delta,firstWall(world,inverseDirection(delta)))<1. || walls(probeWorld)<=0.) continue;
    value+=texelFetch(field,tap,0).rgb*w;
    total+=w;
  }
  return value/max(total,.0001);
}

float noise(vec2 p) {
  return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);
}
float mistNoise(vec2 p) {
  vec2 base=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(noise(base),noise(base+vec2(1.,0.)),f.x),
             mix(noise(base+vec2(0.,1.)),noise(base+vec2(1.)),f.x),f.y);
}
float mistAt(vec2 world) {
  vec2 p=(world-opticsArea.xy)/max(opticsArea.zw,vec2(.001));
  if(abs(p.y)>3.) return fogDensity*.047;
  float spread=exp(-dot(p*vec2(.57,.78),p*vec2(.57,.78)));
  vec2 q=world*vec2(11.,27.)+vec2(-fogPhase*.14,fogPhase*.07);
  q.y+=mistNoise(q*.59+7.1)*2.25;
  float wisps=mistNoise(q)*.57+mistNoise(q*2.16)*.28+mistNoise(q*4.33)*.15;
  return fogDensity*(.047+spread*(.17+.84*smoothstep(.12,.87,wisps)));
}
float diskIntegral(float x) {
  return asin(x)+x*sqrt(max(0.,1.-x*x));
}
float lampVisibility(vec2 world, vec4 lamp, float distance, float wallDistance) {
  if(lamp.z<=0. || lamp.w<=0. || distance>=${pointLightReach}) return 0.;
  float strength=lamp.w*smoothstep(0.,.0016,lamp.z);
  if(distance<.0001 || wallDistance*wallDistance>distance*distance+lamp.z*lamp.z) return strength;
  vec2 delta=lamp.xy-world;
  vec2 normal=delta/distance;
  vec2 tangent=vec2(-normal.y,normal.x);
  vec2 extent=abs(tangent)*lamp.z;
  vec2 inverse=inverseDirection(delta);
  vec2 shadows[${maxBlockers}];
  int count=0;
  for(int i=0;i<${maxBlockers};i++) {
    if(i>=blockerCount) break;
    vec4 wall=blockers[i];
    // A ray to any part of the disk stays within this expanded center-ray test.
    if(boxHit(world,inverse,vec4(wall.xy,wall.zw+extent))>1.) continue;
    vec2 span=clamp(projectedWall(world,wall,tangent,normal,distance)/lamp.z,-1.,1.);
    if(span.y<=span.x) continue;
    if(span.x<=-1. && span.y>=1.) return 0.;
    insertShadow(shadows,count,span);
  }
  if(count==0) return strength;

  // Integrate the disk's cross-sectional weight over the union of blocked spans.
  float occluded=0.;
  float coveredUntil=-1.;
  for(int i=0;i<${maxBlockers};i++) {
    if(i>=count) break;
    vec2 span=shadows[i];
    float start=max(coveredUntil,span.x);
    if(span.y>start) occluded+=diskIntegral(span.y)-diskIntegral(start);
    coveredUntil=max(coveredUntil,span.y);
  }
  return strength*clamp(1.-occluded*.3183098862,0.,1.);
}

vec3 titleLightAt(vec2 world,float wallDistance) {
  const float reach=.15;
  if(titleSampleCount==0 || wallDistance<=0. || rectangle(world,titleBounds)>reach) return vec3(0.);
  vec2 center=vec2(0.);
  float total=0.;
  for(int i=0;i<${maxTitleSamples};i++) {
    if(i>=titleSampleCount) break;
    float distance=length(titleSamples[i]-world);
    float weight=exp(-distance*18.)*(1.-smoothstep(.075,reach,distance));
    center+=titleSamples[i]*weight;
    total+=weight;
  }
  if(total<.001) return vec3(0.);
  // Sample one soft emitter for the nearby glyphs rather than tracing each through the cascades.
  center/=total;
  vec2 delta=center-world;
  float visibility=lampVisibility(world,vec4(center,.012,1.),length(delta),wallDistance);
  float gain=.39*(1.-exp(-total*.60));
  return titleColor*throughGlass(world,delta,1.)*(visibility*gain);
}

struct PointLighting {
  vec3 incident;
  vec3 halo;
  vec4 core;
};

vec3 shadeBoidCluster(vec2 world, int row, float wallDistance, inout vec3 glow, inout vec4 coreTransmission) {
  vec3 light=vec3(0.);
  for(int i=0;i<${maxBoidMembers};i++) {
    vec4 child=texelFetch(boidMembers,ivec2(i,row),0);
    if(child.w<=0.) break;
    if(child.z<=0.) continue;
    vec2 delta=child.xy-world;
    float distanceSquared=dot(delta,delta);
    if(distanceSquared>=${boidLightReach ** 2}) continue;
    float distance=sqrt(distanceSquared);
    vec4 disk=vec4(child.xyz,1.);
    float visibility=lampVisibility(world,disk,distance,wallDistance);
    if(visibility<=0.) continue;
    visibility*=glyphVisibility(world,disk,delta,distance);
    if(visibility<=0.) continue;
    vec3 color=texelFetch(boidMembers,ivec2(i+${maxBoidMembers},row),0).rgb;
    vec3 filtered=color*throughGlass(world,delta,1.);
    float falloff=exp(-distance*13.*${boidFalloffScale})*(1.-smoothstep(.24,${boidLightReach},distance));
    light+=filtered*(.56*child.w*falloff*visibility);
    if(distance<.046) {
      float halo=.12*exp(-distance*170.)*(1.-smoothstep(.032,.046,distance));
      glow+=filtered*(halo*visibility);
      float core=(1.-smoothstep(.0011,.0031,distance))*.88*visibility;
      coreTransmission*=1.-vec4(mix(vec3(.93),color,.15),1.)*core;
    }
  }
  return light;
}

PointLighting shadePointLights(vec2 world, float wallDistance) {
  PointLighting result=PointLighting(vec3(0.),vec3(0.),vec4(0.));
  if(wallDistance<=0.) return result;
  vec3 flockIncident=vec3(0.);
  vec4 boidCoreTransmission=vec4(1.);
  for(int i=0;i<${maxPointLights};i++) {
    if(i>=pointCount) break;
    vec4 lamp=pointSources[i];
    vec2 offset=lamp.xy-world;
    bool isBoid=i>=primaryPointCount;
    if(isBoid && clusteredBoids) {
      // A school's center only culls work. Its members own the light and shadows.
      float extent=texelFetch(boidMembers,ivec2(${maxBoidMembers * 2},i-primaryPointCount),0).r;
      float reach=extent+${boidLightReach};
      if(dot(offset,offset)<reach*reach) {
        flockIncident+=shadeBoidCluster(world,i-primaryPointCount,wallDistance,result.halo,boidCoreTransmission);
      }
      continue;
    }
    float distance=length(offset);
    float falloffDistance=isBoid ? distance*${boidFalloffScale} : distance;
    if(falloffDistance>=${pointLightReach}) continue;
    float visibility=lampVisibility(world,lamp,distance,wallDistance);
    if(visibility<=0.) continue;
    visibility*=glyphVisibility(world,lamp,offset,distance);
    if(visibility<=0.) continue;
    vec3 color=pointColors[i];
    vec3 filtered=color*throughGlass(world,offset,1.);
    float falloff=exp(-falloffDistance*13.)*(1.-smoothstep(.29,${pointLightReach},falloffDistance));
    vec3 incident=filtered*(.56*falloff*visibility);
    if(isBoid) flockIncident+=incident;
    else result.incident+=incident;
    result.halo+=filtered*(.25*exp(-distance*145.)*visibility);
    float coverage=1.-smoothstep(.0021,.0049,distance);
    float core=coverage*min(1.,visibility*.88);
    vec3 coreColor=isBoid ? mix(vec3(.98),color,.06) : min(vec3(1.),color*.63+.4);
    result.core=mix(result.core,vec4(coreColor,1.),core);
  }
  result.core=result.core*boidCoreTransmission.a+(1.-boidCoreTransmission);
  // Roll off overlapping flock lights above the peak of one unoccluded lamp.
  result.incident+=compressHighlights(flockIncident,.56,.80);
  return result;
}

vec3 storeLighting(vec3 value) {
  // The 8-bit fallback uses a square-root encoding to retain detail in the shadows.
  return packedLighting ? sqrt(max(value,vec3(0.))/packedRange) : value;
}

void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  float wallDistance=walls(world);
  vec3 radiance=gather(world,wallDistance);
  PointLighting points=shadePointLights(world,wallDistance);
  vec3 direct=points.incident+titleLightAt(world,wallDistance);
  vec3 beam=projectorEnabled && wallDistance>.0003 ? beamAt(world)${layoutStudy ? "+studyBeamAt(world)" : ""} : vec3(0.);
  radiance+=direct+beam*.11;
  vec2 grid=abs(fract(world*24.)-.5);
  float grout=smoothstep(.46,.49,max(grid.x,grid.y));
  float tile=1.-.20*grout;
  vec3 tint=pow(radiance,vec3(.64))*lightingTint;
  // Give the stencil scene an ambient floor so the grid survives in unlit letterforms.
  float gridFill=glyphTexel>0. ? 1.-smoothstep(.76,1.1,abs(world.y-opticsArea.y)/opticsArea.w) : 0.;
  vec3 ambientFloor=mix(floorColor,(floorColor+vec3(.040,.043,.050))*(1.-.45*grout),gridFill);
  vec3 surface=ambientFloor+tint*tile;
  vec3 wall=wallColor+tint*.45;
  wall+=exp(-abs(wallDistance)*950.)*(vec3(.13,.16,.19)+tint*.24);
  surface=mix(surface,wall,1.-smoothstep(-.001,.0006,wallDistance));
  if(fogDensity>0. && wallDistance>=0.) {
    surface+=mistAt(world)*(beam*1.33+direct*.74+radiance*.39);
  }

  vec3 inkLighting=vec3(0.);
  vec2 lettering=(world-nameBounds.xy)/nameBounds.zw;
  if(all(greaterThan(lettering,vec2(0.))) && all(lessThan(lettering,vec2(1.)))) {
    float highlight=max(beam.r,max(beam.g,beam.b));
    vec3 lit=beam*2.15+direct*.46+radiance*.60+highlight*.32;
    vec3 inkBase=apertureLayout ? vec3(.28,.30,.34) : vec3(.047,.060,.082);
    inkLighting=(inkBase+lit)*smoothstep(-.001,.001,wallDistance);
  }

  if(glassEnabled) {
    for(int i=0;i<${maxGlassPanes};i++) {
      if(i>=glassCount) break;
      vec4 pane=glassPanes[i];
      if(max(abs(world.x-pane.x),abs(world.y-pane.y))>length(pane.zw)+.018) continue;
      vec2 local=paneAxes(i)*(world-pane.xy);
      float d=rectangle(local,vec4(0.,0.,pane.z,pane.w));
      if(d>.018) continue;
      float face=1.-smoothstep(-.0008,.0012,d);
      float edge=exp(-abs(d)*740.);
      float facet=smoothstep(-pane.z,pane.z,local.x);
      float streak=exp(-abs(local.x+pane.z*.54)*292.);
      float hit=dot(radiance,vec3(.34))+dot(beam,vec3(.26));
      vec3 color=glassTint[i];
      vec3 body=surface*(.52+.36*facet)+color*(.026+hit*.36)*(.78+.46*streak);
      surface=mix(surface,body,face*.83);
      inkLighting=mix(inkLighting,inkLighting*(.52+.36*facet),face*.83);
      surface+=edge*(color*(.13+hit*.34)+vec3(.037,.048,.063));
    }
  }

  if(projectorEnabled) {
    vec2 lens=world-aperture.xy;
    float housing=rectangle(lens,vec4(-aperture.z*.33,0.,aperture.z*2.6,aperture.w*1.37));
    float slit=rectangle(lens,vec4(0.,0.,aperture.z*.54,aperture.w));
    float housingMask=1.-smoothstep(-.001,.001,housing);
    surface=mix(surface,vec3(.066,.080,.101)+tint*.46,housingMask);
    inkLighting*=1.-housingMask;
    surface+=exp(-abs(housing)*710.)*vec3(.078,.093,.119);
    surface+=beamWhite*((1.-smoothstep(-.0005,.001,slit))*.98+exp(-length(lens*vec2(1.26,.68))*81.)*.3);
  }
  ${layoutStudy ? "surface=shadeStudyOptics(world,surface,radiance,beam);" : ""}
  for(int i=0;i<${maxReflectors};i++) {
    if(i>=reflectorCount) break;
    vec4 panel=reflectors[i];
    vec2 edgeOffset=vec2(max(0.,abs(world.x-panel.x)-panel.z),world.y-panel.y+panel.w);
    float edge=exp(-length(edgeOffset)*230.);
    if(edge>.008) surface+=reflectedColor(i,panel,world.x)*edge*.42;
  }
  vec4 emission=visibleFixture(world);
  float isEmitter=1.-smoothstep(-.0006,.001,emission.a);
  float glow=exp(-max(0.,emission.a)*95.);
  surface+=emission.rgb*glow*.18;
  surface=mix(surface,min(vec3(1.),emission.rgb*.84+.19),isEmitter);
  inkLighting*=1.-isEmitter;

  surface=(surface+points.halo)*(1.-points.core.a)+points.core.rgb;
  inkLighting*=1.-points.core.a;
  if(showProbes && uv.x>splitPosition) {
    vec2 grid=worldToField(world)*vec2(debugGrid);
    vec2 spacing=bounds.zw/vec2(debugGrid);
    float point=length((fract(grid)-.5)*spacing);
    float dots=exp(-point*480.)*.83;
    float domainLine=1.-smoothstep(.0004,.0018,min(abs(fract(grid.x)-.5)*spacing.x,abs(fract(grid.y)-.5)*spacing.y));
    vec3 overlay=vec3(.026,.058,.079)+tint*.57+dots*vec3(.32,.76,.81)+domainLine*vec3(.026,.065,.084);
    overlay+=exp(-abs(wallDistance)*700.)*vec3(.14,.28,.34);
    surface=mix(surface,overlay,.86);
    inkLighting*=.14;
  }
  surface+=(noise(gl_FragCoord.xy)-.5)*.014;
  color=vec4(storeLighting(surface),1.);
  nameLight=vec4(storeLighting(inkLighting),1.);
}
`;

  const composite = precision + highlightRolloff + lightingStorage + `
uniform sampler2D sceneColor;
uniform sampler2D nameLight;
uniform sampler2D nameInk;
uniform sampler2D causticLight;
uniform vec2 raster;
uniform vec2 screenSize;
uniform vec4 nameBounds;
uniform vec4 causticBounds;
uniform float scrollOffset;
uniform int heroMode;
uniform float heroTime;
uniform float glyphTexel;

vec3 readLighting(vec3 value) {
  return packedLighting ? value*value*packedRange : value;
}

float glyph(vec2 p, vec2 dx, vec2 dy) {
  return textureGrad(nameInk,p,dx,dy).a;
}

vec3 heroLettering(vec3 surface, vec3 light, vec2 p, vec2 dx, vec2 dy) {
  if(glyphTexel>0.) return surface;
  float ink=glyph(p,dx,dy);
  vec2 pixel=max(vec2(abs(dx.x),abs(dy.y)),vec2(.0001));
  if(heroMode==1) {
    float shimmer=sin(p.y*33.+heroTime*1.7)*.0017;
    vec2 shift=vec2(max(pixel.x*2.3,.003)+shimmer,pixel.y*.5);
    vec3 split=vec3(glyph(p+shift,dx,dy),ink,glyph(p-shift,dx,dy));
    return surface+split*(light*.8+vec3(.11,.16,.24))+ink*vec3(.11,.09,.06);
  }
  if(heroMode==2) {
    vec2 edge=min(p,1.-p);
    float plate=smoothstep(0.,.054,edge.x)*smoothstep(0.,.18,edge.y);
    vec3 paper=vec3(.56,.61,.66)*(.75+.25*exp(-abs(p.x-.35)*3.));
    return mix(surface,surface*.49+paper*(1.-ink*.90),plate*.94);
  }
  if(heroMode==3) {
    float seam=.48+.27*(p.x-.5)+sin(p.x*11.)*.035;
    float alignment=pow(.5+.5*cos(heroTime*1.36),2.);
    vec2 shift=vec2(.044,.075)*alignment;
    float side=smoothstep(-pixel.y,pixel.y,p.y-seam);
    float upper=glyph(p+shift,dx,dy);
    float lower=glyph(p-shift*.68,dx,dy);
    vec3 layers=mix(upper*vec3(.69,.22,.32),lower*vec3(.20,.61,.85),side);
    return surface+layers*(.59+light*.55)+ink*light*.19;
  }
  if(heroMode==4) {
    float beamY=mix(-.24,1.24,fract(heroTime*.22+.28));
    float sweep=exp(-abs(p.y-beamY)*13.);
    float streak=exp(-abs(p.y-beamY)*190.)*smoothstep(0.,.08,p.x)*(1.-smoothstep(.92,1.,p.x));
    return surface+ink*(vec3(.23,.16,.11)+light*.5+vec3(.68,.44,.20)*sweep)+streak*vec3(.31,.15,.05);
  }
  if(heroMode==5) {
    vec2 cell=pixel*vec2(3.8,3.8);
    vec2 grid=p/cell;
    vec2 center=(floor(grid)+.5)*cell;
    float dotSize=1.-smoothstep(.21,.43,length(fract(grid)-.5));
    float dots=glyph(center,dx,dy)*dotSize;
    return surface+dots*vec3(.92,.55,.23)+(ink*.1+dotSize*.016)*vec3(.75,.36,.08);
  }
  if(heroMode==6 || heroMode==9) {
    vec2 stepX=vec2(pixel.x*1.15,0.), stepY=vec2(0.,pixel.y*1.15);
    float side1=glyph(p+stepX,dx,dy), side2=glyph(p-stepX,dx,dy);
    float side3=glyph(p+stepY,dx,dy), side4=glyph(p-stepY,dx,dy);
    float outline=max(ink,max(max(side1,side2),max(side3,side4)))-min(ink,min(min(side1,side2),min(side3,side4)));
    vec2 edge=min(p,1.-p);
    if(heroMode==6) {
      float plate=smoothstep(0.,.038,edge.x)*smoothstep(0.,.055,edge.y);
      float frame=exp(-min(edge.x*180.,edge.y*95.))*plate;
      return surface*.88+vec3(.038,.078,.081)*plate+vec3(.17,.40,.39)*frame+
        outline*(vec3(.22,.56,.49)+light*.17)+ink*vec3(.13,.21,.18);
    }
    float lines=max(exp(-abs(p.y-.08)/pixel.y),exp(-abs(p.y-.91)/pixel.y))*
      smoothstep(0.,.04,edge.x);
    return surface+outline*vec3(.28,.57,.95)+ink*vec3(.062,.12,.20)+lines*vec3(.18,.39,.65);
  }
  if(heroMode==7) {
    float shadow=glyph(p-pixel*vec2(2.,2.5),dx,dy);
    return surface*(1.-shadow*.72)+ink*(vec3(.76,.59,.42)+light*.14);
  }
  if(heroMode==8) return surface*(1.-ink*.24)+ink*(vec3(.79,.81,.84)+light*.12);
  if(heroMode==10) {
    vec2 center=vec2(.50+sin(heroTime*.62)*.10,.47);
    vec2 offset=(p-center)*vec2(2.32,1.65);
    float halo=exp(-dot(offset,offset)*1.85)*smoothstep(0.,.09,min(min(p.x,1.-p.x),min(p.y,1.-p.y)));
    vec3 lightPool=halo*vec3(.46,.56,.84);
    return surface*(1.-ink*halo*.75)+lightPool*(1.-ink*.95);
  }
  return surface+ink*light;
}

vec3 causticProjection(vec2 world) {
  if(causticBounds.z<=0.) return vec3(0.);
  vec2 p=(world-causticBounds.xy)/causticBounds.zw;
  if(any(lessThanEqual(p,vec2(0.))) || any(greaterThanEqual(p,vec2(1.)))) return vec3(0.);
  vec2 stepSize=2.5/vec2(textureSize(causticLight,0));
  vec3 light=texture(causticLight,p).rgb;
  vec3 bloom=texture(causticLight,p+vec2(stepSize.x,0.)).rgb+texture(causticLight,p-vec2(stepSize.x,0.)).rgb+
    texture(causticLight,p+vec2(0.,stepSize.y)).rgb+texture(causticLight,p-vec2(0.,stepSize.y)).rgb;
  vec2 tile=abs(fract(world*24.)-.5);
  float grout=1.-.18*smoothstep(.46,.49,max(tile.x,tile.y));
  vec2 offset=(p-.5)*vec2(2.0,2.6);
  vec2 edge=min(p,1.-p);
  float spill=exp(-dot(offset,offset)*1.8)*smoothstep(0.,.24,min(edge.x,edge.y));
  return (light*1.03+bloom*.074+vec3(.032,.047,.057)*spill)*grout;
}

void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec3 surface=readLighting(texture(sceneColor,uv).rgb);
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  vec2 lettering=(world-nameBounds.xy)/nameBounds.zw;
  // Sample the glyphs at display resolution while sharing the page's lighting field.
  vec2 dx=dFdx(lettering), dy=dFdy(lettering);
  if(all(greaterThan(lettering,vec2(0.))) && all(lessThan(lettering,vec2(1.)))) {
    surface=heroLettering(surface,readLighting(texture(nameLight,uv).rgb),lettering,dx,dy);
  }
  surface+=causticProjection(world);
  // Apply one hue-preserving rolloff after combining the scene and the lettering.
  color=vec4(compressHighlights(surface,.68,.98),1.);
}
`;

  const defaultPalette = {
    pearl: [1, .74, .54],
    cyan: [.06, .74, 1],
    violet: [.60, .18, 1],
    peach: [1, .40, .23],
    lime: [.40, 1, .43],
    rose: [1, .16, .43],
  };
  const defaultTitleTints = { cyan: "#78e2ff", violet: "#dea6ff", peach: "#ffc994", lime: "#a0f9a2" };
  let palette = colorStudy?.palette ?? defaultPalette;
  const controls = document.querySelector("#light-controls");
  const follow = document.querySelector("#follow");
  const near = document.querySelector("#near");
  const quality = document.querySelector("#quality");
  const sliders = [document.querySelector("#light-x"), document.querySelector("#light-y")];
  const status = document.querySelector("#lighting-status");
  const bounceButton = document.querySelector("#bounce");
  const inspectButton = document.querySelector("#show-probes");
  const probeControls = document.querySelector("#probe-controls");
  const splitInput = document.querySelector("#split");
  const probeLevel = document.querySelector("#probe-level");
  const seam = document.querySelector("#probe-seam");
  const seamHandle = seam.querySelector("span");
  const pinButton = document.querySelector("#pin-light");
  const clearButton = document.querySelector("#clear-pins");
  const pinStatus = document.querySelector("#pin-status");
  const lightTools = document.querySelector("#light-tools");
  const placementToggle = document.querySelector("#placement-toggle");
  const clearLights = document.querySelector("#clear-lights");
  const placementHint = document.querySelector("#placement-hint");
  const placementStatus = document.querySelector("#placement-status");
  const swatches = [...lightTools.querySelectorAll("[data-light-color]")];
  const chamber = document.querySelector(".light-chamber");
  const opticsStage = document.querySelector(".optics-stage");
  const galleryStrip = document.querySelector(".gallery-strip");
  const beamSweep = Number(opticsStage.dataset.beamSweep ?? 0);
  const beamSweepPeriod = 14;
  const opticsCaption = document.querySelector(".optics-caption");
  const opticsName = document.querySelector(".optics-name");
  const projectionIntro = document.querySelector(".opening .intro");
  const aimHandle = document.querySelector(".projector-aim");
  const opticsPlay = document.querySelector("#play");
  const beamAngle = document.querySelector("#beam-angle");
  const glassAngle = document.querySelector("#glass-angle");
  const fogInput = document.querySelector("#fog-density");
  const shutter = document.querySelector("#shutter");
  const flockToggle = document.querySelector("#flock-toggle");
  const opticsModes = [...document.querySelectorAll(".optics-modes button")];
  const pins = [];
  const titles = [...document.querySelectorAll("[data-light-text]")];
  const glyphCanvas = document.createElement("canvas");
  const ink = glyphCanvas.getContext("2d", { willReadFrequently: true });
  const light = [.78, .41];
  const destination = [...light];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const revealDuration = 2.1;
  const causticDuration = 1480;
  const causticResolution = [620, 188];
  let causticLens, causticStarted;
  let opticalTime = reducedMotion.matches || layoutStudy || beamSweep > 0 ? revealDuration : 0;
  let opticalFrame;
  let opticalPlaying = !reducedMotion.matches;
  let flockEnabled = Boolean(flock);
  let renderTime;
  let lastBounceUpdate = -Infinity;
  let pointerBounceDirty = false;
  let manualBeam = false;
  let aiming;
  let opticsMode = "both";
  let fieldDirty = true;
  let environment;
  let previousMotionTime;
  let frame = 0;
  let needsLayout = true;
  let initializedPosition = false;
  let following = true;
  let nearest = false;
  let touch;
  let sceneData;
  let pipeline;
  let sceneTop = -1;
  let bounceEnabled = true;
  let inspecting = false;
  let split = .62;
  let titleAtPointer;
  let titleAtFocus;
  let activeTitle;
  let titleGeometryCache = new WeakMap();
  let lightColor = palette.pearl;
  let placing = false;
  let placementPress;

  function makeGlyphField(source, width, height) {
    const canvas = document.createElement("canvas");
    const columns = Math.min(640, Math.max(128, Math.round(width)));
    const rows = Math.max(1, Math.round(columns * height / width));
    canvas.width = columns;
    canvas.height = rows;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(source, 0, 0, columns, rows);
    const { data } = context.getImageData(0, 0, columns, rows);
    const distances = new Uint8Array(columns * rows);
    for (let i = 0; i < distances.length; i++) distances[i] = data[i * 4 + 3] >= 104 ? 0 : 63;
    // Two eight-neighbor sweeps produce a conservative Chebyshev distance.
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const i = y * columns + x;
        let best = distances[i];
        if (x > 0) best = Math.min(best, distances[i - 1] + 1);
        if (y > 0) {
          best = Math.min(best, distances[i - columns] + 1);
          if (x > 0) best = Math.min(best, distances[i - columns - 1] + 1);
          if (x + 1 < columns) best = Math.min(best, distances[i - columns + 1] + 1);
        }
        distances[i] = best;
      }
    }
    for (let y = rows - 1; y >= 0; y--) {
      for (let x = columns - 1; x >= 0; x--) {
        const i = y * columns + x;
        let best = distances[i];
        if (x + 1 < columns) best = Math.min(best, distances[i + 1] + 1);
        if (y + 1 < rows) {
          best = Math.min(best, distances[i + columns] + 1);
          if (x > 0) best = Math.min(best, distances[i + columns - 1] + 1);
          if (x + 1 < columns) best = Math.min(best, distances[i + columns + 1] + 1);
        }
        distances[i] = best;
      }
    }
    return { columns, rows, distances };
  }

  function createPipeline() {
    const gl = setup(canvas);
    const trace = createProgram(gl, cascade);
    const average = createProgram(gl, integrate);
    const shade = createProgram(gl, resolve);
    const present = createProgram(gl, composite);
    const intervals = [[0, .058], [.058, .21], [.21, .74], [.74, 2.6]];
    const format = gl.getExtension("EXT_color_buffer_float") ? gl.RGBA16F : gl.RGBA8;
    const packedLighting = ["1i", Number(format === gl.RGBA8)];
    const columnLimit = Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / 512) * 8;
    function attachColor(target, filter, storage = gl.RGBA8) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, storage, target.width, target.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texture, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error("Incomplete lighting buffer");
      return texture;
    }
    const createPasses = (columns, rows, internalFormat) => intervals.map((interval, i) => {
      const grid = [columns >> i, rows >> i];
      const directions = 8 * 4 ** i;
      const target = createTarget(gl, grid[0] * directions, grid[1], internalFormat);
      const transmission = attachColor(target, gl.NEAREST);
      return { ...target, transmission, grid, directions, interval };
    });
    const originalPasses = createPasses(Math.min(48, columnLimit), 40, gl.RGBA8);
    const refinedPasses = createPasses(Math.min(64, columnLimit), 48, format);
    const integrated = createTarget(gl, ...refinedPasses[0].grid, format);
    const empty = createTarget(gl, 1, 1);
    const reflectionTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, reflectionTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, reflectorSamples, maxReflectors);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const nameTexture = gl.createTexture();
    const lettering = document.createElement("canvas");
    [lettering.width, lettering.height] = nameMaskSize;
    const text = lettering.getContext("2d");
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, nameTexture);
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(lettering.width))+1, gl.RGBA8, lettering.width, lettering.height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const glyphTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, glyphTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([63]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const boidTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, boidTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, boidTextureWidth, Math.max(1, flock?.maxLights ?? 0));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const causticTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, causticTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, ...causticResolution);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    let shadingTarget;
    function draw(environment, reflections, screenSize, lightingSize, scrollOffset, highQuality, rebuild, boidMembers) {
      if (shadingTarget?.width !== lightingSize[0] || shadingTarget.height !== lightingSize[1]) {
        if (shadingTarget) {
          gl.deleteFramebuffer(shadingTarget.buffer);
          gl.deleteTexture(shadingTarget.texture);
          gl.deleteTexture(shadingTarget.nameLight);
        }
        shadingTarget = createTarget(gl, ...lightingSize, format);
        shadingTarget.nameLight = attachColor(shadingTarget, gl.LINEAR, format);
      }
      if (reflections) {
        gl.activeTexture(gl.TEXTURE1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, reflectorSamples, maxReflectors, gl.RGBA, gl.FLOAT, reflections);
        gl.activeTexture(gl.TEXTURE0);
      }
      if (boidMembers) {
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, boidTexture);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, boidTextureWidth, boidMembers.length / (4 * boidTextureWidth), gl.RGBA, gl.FLOAT, boidMembers);
        gl.activeTexture(gl.TEXTURE0);
      }
      const passes = highQuality ? refinedPasses : originalPasses;
      for (let i = rebuild ? (nearest ? 0 : passes.length - 1) : -1; i >= 0; i--) {
        const level = passes[i];
        const parent = nearest ? null : passes[i + 1];
        drawTo(gl, level.buffer, level.width, level.height);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, parent?.transmission ?? empty.texture);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, parent?.texture ?? empty.texture);
        uniforms(gl, trace, {
          ...environment,
          parent: ["1i", 0],
          parentTransmission: ["1i", 2],
          reflectorLight: ["1i", 1],
          grid: ["2i", ...level.grid],
          parentGrid: ["2i", ...(parent?.grid ?? [1, 1])],
          interval: ["2f", ...level.interval],
          directions: ["1i", level.directions],
          mergeParent: ["1i", Number(Boolean(parent))],
          refinedMerge: ["1i", Number(highQuality)],
        });
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      if (rebuild && highQuality) {
        drawTo(gl, integrated.buffer, integrated.width, integrated.height);
        gl.bindTexture(gl.TEXTURE_2D, passes[0].texture);
        uniforms(gl, average, { field: ["1i", 0] });
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      drawTo(gl, shadingTarget.buffer, ...lightingSize);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, highQuality ? integrated.texture : passes[0].texture);
      uniforms(gl, shade, {
        ...environment,
        packedLighting,
        field: ["1i", 0],
        reflectorLight: ["1i", 1],
        raster: ["2f", ...lightingSize],
        baseGrid: ["2i", ...passes[0].grid],
        screenSize: ["2f", ...screenSize],
        scrollOffset: ["1f", scrollOffset],
        refined: ["1i", Number(highQuality)],
        showProbes: ["1i", Number(inspecting)],
        debugGrid: ["2i", ...passes[nearest ? 0 : Number(probeLevel.value)].grid],
        splitPosition: ["1f", split],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      drawTo(gl, null, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, shadingTarget.nameLight);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, shadingTarget.texture);
      uniforms(gl, present, {
        packedLighting,
        sceneColor: ["1i", 0],
        nameLight: ["1i", 2],
        nameInk: ["1i", 3],
        causticLight: ["1i", 6],
        causticBounds: environment.causticBounds,
        nameBounds: environment.nameBounds,
        heroMode: environment.heroMode,
        heroTime: environment.fogPhase,
        glyphTexel: environment.glyphTexel,
        raster: ["2f", canvas.width, canvas.height],
        screenSize: ["2f", ...screenSize],
        scrollOffset: ["1f", scrollOffset],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    let uploadedFocus;
    draw.updateCaustic = (lens, focus) => {
      if (uploadedFocus === focus) return;
      const field = lens.render(focus);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, causticTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, field);
      gl.activeTexture(gl.TEXTURE0);
      uploadedFocus = focus;
    };
    let maskKey;
    draw.updateProjection = (key, paint, stencilSize) => {
      if (key === maskKey) return;
      maskKey = key;
      text.clearRect(0, 0, lettering.width, lettering.height);
      text.save();
      text.fillStyle = "white";
      paint(text);
      text.restore();
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, nameTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, lettering);
      gl.generateMipmap(gl.TEXTURE_2D);
      draw.glyphField = stencilSize ? makeGlyphField(lettering, ...stencilSize) : undefined;
      if (draw.glyphField) {
        const { columns, rows, distances } = draw.glyphField;
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, glyphTexture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, columns, rows, 0, gl.RED, gl.UNSIGNED_BYTE, distances);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      }
      gl.activeTexture(gl.TEXTURE0);
    };
    return draw;
  }

  function measureProjection(apertureLayout, shadowMask) {
    if (!apertureLayout) {
      const box = opticsName.getBoundingClientRect();
      const ratio = nameMaskSize[0] / nameMaskSize[1];
      const width = Math.min(box.width, box.height * ratio);
      const height = width / ratio;
      pipeline.updateProjection("signature", text => {
        text.font = "italic 579px Georgia, serif";
        text.textAlign = "center";
        text.textBaseline = "middle";
        text.fillText(opticsName.textContent, 1080, 336, 2046);
      });
      return [box.left+(box.width-width)/2,box.top+(box.height-height)/2,width,height];
    }

    const box = projectionIntro.getBoundingClientRect();
    const words = [];
    const nameLines = window.radianceHeroStudy?.separateRole ? "h1" : "h1, .role-name";
    for (const line of projectionIntro.querySelectorAll(nameLines)) {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.data.trim()) continue;
        const style = getComputedStyle(node.parentElement);
        const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
        for (const match of node.data.matchAll(/\S+/g)) {
          range.setStart(node, match.index);
          range.setEnd(node, match.index+match[0].length);
          const rect = range.getBoundingClientRect();
          const content = style.textTransform === "uppercase" ? match[0].toUpperCase() : match[0];
          words.push([content, font, style.letterSpacing, rect.left-box.left, rect.top-box.top, rect.height]);
        }
      }
    }
    pipeline.updateProjection(JSON.stringify([box.width,box.height,words,shadowMask]), text => {
      text.scale(nameMaskSize[0]/box.width, nameMaskSize[1]/box.height);
      text.textBaseline = "alphabetic";
      for (const [word, font, tracking, x, y, height] of words) {
        text.font = font;
        text.letterSpacing = tracking === "normal" ? "0px" : tracking;
        const metric = text.measureText(word);
        const offset = (height + metric.fontBoundingBoxAscent - metric.fontBoundingBoxDescent) / 2;
        text.fillText(word, x, y + offset);
      }
    }, shadowMask ? [box.width, box.height] : undefined);
    return [box.left,box.top,box.width,box.height];
  }

  function createCausticHero() {
    const mask = document.createElement("canvas");
    mask.width = 320;
    mask.height = 90;
    const text = mask.getContext("2d");
    text.fillStyle = "white";
    text.textAlign = "left";
    const name = projectionIntro.querySelector("h1").textContent.trim().replace(/\s+/g, " ");
    const role = projectionIntro.querySelector(".role-name").textContent;
    text.font = '900 50px "Arial Black", "Segoe UI", sans-serif';
    text.fillText(name, 5, 48, mask.width * .96);
    text.font = '600 17px "Segoe UI", sans-serif';
    text.fillText(role, 5, 76);
    return window.createApertureCaustic({
      mask: text.getImageData(0, 0, mask.width, mask.height),
      width: causticResolution[0], height: causticResolution[1],
      dispersion: .45, exposure: 2.1,
    });
  }

  function causticBoundsFor(x, y, width, height, unit) {
    const projectionWidth = Math.min(width * 1.27, 920 / unit);
    const projectionHeight = projectionWidth * causticResolution[1] / causticResolution[0];
    // The field includes padding around the refracted image. Align the first glyph with the stage edge.
    return [x - projectionWidth * .136, y + (height - projectionHeight) * .5, projectionWidth, projectionHeight];
  }

  function layout() {
    const apertureLayout = document.body.dataset.layout === "aperture";
    const heroStudy = apertureLayout ? window.radianceHeroStudy : undefined;
    const causticHero = apertureLayout && document.body.hasAttribute("data-caustic-hero");
    const shadowMask = apertureLayout && document.body.hasAttribute("data-shadow-mask");
    const stencilProjector = shadowMask && !heroStudy;
    const projectorEnabled = !causticHero && (!shadowMask || stencilProjector);
    const studyGlass = colorStudy?.glass ?? defaultGlass;
    const glassTint = apertureLayout ? [[1,.075,.025], [.065,1,.13], [.18,.17,1]] : studyGlass;
    const extinctionFor = color => color.map(channel => 1.4 + (1 - channel) * 46);
    glassAbsorption = colorStudy ? glassTint.map(extinctionFor)
      : [[49, 6, 1.4], [1.7, 42, 12], [2, 11, 47]];
    const projectorColor = colorStudy?.projector ?? [1, .94, .81];
    const materials = colorStudy ? { cobalt: palette.cyan, amethyst: palette.violet }
      : { cobalt: [.16, .54, 1], amethyst: [.7, .3, .92] };
    needsLayout = false;
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    const unit = Math.max(width, 650);
    const scrollMargin = Math.ceil(height * .55);
    const sceneHeight = height + 2 * scrollMargin;
    const lightingRatio = Math.min(.76, 1060 / width, 1680 / sceneHeight);
    const lightingSize = [Math.max(1, Math.round(width * lightingRatio)), Math.max(1, Math.round(sceneHeight * lightingRatio))];
    const ratio = Math.min(window.devicePixelRatio, 2, 3840 / width, 3840 / sceneHeight);
    const rasterWidth = Math.max(1, Math.round(width * ratio));
    const rasterHeight = Math.max(1, Math.round(sceneHeight * ratio));
    if (canvas.width !== rasterWidth) canvas.width = rasterWidth;
    if (canvas.height !== rasterHeight) canvas.height = rasterHeight;
    canvas.style.height = `${sceneHeight}px`;
    const blockers = [];
    const fixtures = [];
    const reflectors = [];
    const opening = opticsStage.getBoundingClientRect();
    let nameBounds = [0, -10, 1, 1];
    if (!causticHero) {
      const [nameLeft,nameTop,nameWidth,nameHeight] = measureProjection(apertureLayout, shadowMask);
      nameBounds = [nameLeft / unit, (nameTop + window.scrollY) / unit, nameWidth / unit, nameHeight / unit];
    }
    const glyphField = causticHero ? undefined : pipeline.glyphField;
    const glyphTexel = glyphField ? Math.min(nameBounds[2] / glyphField.columns, nameBounds[3] / glyphField.rows) : 0;
    const glyphSample = glyphField ? (x, y) => {
      const [left, top, width, height] = nameBounds;
      const u = (x - left) / width;
      const v = (y - top) / height;
      if (u < 0 || v < 0 || u >= 1 || v >= 1) return Infinity;
      return glyphField.distances[Math.floor(u * glyphField.columns) + Math.floor(v * glyphField.rows) * glyphField.columns] * glyphTexel;
    } : undefined;
    const stageX = opening.left / unit;
    const stageY = (opening.top + window.scrollY) / unit;
    const stageWidth = opening.width / unit;
    const stageHeight = opening.height / unit;
    const opticsBox = [stageX + stageWidth * .5, stageY + stageHeight * .5, stageWidth * .5, stageHeight * .5];
    const causticBounds = causticHero ? causticBoundsFor(stageX, stageY, stageWidth, stageHeight, unit) : [0, 0, 0, 0];
    const study = layoutStudy?.measure(unit, window.scrollY);
    const apertureShift = study?.apertureShift ?? 0;
    const aperture = [stageX + stageWidth * .047, stageY + stageHeight * ((heroStudy?.projectorY ?? .52) + apertureShift), Math.max(.004, stageWidth * .0046), stageHeight * .071];
    const blade = [stageX + stageWidth * .213, stageY + stageHeight * (.405 + apertureShift), Math.max(.003, stageWidth * .005), stageHeight * .080];
    const tilt = Number(glassAngle.value) / 100;
    const panes = shadowMask || causticHero ? [] : [
      { box: [stageX + stageWidth * .35, stageY + stageHeight * (.38 + apertureShift), stageWidth * .013, stageHeight * .245], angle: -.33 + tilt * .77 },
      { box: [stageX + stageWidth * .46, stageY + stageHeight * (.66 + apertureShift), stageWidth * .012, stageHeight * .202], angle: .33 + tilt * .83 },
      { box: [stageX + stageWidth * .555, stageY + stageHeight * (.49 + apertureShift), stageWidth * .012, stageHeight * .117], angle: -.22 - tilt * .78 },
    ];
    if (apertureLayout) {
      // Set the projected red, green and blue intervals using the actual
      // positions and lengths of the three rectangular filters.
      for (const [i, pane] of panes.entries()) {
        const distance = pane.box[0] - aperture[0];
        pane.box[1] = aperture[1] + [-.158, -.035, .088][i] * distance;
        pane.box[3] = .075 * distance + aperture[3] * .37;
      }
      glassAbsorption = panes.length ? [[1.3,57,68], [58,1.3,58], [42,64,1.3]] : [];
      if (!panes.length) glassTint.length = 0;
      if (heroStudy?.glass === "clear") {
        for (let i = 0; i < 3; i++) {
          glassTint[i] = [.49,.61,.69];
          glassAbsorption[i] = [1.5,1.5,1.5];
        }
      }
      for (const marker of document.querySelectorAll("[data-scene-glass]")) {
        const rect = marker.getBoundingClientRect();
        if (!rect.width || !rect.height || panes.length >= maxGlassPanes) continue;
        panes.push({
          box: [(rect.left + rect.width*.5)/unit, (rect.top + window.scrollY + rect.height*.5)/unit, rect.width*.5/unit, rect.height*.5/unit],
          angle: Number(marker.dataset.angle),
        });
        const color = palette[marker.dataset.sceneGlass];
        glassTint.push(color);
        glassAbsorption.push(extinctionFor(color));
      }
    }

    if (projectorEnabled) {
      if (shutter.getAttribute("aria-pressed") === "true") blockers.push(blade);
      fixtures.push({ shape: aperture, color: projectorColor, kind: 1 });
    }
    if (study) fixtures.push(...study.fixtures);

    const stripBounds = apertureLayout ? galleryStrip?.getBoundingClientRect() : undefined;
    const shapes = apertureLayout ? "[data-baffle], [data-emitter], [data-aperture-baffle]" : "[data-baffle], [data-emitter]";
    for (const element of document.querySelectorAll(shapes)) {
      let { left, right, top, bottom } = element.getBoundingClientRect();
      const clipped = stripBounds && galleryStrip.contains(element);
      if (clipped) {
        left = Math.max(left, stripBounds.left);
        right = Math.min(right, stripBounds.right);
        top = Math.max(top, stripBounds.top);
        bottom = Math.min(bottom, stripBounds.bottom);
      }
      if (right <= left || bottom <= top) continue;
      const minHalfSize = clipped ? 0 : 2.5;
      const box = [
        (left + right) * .5 / unit,
        ((top + bottom) * .5 + window.scrollY) / unit,
        Math.max(minHalfSize, (right - left) * .5) / unit,
        Math.max(minHalfSize, (bottom - top) * .5) / unit,
      ];
      if (!element.hasAttribute("data-emitter")) {
        blockers.push(box);
        if (element.dataset.reflector) reflectors.push({ box, color: materials[element.dataset.reflector] });
      } else {
        fixtures.push({ shape: box, color: palette[element.dataset.emitter], kind: 0 });
      }
    }
    flock?.layout(unit, blockers, opticsMode === "fog" ? [] : panes, stencilProjector ? undefined : glyphSample);

    if (!initializedPosition) {
      const bounds = chamber?.getBoundingClientRect();
      const center = bounds ? bounds.top + bounds.height * .61 : -1;
      if (bounds && center >= height * .12 && center <= height * .88) {
        light[0] = (bounds.left + bounds.width * .43) / width;
        light[1] = center / height;
      } else if (projectorEnabled && opening.top >= 0 && opening.top < height * .7) {
        light[0] = (aperture[0] - aperture[2] * 1.2) * unit / width;
        light[1] = Math.min(.94, (aperture[1] * unit - window.scrollY) / height);
      } else {
        light[0] = .82;
        light[1] = .64;
      }
      [destination[0], destination[1]] = light;
      syncSliders();
      initializedPosition = true;
    }

    sceneData = {
      unit, screenSize: [width / unit, height / unit], lightingSize,
      sceneSize: [width / unit, sceneHeight / unit], height, sceneHeight, scrollMargin,
      blockers, fixtures, reflectors, opticsBox, panes, apertureLayout, glyphSample, stencilProjector, causticHero,
      geometry: {
        ...study?.uniforms,
        causticBounds: ["4f", ...causticBounds],
        beamWhite: ["3f", ...projectorColor],
        "absorption[0]": ["3fv", new Float32Array(glassAbsorption.flat())],
        "glassTint[0]": ["3fv", new Float32Array(glassTint.flat())],
        floorColor: ["3f", ...(colorStudy?.floor ?? [.024, .033, .052])],
        wallColor: ["3f", ...(colorStudy?.floor.map(channel => channel + .044) ?? [.065, .085, .114])],
        lightingTint: ["3f", ...(colorStudy ? [.77, .77, .77] : [.69, .72, .91])],
        prismEnabled: ["1i", Number(Boolean(colorStudy?.prism))],
        apertureLayout: ["1i", Number(apertureLayout)],
        projectorEnabled: ["1i", Number(projectorEnabled)],
        heroMode: ["1i", heroStudy?.mode ?? 0],
        glyphField: ["1i", 4],
        glyphBounds: ["4f", ...nameBounds],
        glyphTexel: ["1f", glyphTexel],
        "blockers[0]": ["4fv", new Float32Array(blockers.flat())],
        blockerCount: ["1i", blockers.length],
        "reflectors[0]": ["4fv", new Float32Array(reflectors.flatMap(({ box }) => box))],
        "glassPanes[0]": ["4fv", new Float32Array(panes.flatMap(({ box }) => box))],
        "glassAngles[0]": ["1fv", new Float32Array(panes.map(({ angle }) => angle))],
        glassCount: ["1i", panes.length],
        opticsArea: ["4f", ...opticsBox],
        aperture: ["4f", ...aperture],
        nameBounds: ["4f", ...nameBounds],
      },
    };
    titleGeometryCache = new WeakMap();
  }
  function measureTitle(title, unit) {
    const rect = title.getBoundingClientRect();
    const canvasScale = .5;
    glyphCanvas.width = Math.max(1, Math.ceil(rect.width * canvasScale) + 4);
    glyphCanvas.height = Math.max(1, Math.ceil(rect.height * canvasScale) + 4);
    const style = getComputedStyle(title);
    ink.scale(canvasScale, canvasScale);
    ink.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    ink.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
    const range = document.createRange();
    for (const node of title.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      for (const word of node.data.matchAll(/\S+/g)) {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const wordRect = range.getBoundingClientRect();
        if (!wordRect.width) continue;
        const metrics = ink.measureText(word[0]);
        const ascent = metrics.fontBoundingBoxAscent ?? parseFloat(style.fontSize) * .8;
        const descent = metrics.fontBoundingBoxDescent ?? parseFloat(style.fontSize) * .2;
        const baseline = wordRect.top - rect.top + (wordRect.height + ascent - descent) / 2;
        ink.fillText(word[0], wordRect.left - rect.left + 2, baseline + 2, wordRect.width);
      }
    }
    const { width, height } = glyphCanvas;
    const mask = ink.getImageData(0, 0, width, height).data;
    const samples = [];
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (mask[(y * width + x) * 4 + 3] > 150) samples.push([x, y]);
      }
    }
    if (!samples.length) return { titleSampleCount: ["1i", 0] };
    const top = rect.top + window.scrollY;
    const taps = new Float32Array(maxTitleSamples * 2);
    for (let i = 0; i < maxTitleSamples; i++) {
      const [x, y] = samples[Math.floor((i + .5) * samples.length / maxTitleSamples)];
      taps[2 * i] = (rect.left + x / canvasScale - 2) / unit;
      taps[2 * i + 1] = (top + y / canvasScale - 2) / unit;
    }
    return {
      titleSampleCount: ["1i", maxTitleSamples],
      titleBounds: ["4f", (rect.left + rect.width * .5) / unit, (top + rect.height * .5) / unit,
        rect.width * .5 / unit, rect.height * .5 / unit],
      titleColor: ["3f", ...palette[title.dataset.lightText]],
      "titleSamples[0]": ["2fv", taps],
    };
  }

  function blocked(from, to, blockers) {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const left = Math.min(from[0], to[0]);
    const right = Math.max(from[0], to[0]);
    const top = Math.min(from[1], to[1]);
    const bottom = Math.max(from[1], to[1]);
    for (const [x, y, halfWidth, halfHeight] of blockers) {
      if (right < x - halfWidth || left > x + halfWidth || bottom < y - halfHeight || top > y + halfHeight) continue;
      const entranceX = dx ? (x - Math.sign(dx) * halfWidth - from[0]) / dx : -Infinity;
      const exitX = dx ? (x + Math.sign(dx) * halfWidth - from[0]) / dx : Infinity;
      const entranceY = dy ? (y - Math.sign(dy) * halfHeight - from[1]) / dy : -Infinity;
      const exitY = dy ? (y + Math.sign(dy) * halfHeight - from[1]) / dy : Infinity;
      if (Math.max(0, entranceX, entranceY) <= Math.min(1, exitX, exitY)) return true;
    }
    return false;
  }

  function wallClearance(point) {
    let distance = sceneData.glyphSample?.(...point) ?? Infinity;
    for (const [x, y, w, h] of sceneData.blockers) {
      const dx = Math.abs(point[0] - x) - w;
      const dy = Math.abs(point[1] - y) - h;
      distance = Math.min(distance, Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(0, Math.max(dx, dy)));
    }
    return distance;
  }

  function glassFilter(from, to, distance) {
    const attenuation = [1, 1, 1];
    const { opticsBox, panes } = sceneData;
    if (opticsMode === "fog") return attenuation;
    for (const [i, { box: [x, y, w, h], angle }] of panes.entries()) {
      const reach = Math.hypot(w,h);
      if (Math.min(from[0],to[0]) > x+reach || Math.max(from[0],to[0]) < x-reach ||
          Math.min(from[1],to[1]) > y+reach || Math.max(from[1],to[1]) < y-reach) continue;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const local = ([px, py]) => [(px - x) * cos + (py - y) * sin, (py - y) * cos - (px - x) * sin];
      const a = local(from);
      const b = local(to);
      let begin = 0;
      let end = 1;
      for (const [axis, extent] of [w, h].entries()) {
        const delta = b[axis] - a[axis];
        if (Math.abs(delta) < 1e-9) {
          if (Math.abs(a[axis]) > extent) end = 0;
          continue;
        }
        const near = (-extent - a[axis]) / delta;
        const far = (extent - a[axis]) / delta;
        begin = Math.max(begin, Math.min(near, far));
        end = Math.min(end, Math.max(near, far));
      }
      const thickness = Math.max(0, end - begin) * distance * 1.06 / opticsBox[2];
      for (let channel = 0; channel < 3; channel++) {
        attenuation[channel] *= Math.exp(-thickness * glassAbsorption[i][channel]);
      }
    }
    return attenuation;
  }

  function reflectance(direct, pointLights) {
    if (!bounceEnabled) return null;
    const samples = new Float32Array(reflectorSamples * maxReflectors * 4);
    const sources = direct.map(({ shape, color, kind }) => ({ x: shape[0], y: shape[1], color, power: kind === 1 ? .19 : 1 }));
    for (const { disk: [x, y, radius, intensity], color, falloffScale } of pointLights) {
      if (radius <= 0 || intensity <= 0) continue;
      for (const offset of [-.72, 0, .72]) {
        sources.push({ x: x + offset * radius, y, color, power: .43 * intensity, falloffScale });
      }
    }

    for (const [row, { box: [x, y, w, h], color }] of sceneData.reflectors.entries()) {
      for (let sample = 0; sample < reflectorSamples; sample++) {
        const point = [x + w * (2 * sample / (reflectorSamples - 1) - 1), y - h - .00025];
        const index = (row * reflectorSamples + sample) * 4;
        for (const source of sources) {
          const facing = point[1] - source.y;
          if (facing <= .002) continue;
          const distance = Math.hypot(point[0] - source.x, facing);
          const falloffDistance = distance * (source.falloffScale ?? 1);
          if (falloffDistance > .72 || blocked(point, [source.x, source.y], sceneData.blockers)) continue;
          const gain = source.power * facing / distance / (1 + (falloffDistance / .16) ** 2);
          const filter = glassFilter(point, [source.x, source.y], distance);
          for (let channel = 0; channel < 3; channel++) {
            samples[index + channel] += color[channel] * source.color[channel] * gain * filter[channel];
          }
        }
        for (let channel = 0; channel < 3; channel++) {
          const energy = samples[index + channel];
          samples[index + channel] = energy / (1 + energy);
        }
      }
    }
    return samples;
  }

  function emittersFor(scroll, height) {
    return sceneData.fixtures.filter(({ shape }) => shape[1] >= scroll - .92 && shape[1] <= scroll + height + .92);
  }

  function pointLightRadius(x, y) {
    return Math.max(0, Math.min(.019, wallClearance([x, y]) - .00025));
  }

  function pointLightsFor(scroll) {
    const { unit, screenSize: [width, height] } = sceneData;
    const x = light[0] * width;
    const y = scroll + light[1] * height;
    const placed = [];
    let nearest = Infinity;
    for (const pin of pins) {
      const px = pin.x * width;
      const py = pin.y / unit;
      if (py < scroll - .72 || py > scroll + height + .72) continue;
      const radius = pointLightRadius(px, py);
      if (radius <= 0) continue;
      placed.push({ disk: [px, py, radius, 1], color: pin.color });
      nearest = Math.min(nearest, Math.hypot(px - x, py - y));
    }
    // Hand the light off to its pinned copy when the two positions coincide.
    const separation = Math.min(1, Math.max(0, (nearest - .006) / .044));
    const intensity = separation * separation * (3 - 2 * separation);
    return [{ disk: [x, y, pointLightRadius(x, y), intensity], color: lightColor }, ...placed];
  }

  function advanceLight(time, screenSize, unit) {
    const dx = destination[0] - light[0];
    const dy = destination[1] - light[1];
    if (reducedMotion.matches || Math.hypot(dx * screenSize[0], dy * screenSize[1]) * unit <= .75) {
      [light[0], light[1]] = destination;
      previousMotionTime = undefined;
      return false;
    }
    const elapsed = previousMotionTime === undefined ? 16 : Math.min(65, time - previousMotionTime);
    previousMotionTime = time;
    const amount = 1 - Math.exp(-elapsed / 46);
    light[0] += dx * amount;
    light[1] += dy * amount;
    return true;
  }

  function render(time) {
    frame = 0;
    if (!pipeline) return;
    if (needsLayout) layout();
    const { unit, screenSize, sceneSize, height, sceneHeight, scrollMargin, lightingSize, geometry, opticsBox, apertureLayout, stencilProjector, causticHero } = sceneData;
    const viewTop = Math.max(0, window.scrollY);
    const scroll = viewTop / unit;
    const fog = opticsMode === "glass" ? 0 : Number(fogInput.value) / 100;
    const opticsVisible = opticsBox[1] + opticsBox[3] * 1.7 >= scroll && opticsBox[1] - opticsBox[3] * 1.2 <= scroll + screenSize[1];
    const animate = !stencilProjector && !causticHero && opticalPlaying && !document.hidden && opticsVisible && (beamSweep > 0 || fog > 0 || !manualBeam);
    const causticVisible = causticHero && !document.hidden &&
      opticsBox[1] + opticsBox[3] >= scroll && opticsBox[1] - opticsBox[3] <= scroll + screenSize[1];
    const causticMoving = causticVisible && opticalPlaying && !reducedMotion.matches &&
      time - (causticStarted ?? time) < causticDuration;
    const flockMoving = flockEnabled && opticalPlaying && !reducedMotion.matches && !document.hidden;
    const animating = animate || flockMoving || causticMoving;
    if (!fieldDirty && animating && renderTime !== undefined && time - renderTime < 31) {
      schedule(true);
      return;
    }
    renderTime = animating ? time : undefined;
    if (animate && opticalFrame !== undefined) opticalTime += Math.min(.12, (time - opticalFrame) / 1000);
    opticalFrame = animate ? time : undefined;
    if (causticVisible) {
      if (!opticalPlaying || reducedMotion.matches) causticStarted = time - causticDuration;
      causticStarted ??= time;
      const progress = Math.max(0, Math.min(1, (time - causticStarted) / causticDuration));
      const eased = progress * progress * (3 - 2 * progress);
      const focus = Math.round((.34 + .66 * eased) * 256) / 256;
      causticLens ??= createCausticHero();
      pipeline.updateCaustic(causticLens, focus);
    }
    const refined = quality.value === "refined";
    const moving = advanceLight(time, screenSize, unit);
    const primaryPointLights = pointLightsFor(scroll);
    const flockGroups = flockEnabled
      ? flock.update(time, scroll, screenSize[1], flockMoving, pointLightReach, apertureLayout)
      : [];
    const flockLights = flockGroups.map(({ x, y, color, intensity = 1 }) => ({
      disk: [x, y, apertureLayout ? 0 : pointLightRadius(x, y), intensity], color, falloffScale: boidFalloffScale,
    }));
    let boidMembers;
    if (apertureLayout && flockGroups.length > 0) {
      boidMembers = new Float32Array(flockGroups.length * boidTextureWidth * 4);
      for (const [row, group] of flockGroups.entries()) {
        const start = row * boidTextureWidth * 4;
        boidMembers[start + maxBoidMembers * 8] = group.extent;
        for (const [column, { x, y, color, energy }] of group.members.entries()) {
          boidMembers.set([x, y, pointLightRadius(x, y), energy], start + column * 4);
          boidMembers.set(color, start + (maxBoidMembers + column) * 4);
        }
      }
    }
    const pointLights = [...primaryPointLights, ...flockLights];
    // Update direct light immediately and refresh the more expensive diffuse bounce on its own cadence.
    const refreshBounce = bounceEnabled && (moving || pointerBounceDirty || (flockMoving && flockLights.length > 0));
    const rebuild = fieldDirty || (refreshBounce && time - lastBounceUpdate >= 150);
    let reflected = null;
    if (rebuild) {
      const emitters = emittersFor(scroll, screenSize[1]);
      const bounceLights = boidMembers ? [...primaryPointLights, ...flockGroups.flatMap((group, row) =>
        group.members.map(({ x, y, energy, color }, column) => ({
          disk: [x, y, boidMembers[(row * boidTextureWidth + column) * 4 + 2], energy],
          color, falloffScale: boidFalloffScale,
        })))] : pointLights;
      reflected = reflectance(emitters, bounceLights);
      lastBounceUpdate = time;
      pointerBounceDirty = moving;
      const fieldHeight = screenSize[1] + .58;
      // Keep the coarse grid fixed in document space as the viewport scrolls.
      const coarseStep = fieldHeight / 6;
      const origin = refined ? Math.floor((scroll - .22) / coarseStep) * coarseStep : scroll - .29;
      environment = {
        ...geometry,
        "emitters[0]": ["4fv", new Float32Array(emitters.length ? emitters.flatMap(({ shape }) => shape) : [0, 0, 0, 0])],
        "emitterColors[0]": ["4fv", new Float32Array(emitters.length ? emitters.flatMap(({ color, kind }) => [...color, kind]) : [0, 0, 0, 0])],
        emitterCount: ["1i", emitters.length],
        reflectorCount: ["1i", reflected ? sceneData.reflectors.length : 0],
        bounds: ["4f", -.12, origin, screenSize[0] + .24, fieldHeight],
        glassEnabled: ["1i", Number(opticsMode !== "fog")],
        fogDensity: ["1f", fog],
      };
      fieldDirty = false;
    }
    const reveal = Math.max(0, 1 - opticalTime / revealDuration);
    const drift = beamSweep > 0 ? 0 : .051 * Math.sin(opticalTime * .68);
    const aim = manualBeam ? Number(beamAngle.value) / 100 : .62 * reveal ** 2 + drift;
    const sweep = beamSweep * Math.sin((opticalTime - revealDuration) * 2 * Math.PI / beamSweepPeriod);
    const slope = stencilProjector
      ? -.035 - (manualBeam ? aim * .19 : 0)
      : apertureLayout ? -.035 - aim * .13 + sweep * .64 : -.048 - aim * .34 + sweep;
    if (activeTitle && !titleGeometryCache.has(activeTitle)) {
      titleGeometryCache.set(activeTitle, measureTitle(activeTitle, unit));
    }
    const titleLighting = titleGeometryCache.get(activeTitle) ?? { titleSampleCount: ["1i", 0] };
    // Extra coverage lets the browser scroll the last frame with the DOM while
    // the renderer works on the next frame.
    const guard = scrollMargin * .25;
    if (sceneTop < 0 || (sceneTop > 0 && viewTop < sceneTop + guard) || viewTop + height > sceneTop + sceneHeight - guard) {
      sceneTop = Math.max(0, Math.round(viewTop - scrollMargin));
      canvas.style.transform = `translateY(${sceneTop}px)`;
    }
    pipeline({
      ...environment,
      ...titleLighting,
      "pointSources[0]": ["4fv", new Float32Array(pointLights.flatMap(({ disk }) => disk))],
      "pointColors[0]": ["3fv", new Float32Array(pointLights.flatMap(({ color }) => color))],
      pointCount: ["1i", pointLights.length],
      primaryPointCount: ["1i", primaryPointLights.length],
      boidMembers: ["1i", 5],
      clusteredBoids: ["1i", Number(Boolean(boidMembers))],
      beamSlope: ["1f", slope],
      fogPhase: ["1f", stencilProjector ? 0 : opticalTime],
    }, reflected, sceneSize, lightingSize, sceneTop / unit, refined, rebuild, boidMembers);
    canvas.hidden = false;
    document.body.classList.add("radiance-ready");
    if (moving || (pointerBounceDirty && bounceEnabled) || animate || causticMoving || (flockMoving && flockLights.length)) schedule(true);
  }

  function schedule(resolveOnly = false) {
    if (resolveOnly !== true) fieldDirty = true;
    if (pipeline && !frame) frame = requestAnimationFrame(render);
  }

  function reflow() {
    needsLayout = true;
    schedule();
  }

  window.addEventListener("radiance-layout-change", () => {
    colorStudy = window.radianceColorStudy;
    palette = colorStudy?.palette ?? defaultPalette;
    const selected = swatches.find(button => !button.hidden && button.getAttribute("aria-pressed") === "true") ?? swatches[0];
    for (const button of swatches) button.setAttribute("aria-pressed", String(button === selected));
    lightColor = palette[selected.dataset.lightColor];
    if (activeTitle) {
      activeTitle.style.setProperty("--title-glow", (colorStudy?.glow ?? defaultTitleTints)[activeTitle.dataset.lightText]);
    }
    reflow();
  });

  function syncSliders() {
    sliders.forEach((slider, i) => {
      const value = String(Math.round(destination[i] * 100));
      if (slider.value !== value) slider.value = value;
    });
  }

  function setFollowing(value) {
    following = value;
    follow.setAttribute("aria-pressed", String(value));
  }

  function place(x, y) {
    const width = document.documentElement.clientWidth;
    destination[0] = Math.min(.99, Math.max(.01, x / width));
    destination[1] = Math.min(.99, Math.max(.01, y / window.innerHeight));
    syncSliders();
    pointerBounceDirty = true;
    schedule(true);
  }

  function start() {
    try {
      pipeline = createPipeline();
      controls.hidden = false;
      lightTools.hidden = false;
      opticsCaption.hidden = false;
      status.textContent = "";
      activeTitle?.classList.add("lighting-text");
      reflow();
    } catch (error) {
      console.warn(error);
      status.textContent = "Live lighting requires WebGL 2.";
    }
  }

  function updateTitle() {
    const candidate = titleAtPointer ?? titleAtFocus;
    const next = candidate?.hasAttribute("data-aperture-light") && document.body.dataset.layout !== "aperture" ? undefined : candidate;
    if (next === activeTitle) return;
    activeTitle?.classList.remove("lighting-text");
    activeTitle = next;
    if (activeTitle) {
      activeTitle.style.setProperty("--title-glow", (colorStudy?.glow ?? defaultTitleTints)[activeTitle.dataset.lightText]);
      activeTitle.classList.toggle("lighting-text", Boolean(pipeline));
    }
    schedule(true);
  }

  function updatePins() {
    pinStatus.value = pins.length + " of " + maxPins + " pinned";
    pinButton.disabled = pins.length === maxPins;
    clearButton.disabled = pins.length === 0;
    clearLights.disabled = pins.length === 0;
    schedule();
  }

  function pinAt(clientX, clientY) {
    if (!pipeline || !sceneData) return;
    if (pins.length >= maxPins) {
      if (placing) placementStatus.value = "Clear lights to place another pin.";
      return;
    }
    const { unit } = sceneData;
    const x = clientX / document.documentElement.clientWidth;
    const y = clientY + window.scrollY;
    if (wallClearance([clientX / unit, y / unit]) < .001) {
      pinStatus.value = "Pin a light in open space";
      if (placing) placementStatus.value = pinStatus.value;
      return;
    }
    pins.push({ x, y, color: lightColor });
    placementStatus.value = "";
    if (following) {
      place(clientX, clientY);
      [light[0], light[1]] = destination;
      previousMotionTime = undefined;
    }
    updatePins();
  }

  function setPlacement(active) {
    placing = active;
    placementPress = undefined;
    touch = undefined;
    placementToggle.setAttribute("aria-pressed", String(active));
    placementHint.hidden = !active;
    placementStatus.value = "";
    document.body.classList.toggle("placing-light", active);
  }

  function setSplit(percent) {
    splitInput.value = String(percent);
    split = Number(splitInput.value) / 100;
    seam.style.setProperty("--probe-split", splitInput.value + "%");
    schedule();
  }

  function setInspecting(active) {
    inspecting = active;
    inspectButton.setAttribute("aria-pressed", String(active));
    probeControls.hidden = !active;
    seam.hidden = !active;
    schedule();
  }

  function setOpticalMotion(active) {
    opticalPlaying = active;
    opticalFrame = undefined;
    opticsPlay.setAttribute("aria-pressed", String(active));
    opticsPlay.textContent = active ? "Pause motion" : "Play motion";
    schedule();
  }

  let dragStart;
  function aimBeam(event) {
    const box = opticsStage.getBoundingClientRect();
    const angle = dragStart
      ? dragStart.angle + (event.clientX - dragStart.x) * 200 / Math.min(360, box.width)
      : ((event.clientX - box.left) / box.width * 2 - 1) * 100;
    beamAngle.value = String(Math.round(Math.max(-100, Math.min(100, angle))));
    manualBeam = true;
    schedule(true);
  }

  if (reducedMotion.matches) setFollowing(false);
  setOpticalMotion(opticalPlaying);
  start();
  new ResizeObserver(reflow).observe(document.body);
  window.addEventListener("resize", reflow);
  window.addEventListener("scroll", schedule, { passive: true });
  galleryStrip?.addEventListener("scroll", reflow, { passive: true });
  document.body.addEventListener("toggle", reflow, true);
  document.fonts.ready.then(reflow);
  const overControls = event => event.target.closest?.(".light-controls, .light-tools, .probe-seam, .optics-caption, .environment-dialog, a, button, input, select, summary");
  for (const button of opticsModes) button.addEventListener("click", () => {
    opticsMode = button.dataset.mode;
    glassAngle.disabled = opticsMode === "fog";
    fogInput.disabled = opticsMode === "glass";
    for (const option of opticsModes) option.setAttribute("aria-pressed", String(option === button));
    reflow();
  });
  flockToggle?.addEventListener("click", () => {
    flockEnabled = !flockEnabled;
    flockToggle.setAttribute("aria-pressed", String(flockEnabled));
    schedule();
  });
  opticsPlay.addEventListener("click", () => setOpticalMotion(!opticalPlaying));
  reducedMotion.addEventListener("change", event => {
    if (event.matches) opticalTime = Math.max(opticalTime, revealDuration);
    setOpticalMotion(!event.matches);
  });
  document.addEventListener("visibilitychange", () => {
    opticalFrame = undefined;
    if (!document.hidden) schedule(true);
  });
  beamAngle.addEventListener("input", () => { manualBeam = true; schedule(true); });
  glassAngle.addEventListener("input", reflow);
  fogInput.addEventListener("input", schedule);
  shutter.addEventListener("click", () => {
    const inserted = shutter.getAttribute("aria-pressed") === "true";
    shutter.setAttribute("aria-pressed", String(!inserted));
    reflow();
  });
  opticsStage.addEventListener("pointerdown", event => {
    if (placing || !pipeline || !event.isPrimary || event.button !== 0) return;
    if (document.body.dataset.layout === "aperture" && !aimHandle?.contains(event.target)) return;
    if (aimHandle?.contains(event.target)) {
      dragStart = { x: event.clientX, angle: Number(beamAngle.value) };
      aimHandle.focus({ preventScroll: true });
    }
    event.preventDefault();
    aiming = event.pointerId;
    opticsStage.setPointerCapture(aiming);
    if (!dragStart) aimBeam(event);
  });
  opticsStage.addEventListener("pointermove", event => { if (!placing && event.pointerId === aiming) aimBeam(event); });
  opticsStage.addEventListener("lostpointercapture", () => { aiming = undefined; dragStart = undefined; });
  aimHandle?.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    beamAngle.value = String(Number(beamAngle.value) + (event.key === "ArrowLeft" ? -8 : 8));
    manualBeam = true;
    schedule(true);
  });
  window.addEventListener("pointermove", event => {
    if (placementPress?.id === event.pointerId && Math.hypot(event.clientX - placementPress.x, event.clientY - placementPress.y) > 8) {
      placementPress = undefined;
    }
    if (following && event.pointerType === "mouse" && !overControls(event)) {
      place(event.clientX, event.clientY);
    }
  }, { passive: true });
  window.addEventListener("pointerdown", event => {
    if (placing && event.isPrimary) {
      placementPress = sceneData && event.button === 0 && !overControls(event)
        ? { id: event.pointerId, x: event.clientX, y: event.clientY }
        : undefined;
      return;
    }
    if (event.pointerType === "touch") touch = [event.clientX, event.clientY];
  });
  window.addEventListener("pointercancel", event => {
    if (placementPress?.id === event.pointerId) placementPress = undefined;
    touch = undefined;
  });
  window.addEventListener("pointerup", event => {
    if (placementPress?.id === event.pointerId) {
      const { x, y } = placementPress;
      placementPress = undefined;
      if (!overControls(event) && Math.hypot(event.clientX - x, event.clientY - y) <= 8) pinAt(event.clientX, event.clientY);
      return;
    }
    if (!touch || event.pointerType !== "touch") return;
    const [x, y] = touch;
    touch = undefined;
    if (!overControls(event) && Math.hypot(event.clientX - x, event.clientY - y) < 12) {
      place(event.clientX, event.clientY);
    }
  }, { passive: true });

  sliders.forEach((slider, i) => slider.addEventListener("input", () => {
    setFollowing(false);
    destination[i] = Number(slider.value) / 100;
    pointerBounceDirty = true;
    schedule(true);
  }));
  follow.addEventListener("click", () => {
    if (following) {
      [destination[0], destination[1]] = light;
      syncSliders();
    }
    setFollowing(!following);
  });
  for (const title of titles) {
    const target = title.closest("a") ?? title;
    target.addEventListener("pointerenter", () => { titleAtPointer = title; updateTitle(); });
    target.addEventListener("pointerleave", () => { titleAtPointer = undefined; updateTitle(); });
    target.addEventListener("focus", () => { titleAtFocus = title; updateTitle(); });
    target.addEventListener("blur", () => { titleAtFocus = undefined; updateTitle(); });
  }
  for (const swatch of swatches) {
    swatch.addEventListener("click", () => {
      lightColor = palette[swatch.dataset.lightColor];
      for (const button of swatches) button.setAttribute("aria-pressed", String(button === swatch));
      schedule();
    });
  }
  placementToggle.addEventListener("click", () => setPlacement(!placing));
  window.addEventListener("keydown", event => {
    if (placing && event.key === "Escape") setPlacement(false);
  });
  function clearPlacedLights() {
    pins.length = 0;
    placementStatus.value = "";
    updatePins();
  }
  clearLights.addEventListener("click", clearPlacedLights);
  chamber?.addEventListener("click", event => {
    if (!placing) pinAt(event.clientX, event.clientY);
  });
  pinButton.addEventListener("click", () => pinAt(
    light[0] * document.documentElement.clientWidth, light[1] * window.innerHeight,
  ));
  clearButton.addEventListener("click", clearPlacedLights);
  bounceButton.addEventListener("click", () => {
    bounceEnabled = !bounceEnabled;
    bounceButton.setAttribute("aria-pressed", String(bounceEnabled));
    schedule();
  });
  inspectButton.addEventListener("click", () => setInspecting(!inspecting));
  splitInput.addEventListener("input", () => setSplit(splitInput.value));
  probeLevel.addEventListener("change", schedule);
  const moveSeam = event => setSplit(100 * event.clientX / document.documentElement.clientWidth);
  seamHandle.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    seamHandle.setPointerCapture(event.pointerId);
    moveSeam(event);
  });
  seamHandle.addEventListener("pointermove", event => {
    if (seamHandle.hasPointerCapture(event.pointerId)) moveSeam(event);
  });
  quality.addEventListener("change", schedule);
  near.addEventListener("click", () => {
    nearest = !nearest;
    near.setAttribute("aria-pressed", String(nearest));
    probeLevel.disabled = nearest;
    schedule();
  });
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    pipeline = undefined;
    setPlacement(false);
    activeTitle?.classList.remove("lighting-text");
    setInspecting(false);
    canvas.hidden = true;
    controls.hidden = true;
    lightTools.hidden = true;
    opticsCaption.hidden = true;
    document.body.classList.remove("radiance-ready");
    status.textContent = "The lighting renderer is unavailable.";
  });
  canvas.addEventListener("webglcontextrestored", start);
})();
