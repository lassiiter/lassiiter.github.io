"use strict";

(() => {
  const canvas = document.querySelector("#radiance-page");
  if (!canvas || matchMedia("(forced-colors: active)").matches) return;
  const colorStudy = window.radianceColorStudy;
  const flock = window.createRadianceFlock?.();

  const maxEmitters = 36;
  const maxBlockers = Math.max(24, document.querySelectorAll("[data-baffle], [data-aperture-baffle]").length + 1);
  const maxShadowSpans = 8;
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
  const sceneGlass = document.querySelectorAll("[data-scene-glass]");
  const maxGlassPanes = Math.max(10, sceneGlass.length + 3);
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

  const glassBoid = `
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
  for(int i=0;i<glassCount;i++) {
    vec4 pane=glassBox(i);
    float reach=length(pane.zw)+spread;
    if(any(lessThan(high,pane.xy-reach)) || any(greaterThan(low,pane.xy+reach))) continue;
    mat2 axes=paneAxes(i);
    vec2 localStart=axes*(start-pane.xy);
    vec2 localDelta=axes*delta;
    vec2 localPerp=axes*perp*spread;
    float tR=lengthInside(localStart+localPerp,localDelta,pane.zw,1.);
    float tG=lengthInside(localStart,localDelta,pane.zw,1.);
    float tB=lengthInside(localStart-localPerp,localDelta,pane.zw,1.);
    float tSum=tR+tG+tB;
    if(tSum<=0.) continue;
    extinction+=vec3(tR,tG,tB)*glassOptical(i).rgb;
    weightedTint+=tSum*glassColor(i);
    thickRGB+=vec3(tR,tG,tB);
  }
  vec3 transmitted=color*exp(-extinction*(1.06/opticsArea.z));
  float totalThick=thickRGB.r+thickRGB.g+thickRGB.b;
  if(totalThick<=0.) return transmitted;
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

  const optics = glassHeader + glassRay + glassBoid;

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
    float hit=boxHit(start,inverse,emitterBox(i));
    if(hit<emissiveAt) { emissiveAt=hit; energy=emitterColor(i).rgb; }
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

  const diskGlassDirect = (standalone = false) => `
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
  for(int i=0;i<glassCount;i++) {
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

  const diskShadows = `
float lampVisibility(vec2 world, vec4 lamp, float distance, float wallDistance) {
  if(lamp.z<=0. || lamp.w<=0. || distance>=${pointLightReach}) return 0.;
  float strength=lamp.w*smoothstep(0.,.0016,lamp.z);
  if(distance<.0001 || wallDistance*wallDistance>distance*distance+lamp.z*lamp.z) return strength;
  vec2 delta=lamp.xy-world;
  vec2 normal=delta/distance;
  vec2 tangent=vec2(-normal.y,normal.x);
  vec2 extent=abs(tangent)*lamp.z;
  vec2 inverse=inverseDirection(delta);
  vec2 shadows[${maxShadowSpans}];
  int count=0;
  for(int i=0;i<blockerCount;i++) {
    vec4 wall=blockerBox(i);
    // A ray to any part of the disk stays within this expanded center-ray test.
    if(boxHit(world,inverse,vec4(wall.xy,wall.zw+extent))>1.) continue;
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

  const diskTransport = diskMath + diskGlassDirect(false) + diskShadows;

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
${splitLights ? layerSampling : diskTransport + titleShading + lightTypes + groupedLights}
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
  float glow=exp(-max(0.,emission.a)*95.);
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
uniform vec2 screenSize;
uniform float scrollOffset;
uniform bool isBird;
uniform int component;
uniform int lightOffset;
flat out vec4 disk;
flat out vec3 tint;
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
  float reach=isBird ? (component==0 ? ${boidLightReach} : .0031)
                     : (component==0 ? ${pointLightReach} : .0049);
  vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;
  vec2 uv=(disk.xy+corner*reach-vec2(0.,scrollOffset))/screenSize;
  gl_Position=disk.z*disk.w>0. ? vec4(uv.x*2.-1.,1.-uv.y*2.,0.,1.) : vec4(2.,2.,0.,1.);
}`;

  const diskVisProgram = [`#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 out0;
layout(location=1) out vec4 out1;
` + scene + segmentQueries + shadowIntervals + shadeInputs + diskMath + diskShadows + penumbraMath + `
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

  const primaryGlassProgram = [precision + commonMath + glassHeader + edgeProjection + diskMath + diskGlassDirect(true) + `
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

  const boidGlassProgram = [precision + commonMath + glassHeader + glassBoid + `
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
  if(dot(delta,delta)>=${boidLightReach * boidLightReach}) discard;
  color=vec4(throughGlassBoid(world,delta,tint),1.);
}`, diskQuadVertex];

  const titleProgram = precision + scene + segmentQueries + glassHeader + glassRay + shadowIntervals + shadeInputs + diskMath + diskShadows + titleShading + `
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
  const galleryStrip = document.querySelector(".gallery-strip");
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
  let geometryVersion = 0;
  let opticalPlaying = !reducedMotion.matches;
  const flockEnabled = Boolean(flock);
  let renderTime;
  let lastBounceUpdate = -Infinity;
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

  function uploadBoids(gl, texture, members) {
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, boidTextureWidth, members.length / (4 * boidTextureWidth), gl.RGBA, gl.FLOAT, members);
    gl.activeTexture(gl.TEXTURE0);
  }

  function createSceneTextures(gl) {
    function makeDataTexture(unit, width, height) {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return texture;
    }
    const blockerTex = makeDataTexture(11, maxBlockers, 2);
    const emitterTex = makeDataTexture(12, maxEmitters, 2);
    const glassTex = makeDataTexture(13, maxGlassPanes, 3);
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
    const uniforms = { blockerData: ["1i", 11], emitterData: ["1i", 12], glassData: ["1i", 13] };
    return { uploadGeometry, uploadEmitters, uniforms };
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
    function draw(environment, reflections, screenSize, lightingSize, scrollOffset, highQuality, rebuild, members, emitterTexData) {
      sceneTextures.uploadGeometry(sceneData.geometryVersion, sceneData.blockerTexData, sceneData.glassTexData);
      if (emitterTexData) sceneTextures.uploadEmitters(emitterTexData);
      if (members) uploadBoids(gl, boidTexture, members);
      if (!target || target.width !== lightingSize[0] || target.height !== lightingSize[1]) {
        if (target) releaseTarget();
        target = createTarget(gl, ...lightingSize, format);
      }
      const view = { ...sceneTextures.uniforms, screenSize: ["2f", ...screenSize], scrollOffset: ["1f", scrollOffset] };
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
    const samplers = Object.fromEntries(Object.entries(units).map(([key, unit]) => [key, ["1i", unit]]));
    const zero = new Float32Array([0,0,0,0]);
    const one = new Float32Array([1,1,1,1]);
    let layers;
    let primaryMrt;
    let flockMrt;
    let fieldScroll;
    function makeMrt(a, b) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a.texture, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, b.texture, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Incomplete light MRT");
      return fb;
    }
    function resize(width, height) {
      for (const target of Object.values(layers ?? {})) {
        gl.deleteFramebuffer(target.buffer);
        gl.deleteTexture(target.texture);
      }
      if (primaryMrt) gl.deleteFramebuffer(primaryMrt);
      if (flockMrt) gl.deleteFramebuffer(flockMrt);
      layers = Object.fromEntries([...Object.keys(units), "glassMask"].map(key => [key, createTarget(gl, width, height, gl.RGBA16F)]));
      primaryMrt = makeMrt(layers.primaryIncident, layers.lightHalos);
      flockMrt = makeMrt(layers.flockIncident, layers.lightHalos);
      fieldScroll = undefined;
    }
    function nearGlass(x, y, reach, circles) {
      for (let i = 0; i < circles.length; i++) {
        const [gx, gy, gr] = circles[i];
        const limit = reach + gr;
        const dx = x - gx, dy = y - gy;
        if (dx * dx + dy * dy <= limit * limit) return true;
      }
      return false;
    }
    function draw({ diskVis, primaryGlass, boidGlass, title, gather }, view, fieldTexture, rebuild, boidMembers, reuseDirect) {
      const { width, height } = layers.surfaceField;
      const primaryCount = view.primaryPointCount[1];
      const clusters = view.pointCount[1] - primaryCount;
      const members = clusters * maxBoidMembers;
      const glassCircles = view.glassEnabled[1] && sceneData.glassCircles.length ? sceneData.glassCircles : null;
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

      const pts = view["pointSources[0]"][1];
      const primaryPlain = [];
      const primaryGlassIdx = [];
      for (let i = 0; i < primaryCount; i++) {
        const off = i * 4;
        if (pts[off + 2] * pts[off + 3] <= 0) continue;
        if (glassCircles && nearGlass(pts[off], pts[off + 1], pointLightReach + .024, glassCircles)) primaryGlassIdx.push(i);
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
        uniforms(gl, diskVis, { ...view, isBird: ["1i", 0], component: ["1i", 0], useGlassMask: ["1i", 0], lightOffset: ["1i", 0], glassMask: ["1i", 14] });
        for (const i of primaryPlain) {
          gl.uniform1i(visOffsetLoc, i);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }
      if (primaryGlassIdx.length) {
        const pgOffsetLoc = primaryGlass.uniforms.get("lightOffset");
        uniforms(gl, primaryGlass, { ...view, isBird: ["1i", 0], component: ["1i", 0], lightOffset: ["1i", 0] });
        uniforms(gl, diskVis, { ...view, isBird: ["1i", 0], component: ["1i", 0], useGlassMask: ["1i", 1], lightOffset: ["1i", 0], glassMask: ["1i", 14] });
        for (const i of primaryGlassIdx) {
          gl.activeTexture(gl.TEXTURE14);
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.activeTexture(gl.TEXTURE0);
          gl.disable(gl.BLEND);
          drawTo(gl, layers.glassMask.buffer, width, height);
          gl.useProgram(primaryGlass.program);
          gl.uniform1i(pgOffsetLoc, i);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

          gl.activeTexture(gl.TEXTURE14);
          gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
          gl.activeTexture(gl.TEXTURE0);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          drawTo(gl, primaryMrt, width, height);
          gl.useProgram(diskVis.program);
          gl.uniform1i(visOffsetLoc, i);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }
      if (view.titleSampleCount[1] && title) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        drawTo(gl, layers.primaryIncident.buffer, width, height);
        uniforms(gl, title, view);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      if (boidMembers && clusters > 0) {
        const plainBoids = [];
        const glassBoids = [];
        for (let row = 0; row < clusters; row++) {
          const rowBase = row * boidTextureWidth * 4;
          for (let col = 0; col < maxBoidMembers; col++) {
            const off = rowBase + col * 4;
            const energy = boidMembers[off + 3];
            if (energy <= 0) break;
            if (boidMembers[off + 2] <= 0) continue;
            const idx = row * maxBoidMembers + col;
            if (glassCircles && nearGlass(boidMembers[off], boidMembers[off + 1], boidLightReach + .009, glassCircles)) glassBoids.push(idx);
            else plainBoids.push(idx);
          }
        }
        if (plainBoids.length) {
          gl.activeTexture(gl.TEXTURE14);
          gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
          gl.activeTexture(gl.TEXTURE0);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          drawTo(gl, flockMrt, width, height);
          uniforms(gl, diskVis, { ...view, isBird: ["1i", 1], component: ["1i", 0], useGlassMask: ["1i", 0], lightOffset: ["1i", 0], glassMask: ["1i", 14] });
          for (const idx of plainBoids) {
            gl.uniform1i(visOffsetLoc, idx);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
        }
        if (glassBoids.length) {
          const bgOffsetLoc = boidGlass.uniforms.get("lightOffset");
          uniforms(gl, boidGlass, { ...view, isBird: ["1i", 1], component: ["1i", 0], lightOffset: ["1i", 0] });
          uniforms(gl, diskVis, { ...view, isBird: ["1i", 1], component: ["1i", 0], useGlassMask: ["1i", 1], lightOffset: ["1i", 0], glassMask: ["1i", 14] });
          for (const idx of glassBoids) {
            gl.activeTexture(gl.TEXTURE14);
            gl.bindTexture(gl.TEXTURE_2D, null);
            gl.activeTexture(gl.TEXTURE0);
            gl.disable(gl.BLEND);
            drawTo(gl, layers.glassMask.buffer, width, height);
            gl.useProgram(boidGlass.program);
            gl.uniform1i(bgOffsetLoc, idx);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

            gl.activeTexture(gl.TEXTURE14);
            gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
            gl.activeTexture(gl.TEXTURE0);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            drawTo(gl, flockMrt, width, height);
            gl.useProgram(diskVis.program);
            gl.uniform1i(visOffsetLoc, idx);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
        }
      }

      gl.activeTexture(gl.TEXTURE14);
      gl.bindTexture(gl.TEXTURE_2D, layers.glassMask.texture);
      gl.activeTexture(gl.TEXTURE0);
      gl.enable(gl.BLEND);
      target("primaryCore", zero);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (primaryCount) {
        uniforms(gl, diskVis, { ...view, isBird: ["1i", 0], component: ["1i", 1], useGlassMask: ["1i", 0], lightOffset: ["1i", 0], glassMask: ["1i", 14] });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, primaryCount);
      }
      target("flockTransmission", one);
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
      if (members) {
        uniforms(gl, diskVis, { ...view, isBird: ["1i", 1], component: ["1i", 1], useGlassMask: ["1i", 0], lightOffset: ["1i", 0], glassMask: ["1i", 14] });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, members);
      }
      gl.disable(gl.BLEND);
      for (const [key, unit] of Object.entries(units)) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, layers[key].texture);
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
    if (splitLights) specs.push(diskVisProgram, primaryGlassProgram, boidGlassProgram, [gatherProgram(true)]);
    const programs = specs.map(([fragment, vertexSource]) => [fragment + revisionDirective, vertexSource]);
    const t0 = performance.now();
    const compiling = createProgramsAsync(gl, programs);
    const lightLayers = splitLights ? createLightLayers(gl) : null;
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
      const target = createTarget(gl, grid[0] * directions, grid[1], splitLights ? gl.RGBA32F : internalFormat, gl.NEAREST);
      const transmission = splitLights ? null : attachColor(target, gl.NEAREST);
      return { ...target, transmission, grid, directions, interval };
    });
    let originalPasses;
    const refinedPasses = createPasses(Math.min(64, columnLimit), 48, format);
    const integrated = createTarget(gl, ...refinedPasses[0].grid, format);
    const empty = createTarget(gl, 1, 1);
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
      return createTarget(gl, width, height, format);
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
    // Allocate the first viewport's targets while the driver compiles the programs.
    resizeTargets(lightingSizeFor(document.documentElement.clientWidth, innerHeight + 2 * scrollGuardHeight(innerHeight)));
    const [trace, average, shade, present, diskVis, primaryGlass, boidGlass, gather] = await compiling;
    const lightPrograms = { diskVis, primaryGlass, boidGlass, title: null, gather };
    let secondaryStarted = false;
    let secondaryQueued = false;
    let originalPrograms = null;
    let originalPending = null;
    window.__rcCompileMs = Math.round(performance.now() - t0);
    function renderPasses(environment, screenSize, lightingSize, scrollOffset, useHighQuality, rebuild, boidMembers, writeTarget, prevTarget, revealValue, activeTrace, activeGather, reuseDirect = false) {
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
      const lightSamplers = lightLayers?.draw({ ...lightPrograms, gather: activeGather }, view, fieldTexture, rebuild, boidMembers, reuseDirect);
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
    function draw(environment, reflections, screenSize, lightingSize, scrollOffset, highQuality, rebuild, boidMembers, emitterTexData) {
      resizeTargets(lightingSize);
      sceneTextures.uploadGeometry(sceneData.geometryVersion, sceneData.blockerTexData, sceneData.glassTexData);
      if (emitterTexData) sceneTextures.uploadEmitters(emitterTexData);
      if (reflections) {
        gl.activeTexture(gl.TEXTURE1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, reflectorSamples, maxReflectors, gl.RGBA, gl.FLOAT, reflections);
        gl.activeTexture(gl.TEXTURE0);
      }
      if (boidMembers) {
        uploadBoids(gl, boidTexture, boidMembers);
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
        renderPasses(environment, screenSize, lightingSize, scrollOffset, useHighQuality, true, boidMembers, seedTarget, shadingTargets[1 - shadingIndex], 1, activeTrace, activeGather);
        prevSceneBounds = [0, scrollOffset, screenSize[0], screenSize[1]];
        hasPrevScene = true;
        shadingIndex = 1 - shadingIndex;
        rebuild = true;
      }

      const writeTarget = shadingTargets[shadingIndex];
      const prevTarget = shadingTargets[1 - shadingIndex];
      renderPasses(environment, screenSize, lightingSize, scrollOffset, useHighQuality, rebuild, boidMembers, writeTarget, prevTarget, revealValue, activeTrace, activeGather, seedBounce);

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
    draw.warmupSecondary = (urgent = false) => {
      if (!splitLights || secondaryStarted) return;
      if (!urgent) {
        if (!secondaryQueued) {
          secondaryQueued = true;
          // Yield the first full-strength frame to the compositor before
          // submitting the optional title-hover shader to the same driver.
          requestAnimationFrame(() => setTimeout(() => {
            if (pipeline === draw) draw.warmupSecondary(true);
          }, 0));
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

  function layout() {
    const extinctionFor = color => color.map(channel => 1.4 + (1 - channel) * 46);
    const materials = colorStudy ? { cobalt: palette.cyan, amethyst: palette.violet }
      : { cobalt: [.16, .54, 1], amethyst: [.7, .3, .92] };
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
      panes.push({
        box: [(rect.left + rect.width * .5) / unit, (rect.top + window.scrollY + rect.height * .5) / unit, rect.width * .5 / unit, rect.height * .5 / unit],
        angle: Number(marker.dataset.angle),
      });
      const color = palette[marker.dataset.sceneGlass];
      glassTint.push(color);
      glassAbsorption.push(extinctionFor(color));
    }

    const stripBounds = galleryStrip?.getBoundingClientRect();
    for (const element of document.querySelectorAll("[data-baffle], [data-emitter], [data-aperture-baffle]")) {
      const frame = element.closest(".environment-open") ?? element;
      let { left, right, top, bottom } = frame.getBoundingClientRect();
      const clipped = stripBounds && galleryStrip.contains(element);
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
        const color = palette[element.dataset.emitter];
        // Aperture's divider draws its thin face in CSS. The shader supplies its glow.
        const divider = element.parentElement.classList.contains("partition");
        if (divider) element.style.setProperty("--divider-light", `rgb(${color.map(channel => channel * 255).join(" ")})`);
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

    const blockerCount = Math.min(blockers.length, maxBlockers);
    const blockerTexData = new Float32Array(maxBlockers * 2 * 4);
    for (let i = 0; i < blockerCount; i++) {
      const box = blockers[i];
      blockerTexData.set(box.slice(0, 4), i * 4);
      const r = box[4] || 0;
      const c = box[5] || 0;
      const rOff = (maxBlockers + i) * 4;
      blockerTexData[rOff] = (c & 1) ? 0 : r;
      blockerTexData[rOff + 1] = (c & 2) ? 0 : r;
      blockerTexData[rOff + 2] = (c & 4) ? 0 : r;
      blockerTexData[rOff + 3] = (c & 8) ? 0 : r;
    }
    const glassCount = Math.min(panes.length, maxGlassPanes);
    const glassTexData = new Float32Array(maxGlassPanes * 3 * 4);
    const glassCircles = [];
    for (let i = 0; i < glassCount; i++) {
      const { box, angle } = panes[i];
      glassTexData.set(box, i * 4);
      const optOff = (maxGlassPanes + i) * 4;
      glassTexData.set(glassAbsorption[i], optOff);
      glassTexData[optOff + 3] = angle;
      const tintOff = (maxGlassPanes * 2 + i) * 4;
      glassTexData.set(glassTint[i], tintOff);
      glassCircles.push([box[0], box[1], Math.hypot(box[2], box[3])]);
    }
    const baseColor = colorStudy?.base ?? [.035, .055, .082];
    const floorColor = colorStudy?.floor ?? [.024, .033, .052];

    sceneData = {
      unit, screenSize: [width / unit, height / unit], lightingSize,
      sceneSize: [width / unit, sceneHeight / unit], height, sceneHeight, scrollMargin,
      blockers, fixtures, reflectors, opticsBox, panes,
      geometryVersion: ++geometryVersion, blockerTexData, glassTexData, glassCircles,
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

  function blocked(from, to, blockers) {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const left = Math.min(from[0], to[0]);
    const right = Math.max(from[0], to[0]);
    const top = Math.min(from[1], to[1]);
    const bottom = Math.max(from[1], to[1]);
    for (const [x, y, halfWidth, halfHeight, radius, clippedCorners] of blockers) {
      if (right < x - halfWidth || left > x + halfWidth || bottom < y - halfHeight || top > y + halfHeight) continue;
      const entranceX = dx ? (x - Math.sign(dx) * halfWidth - from[0]) / dx : -Infinity;
      const exitX = dx ? (x + Math.sign(dx) * halfWidth - from[0]) / dx : Infinity;
      const entranceY = dy ? (y - Math.sign(dy) * halfHeight - from[1]) / dy : -Infinity;
      const exitY = dy ? (y + Math.sign(dy) * halfHeight - from[1]) / dy : Infinity;
      const entry = Math.max(0, entranceX, entranceY);
      const exit = Math.min(1, exitX, exitY);
      if (entry > exit) continue;
      const localX = from[0] + entry * dx - x, localY = from[1] + entry * dy - y;
      const r = blockerRadius(localX, localY, radius, clippedCorners);
      const cornerX = Math.abs(localX) - halfWidth + r;
      const cornerY = Math.abs(localY) - halfHeight + r;
      const gap = cornerX * cornerX + cornerY * cornerY - r * r;
      let hit = entry;
      if (r && cornerX > 0 && cornerY > 0 && gap > 0) {
        const along = Math.sign(localX) * cornerX * dx + Math.sign(localY) * cornerY * dy;
        const discriminant = along * along - (dx * dx + dy * dy) * gap;
        if (along >= 0 || discriminant < 0) continue;
        hit += gap / (-along + Math.sqrt(discriminant));
        if (hit > exit) continue;
      }
      return true;
    }
    return false;
  }

  function wallClearance(point) {
    let distance = Infinity;
    for (const [x, y, w, h, radius, clippedCorners] of sceneData.blockers) {
      const localX = point[0] - x, localY = point[1] - y;
      const r = blockerRadius(localX, localY, radius, clippedCorners);
      const dx = Math.abs(localX) - w + r;
      const dy = Math.abs(localY) - h + r;
      distance = Math.min(distance, Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(0, Math.max(dx, dy)) - r);
    }
    return distance;
  }

  function glassFilter(from, to, distance) {
    const attenuation = [1, 1, 1];
    const { opticsBox, panes } = sceneData;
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
    const { unit, screenSize, sceneSize, height, sceneHeight, scrollMargin, lightingSize, geometry } = sceneData;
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
    if (!fieldDirty && !revealing && flockMoving && renderTime !== undefined && time - renderTime < 31) {
      schedule(true);
      return;
    }
    renderTime = flockMoving ? time : undefined;
    const refined = qualityMode === "refined";
    const moving = advanceLight(time, screenSize, unit);
    const primaryPointLights = pointLightsFor(scroll);
    const flockGroups = flockEnabled
      ? flock.update(time, scroll, screenSize[1], flockMoving, pointLightReach, true)
      : [];
    const flockLights = flockGroups.map(({ x, y, color, intensity = 1 }) => ({
      disk: [x, y, 0, intensity], color, falloffScale: boidFalloffScale,
    }));
    let boidMembers;
    if (flockGroups.length > 0) {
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
    let emitterTexData = null;
    if (rebuild) {
      const emitters = emittersFor(scroll, screenSize[1]);
      const emitterCount = Math.min(emitters.length, maxEmitters);
      emitterTexData = new Float32Array(maxEmitters * 2 * 4);
      for (let i = 0; i < emitterCount; i++) {
        emitterTexData.set(emitters[i].shape, i * 4);
        const cOff = (maxEmitters + i) * 4;
        emitterTexData.set(emitters[i].color, cOff);
        emitterTexData[cOff + 3] = emitters[i].kind;
      }
      if (pipeline.reflectance && bounceEnabled) {
        const bounceLights = boidMembers ? [...primaryPointLights, ...flockGroups.flatMap((group, row) =>
          group.members.map(({ x, y, energy, color }, column) => ({
            disk: [x, y, boidMembers[(row * boidTextureWidth + column) * 4 + 2], energy],
            color, falloffScale: boidFalloffScale,
          })))] : pointLights;
        reflected = pipeline.reflectance(emitters, bounceLights);
      }
      lastBounceUpdate = time;
      pointerBounceDirty = moving;
      const fieldHeight = screenSize[1] + .58;
      // Keep the coarse grid fixed in document space as the viewport scrolls.
      const coarseStep = fieldHeight / 6;
      const origin = refined ? Math.floor((scroll - .22) / coarseStep) * coarseStep : scroll - .29;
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
      revealProgress: ["1f", revealProgress],
      "pointSources[0]": ["4fv", new Float32Array(pointLights.flatMap(({ disk }) => disk))],
      "pointColors[0]": ["3fv", new Float32Array(pointLights.flatMap(({ color }) => color))],
      pointCount: ["1i", pointLights.length],
      primaryPointCount: ["1i", primaryPointLights.length],
      boidMembers: ["1i", 5],
      clusteredBoids: ["1i", Number(Boolean(boidMembers))],
      fogPhase: ["1f", mistPhase],
    }, reflected, sceneSize, lightingSize, sceneTop / unit, refined, rebuild, boidMembers, emitterTexData);
    if (heroWordmark && viewTop < height * .95) {
      const hRect = heroWordmark.getBoundingClientRect();
      const cx = (hRect.left + hRect.width * .5) / document.documentElement.clientWidth;
      const cy = (hRect.top + hRect.height * .5) / height;
      const dx = light[0] - cx;
      const dy = light[1] - cy;
      const dist = Math.hypot(dx, dy);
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
        (flockMoving && (flockLights.length || flock.schoolInView))) schedule(true);
  }

  function schedule(resolveOnly = false) {
    if (resolveOnly !== true) fieldDirty = true;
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
  window.addEventListener("scroll", schedule, { passive: true });
  galleryStrip?.addEventListener("scroll", reflow, { passive: true });
  document.fonts.ready.then(reflow);
  const overControls = event => event.target.closest?.(".light-tools, .probe-seam, .environment-dialog, model-viewer, a, button, input, select");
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
