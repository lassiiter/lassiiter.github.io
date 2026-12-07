"use strict";

function createRadianceFlock() {
  const GOLDEN_ANGLE = 2.39996;
  const SPEED_EPSILON = .004;
  const DIST_EPSILON = 1e-5;
  const SEARCH_ANGLES = [0, .25, .50, .77, 1.06, 1.42, 1.88, 2.43, Math.PI];

  const DEFAULT_PALETTE = [
    [.035, .67, 1], [1, .40, .035], [.42, .065, 1], [.035, 1, .43], [1, .055, .38],
  ];

  const SIM = {
    dtMax: .065,
    dtScale: .8,
    substepMax: .025,
    minInitialMembers: 5,
    maxInitialMembers: 8,
    maxMembers: 18,
    referenceSchoolSize: 6,
    minSchoolIntensity: .70,
    maxSchoolIntensity: 1.35,
    tintBlendRate: 3.25,
    energyBlendRate: 2.8,
  };

  const AVOID = {
    keepOutsideClearance: .007,
    glassClearance: .004,
    glassPadScale: .55,
    birdLookahead: .092,
    birdPadding: .012,
    memberLookahead: .076,
    memberPadding: .008,
    defaultCornerClearance: .011,
    detourReachDist: .013,
    minCornerDist: .014,
    fallbackReach: .024,
    fallbackPadScale: .75,
    laneBiasWeight: .016,
    glassSkimMin: .014,
    glassSkimMax: .088,
    glassSkimBonus: .052,
  };

  const STEER = {
    neighborRange: .19,
    schoolmateSpacing: .067,
    otherSchoolSpacing: .089,
    soloSpacing: .13,
    separationGain: .92,
    schoolCohesion: 2.80,
    schoolAlignment: 2.65,
    soloCohesion: .17,
    soloAlignment: .31,
    courseDriveGain: 2.55,
    crossingLaneBoost: 2.25,
    fleeStrength: 4.60,
    fleePower: 1.4,
    boundarySpring: 12,
    cruiseAccel: .23,
    fleeAccel: .26,
    baseTurnRate: 2.15,
    fleeTurnRate: 2.1,
  };

  const MEMBER = {
    wallRange: .072,
    peerRange: .085,
    repelGain: .27,
    scoutFadeTime: .48,
    scoutDrive: .15,
    catchupStart: .073,
    catchupSpan: .041,
    tetherBase: .025,
    fleeStrength: 3.24,
    baseTopSpeed: .12,
    accel: .21,
    fleeAccel: .24,
    turnRate: 2.65,
    fleeTurnRate: 2.0,
    pulseDepth: .12,
    pulseRate: 1.35,
    scoutGlowBoost: .08,
  };

  const EVOLVE = {
    cursorSafeRadius: .11,
    splitMinMembers: 9,
    splitMinBranch: 3,
    mergeMaxDist: .084,
    interactMaxDist: .121,
    transferMinSource: 3,
    transferMaxGap: .080,
  };

  const groups = [
    ["#experience", 4],
    ["#art", 3],
    ["#projects", 5],
    ["#professional", 4],
    [".mini-chamber", 1, true],
  ]
    .map(([selector, count, solo], index) => ({
      site: document.querySelector(selector),
      count,
      index,
      solo: Boolean(solo),
      shared: ["#projects", "#professional", "#art", "#experience"].includes(selector),
      birds: [],
      box: null,
    }))
    .filter(({ site }) => site);

  const schoolCopies = 2;
  const maxLights = groups.reduce((total, { count, shared }) => total + count * (shared ? schoolCopies : 1), 0);
  const maxMembers = SIM.maxMembers;

  let barriers = [];
  let activeBarriers = [];
  let unit = 650;
  let pointer;
  let lastTime;
  let schoolInView = false;
  let flightGroups = groups;
  let schoolPalette = DEFAULT_PALETTE;
  let lastPalette;

  // Reusable scratch containers to keep hot-loop allocations minimal.
  const activeBirds = [];
  const evolveCounts = [];
  const evolveAvailable = [];
  const outLights = [];
  const SOLO_WHITE = [1, .97, .93];
  const scratchContact = { nx: 0, ny: 0, dist: 0 };
  const scratchWallContact = { nx: 0, ny: 0, dist: 0 };
  const scratchHit = { barrier: null, distance: 0 };
  const scratchForward = { barrier: null, distance: 0 };
  const scratchToGoal = { barrier: null, distance: 0 };
  const scratchDir = { x: 0, y: 0 };
  const scratchAvoid = { x: 0, y: 0 };
  const scratchBank = { x: 0, y: 0 };
  const scratchWorld = { x: 0, y: 0, vx: 0, vy: 0 };
  const scratchCursor = [0, 0];

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const hypot2 = (x, y) => Math.sqrt(x * x + y * y);

  // --- Pointer tracking ---

  function onPointerMove(event) {
    if (event.isPrimary && event.pointerType !== "touch") pointer = [event.clientX, event.clientY];
  }
  function clearPointer() { pointer = undefined; }

  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("blur", clearPointer);
  document.documentElement.addEventListener("pointerleave", clearPointer);

  function destroy() {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("blur", clearPointer);
    document.documentElement.removeEventListener("pointerleave", clearPointer);
    clearPointer();
  }

  // --- Deterministic PRNG & entity factories ---

  function random(bird) {
    bird.seed = (Math.imul(bird.seed, 1664525) + 1013904223) >>> 0;
    return bird.seed / 4294967296;
  }

  function targetMemberEnergy(memberCount) {
    const n = Math.max(1, memberCount);
    const total = clamp(Math.sqrt(n / SIM.referenceSchoolSize), SIM.minSchoolIntensity, SIM.maxSchoolIntensity);
    return total / n;
  }

  function createBird(x, y, vx, vy, phase, colorIndex, seed) {
    return {
      x, y, vx, vy,
      nextVX: vx, nextVY: vy,
      targetX: x, targetY: y,
      phase, colorIndex, seed,
      courseTime: 0,
      hue: colorIndex % schoolPalette.length,
      hueCooldown: 0,
      previousHue: -1,
      destinationSection: undefined,
      sectionGoal: undefined,
      passage: undefined,
      detour: undefined,
      avoidSide: 1,
      nextScout: 0,
      members: null,
    };
  }

  function createMember(bird, index, count, baseTint) {
    const angle = bird.phase + index * GOLDEN_ANGLE;
    const radius = .014 + .022 * random(bird);
    const laneBias = Math.sin(angle * 1.37);
    const vx = bird.vx + Math.cos(angle) * .008;
    const vy = bird.vy + Math.sin(angle) * .008;
    return {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      vx, vy,
      nextVX: vx, nextVY: vy,
      scoutTime: 0,
      scoutX: 0,
      scoutY: 0,
      energy: targetMemberEnergy(count),
      spacing: .015 + random(bird) * .011,
      laneBias,
      avoidSide: Math.sign(laneBias) || 1,
      cornerClearance: AVOID.defaultCornerClearance + (radius - .014) * .75,
      drift: random(bird) * Math.PI * 2,
      driftRate: .55 + random(bird) * .95,
      tint: baseTint ? baseTint.slice() : null,
      detour: undefined,
    };
  }

  function resetBranchBird(branch, parent, hue) {
    branch.x = parent.x;
    branch.y = parent.y;
    branch.vx = parent.vx;
    branch.vy = parent.vy;
    branch.nextVX = parent.vx;
    branch.nextVY = parent.vy;
    branch.hue = hue;
    branch.previousHue = parent.hue;
    branch.hueCooldown = 5 + random(parent) * 3;
    branch.passage = undefined;
    branch.destinationSection = undefined;
    branch.sectionGoal = undefined;
    branch.detour = undefined;
    branch.nextScout = 1.8 + random(parent) * 3;
  }

  // --- Barrier geometry & OBB avoidance ---

  function makeBarrier(box, angle, isGlass = false) {
    const c = angle ? Math.cos(angle) : 1;
    const s = angle ? Math.sin(angle) : 0;
    const cx = box[0], cy = box[1], w = box[2], h = box[3];
    const ac = Math.abs(c), as = Math.abs(s);
    const reachX = w * ac + h * as;
    const reachY = w * as + h * ac;
    return {
      box, cx, cy, w, h, c, s, isGlass, reachX, reachY,
      rotSum: ac + as,
      minX: cx - reachX,
      maxX: cx + reachX,
      minY: cy - reachY,
      maxY: cy + reachY,
    };
  }

  function nearBarrier(x, y, barrier, range, out) {
    const dx = x - barrier.cx, dy = y - barrier.cy;
    const adx = dx < 0 ? -dx : dx;
    const ady = dy < 0 ? -dy : dy;
    if (adx > barrier.reachX + range || ady > barrier.reachY + range) return false;
    const c = barrier.c, s = barrier.s;
    const localX = dx * c + dy * s;
    const localY = dy * c - dx * s;
    const sideX = (localX < 0 ? -localX : localX) - barrier.w;
    const sideY = (localY < 0 ? -localY : localY) - barrier.h;
    const outsideX = sideX > 0 ? sideX : 0;
    const outsideY = sideY > 0 ? sideY : 0;
    const outside = (outsideX || outsideY) ? Math.sqrt(outsideX * outsideX + outsideY * outsideY) : 0;
    const maxSide = sideX > sideY ? sideX : sideY;
    const dist = outside + (maxSide < 0 ? maxSide : 0);
    if (dist > range) return false;
    if (out) {
      const signX = localX < 0 ? -1 : 1;
      const signY = localY < 0 ? -1 : 1;
      const nx = signX * (outside ? outsideX / outside : (sideX >= sideY ? 1 : 0));
      const ny = signY * (outside ? outsideY / outside : (sideY > sideX ? 1 : 0));
      out.nx = nx * c - ny * s;
      out.ny = nx * s + ny * c;
      out.dist = dist;
    }
    return true;
  }

  function insideFlight(x, y, box, padding) {
    return x >= (box.screenEdge ?? box.x) + padding &&
      x <= box.right - padding &&
      y >= box.y + padding &&
      y <= box.y + box.h - padding;
  }

  function firstBarrier(x, y, dx, dy, lookahead, padding, out) {
    const endX = x + dx * lookahead;
    const endY = y + dy * lookahead;
    const minX = x < endX ? x : endX, maxX = x > endX ? x : endX;
    const minY = y < endY ? y : endY, maxY = y > endY ? y : endY;
    const maxPadY = padding * 1.4143;
    let found = false;
    let bestDist = Infinity;
    let bestBarrier = null;
    const list = activeBarriers;
    for (let i = 0; i < list.length; i++) {
      const barrier = list[i];
      if (barrier.minY - maxPadY > maxY) break;
      const pad = barrier.isGlass ? padding * AVOID.glassPadScale : padding;
      const padBound = pad * barrier.rotSum;
      if (barrier.maxY + padBound < minY || minX > barrier.maxX + padBound || maxX < barrier.minX - padBound) continue;
      if (nearBarrier(x, y, barrier, pad, scratchContact) &&
          dx * scratchContact.nx + dy * scratchContact.ny > .04) continue;
      const c = barrier.c, s = barrier.s;
      const ox = x - barrier.cx, oy = y - barrier.cy;
      const localX = ox * c + oy * s;
      const localY = oy * c - ox * s;
      const vx = dx * c + dy * s;
      const vy = dy * c - dx * s;
      const halfWidth = barrier.w + pad;
      const halfHeight = barrier.h + pad;
      const zeroX = vx > -1e-6 && vx < 1e-6;
      const zeroY = vy > -1e-6 && vy < 1e-6;
      if ((zeroX && Math.abs(localX) > halfWidth) || (zeroY && Math.abs(localY) > halfHeight)) continue;
      let tNear = 0;
      let tFar = lookahead;
      if (!zeroX) {
        const invX = 1 / vx;
        const ax = (-halfWidth - localX) * invX;
        const bx = (halfWidth - localX) * invX;
        const lo = ax < bx ? ax : bx;
        const hi = ax > bx ? ax : bx;
        if (lo > tNear) tNear = lo;
        if (hi < tFar) tFar = hi;
      }
      if (!zeroY) {
        const invY = 1 / vy;
        const ay = (-halfHeight - localY) * invY;
        const by = (halfHeight - localY) * invY;
        const lo = ay < by ? ay : by;
        const hi = ay > by ? ay : by;
        if (lo > tNear) tNear = lo;
        if (hi < tFar) tFar = hi;
      }
      if (tNear <= tFar && tNear < bestDist) {
        found = true;
        bestDist = tNear;
        bestBarrier = barrier;
      }
    }
    if (found && out) {
      out.barrier = bestBarrier;
      out.distance = bestDist;
    }
    return found;
  }

  function clearHeading(x, y, dx, dy, lookahead, padding, box) {
    return insideFlight(x + dx * lookahead, y + dy * lookahead, box, padding) &&
      !firstBarrier(x, y, dx, dy, lookahead, padding, null);
  }

  function routeAround(agent, barrier, x, y, goalX, goalY, box, padding, clearance) {
    const { box: [cx, cy, w, h], c, s } = barrier;
    const inset = padding + clearance;
    const goalDX = goalX - x, goalDY = goalY - y;
    let best;
    let bestCost = Infinity;
    for (let sx = -1; sx <= 1; sx += 2) {
      for (let sy = -1; sy <= 1; sy += 2) {
        const px = sx * (w + inset), py = sy * (h + inset);
        const wx = cx + px * c - py * s;
        const wy = cy + px * s + py * c;
        const dx = wx - x, dy = wy - y;
        const distance = Math.hypot(dx, dy);
        if (distance < AVOID.minCornerDist || !clearHeading(x, y, dx / distance, dy / distance, distance, padding, box)) continue;
        const side = Math.sign(goalDX * dy - goalDY * dx);
        const cost = distance + Math.hypot(goalX - wx, goalY - wy) -
          side * (agent.laneBias ?? 0) * AVOID.laneBiasWeight;
        if (cost < bestCost) {
          bestCost = cost;
          best = { x: wx, y: wy, ttl: Math.min(4, .85 + distance * 21) };
        }
      }
    }
    return best;
  }

  function openHeading(agent, x, y, heading, box, lookahead, padding, out) {
    const side = agent.avoidSide ?? 1;
    for (let i = 0; i < SEARCH_ANGLES.length; i++) {
      const offset = SEARCH_ANGLES[i];
      const tries = offset === 0 ? 1 : 2;
      for (let k = 0; k < tries; k++) {
        const sign = k === 0 ? side : -side;
        const angle = heading + offset * sign;
        const dirX = Math.cos(angle), dirY = Math.sin(angle);
        if (!clearHeading(x, y, dirX, dirY, lookahead, padding, box)) continue;
        agent.avoidSide = sign;
        out.x = dirX;
        out.y = dirY;
        return true;
      }
    }
    return false;
  }

  function avoidObstacles(agent, x, y, vx, vy, goalX, goalY, box, dt, lookahead, padding, out) {
    const goalDistance = hypot2(goalX - x, goalY - y);
    const desired = Math.atan2(vy, vx);
    const speed = hypot2(agent.vx, agent.vy);
    const heading = speed > SPEED_EPSILON ? Math.atan2(agent.vy, agent.vx) : desired;
    const headX = Math.cos(heading), headY = Math.sin(heading);
    const hasForward = firstBarrier(x, y, headX, headY, lookahead, padding, scratchForward);
    const hasToGoal = goalDistance > .001 &&
      firstBarrier(x, y, (goalX - x) / goalDistance, (goalY - y) / goalDistance, Math.min(goalDistance, lookahead), padding, scratchToGoal);

    let detour = agent.detour;
    if (detour) {
      detour.ttl -= dt;
      if (detour.ttl <= 0 || hypot2(detour.x - x, detour.y - y) < AVOID.detourReachDist) detour = undefined;
    }
    const obstructionBarrier = hasToGoal ? scratchToGoal.barrier : (hasForward ? scratchForward.barrier : null);
    if (!detour && obstructionBarrier) {
      const clearance = agent.cornerClearance ?? AVOID.defaultCornerClearance;
      detour = routeAround(agent, obstructionBarrier, x, y, goalX, goalY, box, padding, clearance);
      if (!detour && clearance > AVOID.defaultCornerClearance) {
        detour = routeAround(agent, obstructionBarrier, x, y, goalX, goalY, box, padding, AVOID.defaultCornerClearance);
      }
    }
    agent.detour = detour;
    if (!detour && !obstructionBarrier &&
        clearHeading(x, y, Math.cos(desired), Math.sin(desired), lookahead * .64, padding, box)) {
      return false;
    }

    const bearing = detour ? Math.atan2(detour.y - y, detour.x - x) : desired;
    const reach = detour ? Math.min(lookahead, hypot2(detour.x - x, detour.y - y)) : lookahead;
    const hasOpen = openHeading(agent, x, y, bearing, box, reach, padding, scratchDir) ||
      openHeading(agent, x, y, bearing, box, Math.min(AVOID.fallbackReach, reach), padding * AVOID.fallbackPadScale, scratchDir);
    if (!hasOpen) {
      out.x = 0;
      out.y = 0;
      return true;
    }
    const angularDiff = Math.acos(clamp(scratchDir.x * headX + scratchDir.y * headY, -1, 1));
    const brake = hasForward ? clamp((scratchForward.distance - .008) / .042, 0, 1) : 1;
    const turnSpeed = .020 + .060 * Math.max(brake, 1 - angularDiff / 1.45);
    out.x = scratchDir.x * turnSpeed;
    out.y = scratchDir.y * turnSpeed;
    return true;
  }

  function keepOutside(agent, box, list = activeBarriers) {
    const solo = Boolean(box.solo);
    const maxClear = solo ? .0045 : AVOID.keepOutsideClearance;
    for (let i = 0; i < list.length; i++) {
      const barrier = list[i];
      if (barrier.minY - maxClear > agent.y) break;
      const clearance = solo
        ? (barrier.isGlass ? .0025 : .0045)
        : (barrier.isGlass ? AVOID.glassClearance : AVOID.keepOutsideClearance);
      if (barrier.maxY + clearance < agent.y) continue;
      if (!nearBarrier(agent.x, agent.y, barrier, clearance, scratchContact)) continue;
      const push = clearance - scratchContact.dist;
      agent.x += scratchContact.nx * push;
      agent.y += scratchContact.ny * push;
      const inward = Math.min(0, agent.vx * scratchContact.nx + agent.vy * scratchContact.ny);
      agent.vx -= scratchContact.nx * inward;
      agent.vy -= scratchContact.ny * inward;
    }
    // Collisions can push a boid sideways, so enforce the flight corridor walls last.
    if (agent.x >= box.right) {
      agent.x = box.right;
      agent.vx = Math.min(agent.vx, 0);
    }
    if (box.screenEdge !== undefined && agent.x < box.screenEdge) {
      agent.x = box.screenEdge;
      agent.vx = Math.max(agent.vx, 0);
    }
    if (solo) {
      if (agent.y < box.y) {
        agent.y = box.y;
        agent.vy = Math.max(agent.vy, 0);
      }
      if (agent.y > box.y + box.h) {
        agent.y = box.y + box.h;
        agent.vy = Math.min(agent.vy, 0);
      }
    }
  }

  function bank(agent, vx, vy, dt, topSpeed, acceleration, turnRate, out) {
    const speed = hypot2(agent.vx, agent.vy);
    const requested = hypot2(vx, vy);
    const next = speed + clamp(Math.min(requested, topSpeed) - speed, -acceleration * dt, acceleration * dt);
    if (speed < SPEED_EPSILON) {
      const scale = next / Math.max(.0001, requested);
      out.x = vx * scale;
      out.y = vy * scale;
      return;
    }
    const cross = agent.vx * vy - agent.vy * vx;
    const dot = agent.vx * vx + agent.vy * vy;
    const turn = clamp(Math.atan2(cross, dot), -turnRate * dt, turnRate * dt);
    const cos = Math.cos(turn), sin = Math.sin(turn);
    const scale = next / speed;
    out.x = (agent.vx * cos - agent.vy * sin) * scale;
    out.y = (agent.vx * sin + agent.vy * cos) * scale;
  }

  // --- Layout & corridor geometry ---

  function layout(nextUnit, walls, panes) {
    unit = nextUnit;
    barriers = walls.map(box => makeBarrier(box, 0, false));
    for (const { box, angle } of panes) barriers.push(makeBarrier(box, angle, true));
    barriers.sort((a, b) => a.minY - b.minY);
    activeBarriers = barriers;

    const origins = new Map();
    for (const group of groups) {
      const rect = group.site.getBoundingClientRect();
      if (group.solo) {
        if (!rect.width || !rect.height) continue;
        const padX = Math.max(6, rect.width * .04);
        const padY = Math.max(6, rect.height * .06);
        origins.set(group, {
          x: (rect.left + padX) / unit,
          screenEdge: (rect.left + padX) / unit,
          y: (rect.top + window.scrollY + padY) / unit,
          w: Math.max(1, rect.width - padX * 2) / unit,
          h: Math.max(1, rect.height - padY * 2) / unit,
          right: (rect.right - padX) / unit,
          solo: true,
        });
        continue;
      }
      const entries = group.site.querySelector(".entries")?.getBoundingClientRect();
      const split = entries && entries.left > rect.left + rect.width * .18
        ? Math.min(entries.left, rect.left + rect.width * .5)
        : rect.left + rect.width * .5;
      origins.set(group, {
        x: (rect.left + rect.width * .08) / unit,
        y: (rect.top + window.scrollY + rect.height * .10) / unit,
        w: rect.width * .84 / unit,
        h: rect.height * .79 / unit,
        right: (split - Math.min(10, rect.width * .025)) / unit,
      });
    }

    const connected = [...origins].filter(([group]) => group.shared).sort(([, a], [, b]) => a.y - b.y);
    let corridor;
    if (connected.length > 1) {
      const viewportWidth = document.documentElement.clientWidth;
      const edge = Math.min(10, viewportWidth * .025) / unit;
      const right = Math.min(...connected.map(([, box]) => box.right));
      const first = connected[0][0].site.getBoundingClientRect();
      const last = connected[connected.length - 1][0].site.getBoundingClientRect();
      const top = (first.top + window.scrollY + 18) / unit;
      const sectionBoundaries = connected.slice(1).map(([group]) => (group.site.getBoundingClientRect().top + window.scrollY) / unit);
      const passages = connected.slice(1).flatMap(([group], index) => {
        const wall = group.site.querySelector(".partition [data-baffle]")?.getBoundingClientRect();
        if (!wall?.height) return [];
        return [{
          index,
          x: (edge + wall.left / unit) * .5,
          y: (wall.top + window.scrollY + wall.height * .5) / unit,
        }];
      });
      const divider = first.left / unit;
      const laneDivider = (divider - edge) * unit >= 24 && (right - divider) * unit >= 50 ? divider : undefined;
      const sectionChance = flightGroups.find(group => group.school)?.box.sectionChance ?? .5;
      corridor = {
        x: edge,
        screenEdge: 4 / unit,
        right,
        y: top,
        w: right - edge,
        h: (last.bottom + window.scrollY) / unit - top,
        passages,
        sectionBoundaries,
        laneDivider,
        sectionChance,
      };
    }

    for (const [group, origin] of origins) {
      const box = group.shared && corridor ? corridor : origin;
      const flyWidth = box.right - box.x;
      box.turnMargin = group.solo ? Math.min(.014, Math.max(0, flyWidth) * .08) : Math.min(.034, Math.max(0, flyWidth) * .22);
      box.verticalMargin = group.solo ? Math.min(.012, Math.max(0, box.h) * .08) : Math.min(.038, Math.max(0, box.h) * .19);
      if (group.box) {
        const previous = group.box;
        const prevWidth = previous.right - previous.x;
        const canScale = prevWidth > DIST_EPSILON && previous.h > DIST_EPSILON &&
          Boolean(previous.passages) === Boolean(box.passages);
        const resizeX = canScale ? flyWidth / prevWidth : 1;
        const resizeY = canScale ? box.h / previous.h : 1;
        for (const bird of group.birds) {
          if (canScale) {
            bird.x = box.x + (bird.x - previous.x) * resizeX;
            bird.y = box.y + (bird.y - previous.y) * resizeY;
            if (bird.courseTime > 0) {
              bird.targetX = box.x + (bird.targetX - previous.x) * resizeX;
              bird.targetY = box.y + (bird.targetY - previous.y) * resizeY;
            }
            if (bird.passage) {
              const gate = box.passages?.find(candidate => candidate.index === bird.passage.index);
              if (gate) {
                bird.passage.targetX = box.x + (bird.passage.targetX - previous.x) * resizeX;
                bird.passage.targetY = box.y + (bird.passage.targetY - previous.y) * resizeY;
                Object.assign(bird.passage, gate);
              } else {
                bird.passage = undefined;
              }
            }
          } else {
            bird.x = clamp(bird.x, box.x + box.turnMargin, box.right - box.turnMargin);
            bird.y = clamp(bird.y, box.y + box.verticalMargin, box.y + box.h - box.verticalMargin);
            bird.courseTime = 0;
            bird.passage = undefined;
          }
          keepOutside(bird, box, barriers);
        }
      } else {
        const count = group.shared ? group.count * schoolCopies : group.count;
        for (let i = 0; i < count; i++) {
          const slot = i % group.count;
          const phase = (i + 1) * GOLDEN_ANGLE + group.index;
          const x = group.solo ? box.x + flyWidth * .38 : box.x + flyWidth * (.5 + Math.cos(phase) * .34);
          const y = group.solo ? origin.y + origin.h * .36 : origin.y + origin.h * (.5 + Math.sin(phase) * (.24 + .02 * slot));
          const vx = group.solo ? .042 : .073 * Math.cos(phase + 1.2);
          const vy = group.solo ? .016 : .073 * Math.sin(phase + 1.2);
          const bird = createBird(
            x, y, vx, vy, phase,
            slot + group.index,
            (group.index + 1) * 36493 + (i + 1) * 7919,
          );
          keepOutside(bird, box, barriers);
          group.birds.push(bird);
        }
      }
      group.box = box;
    }

    flightGroups = groups;
    if (corridor) {
      // Keep the same mix of starting schools and open slots in each copy.
      const birds = connected.flatMap(([group]) => group.birds.slice(0, group.count));
      const slotsPerCopy = birds.length;
      birds.push(...connected.flatMap(([group]) => group.birds.slice(group.count)));
      flightGroups = [...groups.filter(group => !group.shared), { box: corridor, birds, school: true, slotsPerCopy }];
    }
    const pad = AVOID.birdLookahead + AVOID.birdPadding + .06;
    for (const group of flightGroups) {
      const box = group.box;
      if (!box) { group.barriers = barriers; continue; }
      const minX = (box.screenEdge ?? box.x) - pad;
      const maxX = box.right + pad;
      const minY = box.y - pad;
      const maxY = box.y + box.h + pad;
      group.barriers = barriers.filter(b => b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY);
    }
  }

  // --- Macro school navigation & migration ---

  function sectionAt(y, boundaries) {
    for (let i = 0; i < boundaries.length; i++) {
      if (y < boundaries[i]) return i;
    }
    return boundaries.length;
  }

  function planMigration(bird, { box, birds }) {
    const { sectionBoundaries } = box;
    const source = sectionAt(bird.y, sectionBoundaries);
    const sectionCount = sectionBoundaries.length + 1;
    const population = new Array(sectionCount).fill(0);
    let total = 0;
    for (const other of birds) {
      const count = other.members.length;
      if (!count) continue;
      population[other.destinationSection ?? sectionAt(other.y, sectionBoundaries)] += count;
      total += count;
    }
    const ideal = total / sectionCount;
    const size = bird.members.length;
    if (population[source] - size < ideal * .6) return false;

    let destination;
    for (const neighbor of [source - 1, source + 1]) {
      if (neighbor < 0 || neighbor >= sectionCount || population[neighbor] >= ideal * .83) continue;
      if (population[source] - population[neighbor] <= size) continue;
      if (destination === undefined || population[neighbor] < population[destination]) destination = neighbor;
    }
    if (destination === undefined) return false;

    const direction = Math.sign(destination - source);
    const boundary = Math.min(source, destination);
    const gate = box.passages.find(passage => passage.index === boundary);
    if (gate && birds.some(other => other.members.length && other.destinationSection !== undefined &&
        other.passage?.index === gate.index && other.passage.direction !== direction)) return false;

    const entry = sectionBoundaries[boundary];
    const exit = direction > 0 ? sectionBoundaries[destination] ?? box.y + box.h : sectionBoundaries[destination - 1] ?? box.y;
    bird.targetX = clamp(bird.x, box.x + box.turnMargin, box.right - box.turnMargin);
    bird.targetY = entry + direction * Math.min(.27 + random(bird) * .13, Math.abs(exit - entry) * .5);
    bird.destinationSection = destination;
    bird.sectionGoal = undefined;
    bird.courseTime = 3 + Math.abs(bird.targetY - bird.y) * unit / 44;
    if (gate) {
      bird.passage = { ...gate, direction, aligned: false, targetX: bird.targetX, targetY: bird.targetY, resumeTime: 5 };
      bird.courseTime += Math.abs(gate.x - bird.x) * unit / 44;
    }
    return true;
  }

  function chooseCourse(bird, group) {
    const { box, birds, school } = group;
    if (school) {
      bird.destinationSection = undefined;
      if (planMigration(bird, group)) return;
    }
    const heading = Math.atan2(bird.vy, bird.vx);
    const inSection = Boolean(box.laneDivider && random(bird) < box.sectionChance);
    bird.sectionGoal = box.laneDivider ? inSection : undefined;
    const changingLane = Boolean(box.laneDivider && inSection !== (bird.x >= box.laneDivider));
    const laneLeft = inSection ? box.laneDivider : box.x;
    const laneRight = box.laneDivider && !inSection ? box.laneDivider : box.right;
    const laneInset = Math.min(box.turnMargin, (laneRight - laneLeft) * .23);
    let top = box.y + box.verticalMargin;
    let bottom = box.y + box.h - box.verticalMargin;
    if (changingLane) {
      for (const gate of box.passages) {
        if (gate.y < bird.y - .065) top = Math.max(top, gate.y + .047);
        if (gate.y > bird.y + .065) bottom = Math.min(bottom, gate.y - .047);
      }
    }

    let best = -Infinity;
    const midX = box.x + box.w * .5;
    const preferRight = group.solo && bird.x < midX;
    const tries = group.solo ? 8 : 5;
    for (let i = 0; i < tries; i++) {
      const angle = heading + (random(bird) - .5) * (i < 3 ? 2.65 : Math.PI * 2);
      const reach = .11 + random(bird) * (school && i === 4 ? .58 : .25);
      let x, y;
      if (group.solo) {
        // Patrol across the full chamber width, favoring the opposite horizontal half.
        const spanLeft = i < 5 ? (preferRight ? midX : box.x + box.turnMargin) : box.x + box.turnMargin;
        const spanRight = i < 5 ? (preferRight ? box.right - box.turnMargin : midX) : box.right - box.turnMargin;
        x = spanLeft + random(bird) * Math.max(0, spanRight - spanLeft);
        y = top + random(bird) * Math.max(0, bottom - top);
      } else {
        x = box.laneDivider
          ? laneLeft + laneInset + random(bird) * (laneRight - laneLeft - laneInset * 2)
          : clamp(bird.x + Math.cos(angle) * reach, box.x + box.turnMargin, box.right - box.turnMargin);
        y = clamp(bird.y + Math.sin(angle) * reach * (changingLane ? .63 : 1), top, bottom);
      }
      const distance = Math.hypot(x - bird.x, y - bird.y);
      let blocked = false;
      let glassSkim = 0;
      for (let b = 0; b < activeBarriers.length; b++) {
        const barrier = activeBarriers[b];
        const blockDist = barrier.isGlass ? (group.solo ? .008 : AVOID.glassSkimMin) : (group.solo ? .012 : .018);
        if (nearBarrier(x, y, barrier, blockDist, null)) { blocked = true; break; }
        if (barrier.isGlass && nearBarrier(x, y, barrier, AVOID.glassSkimMax, scratchContact)) {
          const proximity = 1 - Math.max(0, scratchContact.dist - AVOID.glassSkimMin) / (AVOID.glassSkimMax - AVOID.glassSkimMin);
          if (proximity > glassSkim) glassSkim = proximity;
        }
      }
      let crowding = 0;
      if (school) {
        for (const other of birds) {
          if (other === bird || !other.members.length) continue;
          const gap = Math.hypot(x - other.x - other.vx * 1.5, y - other.y - other.vy * 1.5);
          crowding += Math.max(0, 1 - gap / .36);
        }
      }
      // Prefer quieter water and subtly favor skimming near stained-glass panes.
      const dirScore = group.solo ? 0 : .036 * Math.cos(angle - heading);
      const progress = Math.min(distance, .29) + dirScore +
        AVOID.glassSkimBonus * glassSkim - .065 * Math.min(crowding, 1) - (blocked ? .25 : 0);
      if (progress > best) {
        best = progress;
        bird.targetX = x;
        bird.targetY = y;
      }
    }

    const crossingTime = box.laneDivider ? Math.abs(bird.targetX - bird.x) * unit / 74 : 0;
    bird.courseTime = group.solo
      ? 2.8 + random(bird) * 1.8
      : Math.max(2.6 + random(bird) * 2.4, crossingTime * 1.35 + 1.2);
    if (box.passages?.length) {
      const direction = Math.sign(bird.targetY - bird.y);
      let firstGate = null;
      for (const gate of box.passages) {
        if (direction * (gate.y - bird.y) > 0 && direction * (bird.targetY - gate.y) > 0) {
          firstGate = gate;
          if (direction > 0) break;
        }
      }
      if (firstGate) {
        bird.passage = { ...firstGate, direction, aligned: false, targetX: bird.targetX, targetY: bird.targetY, resumeTime: bird.courseTime };
        bird.courseTime = 7;
      }
    }
  }

  function followPassage(bird) {
    const gate = bird.passage;
    if (!gate) return false;
    const progress = (bird.y - gate.y) * gate.direction;
    if (progress > .059) {
      bird.targetX = gate.targetX;
      bird.targetY = gate.targetY;
      bird.courseTime = gate.resumeTime;
      bird.passage = undefined;
      return true;
    }
    if (bird.courseTime <= 0) {
      bird.passage = undefined;
      bird.courseTime = 0;
      return false;
    }
    if (Math.abs(bird.x - gate.x) < .016 && progress > -.083) gate.aligned = true;
    bird.targetX = gate.x;
    bird.targetY = gate.y + gate.direction * (gate.aligned ? .075 : -.055);
    return true;
  }

  function chooseSoloTarget(bird, box) {
    // Cycle across all four quadrants of the mini chamber so the boid continuously
    // explores left, right, top, and bottom around the baffles and stained glass.
    const nextQuad = ((bird.soloQuad ?? 0) + 1 + (random(bird) < .35 ? 1 : 0)) % 4;
    bird.soloQuad = nextQuad;
    const col = nextQuad & 1;
    const row = nextQuad >> 1;
    const farLeft = col === 0 && random(bird) < .5;
    const padX = box.w * .05;
    const padY = box.h * .06;
    const halfW = box.w * .5;
    const halfH = box.h * .5;
    let bestX = box.x + (col ? .78 : (farLeft ? .14 : .32)) * box.w;
    let bestY = box.y + (row ? .78 : .24) * box.h;
    let bestClear = -Infinity;
    for (let i = 0; i < 10; i++) {
      const qx = i < 7 ? col : (random(bird) < .5 ? 0 : 1);
      const qy = i < 7 ? row : (random(bird) < .5 ? 0 : 1);
      const x = (i < 7 && farLeft)
        ? box.x + padX + random(bird) * Math.max(.001, box.w * .16)
        : box.x + (qx ? halfW : padX) + random(bird) * Math.max(.001, halfW - padX);
      const y = box.y + (qy ? halfH : padY) + random(bird) * Math.max(.001, halfH - padY);
      let clearance = .05;
      for (let b = 0; b < activeBarriers.length; b++) {
        if (nearBarrier(x, y, activeBarriers[b], clearance, scratchContact)) {
          clearance = Math.min(clearance, scratchContact.dist);
        }
      }
      if (clearance > bestClear) {
        bestClear = clearance;
        bestX = x;
        bestY = y;
      }
    }
    bird.targetX = bestX;
    bird.targetY = bestY;
    bird.courseTime = 2.4 + random(bird) * 1.6;
  }

  function steerSolo(bird, group, cursor, dt) {
    const { box } = group;
    const cruise = clamp(.056, 36 / unit, 68 / unit);
    bird.courseTime -= dt;
    const toX = bird.targetX - bird.x;
    const toY = bird.targetY - bird.y;
    const dist = Math.hypot(toX, toY);
    if (bird.courseTime <= 0 || dist < Math.min(.018, box.h * .16)) {
      chooseSoloTarget(bird, box);
    }

    const gx = bird.targetX - bird.x;
    const gy = bird.targetY - bird.y;
    const gDist = Math.max(.004, Math.hypot(gx, gy));
    const goalDirX = gx / gDist;
    const goalDirY = gy / gDist;
    let ax = (goalDirX * cruise - bird.vx) * 2.9;
    let ay = (goalDirY * cruise - bird.vy) * 2.9;

    // Chamber-scaled local obstacle avoidance with tangential slide around baffles and glass.
    for (let i = 0; i < activeBarriers.length; i++) {
      const barrier = activeBarriers[i];
      const range = barrier.isGlass ? .015 : .021;
      if (!nearBarrier(bird.x, bird.y, barrier, range, scratchContact)) continue;
      const prox = clamp(1 - scratchContact.dist / range, 0, 1);
      const push = prox * prox * (barrier.isGlass ? .34 : .62);
      const nx = scratchContact.nx, ny = scratchContact.ny;
      ax += nx * push;
      ay += ny * push;
      // Slide tangentially along the barrier toward the target so the boid wraps cleanly around edges.
      const tx = -ny, ty = nx;
      const side = (tx * goalDirX + ty * goalDirY) >= 0 ? 1 : -1;
      const slide = prox * (barrier.isGlass ? .18 : .32);
      ax += tx * side * slide;
      ay += ty * side * slide;
    }

    let flee = 0;
    if (cursor) {
      const dx = bird.x - cursor[0], dy = bird.y - cursor[1];
      const d = Math.hypot(dx, dy);
      const range = clamp(.075, 52 / unit, 88 / unit);
      if (d < range) {
        flee = 1 - d / range;
        const strength = 2.6 * flee ** 1.4;
        ax += strength * (d > .0001 ? dx / d : Math.cos(bird.phase));
        ay += strength * (d > .0001 ? dy / d : Math.sin(bird.phase));
      }
    }

    const edgeMarginX = Math.min(.012, box.w * .08);
    const edgeMarginY = Math.min(.010, box.h * .09);
    ax += Math.max(0, box.x + edgeMarginX - bird.x) * 14;
    ax -= Math.max(0, bird.x - (box.right - edgeMarginX)) * 14;
    ay += Math.max(0, box.y + edgeMarginY - bird.y) * 14;
    ay -= Math.max(0, bird.y - (box.y + box.h - edgeMarginY)) * 14;

    const response = Math.sqrt(flee);
    bank(
      bird, bird.vx + ax * dt, bird.vy + ay * dt, dt,
      cruise * 1.15 + .05 * flee,
      .28 + .20 * response,
      3.4 + 2.0 * response,
      scratchBank,
    );
    bird.nextVX = scratchBank.x;
    bird.nextVY = scratchBank.y;
  }

  function steer(bird, group, cursor, dt) {
    if (group.solo) {
      steerSolo(bird, group, cursor, dt);
      return;
    }
    const { box, birds } = group;
    const cruise = clamp(.091, 58 / unit, 105 / unit) * (group.solo ? .64 : 1);
    bird.courseTime -= dt;
    if (!followPassage(bird) && (bird.courseTime <= 0 || Math.hypot(bird.targetX - bird.x, bird.targetY - bird.y) < (group.solo ? .022 : .039))) {
      chooseCourse(bird, group);
      followPassage(bird);
    }

    const crossingLane = !bird.passage && box.laneDivider && bird.sectionGoal !== undefined &&
      bird.sectionGoal !== (bird.x >= box.laneDivider);
    const migrating = bird.destinationSection !== undefined;
    const courseX = (bird.targetX - bird.x) * (crossingLane ? STEER.crossingLaneBoost : 1);
    const courseY = bird.targetY - bird.y;
    const drive = cruise / Math.max(.025, Math.hypot(courseX, courseY));
    let ax = (courseX * drive - bird.vx) * STEER.courseDriveGain;
    let ay = (courseY * drive - bird.vy) * STEER.courseDriveGain;

    let nearby = 0, meanX = 0, meanY = 0, meanVX = 0, meanVY = 0;
    for (const other of birds) {
      if (other === bird || (group.school && !other.members.length)) continue;
      const dx = other.x - bird.x, dy = other.y - bird.y;
      const distance = Math.hypot(dx, dy);
      if (distance > STEER.neighborRange || distance < DIST_EPSILON) continue;
      const schoolmate = group.school && bird.hue === other.hue;
      const spacing = group.school
        ? (schoolmate ? STEER.schoolmateSpacing : STEER.otherSchoolSpacing)
        : STEER.soloSpacing;
      const separation = Math.max(0, 1 - distance / spacing) * STEER.separationGain / distance;
      ax -= dx * separation;
      ay -= dy * separation;
      if (group.school && (!schoolmate || bird.passage ||
          !clearHeading(bird.x, bird.y, dx / distance, dy / distance, distance, .004, box))) continue;
      const weight = group.school ? Math.max(0, 1 - distance / STEER.neighborRange) : 1;
      nearby += weight;
      meanX += dx * weight;
      meanY += dy * weight;
      meanVX += other.vx * weight;
      meanVY += other.vy * weight;
    }
    if (nearby > 0) {
      if (group.school) {
        const influence = Math.min(nearby, 1) * (migrating ? .23 : crossingLane ? .42 : 1);
        ax += (meanX * STEER.schoolCohesion / nearby + (meanVX / nearby - bird.vx) * STEER.schoolAlignment) * influence;
        ay += (meanY * STEER.schoolCohesion / nearby + (meanVY / nearby - bird.vy) * STEER.schoolAlignment) * influence;
      } else {
        ax += meanX * STEER.soloCohesion / nearby + (meanVX / nearby - bird.vx) * STEER.soloAlignment;
        ay += meanY * STEER.soloCohesion / nearby + (meanVY / nearby - bird.vy) * STEER.soloAlignment;
      }
    }

    let flee = 0;
    if (cursor) {
      const dx = bird.x - cursor[0], dy = bird.y - cursor[1];
      const distance = Math.hypot(dx, dy);
      const range = group.solo ? clamp(.09, 64 / unit, 105 / unit) : clamp(.19, 122 / unit, 210 / unit);
      flee = Math.max(0, 1 - distance / range);
      const strength = STEER.fleeStrength * flee ** STEER.fleePower;
      ax += strength * (distance > .0001 ? dx / distance : Math.cos(bird.phase));
      ay += strength * (distance > .0001 ? dy / distance : Math.sin(bird.phase));
    }

    const approachingRight = Math.max(0, bird.vx);
    const rightClearance = box.right - (bird.x + approachingRight * (group.solo ? .16 : .39));
    const turn = 1 - clamp(rightClearance / Math.max(DIST_EPSILON, box.turnMargin), 0, 1);
    ax -= turn * (Math.max(0, ax) + approachingRight * 5 + (group.solo ? .18 : .32));
    const leftMargin = box.laneDivider ? Math.min(box.turnMargin, (box.laneDivider - box.x) * .38) : box.turnMargin;
    ax += Math.max(0, box.x + leftMargin - bird.x) * STEER.boundarySpring;
    ay += (clamp(bird.y, box.y + box.verticalMargin, box.y + box.h - box.verticalMargin) - bird.y) * STEER.boundarySpring;

    const vx = bird.vx + ax * dt;
    const vy = bird.vy + ay * dt;
    const hasAvoid = avoidObstacles(bird, bird.x, bird.y, vx, vy, bird.targetX, bird.targetY, box, dt,
      group.solo ? .042 : AVOID.birdLookahead, group.solo ? .006 : AVOID.birdPadding, scratchAvoid);
    const response = Math.sqrt(flee);
    bank(bird, hasAvoid ? scratchAvoid.x : vx, hasAvoid ? scratchAvoid.y : vy, dt,
      cruise * 1.18 + .105 * flee,
      STEER.cruiseAccel + STEER.fleeAccel * response,
      STEER.baseTurnRate + STEER.fleeTurnRate * response,
      scratchBank);
    bird.nextVX = scratchBank.x;
    bird.nextVY = scratchBank.y;
  }

  // --- Micro member flocking ---

  function seedMembers(bird, tint) {
    const span = SIM.maxInitialMembers - SIM.minInitialMembers + 1;
    const count = SIM.minInitialMembers + bird.colorIndex % span;
    bird.nextScout = 1.4 + random(bird) * 4.5;
    bird.members = Array.from({ length: count }, (_, index) => createMember(bird, index, count, tint));
  }

  function advanceMembers(bird, box, oldBirdX, oldBirdY, dt, cursor) {
    const members = bird.members;
    if (!members.length) return;
    bird.nextScout -= dt;
    if (bird.nextScout <= 0) {
      const scout = members[Math.floor(random(bird) * members.length)];
      const angle = Math.atan2(bird.vy, bird.vx) + (random(bird) < .5 ? -1 : 1) * (.65 + random(bird) * 1.4);
      scout.scoutX = Math.cos(angle);
      scout.scoutY = Math.sin(angle);
      scout.scoutTime = 1.45 + random(bird) * .65;
      bird.nextScout = 4.3 + random(bird) * 4.8;
    }

    const heading = Math.atan2(bird.vy, bird.vx);
    const normalX = -Math.sin(heading), normalY = Math.cos(heading);
    const wallRange = MEMBER.wallRange;

    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      member.scoutTime = Math.max(0, member.scoutTime - dt);
      const scout = clamp(member.scoutTime / MEMBER.scoutFadeTime, 0, 1);
      member.drift += dt * member.driftRate;

      const worldX = oldBirdX + member.x;
      const worldY = oldBirdY + member.y;
      let nearest = Math.min(worldX - (box.screenEdge ?? box.x), box.right - worldX, wallRange);
      let hasWallContact = false;
      let hitGlass = false;
      for (let b = 0; b < activeBarriers.length; b++) {
        const barrier = activeBarriers[b];
        if (barrier.minY - wallRange > worldY) break;
        const range = barrier.isGlass ? Math.min(nearest, wallRange * .62) : nearest;
        if (barrier.maxY + range < worldY) continue;
        if (!nearBarrier(worldX, worldY, barrier, range, scratchContact)) continue;
        nearest = scratchContact.dist;
        scratchWallContact.nx = scratchContact.nx;
        scratchWallContact.ny = scratchContact.ny;
        scratchWallContact.dist = scratchContact.dist;
        hasWallContact = true;
        hitGlass = barrier.isGlass;
      }

      const wall = clamp(1 - nearest / wallRange, 0, 1);
      const openSpace = 1 - wall;
      const leaderMatch = .38 + .72 * openSpace;
      const driftStrength = 1 - .14 * openSpace;
      let ax = (bird.vx - member.vx) * leaderMatch + .068 * driftStrength * Math.cos(member.drift);
      let ay = (bird.vy - member.vy) * leaderMatch + .049 * driftStrength * Math.sin(member.drift * .81);
      if (hasWallContact) {
        const wallPush = wall * wall * (hitGlass ? .09 : .18);
        ax += scratchWallContact.nx * wallPush;
        ay += scratchWallContact.ny * wallPush;
      }

      const peerRangeSq = MEMBER.peerRange * MEMBER.peerRange;
      let peers = 0, centerX = 0, centerY = 0, headingX = 0, headingY = 0;
      for (let j = 0; j < members.length; j++) {
        if (j === i) continue;
        const other = members[j];
        const dx = member.x - other.x, dy = member.y - other.y;
        const distSq = dx * dx + dy * dy;
        if (distSq >= peerRangeSq) continue;
        const separation = Math.sqrt(distSq);
        if (separation > DIST_EPSILON && hasWallContact && separation >= nearest &&
            firstBarrier(worldX, worldY, -dx / separation, -dy / separation, separation, 0, null)) continue;
        const weight = 1 - separation / MEMBER.peerRange;
        peers += weight;
        centerX -= dx * weight;
        centerY -= dy * weight;
        headingX += (other.vx - member.vx) * weight;
        headingY += (other.vy - member.vy) * weight;
        if (separation > DIST_EPSILON && separation < member.spacing) {
          const repel = MEMBER.repelGain * (1 - separation / member.spacing) / separation;
          ax += dx * repel;
          ay += dy * repel;
        }
        // Give close followers room to pass across the school's travel direction.
        const lateral = dx * normalX + dy * normalY;
        const room = .025 + .013 * wall;
        if (Math.abs(lateral) < room) {
          const side = Math.sign(lateral + (member.laneBias - other.laneBias) * .006);
          const spread = side * (.047 + .25 * wall) * (1 - Math.abs(lateral) / room) * weight * weight;
          ax += normalX * spread;
          ay += normalY * spread;
        }
      }

      if (peers > 0) {
        const follow = (1 - scout * .88) / Math.max(peers, .65);
        const alignment = .75 + 1.55 * openSpace;
        const cohesion = 1.70 + 1.70 * openSpace;
        ax += (headingX * alignment + centerX * cohesion) * follow;
        ay += (headingY * alignment + centerY * cohesion) * follow;
      }

      const distance = hypot2(member.x, member.y);
      const catchup = clamp((distance - MEMBER.catchupStart) / MEMBER.catchupSpan, 0, 1);
      const tether = Math.max(0, distance - (MEMBER.tetherBase + scout * .048 + wall * .016)) *
        (9 + catchup * 13) / Math.max(.001, distance);
      ax -= member.x * tether;
      ay -= member.y * tether;
      if (scout > 0) {
        ax += member.scoutX * MEMBER.scoutDrive * scout;
        ay += member.scoutY * MEMBER.scoutDrive * scout;
      }

      let flee = 0;
      if (cursor) {
        const offsetX = worldX - cursor[0], offsetY = worldY - cursor[1];
        const range = clamp(.15, 98 / unit, 148 / unit);
        const pDistSq = offsetX * offsetX + offsetY * offsetY;
        if (pDistSq < range * range) {
          const pointerDist = Math.sqrt(pDistSq);
          flee = 1 - pointerDist / range;
          const strength = MEMBER.fleeStrength * flee ** STEER.fleePower;
          const side = Math.sign(member.laneBias) || 1;
          ax += strength * (pointerDist > DIST_EPSILON ? offsetX / pointerDist : normalX * side);
          ay += strength * (pointerDist > DIST_EPSILON ? offsetY / pointerDist : normalY * side);
        }
      }

      const vx = member.vx + ax * dt;
      const vy = member.vy + ay * dt;
      const hasAvoid = avoidObstacles(
        member, worldX, worldY, vx, vy,
        worldX + (member.vx + ax * .28) * .72,
        worldY + (member.vy + ay * .28) * .72,
        box, dt, AVOID.memberLookahead, AVOID.memberPadding, scratchAvoid,
      );
      const response = Math.sqrt(flee);
      bank(
        member, hasAvoid ? scratchAvoid.x : vx, hasAvoid ? scratchAvoid.y : vy, dt,
        MEMBER.baseTopSpeed + scout * .022 + catchup * .04,
        MEMBER.accel + MEMBER.fleeAccel * response,
        MEMBER.turnRate + MEMBER.fleeTurnRate * response,
        scratchBank,
      );
      let steeredX = scratchBank.x, steeredY = scratchBank.y;
      if (catchup > 0 && distance > DIST_EPSILON) {
        // Ease away from outward motion if a member gets separated by a turn.
        const nx = member.x / distance, ny = member.y / distance;
        const outward = Math.max(0, (steeredX - bird.vx) * nx + (steeredY - bird.vy) * ny);
        steeredX -= outward * catchup * nx;
        steeredY -= outward * catchup * ny;
      }
      member.nextVX = steeredX;
      member.nextVY = steeredY;
    }

    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      scratchWorld.x = oldBirdX + member.x + member.nextVX * dt;
      scratchWorld.y = oldBirdY + member.y + member.nextVY * dt;
      scratchWorld.vx = member.nextVX;
      scratchWorld.vy = member.nextVY;
      keepOutside(scratchWorld, box);
      member.x = scratchWorld.x - bird.x;
      member.y = scratchWorld.y - bird.y;
      member.vx = scratchWorld.vx;
      member.vy = scratchWorld.vy;
    }
  }

  function centerSchool(bird, box) {
    const count = bird.members.length;
    if (count === 0) return;
    const previousX = bird.x, previousY = bird.y;
    let dx = 0, dy = 0;
    for (const member of bird.members) {
      dx += member.x;
      dy += member.y;
    }
    bird.x = clamp(bird.x + dx / count, box.x, box.right);
    bird.y = clamp(bird.y + dy / count, box.y, box.y + box.h);
    keepOutside(bird, box);
    dx = bird.x - previousX;
    dy = bird.y - previousY;
    for (const member of bird.members) {
      member.x -= dx;
      member.y -= dy;
    }
  }

  // --- School lifecycle (split, merge, member transfer) ---

  function moveMembers(from, to, members, box, counts) {
    const moving = members === from.members ? members.slice() : members;
    for (const member of moving) {
      member.x += from.x - to.x;
      member.y += from.y - to.y;
      member.scoutTime = 0;
      to.members.push(member);
    }
    if (members === from.members) {
      from.members.length = 0;
    } else {
      const movedSet = new Set(moving);
      from.members = from.members.filter(member => !movedSet.has(member));
    }
    counts[from.hue] -= moving.length;
    counts[to.hue] += moving.length;
    centerSchool(to, box);
    centerSchool(from, box);
  }

  function evolveSchools(group, active, cursor, step) {
    const { box, birds } = group;
    evolveCounts.length = schoolPalette.length;
    evolveCounts.fill(0);
    const counts = evolveCounts;
    for (let i = 0; i < birds.length; i++) counts[birds[i].hue] += birds[i].members.length;

    evolveAvailable.length = 0;
    const available = evolveAvailable;
    const cursorSafeSq = EVOLVE.cursorSafeRadius * EVOLVE.cursorSafeRadius;
    for (let i = 0; i < active.length; i++) {
      const bird = active[i];
      bird.hueCooldown = Math.max(0, bird.hueCooldown - step);
      if (!bird.hueCooldown && !bird.passage && bird.destinationSection === undefined &&
          (!cursor || (bird.x - cursor[0]) ** 2 + (bird.y - cursor[1]) ** 2 > cursorSafeSq)) {
        available.push(bird);
      }
    }

    // Split overgrown schools into available empty slots.
    for (const bird of available) {
      if (bird.members.length < EVOLVE.splitMinMembers ||
          random(bird) >= step * (.17 + .023 * (bird.members.length - EVOLVE.splitMinMembers))) continue;
      const branch = birds.find(candidate => candidate.members.length === 0);
      if (!branch) break;
      let least = Infinity;
      for (let h = 0; h < counts.length; h++) {
        if (h !== bird.hue && counts[h] < least) least = counts[h];
      }
      if (least === Infinity) continue;
      const options = [];
      for (let h = 0; h < counts.length; h++) {
        if (h !== bird.hue && counts[h] === least) options.push(h);
      }
      const hue = options.includes(bird.previousHue)
        ? bird.previousHue
        : options[Math.floor(random(bird) * options.length)];
      const angle = Math.atan2(bird.vy, bird.vx) + (random(bird) < .5 ? -1 : 1) * (1.0 + random(bird) * .85);
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const splitCount = Math.max(EVOLVE.splitMinBranch, Math.round(bird.members.length * (.29 + random(bird) * .13)));
      const members = [...bird.members]
        .sort((a, b) => (b.x - a.x) * dx + (b.y - a.y) * dy)
        .slice(0, splitCount);
      resetBranchBird(branch, bird, hue);
      moveMembers(bird, branch, members, box, counts);
      branch.targetX = clamp(branch.x + dx * .19, box.x + box.turnMargin, box.right - box.turnMargin);
      branch.targetY = clamp(branch.y + dy * .19, box.y + box.verticalMargin, box.y + box.h - box.verticalMargin);
      branch.courseTime = 2.4;
      bird.hueCooldown = branch.hueCooldown * .7;
    }

    // Merge nearby schools or trade individual edge members.
    const interactMaxSq = EVOLVE.interactMaxDist * EVOLVE.interactMaxDist;
    for (let i = 0; i < available.length; i++) {
      const a = available[i];
      if (a.hueCooldown || a.members.length === 0) continue;
      for (let j = i + 1; j < available.length; j++) {
        const b = available[j];
        if (b.hueCooldown || b.members.length === 0) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;
        if (distSq > interactMaxSq) continue;
        const distance = Math.sqrt(distSq);
        if (distance < DIST_EPSILON ||
            !clearHeading(a.x, a.y, dx / distance, dy / distance, distance, .003, box)) continue;
        const sameHue = a.hue === b.hue;
        if (distance < EVOLVE.mergeMaxDist && a.members.length + b.members.length <= maxMembers &&
            random(a) < step * (sameHue ? 1.03 : .49)) {
          const aJoins = sameHue
            ? a.members.length <= b.members.length
            : (counts[a.hue] > counts[b.hue]) === (random(a) < .61);
          const joining = aJoins ? a : b;
          const receiving = aJoins ? b : a;
          if (!sameHue) receiving.previousHue = joining.hue;
          const influence = .55 * joining.members.length / (receiving.members.length + joining.members.length);
          receiving.vx += (joining.vx - receiving.vx) * influence;
          receiving.vy += (joining.vy - receiving.vy) * influence;
          moveMembers(joining, receiving, joining.members, box, counts);
          receiving.hueCooldown = 3.3 + random(receiving) * 3.2;
          break;
        }
        if (random(a) >= step * (sameHue ? .95 : .42)) continue;
        const from = random(a) < .5 ? a : b;
        const to = from === a ? b : a;
        if (from.members.length < EVOLVE.transferMinSource || to.members.length >= maxMembers) continue;
        let candidate = null;
        let nearest = EVOLVE.transferMaxGap;
        for (const member of from.members) {
          const gap = Math.hypot(from.x + member.x - to.x, from.y + member.y - to.y);
          if (gap < nearest) {
            nearest = gap;
            candidate = member;
          }
        }
        if (!candidate) continue;
        moveMembers(from, to, [candidate], box, counts);
        from.hueCooldown = 1.5 + random(from) * 1.3;
        to.hueCooldown = 1.5 + random(to) * 1.3;
        break;
      }
    }
  }

  // --- Main simulation update ---

  function collectActiveBirds(group, hasMembers) {
    activeBirds.length = 0;
    const { birds } = group;
    for (let i = 0; i < birds.length; i++) {
      const bird = birds[i];
      if (!hasMembers || bird.members.length > 0) activeBirds.push(bird);
    }
    return activeBirds;
  }

  function update(time, scroll, height, moving, lightReach, clustered = false) {
    const colors = window.radianceColorStudy?.flock ?? DEFAULT_PALETTE;
    if (colors !== lastPalette) {
      schoolPalette = [...new Map(colors.map(color => [color.join(","), color])).values()];
      lastPalette = colors;
    }

    const dt = moving && lastTime !== undefined ? clamp((time - lastTime) / 1000, 0, SIM.dtMax) * SIM.dtScale : 0;
    lastTime = moving ? time : undefined;
    const steps = Math.ceil(dt / SIM.substepMax);
    const step = dt / Math.max(steps, 1);
    let cursor = null;
    if (pointer) {
      scratchCursor[0] = pointer[0] / unit;
      scratchCursor[1] = scroll + pointer[1] / unit;
      cursor = scratchCursor;
    }
    outLights.length = 0;
    schoolInView = false;

    for (const group of flightGroups) {
      const { box, birds } = group;
      const groupMargin = lightReach + .022;
      if (!box || box.y > scroll + height + groupMargin || box.y + box.h < scroll - groupMargin) continue;
      if (group.school || group.solo) schoolInView = true;

      const hasMembers = !group.solo && (clustered || Boolean(group.school));
      if (hasMembers) {
        for (let index = 0; index < birds.length; index++) {
          const bird = birds[index];
          if (bird.members) continue;
          bird.hue = bird.colorIndex % schoolPalette.length;
          bird.hueCooldown = random(bird) * 2.5;
          // Keep alternating school slots empty so flocks can split into them.
          if (group.school && index % group.slotsPerCopy % 2 !== 0) bird.members = [];
          else seedMembers(bird, schoolPalette[bird.hue]);
        }
      }

      if (group.school) {
        let marginCount = 0, total = 0;
        for (const bird of birds) {
          bird.hue = bird.hue % schoolPalette.length;
          const fallbackTint = schoolPalette[bird.hue];
          for (const member of bird.members) {
            member.tint ??= fallbackTint.slice();
            if (box.laneDivider && bird.x + member.x < box.laneDivider) marginCount++;
            total++;
          }
        }
        if (box.laneDivider && total > 0) {
          // Section dividers force detours through the margin. Correct for time spent there.
          const chance = clamp(.5 + (marginCount / total - .5) * 2.15, .16, .88);
          box.sectionChance += (chance - box.sectionChance) * (1 - Math.exp(-dt * .6));
        }
      }

      // Use the pre-culled, minY-sorted barriers for this group's corridor.
      activeBarriers = group.barriers ?? barriers;

      const tintBlend = 1 - Math.exp(-step * SIM.tintBlendRate);
      const energyBlend = 1 - Math.exp(-step * SIM.energyBlendRate);

      for (let s = 0; s < steps; s++) {
        if (group.school) evolveSchools(group, collectActiveBirds(group, hasMembers), cursor, step);
        const active = collectActiveBirds(group, hasMembers);
        for (let b = 0; b < active.length; b++) steer(active[b], group, cursor, step);
        for (let b = 0; b < active.length; b++) {
          const bird = active[b];
          const oldX = bird.x, oldY = bird.y;
          bird.vx = bird.nextVX;
          bird.vy = bird.nextVY;
          bird.x = clamp(bird.x + bird.vx * step, group.solo ? box.x : (box.passages ? box.x : box.x - .022), group.solo ? box.right : box.right + .022);
          bird.y = clamp(bird.y + bird.vy * step, group.solo ? box.y : box.y - .022, group.solo ? box.y + box.h : box.y + box.h + .022);
          keepOutside(bird, box);
          if (hasMembers) {
            advanceMembers(bird, box, oldX, oldY, step, cursor);
            const targetEnergy = targetMemberEnergy(bird.members.length);
            const targetTint = group.school ? schoolPalette[bird.hue] : null;
            for (const member of bird.members) {
              member.energy += (targetEnergy - member.energy) * energyBlend;
              if (targetTint) {
                member.tint[0] += (targetTint[0] - member.tint[0]) * tintBlend;
                member.tint[1] += (targetTint[1] - member.tint[1]) * tintBlend;
                member.tint[2] += (targetTint[2] - member.tint[2]) * tintBlend;
              }
            }
          }
        }
      }

      const active = collectActiveBirds(group, hasMembers);
      const top = scroll - lightReach;
      const bottom = scroll + height + lightReach;
      for (let b = 0; b < active.length; b++) {
        const bird = active[b];
        let visible = false;
        if (hasMembers) {
          for (let m = 0; m < bird.members.length; m++) {
            const my = bird.y + bird.members[m].y;
            if (my >= top && my <= bottom) { visible = true; break; }
          }
        } else {
          visible = bird.y >= top && bird.y <= bottom;
        }
        if (!visible) continue;
        const light = bird._light ??= { x: 0, y: 0, color: [0, 0, 0], intensity: 1, extent: 0, members: [] };
        light.x = bird.x;
        light.y = bird.y;
        const defaultColor = group.solo ? SOLO_WHITE : colors[bird.colorIndex % colors.length];
        if (clustered && group.solo) {
          const energy = 1.08 * (1 + .06 * Math.sin(time * .002 + bird.phase));
          light.intensity = energy;
          light.extent = .012;
          const soloMember = bird._soloMember ??= { x: 0, y: 0, color: SOLO_WHITE, energy: 1 };
          soloMember.x = bird.x;
          soloMember.y = bird.y;
          soloMember.energy = energy;
          light.members.length = 1;
          light.members[0] = soloMember;
          light.color[0] = SOLO_WHITE[0];
          light.color[1] = SOLO_WHITE[1];
          light.color[2] = SOLO_WHITE[2];
        } else if (clustered) {
          let intensity = 0;
          let extent = 0;
          let r = 0, g = 0, bl = 0;
          const outMembers = light.members;
          const count = bird.members.length;
          outMembers.length = count;
          for (let m = 0; m < count; m++) {
            const member = bird.members[m];
            const color = group.school ? member.tint : defaultColor;
            const scoutBoost = clamp(member.scoutTime / MEMBER.scoutFadeTime, 0, 1) * MEMBER.scoutGlowBoost;
            const energy = member.energy * (1 + MEMBER.pulseDepth * Math.sin(member.drift * MEMBER.pulseRate) + scoutBoost);
            intensity += energy;
            const mDist = hypot2(member.x, member.y);
            if (mDist > extent) extent = mDist;
            r += color[0] * energy;
            g += color[1] * energy;
            bl += color[2] * energy;
            const entry = member._out ??= { x: 0, y: 0, color, energy: 0 };
            entry.x = Math.min(box.right, bird.x + member.x);
            entry.y = bird.y + member.y;
            entry.color = color;
            entry.energy = energy;
            outMembers[m] = entry;
          }
          if (intensity <= 0) continue;
          light.intensity = intensity;
          light.extent = extent;
          light.color[0] = r / intensity;
          light.color[1] = g / intensity;
          light.color[2] = bl / intensity;
        } else {
          light.color[0] = defaultColor[0];
          light.color[1] = defaultColor[1];
          light.color[2] = defaultColor[2];
          light.intensity = 1;
          light.extent = 0;
          light.members.length = 0;
        }
        outLights.push(light);
      }
    }

    activeBarriers = barriers;
    return outLights;
  }

  return {
    maxLights,
    maxMembers,
    layout,
    update,
    destroy,
    get schoolInView() { return schoolInView; },
  };
}
