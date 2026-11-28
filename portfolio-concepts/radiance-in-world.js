"use strict";

(() => {
  const canvas = document.querySelector("#radiance-page");
  const overlayCanvas = document.querySelector("#radiance-overlay");
  if (!canvas || !overlayCanvas || matchMedia("(forced-colors: active)").matches) return;
  const overlayContext = overlayCanvas.getContext("2d");

  const maxEmitters = 36;
  const maxPins = 5;
  const reflectorSamples = 32;
  const maxReflectors = 3;
  const glassAbsorption = [[49, 6, 1.4], [1.7, 42, 12], [2, 11, 47]];
  const nameMaskSize = [2160, 660];

  const scene = `
uniform vec4 bounds;
uniform vec4 blockers[24];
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
  for(int i=0;i<24;i++) {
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
  for(int i=0;i<24;i++) {
    if(i>=blockerCount) break;
    first=min(first,boxHit(start,inverse,blockers[i]));
  }
  return first;
}
float diskHit(vec2 start, vec2 delta, float deltaSquared, vec2 center, float radius) {
  vec2 offset=start-center;
  float c=dot(offset,offset)-radius*radius;
  if(c<=0.) return 0.;
  float b=dot(offset,delta);
  float determinant=b*b-deltaSquared*c;
  return determinant>=0. && b<0. ? (-b-sqrt(determinant))/deltaSquared : 2.;
}
`;

  const optics = `
uniform vec4 glassPanes[3];
uniform vec3 glassAngles;
uniform bool glassEnabled;
uniform vec4 opticsArea;
uniform vec4 aperture;
uniform float fogDensity;
const vec3 beamWhite=vec3(1.,.94,.81);
const vec3 absorption[3]=vec3[3](${glassAbsorption.map(rgb => `vec3(${rgb.map(value => value.toFixed(2)).join(",")})`).join(",")});
const vec3 glassTint[3]=vec3[3](vec3(.12,.76,1.),vec3(1.,.14,.49),vec3(1.,.60,.11));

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
vec3 throughGlass(vec2 start, vec2 delta, float limit) {
  if(!glassEnabled || limit<=0.) return vec3(1.);
  float endY=start.y+delta.y*limit;
  float reach=opticsArea.w*1.15;
  if(min(start.y,endY)>opticsArea.y+reach || max(start.y,endY)<opticsArea.y-reach) return vec3(1.);
  vec3 extinction=vec3(0.);
  for(int i=0;i<3;i++) {
    vec4 pane=glassPanes[i];
    mat2 axes=paneAxes(i);
    float thickness=lengthInside(axes*(start-pane.xy),axes*delta,pane.zw,limit);
    extinction+=thickness*absorption[i];
  }
  return exp(-extinction*(1.06/opticsArea.z));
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

void insertShadow(inout vec2 intervals[24], inout int count, vec2 span) {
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
const float innerBeam=.054;
const float outerBeam=.16;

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
    float weight=1.-smoothstep(innerBeam,outerBeam,angle);
    energy+=weights[i]*weight*transportThrough(origin,ray,1.);
  }
  return energy*radius;
}

vec3 beamAt(vec2 world) {
  float sourceX=aperture.x+aperture.z+.00025;
  float dx=world.x-sourceX;
  if(dx<=.00001) return vec3(0.);
  float axis=(world.y-aperture.y-dx*beamSlope)/aperture.w;
  float outer=dx*outerBeam/aperture.w;
  vec2 lit=vec2(max(-1.,axis-outer),min(1.,axis+outer));
  if(lit.y<=lit.x) return vec3(0.);
  float travel=length(world-aperture.xy)/(2.*opticsArea.z);
  float fade=1.-smoothstep(.91,1.62,travel);
  if(fade<=0.) return vec3(0.);

  // Project each blocker onto the slit so the penumbra follows its visible length continuously.
  vec2 shadows[24];
  int count=0;
  for(int i=0;i<24;i++) {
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
  float inner=dx*innerBeam/aperture.w;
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
  for(int i=0;i<=24;i++) {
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
  return sum*beamWhite*(.54*fade/(1.+dx*1.4));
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
  float stopAt=firstWall(start,inverse);
  float emissiveAt=stopAt;
  vec3 energy=vec3(0.);
  float a=max(1e-12,dot(delta,delta));
  for(int i=0;i<${maxEmitters};i++) {
    if(i>=emitterCount) break;
    vec4 emitter=emitters[i];
    float hit=emitter.w<0. ? diskHit(start,delta,a,emitter.xy,emitter.z) : boxHit(start,inverse,emitter);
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

  const resolve = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) out vec4 color;
layout(location=1) out vec4 nameLight;
` + scene + segmentQueries + shadowIntervals + optics + projector + sampleField + `
uniform sampler2D field;
uniform vec2 raster;
uniform vec2 screenSize;
uniform ivec2 baseGrid;
uniform float scrollOffset;
uniform bool refined;
uniform bool showProbes;
uniform ivec2 debugGrid;
uniform float splitPosition;
uniform float fogPhase;
uniform vec4 pointSources[${maxPins + 1}];
uniform vec3 pointColors[${maxPins + 1}];
uniform int pointCount;

vec3 gather(vec2 world, float wallDistance) {
  vec2 uv=worldToField(world);
  if(!refined) {
    vec3 value=vec3(0.);
    for(int ray=0;ray<8;ray++) value+=probe(field,baseGrid,8,uv,ray).rgb;
    return value*.125;
  }
  ivec2 grid=textureSize(field,0);
  vec2 cellSize=bounds.zw/vec2(grid);
  if(wallDistance<=0. || wallDistance>length(cellSize)) return texture(field,uv).rgb;
  vec2 coord=clamp(uv*vec2(grid)-.5,vec2(0.),vec2(grid-1));
  vec2 fraction=fract(coord);
  vec3 value=vec3(0.);
  float total=0.;
  for(int corner=0;corner<4;corner++) {
    ivec2 offset=ivec2(corner&1,corner>>1);
    ivec2 tap=min(ivec2(coord)+offset,grid-1);
    vec2 probeWorld=fieldToWorld((vec2(tap)+.5)/vec2(grid));
    if(firstWall(world,inverseDirection(probeWorld-world))<.999) continue;
    vec2 weight=mix(1.-fraction,fraction,vec2(offset));
    float w=weight.x*weight.y;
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
float lampVisibility(vec2 world, vec4 lamp, float distance) {
  if(lamp.z<=0. || lamp.w<=0. || distance>=.44) return 0.;
  float strength=lamp.w*smoothstep(0.,.0016,lamp.z);
  if(distance<.0001) return strength;
  vec2 normal=(lamp.xy-world)/distance;
  vec2 tangent=vec2(-normal.y,normal.x);
  vec2 extent=abs(tangent)*lamp.z;
  vec2 hi=max(world,lamp.xy+extent);
  vec2 lo=min(world,lamp.xy-extent);
  vec2 shadows[24];
  int count=0;
  for(int i=0;i<24;i++) {
    if(i>=blockerCount) break;
    vec4 wall=blockers[i];
    if(any(lessThan(hi,wall.xy-wall.zw)) || any(greaterThan(lo,wall.xy+wall.zw))) continue;
    vec2 span=clamp(projectedWall(world,wall,tangent,normal,distance)/lamp.z,-1.,1.);
    if(span.y<=span.x) continue;
    if(span.x<=-1. && span.y>=1.) return 0.;
    insertShadow(shadows,count,span);
  }
  if(count==0) return strength;

  // Integrate the disk's cross-sectional weight over the union of blocked spans.
  float occluded=0.;
  float coveredUntil=-1.;
  for(int i=0;i<24;i++) {
    if(i>=count) break;
    vec2 span=shadows[i];
    float start=max(coveredUntil,span.x);
    if(span.y>start) occluded+=diskIntegral(span.y)-diskIntegral(start);
    coveredUntil=max(coveredUntil,span.y);
  }
  return strength*clamp(1.-occluded*.3183098862,0.,1.);
}

struct PointLighting {
  vec3 incident;
  vec3 halo;
  vec4 core;
};

PointLighting shadePointLights(vec2 world, float wallDistance) {
  PointLighting result=PointLighting(vec3(0.),vec3(0.),vec4(0.));
  if(wallDistance<=0.) return result;
  for(int i=0;i<${maxPins + 1};i++) {
    if(i>=pointCount) break;
    vec4 lamp=pointSources[i];
    vec2 offset=lamp.xy-world;
    float distance=length(offset);
    float visibility=lampVisibility(world,lamp,distance);
    if(visibility<=0.) continue;
    vec3 color=pointColors[i];
    vec3 filtered=color*throughGlass(world,offset,1.);
    float falloff=exp(-distance*13.)*(1.-smoothstep(.29,.44,distance));
    result.incident+=filtered*(.56*falloff*visibility);
    result.halo+=filtered*(.25*exp(-distance*145.)*visibility);
    float core=(1.-smoothstep(.0021,.0049,distance))*visibility*.88;
    result.core=mix(result.core,vec4(min(vec3(1.),color*.63+.4),1.),core);
  }
  return result;
}

void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  float wallDistance=walls(world);
  vec3 radiance=gather(world,wallDistance);
  PointLighting points=shadePointLights(world,wallDistance);
  vec3 direct=points.incident;
  vec3 beam=wallDistance>.0003 ? beamAt(world) : vec3(0.);
  radiance+=direct+beam*.11;
  vec2 grid=abs(fract(world*24.)-.5);
  float tile=1.-.20*smoothstep(.46,.49,max(grid.x,grid.y));
  vec3 tint=pow(radiance,vec3(.64))*vec3(.69,.72,.91);
  vec3 surface=vec3(.024,.033,.052)+tint*tile;
  vec3 wall=vec3(.065,.085,.114)+tint*.45;
  wall+=exp(-abs(wallDistance)*950.)*(vec3(.13,.16,.19)+tint*.24);
  surface=mix(surface,wall,1.-smoothstep(-.001,.0006,wallDistance));
  if(fogDensity>0. && wallDistance>=0.) {
    surface+=mistAt(world)*(beam*1.33+direct*.74+radiance*.39);
  }

  float highlight=max(beam.r,max(beam.g,beam.b));
  vec3 lit=beam*2.15+direct*.46+radiance*.60+highlight*.32;
  vec3 inkLighting=(vec3(.047,.060,.082)+lit)*smoothstep(-.001,.001,wallDistance);

  if(glassEnabled && abs(world.y-opticsArea.y)<opticsArea.w*1.15) {
    for(int i=0;i<3;i++) {
      vec4 pane=glassPanes[i];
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

  vec2 lens=world-aperture.xy;
  float housing=rectangle(lens,vec4(-aperture.z*.33,0.,aperture.z*2.6,aperture.w*1.37));
  float slit=rectangle(lens,vec4(0.,0.,aperture.z*.54,aperture.w));
  float housingMask=1.-smoothstep(-.001,.001,housing);
  surface=mix(surface,vec3(.066,.080,.101)+tint*.46,housingMask);
  inkLighting*=1.-housingMask;
  surface+=exp(-abs(housing)*710.)*vec3(.078,.093,.119);
  surface+=beamWhite*((1.-smoothstep(-.0005,.001,slit))*.98+exp(-length(lens*vec2(1.26,.68))*81.)*.3);
  for(int i=0;i<${maxReflectors};i++) {
    if(i>=reflectorCount) break;
    vec4 panel=reflectors[i];
    float along=1.-smoothstep(panel.z-.0006,panel.z+.0006,abs(world.x-panel.x));
    float edge=exp(-abs(world.y-panel.y+panel.w)*230.);
    if(along*edge>.008) surface+=reflectedColor(i,panel,world.x)*along*edge*.42;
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
  color=vec4(surface,1.);
  nameLight=vec4(inkLighting,1.);
}
`;

  const composite = precision + `
uniform sampler2D sceneColor;
uniform sampler2D nameLight;
uniform sampler2D nameInk;
uniform highp sampler2DArray worldUiTiles;
uniform sampler2D worldUiOverlay;
uniform vec2 raster;
uniform vec2 screenSize;
uniform float sceneHeight;
uniform vec2 uiSlice;
uniform vec4 nameBounds;
uniform float scrollOffset;
uniform float sceneTop;
uniform bool fixedLayer;
uniform vec2 viewportInScene;

vec3 interfaceInk(vec4 material,vec3 incident) {
  // Pale lettering uses the same additive light as the projected name.
  vec3 reflectance=min(material.rgb/.80,vec3(1.));
  return material.a*reflectance*incident;
}

void main() {
  vec2 uv=gl_FragCoord.xy/raster;
  if(fixedLayer) {
    vec2 overlayUv=vec2(uv.x,1.-uv.y);
    vec2 lightUv=vec2(uv.x,1.-(viewportInScene.x+overlayUv.y*viewportInScene.y));
    vec4 material=texture(worldUiOverlay,overlayUv);
    color=vec4(interfaceInk(material,texture(nameLight,lightUv).rgb),material.a);
    return;
  }
  vec3 surface=texture(sceneColor,uv).rgb;
  vec3 incident=texture(nameLight,uv).rgb;
  vec2 world=vec2(uv.x,1.-uv.y)*screenSize+vec2(0.,scrollOffset);
  vec2 lettering=(world-nameBounds.xy)/nameBounds.zw;
  // Sample the glyphs at display resolution while sharing the page's lighting field.
  vec2 dx=dFdx(lettering), dy=dFdy(lettering);
  if(all(greaterThan(lettering,vec2(0.))) && all(lessThan(lettering,vec2(1.)))) {
    float ink=textureGrad(nameInk,lettering,dx,dy).a;
    surface+=ink*incident;
  }
  float row=max(0.,(1.-uv.y)*sceneHeight+sceneTop)/uiSlice.x;
  float ty=fract(row)*(1.-2.*uiSlice.y)+uiSlice.y;
  vec4 material=texture(worldUiTiles,vec3(uv.x,ty,mod(floor(row),5.)));
  surface+=interfaceInk(material,incident);
  color=vec4(surface,1.);
}
`;

  const palette = {
    pearl: [1, .74, .54],
    cyan: [.06, .74, 1],
    violet: [.60, .18, 1],
    peach: [1, .40, .23],
    lime: [.40, 1, .43],
    rose: [1, .16, .43],
  };
  const titleTints = { cyan: "#78e2ff", violet: "#dea6ff", peach: "#ffc994", lime: "#a0f9a2" };
  const materials = { cobalt: [.16, .54, 1], amethyst: [.7, .3, .92] };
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
  const opticsCaption = document.querySelector(".optics-caption");
  const opticsName = document.querySelector(".optics-name");
  const opticsPlay = document.querySelector("#play");
  const beamAngle = document.querySelector("#beam-angle");
  const glassAngle = document.querySelector("#glass-angle");
  const fogInput = document.querySelector("#fog-density");
  const shutter = document.querySelector("#shutter");
  const opticsModes = [...document.querySelectorAll(".optics-modes button")];
  const pins = [];
  const titles = [...document.querySelectorAll("[data-light-text]")];
  const glyphCanvas = document.createElement("canvas");
  const ink = glyphCanvas.getContext("2d", { willReadFrequently: true });
  const light = [.78, .41];
  const destination = [...light];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const revealDuration = 2.1;
  let opticalTime = reducedMotion.matches ? revealDuration : 0;
  let opticalFrame;
  let opticalPlaying = !reducedMotion.matches;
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
  let worldInterface;
  let sceneTop = -1;
  let bounceEnabled = true;
  let inspecting = false;
  let split = .62;
  let titleAtPointer;
  let titleAtFocus;
  let activeTitle;
  let titleSamples;
  let lightColor = palette.pearl;
  let placing = false;
  let placementPress;

  function createPipeline() {
    // The fixed controls need a transparent lighting pass from the same field.
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false });
    if (!gl || !overlayContext) throw new Error("Canvas renderer unavailable");
    gl.bindVertexArray(gl.createVertexArray());
    const trace = createProgram(gl, cascade);
    const average = createProgram(gl, integrate);
    const shade = createProgram(gl, resolve);
    const present = createProgram(gl, composite);
    worldInterface = createWorldInterface(gl, () => schedule(true));
    const intervals = [[0, .058], [.058, .21], [.21, .74], [.74, 2.6]];
    const format = gl.getExtension("EXT_color_buffer_float") ? gl.RGBA16F : gl.RGBA8;
    const columnLimit = Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / 512) * 8;
    function attachColor(target, filter) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, target.width, target.height);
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
    text.font = "italic 579px Georgia, serif";
    text.textAlign = "center";
    text.textBaseline = "middle";
    text.fillStyle = "white";
    text.fillText(opticsName.textContent, 1080, 336, 2046);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, nameTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, lettering);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    let shadingTarget;
    return (environment, reflections, viewTop, highQuality, rebuild) => {
      const { width, height, unit, sceneHeight, lightingSize } = sceneData;
      const renderSize = [width / unit, sceneHeight / unit];
      const renderOffset = sceneTop / unit;
      if (shadingTarget?.width !== lightingSize[0] || shadingTarget.height !== lightingSize[1]) {
        if (shadingTarget) {
          gl.deleteFramebuffer(shadingTarget.buffer);
          gl.deleteTexture(shadingTarget.texture);
          gl.deleteTexture(shadingTarget.nameLight);
        }
        shadingTarget = createTarget(gl, ...lightingSize);
        shadingTarget.nameLight = attachColor(shadingTarget, gl.LINEAR);
      }
      if (reflections) {
        gl.activeTexture(gl.TEXTURE1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, reflectorSamples, maxReflectors, gl.RGBA, gl.FLOAT, reflections);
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
        field: ["1i", 0],
        reflectorLight: ["1i", 1],
        raster: ["2f", ...lightingSize],
        baseGrid: ["2i", ...passes[0].grid],
        screenSize: ["2f", ...renderSize],
        scrollOffset: ["1f", renderOffset],
        refined: ["1i", Number(highQuality)],
        showProbes: ["1i", Number(inspecting)],
        debugGrid: ["2i", ...passes[nearest ? 0 : Number(probeLevel.value)].grid],
        splitPosition: ["1f", split],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, shadingTarget.nameLight);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, shadingTarget.texture);
      const ui = worldInterface.update(width, height, viewTop, sceneTop, sceneHeight);
      const samplers = {
        sceneColor: ["1i", 0],
        nameLight: ["1i", 2],
        nameInk: ["1i", 3],
        worldUiTiles: ["1i", 4],
        worldUiOverlay: ["1i", 5],
      };
      drawTo(gl, null, overlayCanvas.width, overlayCanvas.height);
      uniforms(gl, present, {
        ...samplers,
        fixedLayer: ["1i", 1],
        viewportInScene: ["2f", (viewTop - sceneTop) / sceneHeight, height / sceneHeight],
        raster: ["2f", overlayCanvas.width, overlayCanvas.height],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      overlayContext.globalCompositeOperation = "copy";
      overlayContext.drawImage(canvas, 0, canvas.height - overlayCanvas.height,
        overlayCanvas.width, overlayCanvas.height, 0, 0, overlayCanvas.width, overlayCanvas.height);

      drawTo(gl, null, canvas.width, canvas.height);
      uniforms(gl, present, {
        ...samplers,
        fixedLayer: ["1i", 0],
        sceneHeight: ["1f", sceneHeight],
        uiSlice: ["2f", ui.slice, ui.padding],
        sceneTop: ["1f", sceneTop],
        nameBounds: environment.nameBounds,
        raster: ["2f", canvas.width, canvas.height],
        screenSize: ["2f", ...renderSize],
        scrollOffset: ["1f", renderOffset],
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  }

  function layout() {
    needsLayout = false;
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    const unit = Math.max(width, 650);
    const bleed = Math.ceil(height * .55);
    const sceneHeight = height + 2 * bleed;
    const lightingRatio = Math.min(.76, 1060 / width, 1680 / sceneHeight);
    const lightingSize = [Math.max(1, Math.round(width * lightingRatio)), Math.max(1, Math.round(sceneHeight * lightingRatio))];
    const ratio = Math.min(window.devicePixelRatio, 2, 3840 / width, 3840 / sceneHeight);
    const rasterWidth = Math.max(1, Math.round(width * ratio));
    const rasterHeight = Math.max(1, Math.round(sceneHeight * ratio));
    if (canvas.width !== rasterWidth) canvas.width = rasterWidth;
    if (canvas.height !== rasterHeight) canvas.height = rasterHeight;
    canvas.style.height = `${sceneHeight}px`;
    const overlayHeight = Math.max(1, Math.round(height * ratio));
    if (overlayCanvas.width !== rasterWidth) overlayCanvas.width = rasterWidth;
    if (overlayCanvas.height !== overlayHeight) overlayCanvas.height = overlayHeight;
    const blockers = [];
    const fixtures = [];
    const reflectors = [];
    const opening = opticsStage.getBoundingClientRect();
    const name = opticsName.getBoundingClientRect();
    const nameRatio = nameMaskSize[0] / nameMaskSize[1];
    const nameWidth = Math.min(name.width, name.height * nameRatio);
    const nameHeight = nameWidth / nameRatio;
    const nameLeft = name.left + (name.width - nameWidth) / 2;
    const nameTop = name.top + (name.height - nameHeight) / 2 + window.scrollY;
    const stageX = opening.left / unit;
    const stageY = (opening.top + window.scrollY) / unit;
    const stageWidth = opening.width / unit;
    const stageHeight = opening.height / unit;
    const opticsBox = [stageX + stageWidth * .5, stageY + stageHeight * .5, stageWidth * .5, stageHeight * .5];
    const aperture = [stageX + stageWidth * .047, stageY + stageHeight * .52, Math.max(.004, stageWidth * .0046), stageHeight * .071];
    const blade = [stageX + stageWidth * .213, stageY + stageHeight * .405, Math.max(.003, stageWidth * .005), stageHeight * .080];
    const tilt = Number(glassAngle.value) / 100;
    const panes = [
      { box: [stageX + stageWidth * .35, stageY + stageHeight * .38, stageWidth * .013, stageHeight * .245], angle: -.33 + tilt * .77 },
      { box: [stageX + stageWidth * .46, stageY + stageHeight * .66, stageWidth * .012, stageHeight * .202], angle: .33 + tilt * .83 },
      { box: [stageX + stageWidth * .555, stageY + stageHeight * .49, stageWidth * .012, stageHeight * .117], angle: -.22 - tilt * .78 },
    ];

    if (shutter.getAttribute("aria-pressed") === "true") blockers.push(blade);
    fixtures.push({ shape: aperture, color: [1, .94, .81], kind: 1 });

    for (const element of document.querySelectorAll("[data-baffle], [data-emitter]")) {
      const rect = element.getBoundingClientRect();
      const box = [
        (rect.left + rect.width / 2) / unit,
        (rect.top + window.scrollY + rect.height / 2) / unit,
        Math.max(2.5, rect.width / 2) / unit,
        Math.max(2.5, rect.height / 2) / unit,
      ];
      if (element.hasAttribute("data-baffle")) {
        blockers.push(box);
        if (element.dataset.reflector) reflectors.push({ box, color: materials[element.dataset.reflector] });
      } else {
        fixtures.push({ shape: box, color: palette[element.dataset.emitter], kind: 0 });
      }
    }

    if (!initializedPosition) {
      const bounds = chamber.getBoundingClientRect();
      const center = bounds.top + bounds.height * .61;
      if (center >= height * .12 && center <= height * .88) {
        light[0] = (bounds.left + bounds.width * .43) / width;
        light[1] = center / height;
      } else if (opening.top >= 0 && opening.top < height * .7) {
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
      width, height, unit, bleed, sceneHeight, screenSize: [width / unit, height / unit], lightingSize,
      blockers, fixtures, reflectors, opticsBox, panes,
      geometry: {
        "blockers[0]": ["4fv", new Float32Array(blockers.flat())],
        blockerCount: ["1i", blockers.length],
        "reflectors[0]": ["4fv", new Float32Array(reflectors.flatMap(({ box }) => box))],
        "glassPanes[0]": ["4fv", new Float32Array(panes.flatMap(({ box }) => box))],
        glassAngles: ["3f", ...panes.map(({ angle }) => angle)],
        opticsArea: ["4f", ...opticsBox],
        aperture: ["4f", ...aperture],
        nameBounds: ["4f", nameLeft / unit, nameTop / unit, nameWidth / unit, nameHeight / unit],
      },
    };
    titleSamples = undefined;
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
    if (!samples.length) return [];
    const lightCount = 11;
    const radius = Math.max(5.5, parseFloat(style.fontSize) * .105) / unit;
    return Array.from({ length: lightCount }, (_, i) => {
      const [x, y] = samples[Math.floor((i + .5) * samples.length / lightCount)];
      return {
        shape: [(rect.left + x / canvasScale - 2) / unit,
                (rect.top + window.scrollY + y / canvasScale - 2) / unit, radius, -1],
        color: palette[title.dataset.lightText], kind: 1,
      };
    });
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
    let distance = Infinity;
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
    if (opticsMode === "fog" || Math.min(from[1], to[1]) > opticsBox[1] + opticsBox[3] * 1.15 ||
        Math.max(from[1], to[1]) < opticsBox[1] - opticsBox[3] * 1.15) return attenuation;
    for (const [i, { box: [x, y, w, h], angle }] of panes.entries()) {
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
    for (const { disk: [x, y, radius, intensity], color } of pointLights) {
      if (radius <= 0 || intensity <= 0) continue;
      for (const offset of [-.72, 0, .72]) {
        sources.push({ x: x + offset * radius, y, color, power: .43 * intensity });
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
          if (distance > .72 || blocked(point, [source.x, source.y], sceneData.blockers)) continue;
          const gain = source.power * facing / distance / (1 + (distance / .16) ** 2);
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
    const { unit, fixtures } = sceneData;
    const lights = [...fixtures];
    if (activeTitle) {
      titleSamples ??= measureTitle(activeTitle, unit);
      lights.push(...titleSamples);
    }
    return lights.filter(({ shape }) => shape[1] >= scroll - .92 && shape[1] <= scroll + height + .92);
  }

  function pointLightsFor(scroll) {
    const { unit, screenSize: [width, height] } = sceneData;
    const x = light[0] * width;
    const y = scroll + light[1] * height;
    const radiusAt = (x, y) => Math.max(0, Math.min(.019, wallClearance([x, y]) - .00025));
    const placed = [];
    let nearest = Infinity;
    for (const pin of pins) {
      const px = pin.x * width;
      const py = pin.y / unit;
      if (py < scroll - .72 || py > scroll + height + .72) continue;
      const radius = radiusAt(px, py);
      if (radius <= 0) continue;
      placed.push({ disk: [px, py, radius, 1], color: pin.color });
      nearest = Math.min(nearest, Math.hypot(px - x, py - y));
    }
    // Hand the light off to its pinned copy when the two positions coincide.
    const separation = Math.min(1, Math.max(0, (nearest - .006) / .044));
    const intensity = separation * separation * (3 - 2 * separation);
    return [{ disk: [x, y, radiusAt(x, y), intensity], color: lightColor }, ...placed];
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
    const { unit, screenSize, height: viewHeight, bleed, sceneHeight, geometry, opticsBox } = sceneData;
    const viewTop = Math.max(0, window.scrollY);
    const scroll = viewTop / unit;
    const fog = opticsMode === "glass" ? 0 : Number(fogInput.value) / 100;
    const animate = opticalPlaying && (fog > 0 || !manualBeam) && !document.hidden &&
      opticsBox[1] + opticsBox[3] * 1.7 >= scroll && opticsBox[1] - opticsBox[3] * 1.2 <= scroll + screenSize[1];
    if (!fieldDirty && animate && opticalFrame !== undefined && time - opticalFrame < 31) {
      schedule(true);
      return;
    }
    if (animate && opticalFrame !== undefined) opticalTime += Math.min(.12, (time - opticalFrame) / 1000);
    opticalFrame = animate ? time : undefined;
    const refined = quality.value === "refined";
    const rebuild = fieldDirty;
    let moving = false;
    let reflected = null;
    if (rebuild) {
      moving = advanceLight(time, screenSize, unit);
      const pointLights = pointLightsFor(scroll);
      const emitters = emittersFor(scroll, screenSize[1]);
      reflected = reflectance(emitters, pointLights);
      const height = screenSize[1] + .58;
      // Keep the coarse grid fixed in document space as the viewport scrolls.
      const coarseStep = height / 6;
      const origin = refined ? Math.floor((scroll - .22) / coarseStep) * coarseStep : scroll - .29;
      environment = {
        ...geometry,
        "emitters[0]": ["4fv", new Float32Array(emitters.length ? emitters.flatMap(({ shape }) => shape) : [0, 0, 0, 0])],
        "emitterColors[0]": ["4fv", new Float32Array(emitters.length ? emitters.flatMap(({ color, kind }) => [...color, kind]) : [0, 0, 0, 0])],
        emitterCount: ["1i", emitters.length],
        reflectorCount: ["1i", reflected ? sceneData.reflectors.length : 0],
        bounds: ["4f", -.12, origin, screenSize[0] + .24, height],
        "pointSources[0]": ["4fv", new Float32Array(pointLights.flatMap(({ disk }) => disk))],
        "pointColors[0]": ["3fv", new Float32Array(pointLights.flatMap(({ color }) => color))],
        pointCount: ["1i", pointLights.length],
        glassEnabled: ["1i", Number(opticsMode !== "fog")],
        fogDensity: ["1f", fog],
      };
      fieldDirty = false;
    }
    const reveal = Math.max(0, 1 - opticalTime / revealDuration);
    const aim = manualBeam ? Number(beamAngle.value) / 100 : .62 * reveal ** 2 + .051 * Math.sin(opticalTime * .68);
    // Leave rendered space around the viewport so compositor scrolling can move
    // the whole scene immediately, even when the next lighting frame is late.
    const guard = bleed * .25;
    if (sceneTop < 0 || (sceneTop > 0 && viewTop < sceneTop + guard) || viewTop + viewHeight > sceneTop + sceneHeight - guard) {
      sceneTop = Math.max(0, Math.round(viewTop - bleed));
      canvas.style.transform = `translateY(${sceneTop}px)`;
    }
    pipeline({
      ...environment,
      beamSlope: ["1f", -.048 - aim * .34],
      fogPhase: ["1f", opticalTime],
    }, reflected, viewTop, refined, rebuild);
    canvas.hidden = false;
    overlayCanvas.hidden = false;
    if (!document.body.classList.contains("world-ui-ready")) {
      document.body.classList.add("radiance-ready", "world-ui-ready");
    }
    if (moving) schedule();
    else if (animate) schedule(true);
  }

  function schedule(resolveOnly = false) {
    if (resolveOnly !== true) fieldDirty = true;
    if (pipeline && !frame) frame = requestAnimationFrame(render);
  }

  function reflow() {
    needsLayout = true;
    worldInterface?.invalidate();
    schedule();
  }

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
    schedule();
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
    const next = titleAtPointer ?? titleAtFocus;
    if (next === activeTitle) return;
    activeTitle?.classList.remove("lighting-text");
    activeTitle = next;
    titleSamples = undefined;
    if (activeTitle) {
      activeTitle.style.setProperty("--title-glow", titleTints[activeTitle.dataset.lightText]);
      activeTitle.classList.toggle("lighting-text", Boolean(pipeline));
    }
    schedule();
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
    schedule(true);
  }

  function aimBeam(event) {
    const box = opticsStage.getBoundingClientRect();
    beamAngle.value = String(Math.round(((event.clientX - box.left) / box.width * 2 - 1) * 100));
    manualBeam = true;
    schedule(true);
  }

  if (reducedMotion.matches) setFollowing(false);
  setOpticalMotion(opticalPlaying);
  start();
  new ResizeObserver(reflow).observe(document.body);
  window.addEventListener("resize", reflow);
  window.addEventListener("scroll", schedule, { passive: true });
  document.body.addEventListener("toggle", reflow, true);
  document.fonts.ready.then(reflow);
  const overControls = event => event.target.closest?.(".light-controls, .light-tools, .probe-seam, .optics-caption, a, button, input, select, summary");
  for (const button of opticsModes) button.addEventListener("click", () => {
    opticsMode = button.dataset.mode;
    glassAngle.disabled = opticsMode === "fog";
    fogInput.disabled = opticsMode === "glass";
    for (const option of opticsModes) option.setAttribute("aria-pressed", String(option === button));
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
    event.preventDefault();
    aiming = event.pointerId;
    opticsStage.setPointerCapture(aiming);
    aimBeam(event);
  });
  opticsStage.addEventListener("pointermove", event => { if (!placing && event.pointerId === aiming) aimBeam(event); });
  opticsStage.addEventListener("lostpointercapture", () => { aiming = undefined; });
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
    schedule();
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
  chamber.addEventListener("click", event => {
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
    worldInterface?.disconnect();
    worldInterface = undefined;
    setPlacement(false);
    activeTitle?.classList.remove("lighting-text");
    setInspecting(false);
    canvas.hidden = true;
    overlayCanvas.hidden = true;
    controls.hidden = true;
    lightTools.hidden = true;
    opticsCaption.hidden = true;
    document.body.classList.remove("radiance-ready", "world-ui-ready");
    status.textContent = "The lighting renderer is unavailable.";
  });
  canvas.addEventListener("webglcontextrestored", start);
})();
