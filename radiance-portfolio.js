"use strict";

(() => {
  const canvas = document.querySelector("#radiance-page");
  if (!canvas || matchMedia("(forced-colors: active)").matches) return;
  const colorStudy = window.radianceColorStudy;
  const flock = window.createRadianceFlock?.();

  const maxEmitters = 36;
  const maxDividers = 8;
  const maxBlockers = Math.max(24, document.querySelectorAll("[data-baffle], [data-aperture-baffle]").length + 1);
  const maxShadowSpans = 8;
  const maxTitleSamples = 9;
  const maxPins = 5;
  const maxPrimaryLights = maxPins + 1;
  const maxPointLights = maxPrimaryLights + (flock?.maxLights ?? 0);
  const maxBoidMembers = flock?.maxMembers ?? 1;
  const boidTextureWidth = maxBoidMembers * 2 + 1;
  const pointLightReach = .44;
  const dividerLightReach = .28;
  const boidFalloffScale = 1.2;
  const boidLightReach = .34;
  const reflectorSamples = 32;
  const maxReflectors = 3;
  const sceneGlass = document.querySelectorAll("[data-scene-glass]");
  const maxGlassPanes = Math.max(10, sceneGlass.length + 3);
  const cullGlassCol = maxBlockers + 1;
  // Keep row byte stride a multiple of 4 for native R16UI upload alignment.
  const cullTexWidth = (maxBlockers + maxGlassPanes + 3) & ~1;
  const maxBoidSlots = Math.max(1, flock?.maxLights ?? 0) * maxBoidMembers;
  const maxCullRows = maxPrimaryLights + maxBoidSlots;
  const blockerTexBuf = new Float32Array(maxBlockers * 2 * 4);
  const glassTexBuf = new Float32Array(maxGlassPanes * 3 * 4);
  const emitterTexBuf = new Float32Array(maxEmitters * 2 * 4);
  const dividerBoxesBuf = new Float32Array(maxDividers * 4);
  const dividerDispsBuf = new Float32Array(maxDividers * 2);
  const reflectorBuf = new Float32Array(reflectorSamples * maxReflectors * 4);
  const pointSourcesBuf = new Float32Array(maxPointLights * 4);
  const pointColorsBuf = new Float32Array(maxPointLights * 3);
  const boidMembersBuf = new Float32Array(Math.max(1, flock?.maxLights ?? 0) * boidTextureWidth * 4);
  const lightCullBuf = new Uint16Array(maxCullRows * cullTexWidth);
  let glassAbsorption;

  const commonMath = `
float rectangle(vec2 point, vec4 shape) {
  vec2 offset=abs(point-shape.xy)-shape.zw;
  return length(max(offset,0.))+min(max(offset.x,offset.y),0.);
}
vec2 inverseDirection(vec2 delta) {
  return mix(vec2(-1.),vec2(1.),greaterThanEqual(delta,vec2(0.)))
    / max(abs(delta),vec2(1e-7));
}
`;

  const scene = commonMath + `
uniform vec4 bounds;
uniform highp sampler2D blockerData;
uniform int blockerCount;
uniform highp sampler2D emitterData;
uniform int emitterCount;
uniform vec4 reflectors[${maxReflectors}];
uniform int reflectorCount;
uniform sampler2D reflectorLight;

vec2 fieldToWorld(vec2 uv) { return bounds.xy+uv*bounds.zw; }
vec2 worldToField(vec2 point) { return (point-bounds.xy)/bounds.zw; }
vec4 blockerBox(int index) { return texelFetch(blockerData,ivec2(index,0),0); }
vec4 blockerCorners(int index) { return texelFetch(blockerData,ivec2(index,1),0); }
vec4 emitterBox(int index) { return texelFetch(emitterData,ivec2(index,0),0); }
vec4 emitterColor(int index) { return texelFetch(emitterData,ivec2(index,1),0); }

float cornerRadius(vec2 local, vec4 corners) {
  return local.y<0. ? (local.x<0. ? corners.x : corners.y)
                    : (local.x<0. ? corners.w : corners.z);
}
float roundedRectangle(vec2 local, vec2 halfSize, float radius) {
  vec2 offset=abs(local)-halfSize+radius;
  return length(max(offset,0.))+min(max(offset.x,offset.y),0.)-radius;
}
float walls(vec2 point) {
  float distance=4.;
  for(int i=0;i<blockerCount;i++) {
    vec4 wall=blockerBox(i);
    float square=rectangle(point,wall);
    if(square>=distance) continue;
    vec2 local=point-wall.xy;
    float radius=cornerRadius(local,blockerCorners(i));
    distance=min(distance,radius>0. ? roundedRectangle(local,wall.zw,radius) : square);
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
vec4 visibleFixture(vec2 point, out bool drawCore) {
  vec4 nearest=vec4(0.,0.,0.,.11);
  drawCore=false;
  for(int i=0;i<emitterCount;i++) {
    vec4 emitter=emitterColor(i);
    if(emitter.a==1.) continue;
    float distance=rectangle(point,emitterBox(i));
    if(distance<nearest.a) {
      nearest=vec4(emitter.rgb,distance);
      drawCore=emitter.a==0.;
    }
  }
  return nearest;
}
`;


  const segmentQueries = `
float boxHit(vec2 start, vec2 inverse, vec4 bounds) {
  vec2 center=(bounds.xy-start)*inverse;
  vec2 radius=bounds.zw*abs(inverse);
  vec2 lower=center-radius;
  vec2 upper=center+radius;
  float first=max(0.,max(lower.x,lower.y));
  return first<=min(upper.x,upper.y) ? first : 2.;
}
float firstWall(vec2 start, vec2 delta, vec2 inverse) {
  float first=1.;
  for(int i=0;i<blockerCount;i++) {
    vec4 wall=blockerBox(i);
    float entry=boxHit(start,inverse,wall);
    if(entry>=first) continue;
    vec2 local=start+entry*delta-wall.xy;
    float radius=cornerRadius(local,blockerCorners(i));
    vec2 corner=abs(local)-wall.zw+radius;
    float gap=dot(corner,corner)-radius*radius;
    if(radius>0. && all(greaterThan(corner,vec2(0.))) && gap>0.) {
      // The box entry is in a cut corner. Intersect that quarter-circle.
      float along=dot(sign(local)*corner,delta);
      float discriminant=along*along-dot(delta,delta)*gap;
      if(along>=0. || discriminant<0.) continue;
      entry+=gap/(-along+sqrt(discriminant));
    }
    first=min(first,entry);
  }
  return first;
}
`;

  const glassHeader = `
uniform highp sampler2D glassData;
uniform int glassCount;
uniform bool glassEnabled;
uniform vec4 opticsArea;
uniform float fogDensity;

vec4 glassBox(int index) { return texelFetch(glassData,ivec2(index,0),0); }
vec4 glassOptical(int index) { return texelFetch(glassData,ivec2(index,1),0); }
vec3 glassColor(int index) { return texelFetch(glassData,ivec2(index,2),0).rgb; }
mat2 paneAxes(int index) {
  float angle=glassOptical(index).w;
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
`;

  const glassRay = `
vec3 throughGlass(vec2 start, vec2 delta, float limit) {
  if(!glassEnabled || limit<=0.) return vec3(1.);
  vec2 end=start+delta*limit;
  vec2 low=min(start,end), high=max(start,end);
  vec3 extinction=vec3(0.);
  for(int i=0;i<glassCount;i++) {
    vec4 pane=glassBox(i);
    float reach=length(pane.zw);
    if(any(lessThan(high,pane.xy-reach)) || any(greaterThan(low,pane.xy+reach))) continue;
    mat2 axes=paneAxes(i);
    float thickness=lengthInside(axes*(start-pane.xy),axes*delta,pane.zw,limit);
    if(thickness<=0.) continue;
    extinction+=thickness*glassOptical(i).rgb;
  }
  return exp(-extinction*(1.06/opticsArea.z));
}
vec3 transportThrough(vec2 start, vec2 delta, float limit) {
  return throughGlass(start,delta,limit)*exp(-fogDensity*.29*length(delta)*limit);
}
`;

  const glassBoid = (culled = false) => `
vec3 throughGlassBoid(vec2 start, vec2 delta, vec3 color) {
  if(!glassEnabled) return color;
  float len=length(delta);
  vec2 perp=len>1e-5 ? vec2(-delta.y,delta.x)/len : vec2(0.);
  float spread=min(.009,len*.022);
  vec2 end=start+delta;
  vec2 low=min(start,end), high=max(start,end);
  vec3 extinction=vec3(0.);
  vec3 weightedTint=vec3(0.);
  vec3 thickRGB=vec3(0.);
  ${culled ? `for(int gi=0;gi<glassCullCount;gi++) {
    int i=int(texelFetch(lightCull,ivec2(${cullGlassCol + 1}+gi,cullRow),0).r);` : `for(int i=0;i<glassCount;i++) {`}
    vec4 pane=glassBox(i);
    float reach=length(pane.zw)+spread;
    if(any(lessThan(high,pane.xy-reach)) || any(greaterThan(low,pane.xy+reach))) continue;
    mat2 axes=paneAxes(i);
    vec2 localStart=axes*(start-pane.xy);
    vec2 localDelta=axes*delta;
    vec2 localPerp=axes*perp*spread;
    vec2 inv=inverseDirection(localDelta);
    vec2 rad=pane.zw*abs(inv);
    vec2 cR=-(localStart+localPerp)*inv;
    vec2 cG=-localStart*inv;
    vec2 cB=-(localStart-localPerp)*inv;
    float tR=max(0.,min(1.,min(cR.x+rad.x,cR.y+rad.y))-max(0.,max(cR.x-rad.x,cR.y-rad.y)))*len;
    float tG=max(0.,min(1.,min(cG.x+rad.x,cG.y+rad.y))-max(0.,max(cG.x-rad.x,cG.y-rad.y)))*len;
    float tB=max(0.,min(1.,min(cB.x+rad.x,cB.y+rad.y))-max(0.,max(cB.x-rad.x,cB.y-rad.y)))*len;
    float tSum=tR+tG+tB;
    if(tSum<=0.) continue;
    extinction+=vec3(tR,tG,tB)*glassOptical(i).rgb;
    weightedTint+=tSum*glassColor(i);
    thickRGB+=vec3(tR,tG,tB);
  }
  float totalThick=thickRGB.r+thickRGB.g+thickRGB.b;
  if(totalThick<=0.) return color;
  vec3 transmitted=color*exp(-extinction*(1.06/opticsArea.z));
  // Bright optical stained-glass transmission with per-channel RGB edge dispersion for boids.
  vec3 avgTint=weightedTint/totalThick;
  float lum=dot(color,vec3(.299,.587,.114));
  float peak=max(color.r,max(color.g,color.b));
  vec3 depthRGB=1.-exp(-thickRGB*(14./opticsArea.z));
  vec3 featherRGB=depthRGB*depthRGB*(3.-2.*depthRGB);
  vec3 glassBeam=avgTint*(1.05*lum+.92*peak)*featherRGB;
  return max(transmitted,glassBeam);
}
`;

  const optics = glassHeader + glassRay + glassBoid(false);

  const edgeProjection = `
const float shadowNear=.00001;
void projectEdge(inout vec2 span, vec2 a, vec2 b, float depth) {
  vec2 low=a.y<b.y ? a : b, high=a.y<b.y ? b : a;
  if(high.y<shadowNear || low.y>depth) return;
  // Perspective along a clipped edge is monotonic. Its two endpoints give
  // the exact projected interval, including edges crossing the light plane.
  vec2 y=vec2(low.y,high.y);
  vec2 clipped=clamp(y,shadowNear,depth);
  vec2 x=vec2(low.x,high.x)+(clipped-y)*((high.x-low.x)/max(high.y-low.y,1e-20));
  vec2 p=x*(depth/clipped);
  span=vec2(min(span.x,min(p.x,p.y)),max(span.y,max(p.x,p.y)));
}
`;

  const shadowIntervals = edgeProjection + `
vec2 roundedVertex(vec4 wall, vec4 corners, int vertexIndex) {
  int corner=vertexIndex/3;
  int sampleIndex=vertexIndex%3;
  vec2 sign=vec2((corner^(corner>>1))&1,corner>>1)*2.-1.;
  vec2 first=corner%2==0 ? vec2(sign.x,0.) : vec2(0.,sign.y);
  vec2 last=sign-first;
  vec2 arc=sampleIndex==0 ? first : sampleIndex==1 ? sign*.70710678 : last;
  float r=corner==0 ? corners.x : corner==1 ? corners.y : corner==2 ? corners.z : corners.w;
  return wall.xy+sign*(wall.zw-r)+arc*r;
}
uniform int cornerSteps;
vec2 projectedBlocker(vec2 world, vec4 wall, vec4 corners, vec2 tangent, vec2 normal, float depth) {
  vec2 span=vec2(1e6,-1e6);
  mat2 toLocal=transpose(mat2(tangent,normal));
  // Rounded corners use three samples per arc. Square corners need one.
  int stride=any(greaterThan(corners,vec4(0.))) ? 1 : 3;
  vec2 previous=toLocal*(roundedVertex(wall,corners,12-stride)-world);
  for(int i=0;i<cornerSteps;i+=stride) {
    vec2 next=toLocal*(roundedVertex(wall,corners,i)-world);
    projectEdge(span,previous,next,depth);
    previous=next;
  }
  return span;
}

void insertShadow(inout vec2 intervals[${maxShadowSpans}], inout int count, vec2 span) {
  if(count>=${maxShadowSpans}) return;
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
vec3 readLighting(vec3 value) {
  return packedLighting ? value*value*packedRange : value;
}
`;

  const cascadeShader = (packed, refinedOnly = false) => `#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 radianceOut;
${packed ? "" : "layout(location=1) out vec4 transmissionOut;"}
` + scene + segmentQueries + glassHeader + glassRay + sampleField + lightingStorage + `
uniform highp sampler2D parent;
${packed ? `
// Three UNORM8 transmission channels fit exactly in the 24-bit significand
// of an RGBA32F texel's alpha. RGB stays available for linear radiance.
vec3 unpackTransmission(float alpha) {
  uint bits=uint(alpha);
  return vec3(uvec3(bits,bits>>8,bits>>16)&255u)/255.;
}
vec3 parentThrough(ivec2 cell) {
  return unpackTransmission(texelFetch(parent,cell,0).a);
}
${refinedOnly ? "" : `vec3 probeThrough(ivec2 grid,int directions,vec2 uv,int ray) {
  vec2 p=clamp(uv*vec2(grid)-.5,vec2(0),vec2(grid-1));
  ivec2 a=ivec2(p), b=min(a+1,grid-1);
  vec2 f=fract(p);
  int x0=a.x*directions+ray, x1=b.x*directions+ray;
  return mix(mix(parentThrough(ivec2(x0,a.y)),parentThrough(ivec2(x1,a.y)),f.x),
             mix(parentThrough(ivec2(x0,b.y)),parentThrough(ivec2(x1,b.y)),f.x),f.y);
}`}` : `
uniform sampler2D parentTransmission;
vec3 parentThrough(ivec2 cell) { return texelFetch(parentTransmission,cell,0).rgb; }
vec3 probeThrough(ivec2 grid,int directions,vec2 uv,int ray) {
  return probe(parentTransmission,grid,directions,uv,ray).rgb;
}`}
uniform sampler2D prevScene;
uniform vec4 prevSceneBounds;
uniform vec3 floorColor;
uniform bool hasPrevBounce;
uniform bool multiBounce;
uniform ivec2 grid;
uniform ivec2 parentGrid;
uniform vec2 interval;
uniform int directions;
uniform int bridgeTaps;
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
  float stopAt=firstWall(start,delta,inverse);
  float emissiveAt=stopAt;
  vec3 energy=vec3(0.);
  for(int i=0;i<emitterCount;i++) {
    vec4 em=emitterColor(i);
    if(em.a==2.) continue;
    float hit=boxHit(start,inverse,emitterBox(i));
    if(hit<emissiveAt) { emissiveAt=hit; energy=em.rgb; }
  }
  if(delta.y>1e-6 && stopAt<1.) {
    vec2 hitPoint=start+delta*stopAt;
    for(int i=0;i<reflectorCount;i++) {
      vec4 panel=reflectors[i];
      if(abs(hitPoint.y-(panel.y-panel.w))>.00002 || abs(hitPoint.x-panel.x)>panel.z) continue;
      if(stopAt<=emissiveAt) energy=reflectedColor(i,panel,hitPoint.x);
    }
  }
  if(hasPrevBounce && multiBounce && stopAt<1. && stopAt<=emissiveAt && dot(energy,vec3(1.))<=0.) {
    float segLen=max(length(delta),.001);
    vec2 hitPoint=start+delta*max(0.,stopAt-.0045/segLen);
    vec2 prevUV=(hitPoint-prevSceneBounds.xy)/prevSceneBounds.zw;
    if(all(greaterThan(prevUV,vec2(.01))) && all(lessThan(prevUV,vec2(.99)))) {
      vec3 prevCol=readLighting(textureLod(prevScene,vec2(prevUV.x,1.-prevUV.y),0.).rgb);
      vec3 bounced=max(prevCol-floorColor*1.45,vec3(0.))*.44;
      energy=min(bounced,vec3(.92));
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
  bool bridge=${refinedOnly ? "mergeParent" : "mergeParent && refinedMerge"};
  int tapCount=bridge ? bridgeTaps : 1;
  for(int tapIdx=0;tapIdx<tapCount;tapIdx++) {
    vec2 endpoint=end;
    float weight=1.;
    ivec2 cell=ivec2(0);
    if(bridge) {
      int parentRay=ray*4+(tapIdx>>2);
      float parentAngle=(float(parentRay)+.5)*tau/float(parentDirections);
      vec2 childDirection=vec2(cos(parentAngle),sin(parentAngle));
      vec2 shifted=worldToField(end-childDirection*interval.y);
      vec2 pos=clamp(shifted*vec2(parentGrid)-.5,vec2(0.),vec2(parentGrid-1));
      ivec2 offset=ivec2(tapIdx&1,(tapIdx>>1)&1);
      vec2 w=mix(1.-fract(pos),fract(pos),vec2(offset));
      if(w.x*w.y<.0001) continue;
      weight=w.x*w.y*.25;
      ivec2 tap=min(ivec2(pos)+offset,parentGrid-1);
      endpoint=fieldToWorld((vec2(tap)+.5)/vec2(parentGrid))+childDirection*interval.y;
      cell=ivec2(tap.x*parentDirections+parentRay,tap.y);
    }
    Interval local=traceSegment(start,endpoint);
    if(bridge) {
      local.radiance+=local.transmission*texelFetch(parent,cell,0).rgb;
      local.transmission*=parentThrough(cell);
    }
    merged.radiance+=local.radiance*weight;
    merged.transmission+=local.transmission*weight;
  }
  ${refinedOnly ? "" : `if(mergeParent && !refinedMerge && any(greaterThan(merged.transmission,vec3(0.)))) {
      vec3 incoming=vec3(0.), beyond=vec3(0.);
      for(int child=0;child<4;child++) {
        int index=ray*4+child;
        float angle=(float(index)+.5)*tau/float(parentDirections);
        vec2 aligned=worldToField(end-vec2(cos(angle),sin(angle))*interval.y);
        incoming+=probe(parent,parentGrid,parentDirections,aligned,index).rgb;
        beyond+=probeThrough(parentGrid,parentDirections,aligned,index);
      }
      merged.radiance+=merged.transmission*incoming*.25;
      merged.transmission*=beyond*.25;
  }`}
  ${packed ? `
  uvec3 t=uvec3(round(clamp(merged.transmission,0.,1.)*255.));
  vec3 energy=${refinedOnly ? "merged.radiance" : "refinedMerge ? merged.radiance : round(clamp(merged.radiance,0.,1.)*255.)/255."};
  radianceOut=vec4(energy,float(t.r|(t.g<<8)|(t.b<<16)));` : `
  radianceOut=vec4(merged.radiance,1.);
  transmissionOut=vec4(merged.transmission,1.);`}
}
`;

  const integrate = precision + scene + `
uniform sampler2D field;
uniform ivec2 grid;
void main() {
  ivec2 cell=ivec2(gl_FragCoord.xy);
  vec3 irradiance=vec3(0.);
  for (int ray=0;ray<8;ray++) irradiance+=texelFetch(field,ivec2(cell.x*8+ray,cell.y),0).rgb;
  vec2 world=fieldToWorld((vec2(cell)+.5)/vec2(grid));
  color=vec4(irradiance*.125,float(walls(world)>0.));
}
`;

  const shadeInputs = `
uniform sampler2D field;
uniform vec2 raster;
uniform vec2 screenSize;
uniform ivec2 baseGrid;
uniform float scrollOffset;
uniform bool refined;
uniform bool showProbes;
uniform ivec2 debugGrid;
uniform int debugDirections;
uniform vec2 debugInterval;
uniform bool debugBounce;
uniform float splitPosition;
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

`;

  const diskMath = `
float diskIntegral(float x) {
  return asin(x)+x*sqrt(max(0.,1.-x*x));
}
float diskCoverage(vec2 span) {
  vec2 s=clamp(span,-1.,1.);
  return s.y>s.x ? clamp((diskIntegral(s.y)-diskIntegral(s.x))*.3183098862,0.,1.) : 0.;
}
`;

  const diskGlassDirect = (standalone = false, culled = false) => `
vec2 projectedPane(vec2 world, vec4 pane, mat2 toWorldPane, vec2 tangent, vec2 normal, float depth) {
  mat2 axes=transpose(toWorldPane);
  ${standalone ? `vec2 local=axes*(world-pane.xy);
  mat2 toLocal=transpose(mat2(axes*tangent,axes*normal));
  vec2 c0=toLocal*(vec2(-pane.z,-pane.w)-local);
  vec2 c1=toLocal*(vec2( pane.z,-pane.w)-local);
  vec2 c2=toLocal*(vec2( pane.z, pane.w)-local);
  vec2 c3=toLocal*(vec2(-pane.z, pane.w)-local);
  vec2 span=vec2(1e6,-1e6);
  projectEdge(span,c3,c0,depth);
  projectEdge(span,c0,c1,depth);
  projectEdge(span,c1,c2,depth);
  projectEdge(span,c2,c3,depth);
  return span;` : `return projectedBlocker(axes*(world-pane.xy),vec4(0.,0.,pane.zw),vec4(0.),axes*tangent,axes*normal,depth);`}
}
vec3 throughGlassDirect(vec2 start, vec2 delta, float lampRadius) {
  if(!glassEnabled) return vec3(1.);
  float len=length(delta);
  if(len<1e-5) return vec3(1.);
  vec3 transmission=vec3(1.);
  vec2 normal=delta/len;
  vec2 tangent=vec2(-normal.y,normal.x);
  float diskR=max(lampRadius,.004);
  vec2 end=start+delta;
  vec2 low=min(start,end-abs(tangent)*diskR*1.25);
  vec2 high=max(start,end+abs(tangent)*diskR*1.25);
  float scale=1.06/opticsArea.z;
  ${culled ? `for(int gi=0;gi<glassCullCount;gi++) {
    int i=int(texelFetch(lightCull,ivec2(${cullGlassCol + 1}+gi,cullRow),0).r);` : `for(int i=0;i<glassCount;i++) {`}
    vec4 pane=glassBox(i);
    float reach=length(pane.zw)+diskR*1.25;
    if(any(lessThan(high,pane.xy-reach)) || any(greaterThan(low,pane.xy+reach))) continue;
    mat2 axes=paneAxes(i);
    vec2 localStart=axes*(start-pane.xy);
    vec2 localDelta=axes*delta;
    vec2 localLamp=localStart+localDelta;
    float startPaneDist=rectangle(localStart,vec4(0.,0.,pane.zw));
    float lampPaneDist=rectangle(localLamp,vec4(0.,0.,pane.zw));
    // Shrink the effective disk radius as the light approaches a pane so the disk never penetrates it,
    // and smoothly converge onto single-ray transmission so there is no pop at contact or overlap.
    float effR=min(diskR,max(0.,lampPaneDist-.0006));
    float analyticW=smoothstep(.0004,.0022,effR)*smoothstep(.0002,.002,startPaneDist);
    vec3 absRGB=glassOptical(i).rgb;
    vec3 rayTrans=vec3(1.);
    if(analyticW<1.) {
      float rayThick=lengthInside(localStart,localDelta,pane.zw,1.);
      if(rayThick>0.) rayTrans=exp(-rayThick*absRGB*scale);
    }
    vec3 diskTrans=vec3(1.);
    if(analyticW>0.) {
      vec2 rawSpan=projectedPane(start,pane,transpose(axes),tangent,normal,len)/effR;
      if(rawSpan.y>rawSpan.x) {
        float shift=.24*clamp(effR/diskR,0.,1.);
        float covR=diskCoverage(rawSpan+shift);
        float covG=diskCoverage(rawSpan);
        float covB=diskCoverage(rawSpan-shift);
        if(covR+covG+covB>0.) {
          vec2 clampedSpan=clamp(rawSpan,-1.,1.);
          float midU=(clampedSpan.x+clampedSpan.y)*.5;
          vec2 localRay=axes*(delta+tangent*(effR*midU));
          float rayT=lengthInside(localStart,localRay,pane.zw,1.);
          float softScale=smoothstep(.0004,.004,effR);
          float thick=max(rayT,min(pane.z,pane.w)*1.85*softScale);
          vec3 fullTrans=exp(-thick*absRGB*scale);
          diskTrans=mix(vec3(1.),fullTrans,vec3(covR,covG,covB));
        }
      }
    }
    transmission*=mix(rayTrans,diskTrans,analyticW);
  }
  return transmission;
}
`;

  const diskShadows = (culled = false) => `
float lampVisibility(vec2 world, vec4 lamp, float distance, float wallDistance) {
  if(lamp.z<=0. || lamp.w<=0. || distance>=${pointLightReach}) return 0.;
  float strength=lamp.w*smoothstep(0.,.0016,lamp.z);
  if(distance<.0001 || wallDistance*wallDistance>distance*distance+lamp.z*lamp.z) return strength;
  vec2 delta=lamp.xy-world;
  vec2 normal=delta/distance;
  vec2 tangent=vec2(-normal.y,normal.x);
  vec2 extent=abs(tangent)*lamp.z;
  vec2 inverse=inverseDirection(delta);
  vec2 absInv=abs(inverse);
  vec2 shadows[${maxShadowSpans}];
  int count=0;
  ${culled ? `for(int bi=0;bi<blockerCullCount;bi++) {
    int i=int(texelFetch(lightCull,ivec2(bi+1,cullRow),0).r);` : `for(int i=0;i<blockerCount;i++) {`}
    vec4 wall=blockerBox(i);
    // A ray to any part of the disk stays within this expanded center-ray test.
    vec2 center=(wall.xy-world)*inverse;
    vec2 radius=(wall.zw+extent)*absInv;
    vec2 lower=center-radius;
    vec2 upper=center+radius;
    float first=max(0.,max(lower.x,lower.y));
    if(first>min(1.,min(upper.x,upper.y))) continue;
    vec2 span=clamp(projectedBlocker(world,wall,blockerCorners(i),tangent,normal,distance)/lamp.z,-1.,1.);
    if(span.y<=span.x) continue;
    if(span.x<=-1. && span.y>=1.) return 0.;
    insertShadow(shadows,count,span);
  }
  if(count==0) return strength;

  // Integrate the disk's cross-sectional weight over the union of blocked spans.
  float occluded=0.;
  float coveredUntil=-1.;
  for(int i=0;i<count;i++) {
    vec2 span=shadows[i];
    float start=max(coveredUntil,span.x);
    if(span.y>start) occluded+=diskIntegral(span.y)-diskIntegral(start);
    coveredUntil=max(coveredUntil,span.y);
  }
  return strength*clamp(1.-occluded*.3183098862,0.,1.);
}
`;

  const diskTransport = diskMath + diskGlassDirect(false, false) + diskShadows(false);

  const titleShading = `
vec3 titleLightAt(vec2 world,float wallDistance) {
  const float reach=.15;
  if(titleSampleCount==0 || wallDistance<=0. || rectangle(world,titleBounds)>reach) return vec3(0.);
  vec2 center=vec2(0.);
  float total=0.;
  for(int i=0;i<titleSampleCount;i++) {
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

`;

  const dividerBarShading = `
float capsuleDistance(vec2 p, vec2 center, float halfWidth) {
  vec2 q=vec2(clamp(p.x,center.x-halfWidth,center.x+halfWidth),center.y);
  return length(p-q);
}
void sampleDividerBar(vec2 world, float wallDistance, vec4 box, vec2 disp, out vec3 incident, out vec3 halo) {
  incident=vec3(0.);
  halo=vec3(0.);
  if(wallDistance<=0.) return;
  vec2 rel=world-box.xy;
  if(capsuleDistance(world,box.xy,box.z)>=${dividerLightReach}) return;
  float dispLen=max(length(disp),1e-5);
  vec2 axis=disp/dispLen;
  float u=dot(rel,axis)/(length(rel)+.012);
  float wWarm=smoothstep(-.35,.72,u);
  float wCool=smoothstep(-.35,.72,-u);
  float wMid=.38*exp(-u*u*4.2);
  float segW=box.z*.78;
  float diskR=max(box.z*.72,.008);
  vec2 pW=box.xy+disp;
  vec2 pM=box.xy;
  vec2 pC=box.xy-disp;
  float dW=capsuleDistance(world,pW,segW);
  float dM=capsuleDistance(world,pM,segW);
  float dC=capsuleDistance(world,pC,segW);
  vec2 toW=pW-world;
  vec2 toM=pM-world;
  vec2 toC=pC-world;
  float visW=lampVisibility(world,vec4(pW,diskR,1.),length(toW),wallDistance);
  float visM=lampVisibility(world,vec4(pM,diskR,1.),length(toM),wallDistance);
  float visC=lampVisibility(world,vec4(pC,diskR,1.),length(toC),wallDistance);
  float fW=.32*exp(-dW*17.5)*(1.-smoothstep(.14,${dividerLightReach},dW))*wWarm*visW;
  float fM=.32*exp(-dM*17.5)*(1.-smoothstep(.14,${dividerLightReach},dM))*wMid*visM;
  float fC=.32*exp(-dC*17.5)*(1.-smoothstep(.14,${dividerLightReach},dC))*wCool*visC;
  float hW=.26*exp(-dW*82.)*(.25+.75*wWarm)*visW;
  float hM=.26*exp(-dM*82.)*.65*visM;
  float hC=.26*exp(-dC*82.)*(.25+.75*wCool)*visC;
  vec3 cW=vec3(1.,.42,.02);
  vec3 cM=vec3(1.,.98,.95);
  vec3 cC=vec3(.04,.62,1.);
  vec3 gW=visW>0. ? throughGlass(world,toW,1.) : vec3(0.);
  vec3 gM=visM>0. ? throughGlass(world,toM,1.) : vec3(0.);
  vec3 gC=visC>0. ? throughGlass(world,toC,1.) : vec3(0.);
  incident=cW*gW*fW + cM*gM*fM + cC*gC*fC;
  halo=cW*gW*hW + cM*gM*hM + cC*gC*hC;
}
`;

  const penumbraMath = `
vec3 penumbraDiffraction(float v) {
  float edge=4.*v*(1.-v);
  float phase=(v-.5)*2.;
  return vec3(
    1.+.34*edge*max(0.,phase)-.20*edge*max(0.,-phase),
    1.+.04*edge,
    1.+.36*edge*max(0.,-phase)-.20*edge*max(0.,phase)
  );
}
`;

  const lightTypes = `
struct PointLighting {
  vec3 incident;
  vec3 halo;
  vec4 core;
};
` + penumbraMath + `

struct LightSample {
  vec3 incident;
  vec3 halo;
  vec4 core;
};

// The full-screen and instanced paths evaluate each emitter with the same optics.
LightSample sampleDisk(vec2 world, float wallDistance, vec4 lamp, vec3 tint, bool bird) {
  LightSample light = LightSample(vec3(0.),vec3(0.),vec4(0.));
  vec2 delta = lamp.xy-world;
  float d = length(delta);
  if(wallDistance<=0. || d>=(bird ? ${boidLightReach} : ${pointLightReach}) || lamp.z<=0.) return light;
  vec4 disk = vec4(lamp.xyz,bird ? 1. : lamp.w);
  float vis = lampVisibility(world,disk,d,wallDistance);
  if(vis<=0.) return light;
  float normalized = clamp(vis/max(disk.w,1e-4),0.,1.);
  vec3 filtered = (bird ? throughGlassBoid(world,delta,tint) : tint*throughGlassDirect(world,delta,lamp.z))*penumbraDiffraction(normalized);
  float falloff = bird
    ? exp(-d*13.*${boidFalloffScale})*(1.-smoothstep(.24,${boidLightReach},d))
    : exp(-d*13.)*(1.-smoothstep(.29,${pointLightReach},d));
  light.incident = filtered*(.56*(bird ? lamp.w : 1.)*falloff*vis);
  float halo = bird ? .12*exp(-d*170.)*(1.-smoothstep(.032,.046,d)) : .25*exp(-d*145.);
  light.halo = filtered*(halo*vis);
  light.core = bird ? vec4(mix(vec3(.93),tint,.15),(1.-smoothstep(.0011,.0031,d))*.88*vis)
                    : vec4(min(vec3(1.),tint*.63+.4),(1.-smoothstep(.0021,.0049,d))*min(1.,vis*.88));
  return light;
}
`;

  const layerSampling = `
struct PointLighting { vec3 incident; vec3 halo; vec4 core; };
uniform sampler2D primaryIncident;
uniform sampler2D flockIncident;
uniform sampler2D lightHalos;
uniform sampler2D primaryCore;
uniform sampler2D flockTransmission;
PointLighting shadePointLights(vec2 world, float wallDistance) {
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec3 direct=texelFetch(primaryIncident,p,0).rgb+compressHighlights(texelFetch(flockIncident,p,0).rgb,.56,.80);
  vec4 core=texelFetch(primaryCore,p,0);
  vec4 transmission=texelFetch(flockTransmission,p,0);
  return PointLighting(direct,texelFetch(lightHalos,p,0).rgb,core*transmission.a+(1.-transmission));
}
`;

  const groupedLights = `
// Use the uploaded counts as loop bounds so the shader compiler can keep the nested loops compact.
vec3 shadeBoidCluster(vec2 world, int row, float wallDistance, inout vec3 glow, inout vec4 coreTransmission) {
  vec3 light=vec3(0.);
  int memberLimit=(textureSize(boidMembers,0).x-1)/2;
  for(int i=0;i<memberLimit;i++) {
    vec4 child=texelFetch(boidMembers,ivec2(i,row),0);
    if(child.w<=0.) break;
    vec3 tint=texelFetch(boidMembers,ivec2(i+${maxBoidMembers},row),0).rgb;
    LightSample sampleLight=sampleDisk(world,wallDistance,child,tint,true);
    light+=sampleLight.incident;
    glow+=sampleLight.halo;
    coreTransmission*=1.-vec4(sampleLight.core.rgb,1.)*sampleLight.core.a;
  }
  return light;
}

PointLighting shadePointLights(vec2 world, float wallDistance) {
  PointLighting result=PointLighting(vec3(0.),vec3(0.),vec4(0.));
  if(wallDistance<=0.) return result;
  vec3 flockIncident=vec3(0.);
  vec4 boidCoreTransmission=vec4(1.);
  for(int i=0;i<primaryPointCount;i++) {
    LightSample sampleLight=sampleDisk(world,wallDistance,pointSources[i],pointColors[i],false);
    result.incident+=sampleLight.incident;
    result.halo+=sampleLight.halo;
    result.core=mix(result.core,vec4(sampleLight.core.rgb,1.),sampleLight.core.a);
  }
  if(clusteredBoids) {
    for(int i=primaryPointCount;i<pointCount;i++) {
      vec4 lamp=pointSources[i];
      vec2 offset=lamp.xy-world;
      float extent=texelFetch(boidMembers,ivec2(${maxBoidMembers * 2},i-primaryPointCount),0).r;
      float reach=extent+${boidLightReach};
      if(dot(offset,offset)<reach*reach) {
        flockIncident+=shadeBoidCluster(world,i-primaryPointCount,wallDistance,result.halo,boidCoreTransmission);
      }
    }
  }
  result.core=result.core*boidCoreTransmission.a+(1.-boidCoreTransmission);
  // Roll off overlapping flock lights above the peak of one unoccluded lamp.
  result.incident+=compressHighlights(flockIncident,.56,.80);
  return result;
}

`;

  const gatherField = (refinedOnly = false) => `
uniform int gatherNeighbors;
vec3 gather(vec2 world, float wallDistance) {
  if(wallDistance<=0.) return vec3(0.);
  vec2 uv=worldToField(world);
  ${refinedOnly ? "" : `if(!refined) {
    vec3 value=vec3(0.);
    for(int ray=0;ray<8;ray++) value+=probe(field,baseGrid,8,uv,ray).rgb;
    return value*.125;
  }`}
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
  for(int neighbor=0;neighbor<gatherNeighbors;neighbor++) {
    ivec2 tap=center+ivec2(neighbor%3,neighbor/3)-1;
    if(any(lessThan(tap,ivec2(0))) || any(greaterThanEqual(tap,grid))) continue;
    vec2 weight=max(vec2(0.),1.-abs(vec2(tap)-coord)/radius);
    float w=weight.x*weight.y;
    if(w<=0.) continue;
    vec2 probeWorld=fieldToWorld((vec2(tap)+.5)/vec2(grid));
    vec2 delta=probeWorld-world;
    vec4 sampleLight=texelFetch(field,tap,0);
    if(sampleLight.a==0. || firstWall(world,delta,inverseDirection(delta))<1.) continue;
    value+=sampleLight.rgb*w;
    total+=w;
  }
  return value/max(total,.0001);
}

`;

  const gatherProgram = (refinedOnly = false) => precision + scene + segmentQueries + (refinedOnly ? "" : sampleField) + shadeInputs + gatherField(refinedOnly) + `
void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  float wall=walls(world);
  color=vec4(gather(world,wall),wall);
}`;

  // The ordinary portfolio draws its heading in HTML. A single color output
  // also lets ANGLE reuse its linked shader on the first framebuffer draw.
  const resolveShader = splitLights => `#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 color;
` + scene + (splitLights
    ? glassHeader
    : segmentQueries + shadowIntervals + optics + sampleField) +
    highlightRolloff + lightingStorage + `
${shadeInputs}
uniform float revealProgress;
uniform vec3 baseColor;
${splitLights ? "uniform highp sampler2D surfaceField;" : gatherField(false)}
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
${splitLights ? layerSampling : diskTransport + titleShading + dividerBarShading + `
uniform vec4 dividerBoxes[${maxDividers}];
uniform vec2 dividerDisps[${maxDividers}];
uniform int dividerCount;
` + lightTypes + groupedLights}
vec3 storeLighting(vec3 value) {
  // The 8-bit fallback uses a square-root encoding to retain detail in the shadows.
  return packedLighting ? sqrt(max(value,vec3(0.))/packedRange) : value;
}

void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  float rev=clamp(revealProgress,0.,1.);
  float smoothRev=rev*rev*(3.-2.*rev);
  float fieldReveal=pow(smoothRev,1.56);
  float emT=clamp(rev/.62,0.,1.);
  float emitterReveal=emT*emT*(3.-2.*emT);
  float glassReveal=smoothstep(.08,.78,rev);
  ${splitLights ? `
  vec4 fieldSample=texelFetch(surfaceField,ivec2(gl_FragCoord.xy),0);
  float wallDistance=fieldSample.a;
  vec3 radiance=fieldSample.rgb;` : `
  float wallDistance=walls(world);
  vec3 radiance=gather(world,wallDistance);`}
  vec3 cascadeGI=radiance;
  PointLighting points=shadePointLights(world,wallDistance);
  vec3 direct=points.incident${splitLights ? "" : "+titleLightAt(world,wallDistance)"};
  ${splitLights ? "" : `for(int i=0;i<dividerCount;i++) {
    vec3 dInc, dHalo;
    sampleDividerBar(world,wallDistance,dividerBoxes[i],dividerDisps[i],dInc,dHalo);
    direct+=dInc;
    points.halo+=dHalo;
  }`}
  radiance=(radiance+direct)*fieldReveal;
  vec2 grid=abs(fract(world*24.)-.5);
  float grout=smoothstep(.46,.49,max(grid.x,grid.y));
  float tile=1.-.20*grout;
  vec3 tint=pow(radiance,vec3(.64))*lightingTint;
  vec3 ambientFloor=mix(baseColor,floorColor,fieldReveal);
  vec3 surface=ambientFloor+tint*tile;
  vec3 wall=mix(baseColor,wallColor,emitterReveal)+tint*.45;
  wall+=exp(-abs(wallDistance)*950.)*(vec3(.13,.16,.19)*emitterReveal+tint*.24);
  surface=mix(surface,wall,1.-smoothstep(-.001,.0006,wallDistance));
  if(fogDensity>0. && wallDistance>=0.) {
    surface+=mistAt(world)*(direct*.74*fieldReveal+radiance*.39);
  }

  if(glassEnabled) {
    for(int i=0;i<glassCount;i++) {
      vec4 pane=glassBox(i);
      if(max(abs(world.x-pane.x),abs(world.y-pane.y))>length(pane.zw)+.018) continue;
      vec2 local=paneAxes(i)*(world-pane.xy);
      float d=rectangle(local,vec4(0.,0.,pane.z,pane.w));
      if(d>.018) continue;
      float face=1.-smoothstep(-.0008,.0012,d);
      float edge=exp(-abs(d)*740.);
      float facet=smoothstep(-pane.z,pane.z,local.x);
      float streak=exp(-abs(local.x+pane.z*.54)*292.);
      float radPeak=max(radiance.r,max(radiance.g,radiance.b));
      float hit=mix(dot(radiance,vec3(.34)),radPeak,.55);
      vec3 gColor=glassColor(i);
      vec3 body=surface*(.52+.36*facet)+gColor*(.032+hit*.48)*(.78+.46*streak);
      surface=mix(surface,body,face*.83*glassReveal);
      surface+=edge*(gColor*(.15+hit*.52)+vec3(.040,.052,.068))*glassReveal;
    }
  }

  for(int i=0;i<reflectorCount;i++) {
    vec4 panel=reflectors[i];
    vec2 edgeOffset=vec2(max(0.,abs(world.x-panel.x)-panel.z),world.y-panel.y+panel.w);
    float edge=exp(-length(edgeOffset)*230.);
    if(edge>.008) surface+=reflectedColor(i,panel,world.x)*edge*.42*fieldReveal;
  }
  bool drawFixtureCore;
  vec4 emission=visibleFixture(world,drawFixtureCore);
  float isEmitter=drawFixtureCore || showProbes ? 1.-smoothstep(-.0006,.001,emission.a) : 0.;
  float glow=drawFixtureCore ? exp(-max(0.,emission.a)*95.) : 0.;
  surface+=emission.rgb*glow*.18*emitterReveal;
  surface=mix(surface,min(vec3(1.),emission.rgb*.84+.19),isEmitter*emitterReveal);

  vec4 scaledCore=vec4(points.core.rgb*emitterReveal,points.core.a*emitterReveal);
  surface=(surface+points.halo*fieldReveal)*(1.-scaledCore.a)+scaledCore.rgb;
  if(showProbes && uv.x<splitPosition) {
    vec2 px=screenSize/raster;
    float pxSize=max(px.x,px.y);
    vec2 pGrid=worldToField(world)*vec2(debugGrid);
    vec2 cellIdx=floor(pGrid);
    vec2 spacing=bounds.zw/vec2(debugGrid);
    vec2 probeCenter=fieldToWorld((cellIdx+.5)/vec2(debugGrid));
    vec2 cellLocal=world-probeCenter;
    float probeDist=length(cellLocal);
    float cellRadius=min(spacing.x,spacing.y)*.48;
    ${splitLights ? `
    vec2 probeUV=vec2(probeCenter.x/screenSize.x,1.-(probeCenter.y-scrollOffset)/screenSize.y);
    float probeOpen=step(0.,textureLod(surfaceField,clamp(probeUV,0.,1.),0.).a);` : `
    float probeOpen=step(0.,wallDistance);`}
    vec3 flockCol=${splitLights ? "texelFetch(flockIncident,ivec2(gl_FragCoord.xy),0).rgb" : "points.incident"};
    float flockLum=max(flockCol.r,max(flockCol.g,flockCol.b));
    float giLum=max(cascadeGI.r,max(cascadeGI.g,cascadeGI.b));

    // Whisper-thin 1px anti-aliased lattice + crisp optical probe dots.
    vec2 edgeDist=abs(fract(pGrid)-.5)*spacing;
    float lattice=1.-smoothstep(pxSize*.35,pxSize*1.25,min(edgeDist.x,edgeDist.y));
    float dotR=clamp(cellRadius*.13,pxSize*1.15,pxSize*2.35);
    float dotDisc=1.-smoothstep(dotR-pxSize*.65,dotR+pxSize*.65,probeDist);
    float dotHalo=1.-smoothstep(pxSize*.3,pxSize*1.1,abs(probeDist-(dotR+pxSize*2.4)));
    float energy=clamp(flockLum*1.65+giLum*.85,0.,1.);
    vec3 liveTint=flockLum>.01 ? mix(vec3(.95,.97,1.),flockCol/flockLum,.52) : vec3(.82,.88,.95);
    float openDot=probeOpen*dotDisc*(.42+.58*energy);
    float openHalo=probeOpen*dotHalo*smoothstep(.12,.75,flockLum)*.38;
    float occludedRing=(1.-probeOpen)*(1.-smoothstep(pxSize*.3,pxSize*1.05,abs(probeDist-dotR*1.15)))*.22;

    // Find strongest boid school coupling for this probe cell (pure register loop, zero extra texture reads).
    float bestWeight=0.;
    vec2 bestDir=vec2(1.,0.);
    float bestDist=10.;
    vec3 bestTint=vec3(.92,.96,1.);
    const float reach=${boidLightReach}+.06;
    for(int i=primaryPointCount;i<pointCount;i++) {
      vec4 cluster=pointSources[i];
      if(cluster.w<=0.) continue;
      vec2 toCluster=cluster.xy-probeCenter;
      float dProbe=length(toCluster);
      if(dProbe<reach && dProbe>.001) {
        float inShell=smoothstep(debugInterval.x*.45,debugInterval.x+.008,dProbe)
                    *(1.-smoothstep(debugInterval.y*.85,max(debugInterval.y*1.25,reach),dProbe));
        float w=(1.-dProbe/reach)*(.35+.65*inShell)*cluster.w;
        if(w>bestWeight) {
          bestWeight=w;
          bestDir=toCluster/dProbe;
          bestDist=dProbe;
          bestTint=pointColors[i];
        }
      }
    }

    // Crisp 1px quantized cascade ray vector from active illuminated probes toward the coupled boid.
    vec3 rayOverlay=vec3(0.);
    if(probeOpen>.5 && bestWeight>.06 && wallDistance>0.) {
      const float tau=6.28318530718;
      float dirs=float(max(debugDirections,8));
      float angle=atan(bestDir.y,bestDir.x);
      float qAngle=(floor(fract(angle/tau)*dirs)+.5)*tau/dirs;
      vec2 rayDir=vec2(cos(qAngle),sin(qAngle));
      float along=dot(cellLocal,rayDir);
      float perp=abs(cellLocal.x*rayDir.y-cellLocal.y*rayDir.x);
      float rayStart=dotR+pxSize*1.4;
      float rayLen=min(cellRadius*.82,bestDist);
      float taper=smoothstep(rayStart,rayStart+pxSize*1.8,along)*(1.-smoothstep(rayLen*.55,rayLen,along));
      float rayLine=(1.-smoothstep(pxSize*.3,pxSize*1.15,perp))*taper;
      float vis=smoothstep(.012,.20,flockLum+giLum*.45);
      float strength=clamp(bestWeight*1.1,0.,1.)*(.16+.84*vis);
      vec3 rayCol=mix(vec3(.92,.95,1.),bestTint,.55);
      rayOverlay=rayCol*rayLine*strength*.78;
    }

    // Precision 1px SDF wall contour that subtly warms with reflected multi-bounce illumination.
    float contour=1.-smoothstep(pxSize*.35,pxSize*1.4,abs(wallDistance));
    vec3 contourCol=vec3(.56,.62,.70)*.34 + (debugBounce ? (flockCol*.95+cascadeGI*.55)*.65 : vec3(0.));

    // Keep the obsidian ground rich and luminous rather than washing it in teal.
    vec3 baseView=mix(surface,vec3(.040,.048,.064)+tint*.82,.42);
    vec3 overlay=baseView
      + vec3(.78,.84,.92)*lattice*.055
      + liveTint*(openDot*.92+openHalo)
      + vec3(.62,.68,.76)*occludedRing
      + contourCol*contour
      + rayOverlay;
    surface=overlay;
  }
  surface+=(noise(gl_FragCoord.xy)-.5)*.014*fieldReveal;
  color=vec4(storeLighting(surface),1.);
}
`;

  const diskQuadVertex = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 pointSources[${maxPointLights}];
uniform vec3 pointColors[${maxPointLights}];
uniform sampler2D boidMembers;
uniform highp usampler2D lightCull;
uniform vec2 screenSize;
uniform float scrollOffset;
uniform bool isBird;
uniform int component;
uniform int lightOffset;
flat out vec4 disk;
flat out vec3 tint;
flat out int cullRow;
flat out int blockerCullCount;
flat out int glassCullCount;
void main() {
  int idx=lightOffset+gl_InstanceID;
  if(isBird) {
    ivec2 cell=ivec2(idx%${maxBoidMembers},idx/${maxBoidMembers});
    disk=texelFetch(boidMembers,cell,0);
    tint=texelFetch(boidMembers,cell+ivec2(${maxBoidMembers},0),0).rgb;
  } else {
    disk=pointSources[idx];
    tint=pointColors[idx];
  }
  int row=isBird ? (${maxPrimaryLights}+idx) : idx;
  cullRow=row;
  blockerCullCount=int(texelFetch(lightCull,ivec2(0,row),0).r);
  glassCullCount=int(texelFetch(lightCull,ivec2(${cullGlassCol},row),0).r);
  float reach=isBird ? (component==0 ? ${boidLightReach} : .0031)
                     : (component==0 ? ${pointLightReach} : .0049);
  const vec2 oct[8]=vec2[8](
    vec2(-1.,-.42),vec2(-1.,.42),vec2(-.42,-1.),vec2(-.42,1.),
    vec2(.42,-1.),vec2(.42,1.),vec2(1.,-.42),vec2(1.,.42)
  );
  vec2 corner=oct[gl_VertexID];
  vec2 uv=(disk.xy+corner*reach-vec2(0.,scrollOffset))/screenSize;
  gl_Position=disk.z*disk.w>0. ? vec4(uv.x*2.-1.,1.-uv.y*2.,0.,1.) : vec4(2.,2.,0.,1.);
}`;

  const diskVisProgram = [`#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 out0;
layout(location=1) out vec4 out1;
uniform highp usampler2D lightCull;
flat in int cullRow;
flat in int blockerCullCount;
` + scene + segmentQueries + shadowIntervals + shadeInputs + diskMath + diskShadows(true) + penumbraMath + `
flat in vec4 disk;
flat in vec3 tint;
uniform bool isBird;
uniform int component;
uniform bool useGlassMask;
uniform highp sampler2D surfaceField;
uniform highp sampler2D glassMask;
void main() {
  ivec2 px=ivec2(gl_FragCoord.xy);
  float wallDistance=texelFetch(surfaceField,px,0).a;
  if(wallDistance<=0. || disk.z<=0.) discard;
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  vec2 delta=disk.xy-world;
  float d=length(delta);
  float reach=isBird ? ${boidLightReach} : ${pointLightReach};
  if(d>=reach) discard;
  vec4 lamp=vec4(disk.xyz,isBird ? 1. : disk.w);
  float vis=lampVisibility(world,lamp,d,wallDistance);
  if(vis<=0.) discard;
  if(component==1) {
    vec4 core=isBird
      ? vec4(mix(vec3(.93),tint,.15),(1.-smoothstep(.0011,.0031,d))*.88*vis)
      : vec4(min(vec3(1.),tint*.63+.4),(1.-smoothstep(.0021,.0049,d))*min(1.,vis*.88));
    out0=vec4(core.rgb*core.a,core.a);
    out1=vec4(0.);
    return;
  }
  float normalized=clamp(vis/max(lamp.w,1e-4),0.,1.);
  vec3 base=useGlassMask ? texelFetch(glassMask,px,0).rgb : tint;
  vec3 filtered=base*penumbraDiffraction(normalized);
  float falloff=isBird
    ? exp(-d*13.*${boidFalloffScale})*(1.-smoothstep(.24,${boidLightReach},d))
    : exp(-d*13.)*(1.-smoothstep(.29,${pointLightReach},d));
  float halo=isBird ? .12*exp(-d*170.)*(1.-smoothstep(.032,.046,d)) : .25*exp(-d*145.);
  out0=vec4(filtered*(.56*(isBird ? disk.w : 1.)*falloff*vis),0.);
  out1=vec4(filtered*(halo*vis),0.);
}`, diskQuadVertex];

  const primaryGlassProgram = [precision + `
uniform highp usampler2D lightCull;
flat in int cullRow;
flat in int glassCullCount;
` + commonMath + glassHeader + edgeProjection + diskMath + diskGlassDirect(true, true) + `
uniform vec2 raster;
uniform vec2 screenSize;
uniform float scrollOffset;
uniform highp sampler2D surfaceField;
flat in vec4 disk;
flat in vec3 tint;
void main() {
  if(texelFetch(surfaceField,ivec2(gl_FragCoord.xy),0).a<=0.) discard;
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  vec2 delta=disk.xy-world;
  if(dot(delta,delta)>=${pointLightReach * pointLightReach}) discard;
  color=vec4(tint*throughGlassDirect(world,delta,disk.z),1.);
}`, diskQuadVertex];

  const boidGlassProgram = [`#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 out0;
layout(location=1) out vec4 out1;
uniform highp usampler2D lightCull;
flat in int cullRow;
flat in int blockerCullCount;
flat in int glassCullCount;
` + scene + segmentQueries + glassHeader + glassBoid(true) + shadowIntervals + shadeInputs + diskMath + diskShadows(true) + penumbraMath + `
flat in vec4 disk;
flat in vec3 tint;
uniform highp sampler2D surfaceField;
void main() {
  ivec2 px=ivec2(gl_FragCoord.xy);
  float wallDistance=texelFetch(surfaceField,px,0).a;
  if(wallDistance<=0. || disk.z<=0.) discard;
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  vec2 delta=disk.xy-world;
  float d=length(delta);
  if(d>=${boidLightReach}) discard;
  float vis=lampVisibility(world,vec4(disk.xyz,1.),d,wallDistance);
  if(vis<=0.) discard;
  vec3 filtered=throughGlassBoid(world,delta,tint)*penumbraDiffraction(clamp(vis,0.,1.));
  float falloff=exp(-d*13.*${boidFalloffScale})*(1.-smoothstep(.24,${boidLightReach},d));
  float halo=.12*exp(-d*170.)*(1.-smoothstep(.032,.046,d));
  out0=vec4(filtered*(.56*disk.w*falloff*vis),0.);
  out1=vec4(filtered*(halo*vis),0.);
}`, diskQuadVertex];

  const dividerQuadVertex = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 dividerBoxes[${maxDividers}];
uniform vec2 dividerDisps[${maxDividers}];
uniform vec2 screenSize;
uniform float scrollOffset;
flat out vec4 barBox;
flat out vec2 barDisp;
void main() {
  barBox=dividerBoxes[gl_InstanceID];
  barDisp=dividerDisps[gl_InstanceID];
  float reach=barBox.z+${dividerLightReach}+length(barDisp)+.01;
  const vec2 oct[8]=vec2[8](
    vec2(-1.,-.42),vec2(-1.,.42),vec2(-.42,-1.),vec2(-.42,1.),
    vec2(.42,-1.),vec2(.42,1.),vec2(1.,-.42),vec2(1.,.42)
  );
  vec2 uv=(barBox.xy+oct[gl_VertexID]*reach-vec2(0.,scrollOffset))/screenSize;
  gl_Position=barBox.z>0. ? vec4(uv.x*2.-1.,1.-uv.y*2.,0.,1.) : vec4(2.,2.,0.,1.);
}`;

  const dividerLightProgram = [`#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 out0;
layout(location=1) out vec4 out1;
` + scene + segmentQueries + glassHeader + glassRay + shadowIntervals + shadeInputs + diskMath + diskShadows(false) + dividerBarShading + `
flat in vec4 barBox;
flat in vec2 barDisp;
uniform highp sampler2D surfaceField;
void main() {
  ivec2 px=ivec2(gl_FragCoord.xy);
  float wallDistance=texelFetch(surfaceField,px,0).a;
  if(wallDistance<=0.) discard;
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  vec3 inc, halo;
  sampleDividerBar(world,wallDistance,barBox,barDisp,inc,halo);
  if(max(max(inc.r,max(inc.g,inc.b)),max(halo.r,max(halo.g,halo.b)))<=0.) discard;
  out0=vec4(inc,0.);
  out1=vec4(halo,0.);
}`, dividerQuadVertex];

  const titleProgram = precision + scene + segmentQueries + glassHeader + glassRay + shadowIntervals + shadeInputs + diskMath + diskShadows(false) + titleShading + `
uniform highp sampler2D surfaceField;
void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  color=vec4(titleLightAt(world,texelFetch(surfaceField,ivec2(gl_FragCoord.xy),0).a),0.);
}`;

  const composite = precision + highlightRolloff + lightingStorage + `
uniform sampler2D sceneColor;
uniform vec2 raster;

void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec3 surface=readLighting(texture(sceneColor,uv).rgb);
  // Subtle highlight-driven lateral chromatic aberration gives bright lights and edges an optical-lens fringe.
  vec2 caOffset=(uv-vec2(.5))*.0016+vec2(.0005,-.0003);
  vec3 colR=readLighting(texture(sceneColor,clamp(uv+caOffset,0.,1.)).rgb);
  vec3 colB=readLighting(texture(sceneColor,clamp(uv-caOffset,0.,1.)).rgb);
  float edgeEnergy=length(colR-colB);
  float lum=max(surface.r,max(surface.g,surface.b));
  float caWeight=smoothstep(.24,.78,lum+edgeEnergy*1.1)*.48;
  surface=mix(surface,vec3(colR.r,surface.g,colB.b),caWeight);
  color=vec4(compressHighlights(surface,.68,.98),1.);
}
`;

  const defaultPalette = {
    pearl: [1, .74, .54],
    prism: [1, .97, .94],
    cyan: [.06, .74, 1],
    violet: [.60, .18, 1],
    peach: [1, .40, .23],
    lime: [.40, 1, .43],
    rose: [1, .16, .43],
  };
  const defaultTitleTints = { cyan: "#78e2ff", violet: "#dea6ff", peach: "#ffc994", lime: "#a0f9a2" };
  const palette = colorStudy?.palette ?? defaultPalette;
  const status = document.querySelector("#lighting-status");
  const seam = document.querySelector("#probe-seam");
  const seamHandle = seam.querySelector("span");
  const lightTools = document.querySelector("#light-tools");
  const placementToggle = document.querySelector("#placement-toggle");
  const clearLights = document.querySelector("#clear-lights");
  const placementHint = document.querySelector("#placement-hint");
  const placementStatus = document.querySelector("#placement-status");
  const rcInspector = document.querySelector("#rc-inspector");
  const rcDrawer = document.querySelector("#rc-drawer");
  const rcInspectToggle = document.querySelector("#rc-inspect-toggle");
  const rcInspectTriggers = [...document.querySelectorAll("[data-rc-inspect-trigger]")];
  const rcLevelButtons = [...document.querySelectorAll("[data-rc-level]")];
  const rcBilinear = document.querySelector("#rc-bilinear");
  const rcBounce = document.querySelector("#rc-bounce");
  const swatches = [...lightTools.querySelectorAll("[data-light-color]")];
  const chamber = document.querySelector(".light-chamber");
  const opticsStage = document.querySelector(".optics-stage");
  const galleryStrips = [...document.querySelectorAll(".gallery-strip")];
  const heroWordmark = document.querySelector(".opening h1");
  const pins = [];
  const titles = [...document.querySelectorAll("[data-light-text]")];
  const glyphCanvas = document.createElement("canvas");
  const ink = glyphCanvas.getContext("2d", { willReadFrequently: true });
  const light = [.78, .41];
  const destination = [...light];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const lightingRevealDuration = 680;
  const fogDensity = .64;
  const mistPhase = 2.1;
  let lightingRevealStart;
  let firstLitPresented = false;
  let uiRevealed = false;
  let caSmooth;
  const dividerCaMap = new WeakMap();
  let geometryVersion = 0;
  let opticalPlaying = !reducedMotion.matches;
  const flockEnabled = Boolean(flock);
  let renderTime;
  let lastBounceUpdate = -Infinity;
  let lastFieldOrigin;
  let scrollDirty = false;
  let pointerBounceDirty = false;
  let fieldDirty = true;
  let environment;
  let previousMotionTime;
  let frame = 0;
  let needsLayout = true;
  let initializedPosition = false;
  let following = !reducedMotion.matches;
  let touch;
  let sceneData;
  let pipeline;
  let sceneTop = -1;
  let bounceEnabled = true;
  let inspecting = false;
  let qualityMode = "refined";
  let probeLevelIndex = 1;
  function setStatusMessage(text) {
    if (!status) return;
    status.textContent = text;
    status.hidden = !text;
  }
  let split = .50;
  let titleAtPointer;
  let titleAtFocus;
  let activeTitle;
  let titleGeometryCache = new WeakMap();
  let lightColor = palette.pearl;
  let placing = false;
  let placementPress;

  function createBoidTexture(gl) {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, boidTextureWidth, Math.max(1, flock?.maxLights ?? 0));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  function uploadBoids(gl, texture, members, rows = members.length / (4 * boidTextureWidth)) {
    if (!rows) return;
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, boidTextureWidth, rows, gl.RGBA, gl.FLOAT, members, 0);
    gl.activeTexture(gl.TEXTURE0);
  }

  function createSceneTextures(gl) {
    function makeDataTexture(unit, width, height, format = gl.RGBA32F) {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return texture;
    }
    const blockerTex = makeDataTexture(11, maxBlockers, 2);
    const emitterTex = makeDataTexture(12, maxEmitters, 2);
    const glassTex = makeDataTexture(13, maxGlassPanes, 3);
    const lightCullTex = makeDataTexture(15, cullTexWidth, maxCullRows, gl.R16UI);
    gl.activeTexture(gl.TEXTURE0);
    let uploadedVersion = -1;
    function uploadGeometry(version, blockerData, glassData) {
      if (version === uploadedVersion) return;
      uploadedVersion = version;
      gl.activeTexture(gl.TEXTURE11);
      gl.bindTexture(gl.TEXTURE_2D, blockerTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, maxBlockers, 2, gl.RGBA, gl.FLOAT, blockerData);
      gl.activeTexture(gl.TEXTURE13);
      gl.bindTexture(gl.TEXTURE_2D, glassTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, maxGlassPanes, 3, gl.RGBA, gl.FLOAT, glassData);
      gl.activeTexture(gl.TEXTURE0);
    }
    function uploadEmitters(emitterData) {
      gl.activeTexture(gl.TEXTURE12);
      gl.bindTexture(gl.TEXTURE_2D, emitterTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, maxEmitters, 2, gl.RGBA, gl.FLOAT, emitterData);
      gl.activeTexture(gl.TEXTURE0);
    }
    function uploadLightCull(cullData, rows) {
      if (!rows) return;
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, lightCullTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cullTexWidth, rows, gl.RED_INTEGER, gl.UNSIGNED_SHORT, cullData, 0);
      gl.activeTexture(gl.TEXTURE0);
    }
    const uniforms = { blockerData: ["1i", 11], emitterData: ["1i", 12], glassData: ["1i", 13], lightCull: ["1i", 15] };
    return { uploadGeometry, uploadEmitters, uploadLightCull, uniforms };
  }

  // Each light is one screen-space quad. Small, independent programs can link
  // quickly on a fresh driver cache while using the live scene and flock data.
  async function createOpeningPass(gl, boidTexture, sceneTextures) {
    const lamps = `
uniform vec4 pointSources[${maxPointLights}];
uniform vec3 pointColors[${maxPointLights}];
uniform int primaryPointCount;
uniform sampler2D boidMembers;
uniform vec2 screenSize;
uniform float scrollOffset;
`;
    const quads = `#version 300 es
precision highp float;
precision highp int;
` + lamps + `
flat out vec4 disk;
flat out vec4 tint;
out vec2 world;
void main() {
  int i = gl_InstanceID-primaryPointCount;
  bool bird = i>=0;
  ivec2 cell = ivec2(max(i,0)%${maxBoidMembers},max(i,0)/${maxBoidMembers});
  disk = bird ? texelFetch(boidMembers,cell,0) : pointSources[gl_InstanceID];
  tint = vec4(bird ? texelFetch(boidMembers,cell+ivec2(${maxBoidMembers},0),0).rgb : pointColors[gl_InstanceID],float(bird));
  vec2 corner = vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;
  world = disk.xy+corner*(bird ? ${boidLightReach} : ${pointLightReach});
  vec2 uv = (world-vec2(0.,scrollOffset))/screenSize;
  gl_Position = disk.z*disk.w>0. ? vec4(uv.x*2.-1.,1.-uv.y*2.,0.,1.) : vec4(2.,2.,0.,1.);
}`;
    const illuminate = precision + scene + segmentQueries + glassHeader + glassRay + shadowIntervals + `
flat in vec4 disk;
flat in vec4 tint;
in vec2 world;
void main() {
  vec2 delta = disk.xy-world;
  float d = max(length(delta),.00001);
  bool bird = tint.a>0.;
  float reach = bird ? ${boidLightReach} : ${pointLightReach};
  if (d>=reach) discard;
  vec2 normal = delta/d, tangent = vec2(-normal.y,normal.x);
  vec2 inverse = inverseDirection(delta);
  float vis = 1.;
  for (int i=0; i<blockerCount; i++) {
    vec4 wall = blockerBox(i);
    if (boxHit(world,inverse,vec4(wall.xy,wall.zw+abs(tangent)*disk.z))>1.) continue;
    vec2 span = projectedBlocker(world,wall,blockerCorners(i),tangent,normal,d)/disk.z;
    vis = min(vis,1.-smoothstep(-1.,1.,span.y)+smoothstep(-1.,1.,span.x));
  }
  vec3 filtered = tint.rgb*throughGlass(world,delta,1.);
  float energy = .56*disk.w*exp(-d*(bird ? ${13 * boidFalloffScale} : 13.))*(1.-smoothstep(bird ? .24 : .29,reach,d));
  float core = .88*(1.-smoothstep(bird ? .0011 : .0021,bird ? .0031 : .0049,d));
  color = vec4(filtered*(energy+(bird ? .12 : .25)*exp(-d*150.)),core)*vis;
}`;
    const surface = precision + scene + glassHeader + highlightRolloff + `
uniform sampler2D illumination;
uniform vec2 screenSize;
uniform vec2 raster;
uniform float scrollOffset;
uniform vec3 floorColor;
uniform vec3 baseColor;
uniform vec3 wallColor;
uniform vec3 lightingTint;
uniform float revealProgress;
void main() {
  vec2 uv = gl_FragCoord.xy/raster;
  vec2 world = vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  float rev = clamp(revealProgress,0.,1.);
  float smoothRev = rev*rev*(3.-2.*rev);
  float fieldReveal = pow(smoothRev,1.56);
  float emT = clamp(rev/.62,0.,1.);
  float emitterReveal = emT*emT*(3.-2.*emT);
  vec4 lamp = texture(illumination,uv);
  float wall = walls(world);
  bool drawCore;
  vec4 fixture = visibleFixture(world,drawCore);
  vec3 glow = fixture.rgb*exp(-max(0.,fixture.a)*95.);
  vec3 bounce = vec3(0.);
  for (int i=0; i<emitterCount; i++) {
    vec4 box = emitterBox(i);
    vec2 delta = world-box.xy;
    float span = dot(abs(delta.yx),box.zw)/max(dot(delta,delta),.0001);
    bounce += emitterColor(i).rgb*(atan(span)*.22*exp(-length(delta)*2.5));
  }
  vec2 grid = abs(fract(world*24.)-.5);
  vec3 light = pow((lamp.rgb+bounce)*fieldReveal,vec3(.64))*lightingTint;
  vec3 surface = mix(baseColor,floorColor,fieldReveal)+light*(1.-.20*smoothstep(.46,.49,max(grid.x,grid.y)));
  surface = mix(surface,mix(baseColor,wallColor,emitterReveal)+exp(-abs(wall)*950.)*vec3(.13,.16,.19)*emitterReveal,1.-smoothstep(-.001,.0006,wall));
  surface += glow*.18*emitterReveal + fogDensity*.13*lamp.rgb*fieldReveal;
  if (drawCore) surface=mix(surface,min(vec3(1.),fixture.rgb*.84+.19),(1.-smoothstep(-.0006,.001,fixture.a))*emitterReveal);
  for (int i=0; i<glassCount; i++) {
    vec4 pane = glassBox(i);
    vec3 gColor = glassColor(i);
    float d = rectangle(paneAxes(i)*(world-pane.xy),vec4(0.,0.,pane.zw));
    surface = mix(surface,surface*.72+gColor*.025,(1.-smoothstep(-.0008,.0012,d))*.83*fieldReveal);
    surface += exp(-abs(d)*740.)*(gColor*.15+vec3(.040,.052,.068))*fieldReveal;
  }
  color = vec4(compressHighlights(mix(surface,vec3(.95),lamp.a*emitterReveal),.68,.98),1.);
}`;
    const [lightPass, surfacePass] = await createProgramsAsync(gl, [[illuminate, quads], [surface]]);
    const format = gl.getExtension("EXT_color_buffer_float") ? gl.RGBA16F : gl.RGBA8;
    let target;
    function releaseTarget() {
      gl.deleteTexture(target.texture);
      gl.deleteFramebuffer(target.buffer);
    }
    function draw(environment, reflections, screenSize, lightingSize, scrollOffset, highQuality, rebuild, boidPack, emitterTexData) {
      sceneTextures.uploadGeometry(sceneData.texUploadVersion, sceneData.blockerTexData, sceneData.glassTexData);
      if (emitterTexData) sceneTextures.uploadEmitters(emitterTexData);
      if (boidPack && boidPack.rows) uploadBoids(gl, boidTexture, boidPack.buf, boidPack.rows);
      if (!target || target.width !== lightingSize[0] || target.height !== lightingSize[1]) {
        if (target) releaseTarget();
        target = createTarget(gl, ...lightingSize, format);
      }
      const view = {
        ...sceneTextures.uniforms,
        blockerCount: ["1i", sceneData.viewBlockerCount],
        glassCount: ["1i", sceneData.viewGlassCount],
        screenSize: ["2f", ...screenSize],
        scrollOffset: ["1f", scrollOffset],
      };
      drawTo(gl, target.buffer, target.width, target.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      uniforms(gl, lightPass, { ...environment, ...view, cornerSteps: ["1i", 12] });
      const primary = environment.primaryPointCount[1];
      const clusters = environment.pointCount[1] - primary;
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, primary + clusters * maxBoidMembers);
      gl.disable(gl.BLEND);
      drawTo(gl, null, canvas.width, canvas.height);
      gl.bindTexture(gl.TEXTURE_2D, target.texture);
      uniforms(gl, surfacePass, { ...environment, ...view, illumination: ["1i", 0], raster: ["2f", canvas.width, canvas.height] });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    draw.isOpening = true;
    draw.dispose = () => {
      if (target) releaseTarget();
      gl.deleteProgram(lightPass.program);
      gl.deleteProgram(surfacePass.program);
    };
    return draw;
  }

  // Keep each light program small enough for a fast cold driver compile. Split glass
  // transmission from shadow visibility, render incident+halo together via MRT, and
  // accumulate in scene-linear HDR before applying the flock rolloff in resolve.
  function createLightLayers(gl) {
    const units = { primaryIncident: 3, flockIncident: 4, lightHalos: 6, primaryCore: 7, flockTransmission: 9, surfaceField: 10 };
    const unitEntries = Object.entries(units);
    const samplers = Object.fromEntries(unitEntries.map(([key, unit]) => [key, ["1i", unit]]));
    const zero = new Float32Array([0,0,0,0]);
    const one = new Float32Array([1,1,1,1]);
    const primaryPlain = [];
    const primaryGlassIdx = [];
    const uIsBird = ["1i", 0];
    const uComponent = ["1i", 0];
    const uUseGlassMask = ["1i", 0];
    const uLightOffset = ["1i", 0];
    const uGlassMask = ["1i", 14];
    const layerView = {};
    let layers;
    let primaryMrt;
    let flockMrt;
    let fieldScroll;
    let verifiedMrt = false;
    function makeMrt(a, b, check = false) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a.texture, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, b.texture, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      if (check && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Incomplete light MRT");
      return fb;
    }
    function resize(width, height) {
      for (const target of Object.values(layers ?? {})) {
        gl.deleteFramebuffer(target.buffer);
        gl.deleteTexture(target.texture);
      }
      if (primaryMrt) gl.deleteFramebuffer(primaryMrt);
      if (flockMrt) gl.deleteFramebuffer(flockMrt);
      const keys = [...Object.keys(units), "glassMask"];
      layers = Object.fromEntries(keys.map((key, idx) => [key, createTarget(gl, width, height, gl.RGBA16F, gl.LINEAR, !verifiedMrt && idx === 0)]));
      primaryMrt = makeMrt(layers.primaryIncident, layers.lightHalos, !verifiedMrt);
      flockMrt = makeMrt(layers.flockIncident, layers.lightHalos, false);
      verifiedMrt = true;
      fieldScroll = undefined;
    }
    function draw({ diskVis, primaryGlass, boidGlass, dividerLight, title, gather }, view, fieldTexture, rebuild, boidPack, reuseDirect) {
      const { width, height } = layers.surfaceField;
      const primaryCount = view.primaryPointCount[1];
      const totalBoids = boidPack ? boidPack.totalBoids : 0;
      const plainCount = boidPack ? boidPack.plainCount : 0;
      const glassCount = boidPack ? boidPack.glassCount : 0;
      function target(key, initial) {
        drawTo(gl, layers[key].buffer, width, height);
        gl.clearBufferfv(gl.COLOR, 0, initial);
      }
      if (rebuild || fieldScroll !== view.scrollOffset[1]) {
        drawTo(gl, layers.surfaceField.buffer, width, height);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fieldTexture);
        uniforms(gl, gather, view);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        fieldScroll = view.scrollOffset[1];
      }
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(gl.TEXTURE_2D, layers.surfaceField.texture);
      gl.activeTexture(gl.TEXTURE0);
      // The second bounce seed changes indirect irradiance only. The lamp,
      // wall, and glass geometry is identical to the preceding pass.
      if (reuseDirect) return samplers;
      target("primaryIncident", zero);
      target("flockIncident", zero);
      target("lightHalos", zero);

      Object.assign(layerView, view);
      layerView.isBird = uIsBird;
      layerView.component = uComponent;
      layerView.useGlassMask = uUseGlassMask;
      layerView.lightOffset = uLightOffset;
      layerView.glassMask = uGlassMask;

      const pts = view["pointSources[0]"][1];
      const scrollOffset = view.scrollOffset[1];
      const sceneW = view.screenSize[1];
      const sceneH = view.screenSize[2];
      const glassOn = Boolean(view.glassEnabled[1]);
      primaryPlain.length = 0;
      primaryGlassIdx.length = 0;
      for (let i = 0; i < primaryCount; i++) {
        const off = i * 4;
        if (pts[off + 2] * pts[off + 3] <= 0) continue;
        const px = pts[off], py = pts[off + 1];
        if (py + pointLightReach <= scrollOffset || py - pointLightReach >= scrollOffset + sceneH ||
            px + pointLightReach <= 0 || px - pointLightReach >= sceneW) continue;
        if (glassOn && lightCullBuf[i * cullTexWidth + cullGlassCol] > 0) primaryGlassIdx.push(i);
        else primaryPlain.push(i);
      }
      const visOffsetLoc = diskVis.uniforms.get("lightOffset");
      if (primaryPlain.length) {
        gl.activeTexture(gl.TEXTURE14);
        gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
        gl.activeTexture(gl.TEXTURE0);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        drawTo(gl, primaryMrt, width, height);
        uIsBird[1] = 0; uComponent[1] = 0; uUseGlassMask[1] = 0; uLightOffset[1] = 0;
        uniforms(gl, diskVis, layerView);
        for (let k = 0; k < primaryPlain.length; k++) {
          gl.uniform1i(visOffsetLoc, primaryPlain[k]);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 8);
        }
      }
      if (primaryGlassIdx.length) {
        const pgOffsetLoc = primaryGlass.uniforms.get("lightOffset");
        uIsBird[1] = 0; uComponent[1] = 0; uLightOffset[1] = 0;
        uniforms(gl, primaryGlass, layerView);
        uUseGlassMask[1] = 1;
        uniforms(gl, diskVis, layerView);
        for (let k = 0; k < primaryGlassIdx.length; k++) {
          const i = primaryGlassIdx[k];
          gl.activeTexture(gl.TEXTURE14);
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.activeTexture(gl.TEXTURE0);
          gl.disable(gl.BLEND);
          drawTo(gl, layers.glassMask.buffer, width, height);
          gl.useProgram(primaryGlass.program);
          gl.uniform1i(pgOffsetLoc, i);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 8);

          gl.activeTexture(gl.TEXTURE14);
          gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
          gl.activeTexture(gl.TEXTURE0);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          drawTo(gl, primaryMrt, width, height);
          gl.useProgram(diskVis.program);
          gl.uniform1i(visOffsetLoc, i);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 8);
        }
      }
      if (view.dividerCount[1] && dividerLight) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        drawTo(gl, primaryMrt, width, height);
        uniforms(gl, dividerLight, view);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 8, view.dividerCount[1]);
      }
      if (view.titleSampleCount[1] && title) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        drawTo(gl, layers.primaryIncident.buffer, width, height);
        uniforms(gl, title, view);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      if (plainCount > 0 || glassCount > 0) {
        gl.activeTexture(gl.TEXTURE14);
        gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
        gl.activeTexture(gl.TEXTURE0);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        drawTo(gl, flockMrt, width, height);
        if (plainCount > 0) {
          uIsBird[1] = 1; uComponent[1] = 0; uUseGlassMask[1] = 0; uLightOffset[1] = 0;
          uniforms(gl, diskVis, layerView);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 8, plainCount);
        }
        if (glassCount > 0) {
          uIsBird[1] = 1; uComponent[1] = 0; uLightOffset[1] = plainCount;
          uniforms(gl, boidGlass, layerView);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 8, glassCount);
        }
      }

      gl.activeTexture(gl.TEXTURE14);
      gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
      gl.activeTexture(gl.TEXTURE0);
      gl.enable(gl.BLEND);
      target("primaryCore", zero);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (primaryCount) {
        uIsBird[1] = 0; uComponent[1] = 1; uUseGlassMask[1] = 0; uLightOffset[1] = 0;
        uniforms(gl, diskVis, layerView);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 8, primaryCount);
      }
      target("flockTransmission", one);
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
      if (totalBoids > 0) {
        uIsBird[1] = 1; uComponent[1] = 1; uUseGlassMask[1] = 0; uLightOffset[1] = 0;
        uniforms(gl, diskVis, layerView);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 8, totalBoids);
      }
      gl.disable(gl.BLEND);
      for (let i = 0; i < unitEntries.length; i++) {
        const entry = unitEntries[i];
        gl.activeTexture(gl.TEXTURE0 + entry[1]);
        gl.bindTexture(gl.TEXTURE_2D, layers[entry[0]].texture);
      }
      gl.activeTexture(gl.TEXTURE0);
      return samplers;
    }
    return { resize, draw };
  }

  function lightingSizeFor(width, sceneHeight) {
    const ratio = Math.min(.76, 1060 / width, 1680 / sceneHeight);
    return [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(sceneHeight * ratio))];
  }

  async function createPipeline(gl, boidTexture, sceneTextures, splitLights) {
    const revision = new URLSearchParams(location.search).get("shader-rev");
    // An explicit test revision changes the GLSL source used for the browser's cache key.
    const revisionDirective = /^[1-9]\d{0,8}$/.test(revision) ? `\n#define RADIANCE_TEST_REVISION ${revision}\n` : "";
    const specs = [[cascadeShader(splitLights, splitLights)], [integrate], [resolveShader(splitLights)], [composite]];
    if (splitLights) specs.push(diskVisProgram, primaryGlassProgram, boidGlassProgram, [gatherProgram(true)], dividerLightProgram);
    const programs = specs.map(([fragment, vertexSource]) => [fragment + revisionDirective, vertexSource]);
    const t0 = performance.now();
    const lightLayers = splitLights ? createLightLayers(gl) : null;
    const intervals = [[0, .058], [.058, .21], [.21, .74], [.74, 2.6]];
    const format = gl.getExtension("EXT_color_buffer_float") ? gl.RGBA16F : gl.RGBA8;
    const packedLighting = ["1i", Number(format === gl.RGBA8)];
    const columnLimit = Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / 512) * 8;
    function attachColor(target, filter, storage = gl.RGBA8, check = false) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, storage, target.width, target.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texture, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      if (check && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error("Incomplete lighting buffer");
      return texture;
    }
    const createPasses = (columns, rows, internalFormat, checkFirst = false) => intervals.map((interval, i) => {
      const grid = [columns >> i, rows >> i];
      const directions = 8 * 4 ** i;
      const check = checkFirst && i === 0;
      const target = createTarget(gl, grid[0] * directions, grid[1], splitLights ? gl.RGBA32F : internalFormat, gl.NEAREST, check);
      const transmission = splitLights ? null : attachColor(target, gl.NEAREST, gl.RGBA8, check);
      return { ...target, transmission, grid, directions, interval };
    });
    let originalPasses;
    // Allocate targets and verify FBO formats before submitting shader compiles so
    // checkFramebufferStatus never stalls behind compileShader/linkProgram in the queue.
    const refinedPasses = createPasses(Math.min(64, columnLimit), 48, format, true);
    const integrated = createTarget(gl, ...refinedPasses[0].grid, format, gl.LINEAR, true);
    const empty = createTarget(gl, 1, 1, gl.RGBA8, gl.LINEAR, false);
    const reflectionTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, reflectionTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, reflectorSamples, maxReflectors);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    let shadingTargets = [];
    let shadingIndex = 0;
    let hasPrevScene = false;
    let prevSceneBounds = [0, 0, 1, 1];
    function makeShadingTarget(width, height) {
      return createTarget(gl, width, height, format, gl.LINEAR, false);
    }
    function resizeTargets(lightingSize) {
      if (shadingTargets[0]?.width !== lightingSize[0] || shadingTargets[0]?.height !== lightingSize[1]) {
        for (const old of shadingTargets) {
          gl.deleteFramebuffer(old.buffer);
          gl.deleteTexture(old.texture);
        }
        shadingTargets = [makeShadingTarget(...lightingSize), makeShadingTarget(...lightingSize)];
        lightLayers?.resize(...lightingSize);
        shadingIndex = 0;
        hasPrevScene = false;
      }
    }
    resizeTargets(lightingSizeFor(document.documentElement.clientWidth, innerHeight + 2 * scrollGuardHeight(innerHeight)));
    const compiling = createProgramsAsync(gl, programs);
    const [trace, average, shade, present, diskVis, primaryGlass, boidGlass, gather, dividerLight] = await compiling;
    const lightPrograms = { diskVis, primaryGlass, boidGlass, dividerLight, title: null, gather };
    let secondaryStarted = false;
    let secondaryQueued = false;
    let originalPrograms = null;
    let originalPending = null;
    window.__rcCompileMs = Math.round(performance.now() - t0);
    function renderPasses(environment, screenSize, lightingSize, scrollOffset, useHighQuality, rebuild, boidPack, writeTarget, prevTarget, revealValue, activeTrace, activeGather, reuseDirect = false) {
      const passes = useHighQuality ? refinedPasses : originalPasses;
      if (rebuild) {
        gl.activeTexture(gl.TEXTURE8);
        gl.bindTexture(gl.TEXTURE_2D, hasPrevScene ? prevTarget.texture : empty.texture);
        gl.activeTexture(gl.TEXTURE0);
      }
      for (let i = rebuild ? passes.length - 1 : -1; i >= 0; i--) {
        const level = passes[i];
        const parent = passes[i + 1];
        drawTo(gl, level.buffer, level.width, level.height);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, parent?.transmission ?? empty.texture);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, parent?.texture ?? empty.texture);
        uniforms(gl, activeTrace, {
          ...environment,
          ...sceneTextures.uniforms,
          packedLighting,
          parent: ["1i", 0],
          parentTransmission: ["1i", 2],
          reflectorLight: ["1i", 1],
          prevScene: ["1i", 8],
          prevSceneBounds: ["4f", ...prevSceneBounds],
          hasPrevBounce: ["1i", Number(hasPrevScene)],
          multiBounce: ["1i", Number(bounceEnabled)],
          grid: ["2i", ...level.grid],
          parentGrid: ["2i", ...(parent?.grid ?? [1, 1])],
          interval: ["2f", ...level.interval],
          directions: ["1i", level.directions],
          bridgeTaps: ["1i", 16],
          mergeParent: ["1i", Number(Boolean(parent))],
          refinedMerge: ["1i", Number(useHighQuality)],
        });
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      if (rebuild && useHighQuality) {
        drawTo(gl, integrated.buffer, integrated.width, integrated.height);
        gl.bindTexture(gl.TEXTURE_2D, passes[0].texture);
        uniforms(gl, average, { ...environment, ...sceneTextures.uniforms, field: ["1i", 0], grid: ["2i", ...passes[0].grid] });
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      const view = {
        ...environment,
        ...sceneTextures.uniforms,
        blockerCount: ["1i", sceneData.viewBlockerCount],
        glassCount: ["1i", sceneData.viewGlassCount],
        refined: ["1i", Number(useHighQuality)],
        gatherNeighbors: ["1i", 9],
        baseGrid: ["2i", ...passes[0].grid],
        field: ["1i", 0],
        surfaceField: ["1i", 10],
        cornerSteps: ["1i", 12],
        raster: ["2f", ...lightingSize],
        screenSize: ["2f", ...screenSize],
        scrollOffset: ["1f", scrollOffset],
      };
      const fieldTexture = useHighQuality ? integrated.texture : passes[0].texture;
      lightPrograms.gather = activeGather;
      const lightSamplers = lightLayers?.draw(lightPrograms, view, fieldTexture, rebuild, boidPack, reuseDirect);
      drawTo(gl, writeTarget.buffer, ...lightingSize);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fieldTexture);
      const debugPass = passes[probeLevelIndex];
      uniforms(gl, shade, {
        ...view,
        ...lightSamplers,
        packedLighting,
        reflectorLight: ["1i", 1],
        revealProgress: ["1f", revealValue],
        showProbes: ["1i", Number(inspecting)],
        debugGrid: ["2i", ...debugPass.grid],
        debugDirections: ["1i", debugPass.directions],
        debugInterval: ["2f", ...debugPass.interval],
        debugBounce: ["1i", Number(bounceEnabled)],
        splitPosition: ["1f", split],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    function draw(environment, reflections, screenSize, lightingSize, scrollOffset, highQuality, rebuild, boidPack, emitterTexData) {
      resizeTargets(lightingSize);
      sceneTextures.uploadGeometry(sceneData.texUploadVersion, sceneData.blockerTexData, sceneData.glassTexData);
      if (emitterTexData) sceneTextures.uploadEmitters(emitterTexData);
      if (reflections) {
        gl.activeTexture(gl.TEXTURE1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, reflectorSamples, maxReflectors, gl.RGBA, gl.FLOAT, reflections);
        gl.activeTexture(gl.TEXTURE0);
      }
      if (boidPack) {
        if (boidPack.rows) uploadBoids(gl, boidTexture, boidPack.buf, boidPack.rows);
        if (boidPack.cullRows) sceneTextures.uploadLightCull(boidPack.cullBuf, boidPack.cullRows);
      }
      let useHighQuality = highQuality;
      let activeTrace = trace;
      let activeGather = gather;
      if (!highQuality && splitLights) {
        if (originalPrograms) {
          activeTrace = originalPrograms.trace;
          activeGather = originalPrograms.gather;
        } else {
          useHighQuality = true;
          if (!originalPending) {
            originalPending = createProgramsAsync(gl, [
              [cascadeShader(splitLights, false) + revisionDirective],
              [gatherProgram(false) + revisionDirective],
            ]).then(([oTrace, oGather]) => {
              originalPrograms = { trace: oTrace, gather: oGather };
              schedule();
            }).catch(console.warn);
          }
        }
      }
      if (!useHighQuality && !originalPasses) originalPasses = createPasses(Math.min(48, columnLimit), 40, gl.RGBA8);

      const revealValue = environment.revealProgress[1];
      // Pre-seed multi-bounce at full intensity on the very first frame so frame 1
      // already has converged global illumination with no frame-2 brightness pop.
      const seedBounce = !hasPrevScene && bounceEnabled;
      if (seedBounce) {
        const seedTarget = shadingTargets[shadingIndex];
        renderPasses(environment, screenSize, lightingSize, scrollOffset, useHighQuality, true, boidPack, seedTarget, shadingTargets[1 - shadingIndex], 1, activeTrace, activeGather);
        prevSceneBounds = [0, scrollOffset, screenSize[0], screenSize[1]];
        hasPrevScene = true;
        shadingIndex = 1 - shadingIndex;
        rebuild = true;
      }

      const writeTarget = shadingTargets[shadingIndex];
      const prevTarget = shadingTargets[1 - shadingIndex];
      renderPasses(environment, screenSize, lightingSize, scrollOffset, useHighQuality, rebuild, boidPack, writeTarget, prevTarget, revealValue, activeTrace, activeGather, seedBounce);

      drawTo(gl, null, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, writeTarget.texture);
      uniforms(gl, present, {
        packedLighting,
        sceneColor: ["1i", 0],
        raster: ["2f", canvas.width, canvas.height],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Keep the full-intensity bounce seed frozen during the brief optical ramp.
      if (!hasPrevScene || revealValue >= 1) {
        prevSceneBounds = [0, scrollOffset, screenSize[0], screenSize[1]];
        hasPrevScene = true;
        shadingIndex = 1 - shadingIndex;
      }
    }
    draw.packSplitBoids = splitLights;
    draw.warmupSecondary = (urgent = false) => {
      if (!splitLights || secondaryStarted) return;
      if (!urgent) {
        if (!secondaryQueued) {
          secondaryQueued = true;
          // Defer the optional title-hover shader until idle so it never
          // collides with initial frame PSO creation or page scroll.
          const run = () => {
            if (pipeline === draw) draw.warmupSecondary(true);
          };
          setTimeout(() => {
            if ("requestIdleCallback" in window) requestIdleCallback(run, { timeout: 2500 });
            else run();
          }, 2200);
        }
        return;
      }
      secondaryStarted = true;
      createProgramsAsync(gl, [[titleProgram + revisionDirective]])
        .then(([compiledTitle]) => {
          lightPrograms.title = compiledTitle;
          if (activeTitle) schedule(true);
        })
        .catch(console.warn);
    };
    draw.reflectance = reflectance;
    return draw;
  }

  let texUploadVersion = 0;
  const reflectorSources = [];
  const glassAttenScratch = [1, 1, 1];
  const pointScratch = [0, 0];
  const targetScratch = [0, 0];
  const bounceLightsScratch = [];
  const boidItemPool = [];
  const plainScratch = [];
  const glassScratch = [];
  const splitBoidPack = {
    buf: boidMembersBuf,
    rows: 0,
    totalBoids: 0,
    plainCount: 0,
    glassCount: 0,
    cullBuf: lightCullBuf,
    cullRows: 0,
  };
  const legacyBoidPack = {
    buf: boidMembersBuf,
    rows: 0,
    totalBoids: 0,
    plainCount: 0,
    glassCount: 0,
    cullBuf: null,
    cullRows: 0,
  };

  function writeBlockerTexSlot(box, dst) {
    const off = dst * 4;
    blockerTexBuf[off] = box[0];
    blockerTexBuf[off + 1] = box[1];
    blockerTexBuf[off + 2] = box[2];
    blockerTexBuf[off + 3] = box[3];
    const r = box[4] || 0;
    const c = box[5] || 0;
    const rOff = (maxBlockers + dst) * 4;
    blockerTexBuf[rOff] = (c & 1) ? 0 : r;
    blockerTexBuf[rOff + 1] = (c & 2) ? 0 : r;
    blockerTexBuf[rOff + 2] = (c & 4) ? 0 : r;
    blockerTexBuf[rOff + 3] = (c & 8) ? 0 : r;
  }

  function writeGlassTexSlot(pane, abs, tint, dst) {
    const off = dst * 4;
    const box = pane.box;
    glassTexBuf[off] = box[0];
    glassTexBuf[off + 1] = box[1];
    glassTexBuf[off + 2] = box[2];
    glassTexBuf[off + 3] = box[3];
    const optOff = (maxGlassPanes + dst) * 4;
    glassTexBuf[optOff] = abs[0];
    glassTexBuf[optOff + 1] = abs[1];
    glassTexBuf[optOff + 2] = abs[2];
    glassTexBuf[optOff + 3] = pane.angle;
    const tintOff = (maxGlassPanes * 2 + dst) * 4;
    glassTexBuf[tintOff] = tint[0];
    glassTexBuf[tintOff + 1] = tint[1];
    glassTexBuf[tintOff + 2] = tint[2];
    glassTexBuf[tintOff + 3] = 0;
  }

  function partitionViewGeometry(scrollOffset, sceneHeightUnits) {
    if (sceneData.lastBandScroll === scrollOffset) return;
    sceneData.lastBandScroll = scrollOffset;
    const bandMargin = pointLightReach + .04;
    const minY = scrollOffset - bandMargin;
    const maxY = scrollOffset + sceneHeightUnits + bandMargin;
    const { blockers, blockerCount, panes, glassCount, glassTint, viewBlockers, viewGlassCircles } = sceneData;

    viewBlockers.length = 0;
    let bDst = 0;
    for (let i = 0; i < blockerCount; i++) {
      const box = blockers[i];
      if (box[1] + box[3] >= minY && box[1] - box[3] <= maxY) {
        writeBlockerTexSlot(box, bDst++);
        viewBlockers.push({ x: box[0], y: box[1], w: box[2], h: box[3] });
      }
    }
    sceneData.viewBlockerCount = bDst;
    for (let i = 0; i < blockerCount; i++) {
      const box = blockers[i];
      if (box[1] + box[3] < minY || box[1] - box[3] > maxY) {
        writeBlockerTexSlot(box, bDst++);
      }
    }

    viewGlassCircles.length = 0;
    let gDst = 0;
    for (let i = 0; i < glassCount; i++) {
      const pane = panes[i];
      if (pane.y + pane.reach >= minY && pane.y - pane.reach <= maxY) {
        writeGlassTexSlot(pane, glassAbsorption[i], glassTint[i], gDst++);
        viewGlassCircles.push({ x: pane.x, y: pane.y, r: pane.reach });
      }
    }
    sceneData.viewGlassCount = gDst;
    for (let i = 0; i < glassCount; i++) {
      const pane = panes[i];
      if (pane.y + pane.reach < minY || pane.y - pane.reach > maxY) {
        writeGlassTexSlot(pane, glassAbsorption[i], glassTint[i], gDst++);
      }
    }

    sceneData.texUploadVersion = ++texUploadVersion;
  }

  function fillLightCullRow(row, lx, ly, lr, reach, glassPad) {
    const base = row * cullTexWidth;
    const viewBlockers = sceneData.viewBlockers;
    const bLen = viewBlockers.length;
    const bLim = reach + lr + .002;
    const bLimSq = bLim * bLim;
    let bCount = 0;
    for (let i = 0; i < bLen; i++) {
      const b = viewBlockers[i];
      let dx = Math.abs(lx - b.x) - b.w;
      if (dx < 0) dx = 0;
      let dy = Math.abs(ly - b.y) - b.h;
      if (dy < 0) dy = 0;
      if (dx * dx + dy * dy <= bLimSq) {
        lightCullBuf[base + 1 + bCount++] = i;
      }
    }
    lightCullBuf[base] = bCount;

    const viewGlassCircles = sceneData.viewGlassCircles;
    const gLen = viewGlassCircles.length;
    let gCount = 0;
    for (let i = 0; i < gLen; i++) {
      const g = viewGlassCircles[i];
      const lim = reach + g.r + glassPad;
      const dx = lx - g.x;
      const dy = ly - g.y;
      if (dx * dx + dy * dy <= lim * lim) {
        lightCullBuf[base + cullGlassCol + 1 + gCount++] = i;
      }
    }
    lightCullBuf[base + cullGlassCol] = gCount;
    return gCount;
  }

  function layout() {
    const extinctionFor = color => color.map(channel => 1.4 + (1 - channel) * 46);
    const materials = colorStudy ? { cobalt: palette.cyan, amethyst: palette.violet, amber: [1, .66, .20] }
      : { cobalt: [.16, .54, 1], amethyst: [.7, .3, .92], amber: [1, .66, .20] };
    needsLayout = false;
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    const unit = Math.max(width, 650);
    const scrollMargin = scrollGuardHeight(height);
    const sceneHeight = height + 2 * scrollMargin;
    const lightingSize = lightingSizeFor(width, sceneHeight);
    sizePageCanvas(canvas, width, sceneHeight);
    const blockers = [];
    const fixtures = [];
    const dividers = [];
    const reflectors = [];
    const opening = opticsStage.getBoundingClientRect();
    const stageX = opening.left / unit;
    const stageY = (opening.top + window.scrollY) / unit;
    const stageWidth = opening.width / unit;
    const stageHeight = opening.height / unit;
    const opticsBox = [stageX + stageWidth * .5, stageY + stageHeight * .5, stageWidth * .5, stageHeight * .5];
    const panes = [];
    const glassTint = [];
    glassAbsorption = [];
    for (const marker of sceneGlass) {
      const rect = marker.getBoundingClientRect();
      if (!rect.width || !rect.height || panes.length >= maxGlassPanes) continue;
      const x = (rect.left + rect.width * .5) / unit;
      const y = (rect.top + window.scrollY + rect.height * .5) / unit;
      const w = rect.width * .5 / unit;
      const h = rect.height * .5 / unit;
      const angle = Number(marker.dataset.angle);
      panes.push({
        box: [x, y, w, h],
        x, y, w, h, angle,
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        reach: Math.sqrt(w * w + h * h),
      });
      const color = palette[marker.dataset.sceneGlass];
      glassTint.push(color);
      glassAbsorption.push(extinctionFor(color));
    }

    const stripBoundsList = galleryStrips.map(strip => [strip, strip.getBoundingClientRect()]);
    for (const element of document.querySelectorAll("[data-baffle], [data-emitter], [data-aperture-baffle]")) {
      const frame = element.closest(".environment-open") ?? element;
      let { left, right, top, bottom } = frame.getBoundingClientRect();
      const stripBounds = stripBoundsList.find(([strip]) => strip.contains(element))?.[1];
      const clipped = Boolean(stripBounds);
      let clippedCorners = 0;
      if (clipped) {
        if (left < stripBounds.left) clippedCorners |= 9;
        if (right > stripBounds.right) clippedCorners |= 6;
        if (top < stripBounds.top) clippedCorners |= 3;
        if (bottom > stripBounds.bottom) clippedCorners |= 12;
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
        const radius = element.hasAttribute("data-aperture-baffle")
          ? parseFloat(getComputedStyle(frame).borderTopLeftRadius) || 0 : 0;
        box.push(Math.min(radius, (right - left) * .5, (bottom - top) * .5) / unit, clippedCorners);
        blockers.push(box);
        if (element.dataset.reflector) reflectors.push({ box: box.slice(0, 4), color: materials[element.dataset.reflector] });
      } else {
        const color = palette[element.dataset.emitter] ?? palette.prism;
        // Aperture's divider draws its thin face in CSS. The shader supplies its chromatic glow.
        const divider = element.parentElement.classList.contains("partition");
        if (divider) {
          element.style.setProperty("--divider-light", `rgb(${color.map(channel => channel * 255).join(" ")})`);
          dividers.push({
            element,
            box,
            docX: (left + right) * .5,
            docY: (top + bottom) * .5 + window.scrollY,
          });
        }
        fixtures.push({ shape: box, color, kind: divider ? 2 : 0 });
      }
    }
    flock?.layout(unit, blockers, panes);

    if (!initializedPosition) {
      const bounds = chamber?.getBoundingClientRect();
      const center = bounds ? bounds.top + bounds.height * .61 : -1;
      if (bounds && center >= height * .12 && center <= height * .88) {
        light[0] = (bounds.left + bounds.width * .43) / width;
        light[1] = center / height;
      } else {
        light[0] = .82;
        light[1] = .64;
      }
      [destination[0], destination[1]] = light;
      initializedPosition = true;
    }

    let heroCenterDoc = null;
    if (heroWordmark) {
      const hRect = heroWordmark.getBoundingClientRect();
      heroCenterDoc = [hRect.left + hRect.width * .5, hRect.top + window.scrollY + hRect.height * .5];
    }

    const blockerCount = Math.min(blockers.length, maxBlockers);
    const sortedBlockers = [];
    for (let i = 0; i < blockers.length; i++) {
      const b = blockers[i];
      sortedBlockers.push({
        x: b[0], y: b[1], w: b[2], h: b[3],
        r: b[4] || 0, c: b[5] || 0,
        minY: b[1] - b[3], maxY: b[1] + b[3],
      });
    }
    sortedBlockers.sort((a, b) => a.minY - b.minY);
    const glassCount = Math.min(panes.length, maxGlassPanes);
    const baseColor = colorStudy?.base ?? [.035, .055, .082];
    const floorColor = colorStudy?.floor ?? [.024, .033, .052];

    sceneData = {
      unit, clientWidth: width, heroCenterDoc,
      screenSize: [width / unit, height / unit], lightingSize,
      sceneSize: [width / unit, sceneHeight / unit], height, sceneHeight, scrollMargin,
      blockers, sortedBlockers, blockerCount, fixtures, dividers, reflectors, opticsBox, panes, glassCount, glassTint,
      geometryVersion: ++geometryVersion, texUploadVersion: 0, lastBandScroll: NaN,
      blockerTexData: blockerTexBuf, glassTexData: glassTexBuf,
      viewBlockerCount: blockerCount, viewGlassCount: glassCount,
      viewBlockers: [], viewGlassCircles: [],
      geometry: {
        baseColor: ["3f", ...baseColor],
        floorColor: ["3f", ...floorColor],
        wallColor: ["3f", ...(colorStudy?.floor.map(channel => channel + .044) ?? [.065, .085, .114])],
        lightingTint: ["3f", ...(colorStudy ? [.77, .77, .77] : [.69, .72, .91])],
        blockerCount: ["1i", blockerCount],
        "reflectors[0]": ["4fv", new Float32Array(reflectors.flatMap(({ box }) => box))],
        glassCount: ["1i", glassCount],
        opticsArea: ["4f", ...opticsBox],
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

  function blockerRadius(x, y, radius = 0, clippedCorners = 0) {
    const corner = y < 0 ? (x < 0 ? 1 : 2) : (x < 0 ? 8 : 4);
    return clippedCorners & corner ? 0 : radius;
  }

  function blocked(from, to, sortedBlockers) {
    const fx = from[0], fy = from[1];
    const tx = to[0], ty = to[1];
    const dx = tx - fx;
    const dy = ty - fy;
    const left = fx < tx ? fx : tx;
    const right = fx > tx ? fx : tx;
    const top = fy < ty ? fy : ty;
    const bottom = fy > ty ? fy : ty;
    const invDx = dx ? 1 / dx : 0;
    const invDy = dy ? 1 / dy : 0;
    const signDx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const signDy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const segLenSq = dx * dx + dy * dy;
    const n = sortedBlockers.length;
    for (let i = 0; i < n; i++) {
      const b = sortedBlockers[i];
      if (b.minY > bottom) break;
      if (b.maxY < top) continue;
      const x = b.x, y = b.y, halfWidth = b.w, halfHeight = b.h;
      if (right < x - halfWidth || left > x + halfWidth) continue;
      const entranceX = dx ? (x - signDx * halfWidth - fx) * invDx : -Infinity;
      const exitX = dx ? (x + signDx * halfWidth - fx) * invDx : Infinity;
      const entranceY = dy ? (y - signDy * halfHeight - fy) * invDy : -Infinity;
      const exitY = dy ? (y + signDy * halfHeight - fy) * invDy : Infinity;
      let entry = entranceX > entranceY ? entranceX : entranceY;
      if (entry < 0) entry = 0;
      let exit = exitX < exitY ? exitX : exitY;
      if (exit > 1) exit = 1;
      if (entry > exit) continue;
      if (b.r) {
        const localX = fx + entry * dx - x, localY = fy + entry * dy - y;
        const r = blockerRadius(localX, localY, b.r, b.c);
        if (r) {
          const cornerX = Math.abs(localX) - halfWidth + r;
          const cornerY = Math.abs(localY) - halfHeight + r;
          const gap = cornerX * cornerX + cornerY * cornerY - r * r;
          if (cornerX > 0 && cornerY > 0 && gap > 0) {
            const along = (localX < 0 ? -1 : localX > 0 ? 1 : 0) * cornerX * dx +
                          (localY < 0 ? -1 : localY > 0 ? 1 : 0) * cornerY * dy;
            const discriminant = along * along - segLenSq * gap;
            if (along >= 0 || discriminant < 0) continue;
            if (entry + gap / (-along + Math.sqrt(discriminant)) > exit) continue;
          }
        }
      }
      return true;
    }
    return false;
  }

  function wallClearance(point, maxNeeded = Infinity) {
    const px = point[0], py = point[1];
    const sorted = sceneData.sortedBlockers;
    const n = sorted.length;
    let distance = maxNeeded;
    for (let i = 0; i < n; i++) {
      const b = sorted[i];
      if (b.minY - py >= distance) break;
      if (py - b.maxY >= distance) continue;
      const localX = px - b.x;
      const absX = localX < 0 ? -localX : localX;
      const baseDx = absX - b.w;
      if (baseDx >= distance) continue;
      const localY = py - b.y;
      const absY = localY < 0 ? -localY : localY;
      const baseDy = absY - b.h;
      if (baseDy >= distance) continue;
      let d;
      if (b.r === 0) {
        if (baseDx > 0 && baseDy > 0) d = Math.sqrt(baseDx * baseDx + baseDy * baseDy);
        else d = baseDx > baseDy ? baseDx : baseDy;
      } else {
        const r = blockerRadius(localX, localY, b.r, b.c);
        const dx = baseDx + r;
        const dy = baseDy + r;
        const ox = dx > 0 ? dx : 0;
        const oy = dy > 0 ? dy : 0;
        const inner = dx > dy ? dx : dy;
        d = (ox > 0 && oy > 0 ? Math.sqrt(ox * ox + oy * oy) : ox + oy) + (inner < 0 ? inner : 0) - r;
      }
      if (d < distance) {
        distance = d;
        if (distance <= 0) return distance;
      }
    }
    return distance;
  }

  function glassFilter(from, to, distance) {
    glassAttenScratch[0] = 1;
    glassAttenScratch[1] = 1;
    glassAttenScratch[2] = 1;
    const { opticsBox, panes } = sceneData;
    const fx = from[0], fy = from[1], tx = to[0], ty = to[1];
    const minX = fx < tx ? fx : tx, maxX = fx > tx ? fx : tx;
    const minY = fy < ty ? fy : ty, maxY = fy > ty ? fy : ty;
    const scale = distance * 1.06 / opticsBox[2];
    const n = panes.length;
    for (let i = 0; i < n; i++) {
      const p = panes[i];
      const r = p.reach;
      if (minX > p.x + r || maxX < p.x - r || minY > p.y + r || maxY < p.y - r) continue;
      const cos = p.cos, sin = p.sin;
      const ax = (fx - p.x) * cos + (fy - p.y) * sin;
      const ay = (fy - p.y) * cos - (fx - p.x) * sin;
      const bx = (tx - p.x) * cos + (ty - p.y) * sin;
      const by = (ty - p.y) * cos - (tx - p.x) * sin;
      let begin = 0;
      let end = 1;
      const dx = bx - ax;
      if (Math.abs(dx) < 1e-9) {
        if (Math.abs(ax) > p.w) end = 0;
      } else {
        const near = (-p.w - ax) / dx;
        const far = (p.w - ax) / dx;
        const lo = near < far ? near : far;
        const hi = near > far ? near : far;
        if (lo > begin) begin = lo;
        if (hi < end) end = hi;
      }
      const dy = by - ay;
      if (Math.abs(dy) < 1e-9) {
        if (Math.abs(ay) > p.h) end = 0;
      } else {
        const near = (-p.h - ay) / dy;
        const far = (p.h - ay) / dy;
        const lo = near < far ? near : far;
        const hi = near > far ? near : far;
        if (lo > begin) begin = lo;
        if (hi < end) end = hi;
      }
      if (end <= begin) continue;
      const thickness = (end - begin) * scale;
      const abs = glassAbsorption[i];
      glassAttenScratch[0] *= Math.exp(-thickness * abs[0]);
      glassAttenScratch[1] *= Math.exp(-thickness * abs[1]);
      glassAttenScratch[2] *= Math.exp(-thickness * abs[2]);
    }
    return glassAttenScratch;
  }

  function reflectance(direct, pointLights) {
    if (!bounceEnabled) return null;
    reflectorBuf.fill(0);
    reflectorSources.length = 0;
    for (let i = 0; i < direct.length; i++) {
      const d = direct[i];
      reflectorSources.push({ x: d.shape[0], y: d.shape[1], color: d.color, power: d.kind === 1 ? .19 : 1, falloffScale: 1 });
    }
    for (let i = 0; i < pointLights.length; i++) {
      const pl = pointLights[i];
      const disk = pl.disk;
      const radius = disk[2], intensity = disk[3];
      if (radius <= 0 || intensity <= 0) continue;
      const x = disk[0], y = disk[1], color = pl.color, power = .43 * intensity, falloffScale = pl.falloffScale ?? 1;
      reflectorSources.push({ x: x - .72 * radius, y, color, power, falloffScale });
      reflectorSources.push({ x, y, color, power, falloffScale });
      reflectorSources.push({ x: x + .72 * radius, y, color, power, falloffScale });
    }
    const sortedBlockers = sceneData.sortedBlockers;
    const reflectors = sceneData.reflectors;
    const srcCount = reflectorSources.length;
    const invSamples = 1 / (reflectorSamples - 1);
    for (let row = 0; row < reflectors.length; row++) {
      const { box, color } = reflectors[row];
      const rx = box[0], ry = box[1], rw = box[2], rh = box[3];
      const py = ry - rh - .00025;
      pointScratch[1] = py;
      for (let sample = 0; sample < reflectorSamples; sample++) {
        const px = rx + rw * (2 * sample * invSamples - 1);
        pointScratch[0] = px;
        const index = (row * reflectorSamples + sample) * 4;
        for (let s = 0; s < srcCount; s++) {
          const source = reflectorSources[s];
          const facing = py - source.y;
          if (facing <= .002) continue;
          const dx = px - source.x;
          const distance = Math.sqrt(dx * dx + facing * facing);
          const falloffDistance = distance * source.falloffScale;
          if (falloffDistance > .72) continue;
          targetScratch[0] = source.x;
          targetScratch[1] = source.y;
          if (blocked(pointScratch, targetScratch, sortedBlockers)) continue;
          const t = falloffDistance / .16;
          const gain = source.power * facing / distance / (1 + t * t);
          const filter = glassFilter(pointScratch, targetScratch, distance);
          reflectorBuf[index] += color[0] * source.color[0] * gain * filter[0];
          reflectorBuf[index + 1] += color[1] * source.color[1] * gain * filter[1];
          reflectorBuf[index + 2] += color[2] * source.color[2] * gain * filter[2];
        }
        const e0 = reflectorBuf[index];
        const e1 = reflectorBuf[index + 1];
        const e2 = reflectorBuf[index + 2];
        reflectorBuf[index] = e0 / (1 + e0);
        reflectorBuf[index + 1] = e1 / (1 + e1);
        reflectorBuf[index + 2] = e2 / (1 + e2);
      }
    }
    return reflectorBuf;
  }

  function emittersFor(scroll, height) {
    return sceneData.fixtures.filter(({ shape }) => shape[1] >= scroll - .92 && shape[1] <= scroll + height + .92);
  }

  function pointLightRadius(x, y) {
    pointScratch[0] = x;
    pointScratch[1] = y;
    const clearance = wallClearance(pointScratch, .01925);
    return clearance <= .00025 ? 0 : Math.min(.019, clearance - .00025);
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
      const dx = px - x, dy = py - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < nearest) nearest = d;
    }
    // Hand the light off to its pinned copy when the two positions coincide.
    const separation = Math.min(1, Math.max(0, (nearest - .006) / .044));
    const intensity = separation * separation * (3 - 2 * separation);
    return [{ disk: [x, y, pointLightRadius(x, y), intensity], color: lightColor }, ...placed];
  }

  function advanceLight(time, screenSize, unit) {
    const dx = destination[0] - light[0];
    const dy = destination[1] - light[1];
    if (reducedMotion.matches || Math.sqrt((dx * screenSize[0]) ** 2 + (dy * screenSize[1]) ** 2) * unit <= .75) {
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

  function writePackedBoid(idx, item) {
    const row = (idx / maxBoidMembers) | 0;
    const col = idx - row * maxBoidMembers;
    const off = (row * boidTextureWidth + col) * 4;
    boidMembersBuf[off] = item.x;
    boidMembersBuf[off + 1] = item.y;
    boidMembersBuf[off + 2] = item.r;
    boidMembersBuf[off + 3] = item.energy;
    const cOff = off + maxBoidMembers * 4;
    boidMembersBuf[cOff] = item.color[0];
    boidMembersBuf[cOff + 1] = item.color[1];
    boidMembersBuf[cOff + 2] = item.color[2];
    boidMembersBuf[cOff + 3] = 0;
    fillLightCullRow(maxPrimaryLights + idx, item.x, item.y, item.r, boidLightReach, .012);
  }

  function render(time) {
    frame = 0;
    if (!pipeline) return;
    if (needsLayout) layout();
    const { unit, clientWidth, heroCenterDoc, screenSize, sceneSize, height, sceneHeight, scrollMargin, lightingSize, geometry } = sceneData;
    const viewTop = Math.max(0, window.scrollY);
    const scroll = viewTop / unit;
    const flockMoving = flockEnabled && opticalPlaying && !reducedMotion.matches && !document.hidden;
    // Count startup toward the optical reveal so a cold driver can present
    // full intensity as soon as the lighting is ready.
    let revealProgress = 1;
    if (!reducedMotion.matches) {
      if (!pipeline.isOpening) {
        revealProgress = Math.min(1, time / lightingRevealDuration);
      } else {
        lightingRevealStart ??= time;
        revealProgress = Math.min(1, Math.max(0, (time - lightingRevealStart) / lightingRevealDuration));
      }
    }
    const revealing = revealProgress < 1;
    if (!fieldDirty && !scrollDirty && !revealing && flockMoving && renderTime !== undefined && time - renderTime < 31) {
      schedule(true);
      return;
    }
    scrollDirty = false;
    renderTime = flockMoving ? time : undefined;
    // Extra coverage lets the browser scroll the last frame with the DOM while
    // the renderer works on the next frame.
    const guard = scrollMargin * .25;
    if (sceneTop < 0 || (sceneTop > 0 && viewTop < sceneTop + guard) || viewTop + height > sceneTop + sceneHeight - guard) {
      sceneTop = Math.max(0, Math.round(viewTop - scrollMargin));
      canvas.style.transform = `translateY(${sceneTop}px)`;
    }
    const scrollOffset = sceneTop / unit;
    partitionViewGeometry(scrollOffset, sceneSize[1]);

    const refined = qualityMode === "refined";
    const moving = advanceLight(time, screenSize, unit);
    const primaryPointLights = pointLightsFor(scroll);
    const flockGroups = flockEnabled
      ? flock.update(time, scroll, screenSize[1], flockMoving, pointLightReach, true)
      : [];

    const primaryCount = Math.min(primaryPointLights.length, maxPrimaryLights);
    let pointCount = 0;
    for (let i = 0; i < primaryCount; i++) {
      const pl = primaryPointLights[i];
      const off4 = pointCount * 4;
      pointSourcesBuf[off4] = pl.disk[0];
      pointSourcesBuf[off4 + 1] = pl.disk[1];
      pointSourcesBuf[off4 + 2] = pl.disk[2];
      pointSourcesBuf[off4 + 3] = pl.disk[3];
      const off3 = pointCount * 3;
      pointColorsBuf[off3] = pl.color[0];
      pointColorsBuf[off3 + 1] = pl.color[1];
      pointColorsBuf[off3 + 2] = pl.color[2];
      pointCount++;
    }
    for (let i = 0; i < flockGroups.length && pointCount < maxPointLights; i++) {
      const g = flockGroups[i];
      const off4 = pointCount * 4;
      pointSourcesBuf[off4] = g.x;
      pointSourcesBuf[off4 + 1] = g.y;
      pointSourcesBuf[off4 + 2] = 0;
      pointSourcesBuf[off4 + 3] = g.intensity ?? 1;
      const off3 = pointCount * 3;
      pointColorsBuf[off3] = g.color[0];
      pointColorsBuf[off3 + 1] = g.color[1];
      pointColorsBuf[off3 + 2] = g.color[2];
      pointCount++;
    }

    let boidPack = null;
    if (pipeline.packSplitBoids) {
      for (let i = 0; i < primaryCount; i++) {
        const d = primaryPointLights[i].disk;
        if (d[2] * d[3] > 0) fillLightCullRow(i, d[0], d[1], d[2], pointLightReach, .026);
        else {
          lightCullBuf[i * cullTexWidth] = 0;
          lightCullBuf[i * cullTexWidth + cullGlassCol] = 0;
        }
      }
      plainScratch.length = 0;
      glassScratch.length = 0;
      const viewGlassCircles = sceneData.viewGlassCircles;
      const gLen = viewGlassCircles.length;
      const minVisY = scrollOffset - boidLightReach;
      const maxVisY = scrollOffset + sceneSize[1] + boidLightReach;
      const minVisX = -boidLightReach;
      const maxVisX = sceneSize[0] + boidLightReach;
      let poolUsed = 0;
      for (let row = 0; row < flockGroups.length; row++) {
        const members = flockGroups[row].members;
        for (let col = 0; col < members.length && poolUsed < maxBoidSlots; col++) {
          const m = members[col];
          if (m.energy <= 0) continue;
          if (m.y < minVisY || m.y > maxVisY || m.x < minVisX || m.x > maxVisX) continue;
          const r = pointLightRadius(m.x, m.y);
          if (r <= 0) continue;
          let item = boidItemPool[poolUsed];
          if (!item) boidItemPool[poolUsed] = item = { x: 0, y: 0, r: 0, energy: 0, color: null };
          poolUsed++;
          item.x = m.x; item.y = m.y; item.r = r; item.energy = m.energy; item.color = m.color;
          let nearAnyGlass = false;
          for (let gi = 0; gi < gLen; gi++) {
            const g = viewGlassCircles[gi];
            const lim = boidLightReach + g.r + .012;
            const dx = m.x - g.x, dy = m.y - g.y;
            if (dx * dx + dy * dy <= lim * lim) { nearAnyGlass = true; break; }
          }
          if (nearAnyGlass) glassScratch.push(item);
          else plainScratch.push(item);
        }
      }
      const plainCount = plainScratch.length;
      const glassLen = glassScratch.length;
      let writeIdx = 0;
      for (let i = 0; i < plainCount; i++) writePackedBoid(writeIdx++, plainScratch[i]);
      for (let i = 0; i < glassLen; i++) writePackedBoid(writeIdx++, glassScratch[i]);
      splitBoidPack.totalBoids = writeIdx;
      splitBoidPack.plainCount = plainCount;
      splitBoidPack.glassCount = glassLen;
      splitBoidPack.rows = writeIdx > 0 ? Math.ceil(writeIdx / maxBoidMembers) : 0;
      splitBoidPack.cullRows = writeIdx > 0 ? maxPrimaryLights + writeIdx : primaryCount;
      boidPack = splitBoidPack;
    } else if (flockGroups.length > 0) {
      const usedFloats = flockGroups.length * boidTextureWidth * 4;
      boidMembersBuf.fill(0, 0, usedFloats);
      for (let row = 0; row < flockGroups.length; row++) {
        const group = flockGroups[row];
        const start = row * boidTextureWidth * 4;
        boidMembersBuf[start + maxBoidMembers * 8] = group.extent;
        const members = group.members;
        for (let col = 0; col < members.length; col++) {
          const m = members[col];
          const off = start + col * 4;
          boidMembersBuf[off] = m.x;
          boidMembersBuf[off + 1] = m.y;
          boidMembersBuf[off + 2] = pointLightRadius(m.x, m.y);
          boidMembersBuf[off + 3] = m.energy;
          const cOff = start + (maxBoidMembers + col) * 4;
          boidMembersBuf[cOff] = m.color[0];
          boidMembersBuf[cOff + 1] = m.color[1];
          boidMembersBuf[cOff + 2] = m.color[2];
        }
      }
      legacyBoidPack.rows = flockGroups.length;
      boidPack = legacyBoidPack;
    }

    const fieldHeight = screenSize[1] + .58;
    // Keep the coarse grid fixed in document space as the viewport scrolls.
    const coarseStep = fieldHeight / 6;
    const origin = refined ? Math.floor((scroll - .22) / coarseStep) * coarseStep : scroll - .29;
    // Update direct light immediately and refresh the more expensive diffuse bounce on its own cadence.
    const refreshBounce = bounceEnabled && (moving || pointerBounceDirty || (flockMoving && flockGroups.length > 0));
    const rebuild = fieldDirty || origin !== lastFieldOrigin || (refreshBounce && time - lastBounceUpdate >= 150);
    let reflected = null;
    let emitterTexData = null;
    if (rebuild) {
      const emitters = emittersFor(scroll, screenSize[1]);
      const emitterCount = Math.min(emitters.length, maxEmitters);
      emitterTexBuf.fill(0);
      for (let i = 0; i < emitterCount; i++) {
        const sh = emitters[i].shape;
        const off = i * 4;
        emitterTexBuf[off] = sh[0];
        emitterTexBuf[off + 1] = sh[1];
        emitterTexBuf[off + 2] = sh[2];
        emitterTexBuf[off + 3] = sh[3];
        const cOff = (maxEmitters + i) * 4;
        const col = emitters[i].color;
        emitterTexBuf[cOff] = col[0];
        emitterTexBuf[cOff + 1] = col[1];
        emitterTexBuf[cOff + 2] = col[2];
        emitterTexBuf[cOff + 3] = emitters[i].kind;
      }
      emitterTexData = emitterTexBuf;
      if (pipeline.reflectance && bounceEnabled) {
        bounceLightsScratch.length = 0;
        for (let i = 0; i < primaryPointLights.length; i++) bounceLightsScratch.push(primaryPointLights[i]);
        for (let row = 0; row < flockGroups.length; row++) {
          const members = flockGroups[row].members;
          for (let col = 0; col < members.length; col++) {
            const m = members[col];
            const r = pointLightRadius(m.x, m.y);
            if (r > 0 && m.energy > 0) {
              bounceLightsScratch.push({
                disk: [m.x, m.y, r, m.energy],
                color: m.color,
                falloffScale: boidFalloffScale,
              });
            }
          }
        }
        reflected = pipeline.reflectance(emitters, bounceLightsScratch);
      }
      lastBounceUpdate = time;
      lastFieldOrigin = origin;
      pointerBounceDirty = moving;
      environment = {
        ...geometry,
        emitterCount: ["1i", emitterCount],
        reflectorCount: ["1i", reflected ? Math.min(sceneData.reflectors.length, maxReflectors) : 0],
        bounds: ["4f", -.12, origin, screenSize[0] + .24, fieldHeight],
        glassEnabled: ["1i", 1],
        fogDensity: ["1f", fogDensity],
      };
      fieldDirty = false;
    }
    if (activeTitle && !titleGeometryCache.has(activeTitle)) {
      titleGeometryCache.set(activeTitle, measureTitle(activeTitle, unit));
    }
    let dividerCount = 0;
    const minDivY = scrollOffset - dividerLightReach;
    const maxDivY = scrollOffset + sceneSize[1] + dividerLightReach;
    const divCaBlend = reducedMotion.matches ? 1 : revealing ? .18 : .42;
    for (let i = 0; i < sceneData.dividers.length && dividerCount < maxDividers; i++) {
      const div = sceneData.dividers[i];
      const sh = div.box;
      if (sh[1] < minDivY || sh[1] > maxDivY) continue;
      let ca = dividerCaMap.get(div.element);
      if (!ca) { ca = [-1.85, -.55]; dividerCaMap.set(div.element, ca); }
      const cx = div.docX / clientWidth;
      const cy = (div.docY - viewTop) / height;
      const dx = light[0] - cx;
      const dy = light[1] - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const proximity = Math.exp(-dist * 2.1);
      const dirScale = 1 / Math.sqrt(dx * dx + dy * dy + .04);
      const targetX = -1.85 * (1 - proximity * .72) + (-dx * dirScale * 2.6) * proximity;
      const targetY = -.55 * (1 - proximity * .72) + (-dy * dirScale * .85) * proximity;
      ca[0] += (targetX - ca[0]) * divCaBlend;
      ca[1] += (targetY - ca[1]) * divCaBlend;
      div.element.style.setProperty("--bar-ca-x", `${ca[0].toFixed(2)}px`);
      div.element.style.setProperty("--bar-ca-y", `${ca[1].toFixed(2)}px`);
      const off4 = dividerCount * 4;
      dividerBoxesBuf[off4] = sh[0];
      dividerBoxesBuf[off4 + 1] = sh[1];
      dividerBoxesBuf[off4 + 2] = sh[2];
      dividerBoxesBuf[off4 + 3] = sh[3];
      const off2 = dividerCount * 2;
      dividerDispsBuf[off2] = ca[0] * .0046;
      dividerDispsBuf[off2 + 1] = ca[1] * .0042;
      dividerCount++;
    }
    const titleLighting = titleGeometryCache.get(activeTitle) ?? { titleSampleCount: ["1i", 0] };
    pipeline({
      ...environment,
      ...titleLighting,
      revealProgress: ["1f", revealProgress],
      "pointSources[0]": ["4fv", pointSourcesBuf],
      "pointColors[0]": ["3fv", pointColorsBuf],
      pointCount: ["1i", pointCount],
      primaryPointCount: ["1i", primaryCount],
      "dividerBoxes[0]": ["4fv", dividerBoxesBuf],
      "dividerDisps[0]": ["2fv", dividerDispsBuf],
      dividerCount: ["1i", dividerCount],
      boidMembers: ["1i", 5],
      clusteredBoids: ["1i", Number(flockGroups.length > 0)],
      fogPhase: ["1f", mistPhase],
    }, reflected, sceneSize, lightingSize, scrollOffset, refined, rebuild, boidPack, emitterTexData);
    if (heroWordmark && heroCenterDoc && viewTop < height * .95) {
      const cx = heroCenterDoc[0] / clientWidth;
      const cy = (heroCenterDoc[1] - viewTop) / height;
      const dx = light[0] - cx;
      const dy = light[1] - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const scale = 1.15 + 1.35 * Math.exp(-dist * 2.2);
      const targetX = dist > .01 ? (-dx / dist) * scale : -1.15;
      const targetY = dist > .01 ? (-dy / dist) * scale * .75 : -.60;
      if (!caSmooth) caSmooth = [-1.15, -.60];
      const blend = reducedMotion.matches ? 1 : revealing ? .18 : .45;
      caSmooth[0] += (targetX - caSmooth[0]) * blend;
      caSmooth[1] += (targetY - caSmooth[1]) * blend;
      heroWordmark.style.setProperty("--ca-x", `${caSmooth[0].toFixed(2)}px`);
      heroWordmark.style.setProperty("--ca-y", `${caSmooth[1].toFixed(2)}px`);
    }
    canvas.hidden = false;
    if (!firstLitPresented && !pipeline.isOpening) {
      firstLitPresented = true;
      lightTools.hidden = false;
      if (rcInspector) rcInspector.hidden = false;
      for (const trigger of rcInspectTriggers) trigger.hidden = false;
      setStatusMessage("");
      activeTitle?.classList.add("lighting-text");
      if (!revealing) {
        document.body.classList.add("radiance-ready", "radiance-ui-ready");
        uiRevealed = true;
      }
    } else {
      document.body.classList.add("radiance-ready");
      if (!uiRevealed && !pipeline.isOpening) {
        uiRevealed = true;
        if (reducedMotion.matches) {
          document.body.classList.add("radiance-ui-ready");
        } else {
          setTimeout(() => {
            requestAnimationFrame(() => {
              if (pipeline) document.body.classList.add("radiance-ui-ready");
            });
          }, 90);
        }
      }
    }
    if (!revealing && !pipeline.isOpening) pipeline.warmupSecondary?.();
    if (revealing || moving || (pointerBounceDirty && bounceEnabled) ||
        (flockMoving && (flockGroups.length || flock.schoolInView))) schedule(true);
  }

  function schedule(resolveOnly = false) {
    if (resolveOnly !== true) {
      fieldDirty = true;
      lastFieldOrigin = undefined;
    }
    if (pipeline && !frame) frame = requestAnimationFrame(render);
  }

  function reflow() {
    needsLayout = true;
    schedule();
  }

  function place(x, y) {
    const width = document.documentElement.clientWidth;
    destination[0] = Math.min(.99, Math.max(.01, x / width));
    destination[1] = Math.min(.99, Math.max(.01, y / window.innerHeight));
    pointerBounceDirty = true;
    schedule(true);
  }

  let startToken = 0;
  async function start() {
    const token = ++startToken;
    let opening;
    try {
      const gl = await pageContext;
      if (token !== startToken) return;
      if (!gl) throw new Error("WebGL 2 unavailable");
      gl.bindVertexArray(gl.createVertexArray());
      const boids = createBoidTexture(gl);
      const sceneTextures = createSceneTextures(gl);
      const splitLights = Boolean(gl.getExtension("EXT_color_buffer_float"));
      if (!splitLights) {
        try {
          opening = await createOpeningPass(gl, boids, sceneTextures);
        } catch (error) {
          console.warn(error);
        }
        if (token !== startToken) return;
        if (opening) {
          pipeline = opening;
          lightTools.hidden = false;
          if (!uiRevealed) {
            uiRevealed = true;
            requestAnimationFrame(() => document.body.classList.add("radiance-ui-ready"));
          }
          reflow();
          // Let the opening frame reach the compositor before submitting the
          // heavier shaders, including on drivers without parallel compilation.
          await new Promise(resolve => requestAnimationFrame(resolve));
          const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
          do {
            await new Promise(resolve => requestAnimationFrame(resolve));
          } while (token === startToken && fence && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED);
          if (fence) gl.deleteSync(fence);
          if (token !== startToken) return;
        }
      }
      const pipelinePromise = createPipeline(gl, boids, sceneTextures, splitLights);
      // Measure DOM geometry and initialize flock barriers while shaders compile in parallel.
      if (needsLayout) layout();
      const compiled = await pipelinePromise;
      if (token !== startToken) return;
      pipeline = compiled;
      opening?.dispose();
      fieldDirty = true;
      render(performance.now());
    } catch (error) {
      if (token !== startToken) return;
      console.warn(error);
      if (!opening) setStatusMessage("Live lighting requires WebGL 2.");
    }
  }

  function updateTitle() {
    const next = titleAtPointer ?? titleAtFocus;
    if (next === activeTitle) return;
    activeTitle?.classList.remove("lighting-text");
    activeTitle = next;
    if (activeTitle) {
      pipeline?.warmupSecondary?.(true);
      activeTitle.style.setProperty("--title-glow", (colorStudy?.glow ?? defaultTitleTints)[activeTitle.dataset.lightText]);
      activeTitle.classList.toggle("lighting-text", Boolean(pipeline));
    }
    schedule(true);
  }

  function updatePins() {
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
      if (placing) placementStatus.value = "Pin a light in open space";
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
    const clamped = Math.min(94, Math.max(6, Math.round(Number(percent))));
    split = clamped / 100;
    seam.style.setProperty("--probe-split", clamped + "%");
    schedule(true);
  }

  function setInspecting(active) {
    inspecting = active;
    seam.hidden = !active;
    if (rcInspectToggle) rcInspectToggle.setAttribute("aria-pressed", String(active));
    for (const trigger of rcInspectTriggers) {
      trigger.setAttribute("aria-pressed", String(active));
      trigger.textContent = active ? "Hide live probes" : "Inspect live probes";
    }
    if (rcDrawer) rcDrawer.hidden = !active;
    schedule(true);
  }

  start();
  new ResizeObserver(reflow).observe(document.body);
  window.addEventListener("resize", reflow);
  window.addEventListener("scroll", () => { scrollDirty = true; schedule(true); }, { passive: true });
  for (const strip of galleryStrips) strip.addEventListener("scroll", reflow, { passive: true });
  document.fonts.ready.then(reflow);
  const overControls = event => event.target.closest?.(".light-tools, .probe-seam, .environment-dialog, model-viewer, video, a, button, input, select");
  reducedMotion.addEventListener("change", event => {
    following = !event.matches;
    opticalPlaying = !event.matches;
    schedule();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) schedule(true);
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
  function setBounceEnabled(active) {
    bounceEnabled = active;
    if (rcBounce) {
      rcBounce.setAttribute("aria-pressed", String(bounceEnabled));
      rcBounce.textContent = bounceEnabled ? "On" : "Off";
    }
    schedule();
  }
  function setQualityMode(mode) {
    qualityMode = mode;
    if (rcBilinear) {
      const isRefined = mode === "refined";
      rcBilinear.setAttribute("aria-pressed", String(isRefined));
      rcBilinear.textContent = isRefined ? "Refined" : "Original";
    }
    schedule();
  }
  function setCascadeLevel(level) {
    probeLevelIndex = Number(level);
    for (const btn of rcLevelButtons) btn.setAttribute("aria-pressed", String(btn.dataset.rcLevel === String(level)));
    schedule(true);
  }
  rcBounce?.addEventListener("click", () => setBounceEnabled(!bounceEnabled));
  rcInspectToggle?.addEventListener("click", () => setInspecting(!inspecting));
  for (const trigger of rcInspectTriggers) trigger.addEventListener("click", () => setInspecting(!inspecting));
  rcBilinear?.addEventListener("click", () => setQualityMode(qualityMode === "refined" ? "original" : "refined"));
  for (const btn of rcLevelButtons) btn.addEventListener("click", () => setCascadeLevel(btn.dataset.rcLevel));
  const moveSeam = event => setSplit(100 * event.clientX / document.documentElement.clientWidth);
  seamHandle.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    seamHandle.setPointerCapture(event.pointerId);
    moveSeam(event);
  });
  seamHandle.addEventListener("pointermove", event => {
    if (seamHandle.hasPointerCapture(event.pointerId)) moveSeam(event);
  });
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    startToken++;
    pipeline = undefined;
    lightingRevealStart = undefined;
    firstLitPresented = false;
    uiRevealed = false;
    setPlacement(false);
    activeTitle?.classList.remove("lighting-text");
    setInspecting(false);
    canvas.hidden = true;
    lightTools.hidden = true;
    if (rcInspector) rcInspector.hidden = true;
    for (const trigger of rcInspectTriggers) trigger.hidden = true;
    document.body.classList.remove("radiance-ready", "radiance-ui-ready");
    setStatusMessage("The lighting renderer is unavailable.");
  });
  canvas.addEventListener("webglcontextrestored", start);
})();
