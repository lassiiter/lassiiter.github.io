"use strict";

function createRadianceFlock() {
  const defaultColors = [
    [.035, .67, 1], [1, .40, .035], [.42, .065, 1], [.035, 1, .43], [1, .055, .38],
  ];
  const heroColors = [[.51,.77,1], [1,.55,.25], [.86,.92,1], [.42,.84,.74]];
  const groups = [
    ["#work", 6], [".light-chamber", 5], ["#experience", 5],
    ["#projects", 6], ["#professional", 5],
    ...(document.querySelector(".hero-picker") ? [[".optics-stage", 8, true]] : []),
  ].map(([selector, count, hero], index) => ({
    site: document.querySelector(selector), count, index, hero, birds: [],
    shared: ["#projects", "#professional", "#experience"].includes(selector),
  }))
    .filter(({ site }) => site);
  const maxLights = groups.reduce((total, { count }) => total + count, 0);
  const minInitialMembers = 5;
  const maxInitialMembers = 8;
  const maxMembers = 18;
  let barriers = [];
  let unit = 650;
  let pointer;
  let lastTime;
  let glyphDistance;
  let flightGroups = groups;
  let schoolPalette = defaultColors;
  let lastPalette;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  function clearPointer() { pointer = undefined; }
  window.addEventListener("pointermove", event => {
    if (event.isPrimary && event.pointerType !== "touch") pointer = [event.clientX, event.clientY];
  }, { passive: true });
  window.addEventListener("blur", clearPointer);
  document.documentElement.addEventListener("pointerleave", clearPointer);

  function random(bird) {
    bird.seed = (Math.imul(bird.seed, 1664525) + 1013904223) >>> 0;
    return bird.seed / 4294967296;
  }

  function chooseCourse(bird, box) {
    const heading = Math.atan2(bird.vy, bird.vx);
    const inSection = box.laneDivider && random(bird) < box.sectionChance;
    bird.sectionGoal = box.laneDivider ? inSection : undefined;
    const changingLane = box.laneDivider && inSection !== (bird.x >= box.laneDivider);
    const laneLeft = inSection ? box.laneDivider : box.x;
    const laneRight = box.laneDivider && !inSection ? box.laneDivider : box.right;
    const laneInset = Math.min(box.turnMargin, (laneRight - laneLeft) * .23);
    let top = box.y + box.verticalMargin, bottom = box.y + box.h - box.verticalMargin;
    if (changingLane) {
      for (const gate of box.passages) {
        if (gate.y < bird.y - .065) top = Math.max(top, gate.y + .047);
        if (gate.y > bird.y + .065) bottom = Math.min(bottom, gate.y - .047);
      }
    }
    let best = -Infinity;
    for (let i = 0; i < 5; i++) {
      const angle = heading + (random(bird) - .5) * (i < 3 ? 2.65 : Math.PI * 2);
      const reach = .11 + random(bird) * .25;
      const x = box.laneDivider
        ? laneLeft + laneInset + random(bird) * (laneRight - laneLeft - laneInset * 2)
        : clamp(bird.x + Math.cos(angle) * reach, box.x + box.turnMargin, box.right - box.turnMargin);
      const y = clamp(bird.y + Math.sin(angle) * reach * (changingLane ? .63 : 1), top, bottom);
      const distance = Math.hypot(x - bird.x, y - bird.y);
      const blocked = barriers.some(barrier => nearBarrier(x, y, barrier, .018));
      const progress = Math.min(distance, .29) + .036 * Math.cos(angle - heading) - (blocked ? .25 : 0);
      if (progress > best) {
        best = progress;
        bird.targetX = x;
        bird.targetY = y;
      }
    }
    const crossingTime = box.laneDivider ? Math.abs(bird.targetX - bird.x) * unit / 74 : 0;
    bird.courseTime = Math.max(2.6 + random(bird) * 2.4, crossingTime * 1.35 + 1.2);
    if (box.passages?.length) {
      const direction = Math.sign(bird.targetY - bird.y);
      const path = box.passages.filter(gate => direction * (gate.y - bird.y) > 0 && direction * (bird.targetY - gate.y) > 0);
      if (path.length) {
        const gate = direction > 0 ? path[0] : path[path.length - 1];
        bird.passage = { ...gate, direction, aligned: false, targetX: bird.targetX, targetY: bird.targetY, resumeTime: bird.courseTime };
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

  function bank(agent, vx, vy, dt, topSpeed, acceleration, turnRate) {
    const speed = Math.hypot(agent.vx, agent.vy);
    const requested = Math.hypot(vx, vy);
    const next = speed + clamp(Math.min(requested, topSpeed) - speed, -acceleration * dt, acceleration * dt);
    if (speed < .004) {
      const scale = next / Math.max(.0001, requested);
      return [vx * scale, vy * scale];
    }
    const cross = agent.vx * vy - agent.vy * vx;
    const dot = agent.vx * vx + agent.vy * vy;
    const turn = clamp(Math.atan2(cross, dot), -turnRate * dt, turnRate * dt);
    const cos = Math.cos(turn), sin = Math.sin(turn);
    const scale = next / speed;
    return [(agent.vx * cos - agent.vy * sin) * scale, (agent.vx * sin + agent.vy * cos) * scale];
  }

  function layout(nextUnit, walls, panes, glyphSample) {
    unit = nextUnit;
    glyphDistance = glyphSample;
    barriers = walls.map(box => ({ box, c: 1, s: 0 }));
    for (const { box, angle } of panes) barriers.push({ box, c: Math.cos(angle), s: Math.sin(angle) });
    const origins = new Map();
    for (const group of groups) {
      if (group.hero && !glyphDistance) continue;
      const rect = group.site.getBoundingClientRect();
      const entries = group.site.querySelector(".entries")?.getBoundingClientRect();
      const split = group.hero ? rect.right - rect.width * .06 : entries && entries.left > rect.left + rect.width * .18
        ? Math.min(entries.left, rect.left + rect.width * .5)
        : rect.left + rect.width * .5;
      const box = {
        x: (rect.left + rect.width * .08) / unit,
        y: (rect.top + window.scrollY + rect.height * .10) / unit,
        w: rect.width * .84 / unit,
        h: rect.height * .79 / unit,
        right: (split - Math.min(10, rect.width * .025)) / unit,
      };
      origins.set(group, box);
    }
    const connected = document.body?.dataset.layout === "aperture"
      ? [...origins].filter(([group]) => group.shared).sort(([, a], [, b]) => a.y - b.y)
      : [];
    let corridor;
    if (connected.length > 1) {
      const viewportWidth = document.documentElement.clientWidth;
      const edge = Math.min(10, viewportWidth * .025) / unit;
      const right = Math.min(...connected.map(([, box]) => box.right));
      const first = connected[0][0].site.getBoundingClientRect();
      const last = connected[connected.length - 1][0].site.getBoundingClientRect();
      const top = (first.top + window.scrollY + 18) / unit;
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
      corridor = { x: edge, screenEdge: 4 / unit, right, y: top, w: right - edge, h: (last.bottom + window.scrollY) / unit - top, passages, laneDivider, sectionChance };
    }
    for (const [group, origin] of origins) {
      const box = group.shared && corridor ? corridor : origin;
      const flyWidth = box.right - box.x;
      box.turnMargin = Math.min(.034, flyWidth * .22);
      box.verticalMargin = Math.min(.038, box.h * .19);
      if (group.box) {
        const previous = group.box;
        const resizeX = flyWidth / (previous.right - previous.x);
        const resizeY = box.h / previous.h;
        for (const bird of group.birds) {
          if (Boolean(previous.passages) === Boolean(box.passages)) {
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
              }
              else bird.passage = undefined;
            }
          } else {
            bird.x = clamp(bird.x, box.x + box.turnMargin, box.right - box.turnMargin);
            bird.y = clamp(bird.y, box.y + box.verticalMargin, box.y + box.h - box.verticalMargin);
            bird.courseTime = 0;
            bird.passage = undefined;
          }
          keepOutside(bird, box);
        }
      } else {
        for (let i = 0; i < group.count; i++) {
          const phase = (i + 1) * 2.39996 + group.index;
          const bird = {
            x: box.x + flyWidth * (.5 + Math.cos(phase) * .34),
            y: origin.y + origin.h * (.5 + Math.sin(phase) * (.24 + .02 * i)),
            vx: .073 * Math.cos(phase + 1.2), vy: .073 * Math.sin(phase + 1.2),
            phase, colorIndex: i + group.index,
            seed: (group.index + 1) * 36493 + (i + 1) * 7919,
            courseTime: 0,
          };
          keepOutside(bird, box);
          group.birds.push(bird);
        }
      }
      group.box = box;
    }
    flightGroups = corridor
      ? [...groups.filter(group => !group.shared), { box: corridor, birds: connected.flatMap(([group]) => group.birds), school: true }]
      : groups;
  }

  function nearBarrier(x, y, barrier, range) {
    const { box: [cx, cy, w, h], c, s } = barrier;
    const dx = x - cx, dy = y - cy;
    if (Math.abs(dx) > w * Math.abs(c) + h * Math.abs(s) + range ||
        Math.abs(dy) > w * Math.abs(s) + h * Math.abs(c) + range) return null;
    const localX = dx * c + dy * s, localY = dy * c - dx * s;
    const sideX = Math.abs(localX) - w, sideY = Math.abs(localY) - h;
    const outsideX = Math.max(0, sideX), outsideY = Math.max(0, sideY);
    const outside = Math.hypot(outsideX, outsideY);
    const distance = outside + Math.min(0, Math.max(sideX, sideY));
    if (distance > range) return null;
    const nx = Math.sign(localX || 1) * (outside ? outsideX / outside : Number(sideX >= sideY));
    const ny = Math.sign(localY || 1) * (outside ? outsideY / outside : Number(sideY > sideX));
    return [nx * c - ny * s, nx * s + ny * c, distance];
  }

  function insideFlight(x, y, box, padding) {
    return x >= (box.screenEdge ?? box.x) + padding && x <= box.right - padding &&
      y >= box.y + padding && y <= box.y + box.h - padding;
  }

  function firstBarrier(x, y, dx, dy, lookahead, padding) {
    const endX = x + dx * lookahead, endY = y + dy * lookahead;
    let hit;
    for (const barrier of barriers) {
      const { box: [cx, cy, w, h], c, s } = barrier;
      const reach = w + h + padding;
      if (Math.min(x, endX) > cx + reach || Math.max(x, endX) < cx - reach ||
          Math.min(y, endY) > cy + reach || Math.max(y, endY) < cy - reach) continue;
      const contact = nearBarrier(x, y, barrier, padding);
      if (contact && dx * contact[0] + dy * contact[1] > .04) continue;
      const localX = (x - cx) * c + (y - cy) * s;
      const localY = (y - cy) * c - (x - cx) * s;
      const vx = dx * c + dy * s, vy = dy * c - dx * s;
      const halfWidth = w + padding, halfHeight = h + padding;
      if (Math.abs(vx) < 1e-6 && Math.abs(localX) > halfWidth ||
          Math.abs(vy) < 1e-6 && Math.abs(localY) > halfHeight) continue;
      const ax = (-halfWidth - localX) / vx, bx = (halfWidth - localX) / vx;
      const ay = (-halfHeight - localY) / vy, by = (halfHeight - localY) / vy;
      const near = Math.max(0, Math.abs(vx) < 1e-6 ? 0 : Math.min(ax, bx), Math.abs(vy) < 1e-6 ? 0 : Math.min(ay, by));
      const far = Math.min(lookahead, Math.abs(vx) < 1e-6 ? lookahead : Math.max(ax, bx), Math.abs(vy) < 1e-6 ? lookahead : Math.max(ay, by));
      if (near <= far && (!hit || near < hit.distance)) hit = { barrier, distance: near };
    }
    return hit;
  }

  function clearHeading(x, y, dx, dy, lookahead, padding, box) {
    return insideFlight(x + dx * lookahead, y + dy * lookahead, box, padding) &&
      !firstBarrier(x, y, dx, dy, lookahead, padding);
  }

  function routeAround(agent, barrier, x, y, goalX, goalY, box, padding, clearance) {
    const { box: [cx, cy, w, h], c, s } = barrier;
    const inset = padding + clearance;
    const goalDX = goalX - x, goalDY = goalY - y;
    let best, bestCost = Infinity;
    for (const sideX of [-1, 1]) {
      for (const sideY of [-1, 1]) {
        const px = sideX * (w + inset), py = sideY * (h + inset);
        const wx = cx + px * c - py * s, wy = cy + px * s + py * c;
        const dx = wx - x, dy = wy - y;
        const distance = Math.hypot(dx, dy);
        if (distance < .014 || !clearHeading(x, y, dx / distance, dy / distance, distance, padding, box)) continue;
        const side = Math.sign(goalDX * dy - goalDY * dx);
        const cost = distance + Math.hypot(goalX - wx, goalY - wy) -
          side * (agent.laneBias ?? 0) * .016;
        if (cost < bestCost) {
          bestCost = cost;
          best = { x: wx, y: wy, ttl: Math.min(4, .85 + distance * 21) };
        }
      }
    }
    return best;
  }

  const searchAngles = [0, .25, .50, .77, 1.06, 1.42, 1.88, 2.43, Math.PI];
  function openHeading(agent, x, y, heading, box, lookahead, padding) {
    const side = agent.avoidSide ?? 1;
    for (const offset of searchAngles) {
      for (const sign of offset === 0 ? [side] : [side, -side]) {
        const angle = heading + offset * sign;
        const dirX = Math.cos(angle), dirY = Math.sin(angle);
        if (!clearHeading(x, y, dirX, dirY, lookahead, padding, box)) continue;
        agent.avoidSide = sign;
        return [dirX, dirY];
      }
    }
  }

  function avoidObstacles(agent, x, y, vx, vy, goalX, goalY, box, dt, lookahead, padding) {
    const goalDistance = Math.hypot(goalX - x, goalY - y);
    const desired = Math.atan2(vy, vx);
    const speed = Math.hypot(agent.vx, agent.vy);
    const heading = speed > .004 ? Math.atan2(agent.vy, agent.vx) : desired;
    const forward = firstBarrier(x, y, Math.cos(heading), Math.sin(heading), lookahead, padding);
    const toGoal = goalDistance > .001
      ? firstBarrier(x, y, (goalX - x) / goalDistance, (goalY - y) / goalDistance, Math.min(goalDistance, lookahead), padding)
      : undefined;
    let detour = agent.detour;
    if (detour) {
      detour.ttl -= dt;
      if (detour.ttl <= 0 || Math.hypot(detour.x - x, detour.y - y) < .013) detour = undefined;
    }
    const obstruction = toGoal ?? forward;
    if (!detour && obstruction) {
      const clearance = agent.cornerClearance ?? .011;
      detour = routeAround(agent, obstruction.barrier, x, y, goalX, goalY, box, padding, clearance);
      if (!detour && clearance > .011) {
        detour = routeAround(agent, obstruction.barrier, x, y, goalX, goalY, box, padding, .011);
      }
    }
    agent.detour = detour;
    if (!detour && !obstruction && clearHeading(x, y, Math.cos(desired), Math.sin(desired), lookahead * .64, padding, box)) return;

    const bearing = detour ? Math.atan2(detour.y - y, detour.x - x) : desired;
    const reach = detour ? Math.min(lookahead, Math.hypot(detour.x - x, detour.y - y)) : lookahead;
    const direction = openHeading(agent, x, y, bearing, box, reach, padding)
      ?? openHeading(agent, x, y, bearing, box, Math.min(.024, reach), padding * .75);
    if (!direction) return [0, 0];
    const angularDifference = Math.acos(clamp(direction[0] * Math.cos(heading) + direction[1] * Math.sin(heading), -1, 1));
    const brake = forward ? clamp((forward.distance - .008) / .042, 0, 1) : 1;
    const turnSpeed = .020 + .060 * Math.max(brake, 1 - angularDifference / 1.45);
    return [direction[0] * turnSpeed, direction[1] * turnSpeed];
  }

  function keepOutside(bird, box) {
    const clearance = .007;
    for (const barrier of barriers) {
      const contact = nearBarrier(bird.x, bird.y, barrier, clearance);
      if (!contact) continue;
      const [nx, ny, distance] = contact;
      const push = clearance - distance;
      bird.x += nx * push;
      bird.y += ny * push;
      const inward = Math.min(0, bird.vx * nx + bird.vy * ny);
      bird.vx -= nx * inward;
      bird.vy -= ny * inward;
    }
    // Collisions can push a boid sideways, so apply the section boundary last.
    if (bird.x >= box.right) {
      bird.x = box.right;
      bird.vx = Math.min(bird.vx, 0);
    }
    if (box.screenEdge !== undefined && bird.x < box.screenEdge) {
      bird.x = box.screenEdge;
      bird.vx = Math.max(bird.vx, 0);
    }
  }

  function steer(bird, group, cursor, dt) {
    const { box, birds } = group;
    const cruise = clamp(.091, 58 / unit, 105 / unit);
    bird.courseTime -= dt;
    if (!followPassage(bird) && (bird.courseTime <= 0 || Math.hypot(bird.targetX - bird.x, bird.targetY - bird.y) < .039)) {
      chooseCourse(bird, box);
      followPassage(bird);
    }
    const crossingLane = !bird.passage && box.laneDivider && bird.sectionGoal !== undefined &&
      bird.sectionGoal !== (bird.x >= box.laneDivider);
    const courseX = (bird.targetX - bird.x) * (crossingLane ? 2.25 : 1);
    const courseY = bird.targetY - bird.y;
    const drive = cruise / Math.max(.025, Math.hypot(courseX, courseY));
    let ax = (courseX * drive - bird.vx) * 2.55;
    let ay = (courseY * drive - bird.vy) * 2.55;
    let nearby = 0, meanX = 0, meanY = 0, meanVX = 0, meanVY = 0;
    for (const other of birds) {
      if (other === bird || group.school && !other.members.length) continue;
      const dx = other.x - bird.x, dy = other.y - bird.y;
      const distance = Math.hypot(dx, dy);
      if (distance > .19 || distance < 1e-5) continue;
      const schoolmate = group.school && bird.hue === other.hue;
      const spacing = group.school ? (schoolmate ? .067 : .089) : .13;
      const separation = Math.max(0, 1 - distance / spacing) * .92 / distance;
      ax -= dx * separation;
      ay -= dy * separation;
      if (group.school && (!schoolmate || bird.passage || !clearHeading(bird.x, bird.y, dx / distance, dy / distance, distance, .004, box))) continue;
      const weight = group.school ? Math.max(0, 1 - distance / .19) : 1;
      nearby += weight;
      meanX += dx * weight;
      meanY += dy * weight;
      meanVX += other.vx * weight;
      meanVY += other.vy * weight;
    }
    if (nearby) {
      if (group.school) {
        const influence = Math.min(nearby, 1) * (crossingLane ? .42 : 1);
        ax += (meanX * 2.80 / nearby + (meanVX / nearby - bird.vx) * 2.65) * influence;
        ay += (meanY * 2.80 / nearby + (meanVY / nearby - bird.vy) * 2.65) * influence;
      } else {
        ax += meanX * .17 / nearby + (meanVX / nearby - bird.vx) * .31;
        ay += meanY * .17 / nearby + (meanVY / nearby - bird.vy) * .31;
      }
    }
    let flee = 0;
    if (cursor) {
      const dx = bird.x - cursor[0], dy = bird.y - cursor[1];
      const distance = Math.hypot(dx, dy);
      const range = clamp(.19, 122 / unit, 210 / unit);
      flee = Math.max(0, 1 - distance / range);
      const strength = 4.60 * flee ** 1.4;
      ax += strength * (distance > .0001 ? dx / distance : Math.cos(bird.phase));
      ay += strength * (distance > .0001 ? dy / distance : Math.sin(bird.phase));
    }
    if (group.hero) {
      const x = bird.x + bird.vx * .20, y = bird.y + bird.vy * .20;
      const gap = glyphDistance(x, y);
      const clearance = .019;
      if (gap < clearance) {
        const step = .009;
        const dx = Math.min(clearance, glyphDistance(x + step, y)) - Math.min(clearance, glyphDistance(x - step, y));
        const dy = Math.min(clearance, glyphDistance(x, y + step)) - Math.min(clearance, glyphDistance(x, y - step));
        const length = Math.hypot(dx, dy);
        const strength = (1 - gap / clearance) * 1.35;
        ax += strength * (length > 0 ? dx / length : 0);
        ay += strength * (length > 0 ? dy / length : Math.sign(Math.sin(bird.phase)));
      }
    }
    const springMargin = box.verticalMargin;
    const approachingRight = Math.max(0, bird.vx);
    const rightClearance = box.right - (bird.x + approachingRight * .39);
    const turn = 1 - clamp(rightClearance / box.turnMargin, 0, 1);
    ax -= turn * (Math.max(0, ax) + approachingRight * 5 + .32);
    const leftMargin = box.laneDivider ? Math.min(box.turnMargin, (box.laneDivider - box.x) * .38) : box.turnMargin;
    ax += Math.max(0, box.x + leftMargin - bird.x) * 12;
    ay += (clamp(bird.y, box.y + springMargin, box.y + box.h - springMargin) - bird.y) * 12;

    const vx = bird.vx + ax * dt;
    const vy = bird.vy + ay * dt;
    const avoidance = avoidObstacles(bird, bird.x, bird.y, vx, vy, bird.targetX, bird.targetY, box, dt, .092, .012);
    const response = Math.sqrt(flee);
    return bank(bird, avoidance?.[0] ?? vx, avoidance?.[1] ?? vy, dt,
      cruise * 1.18 + .105 * flee, .23 + .26 * response, 2.15 + 2.1 * response);
  }

  function seedMembers(bird) {
    const count = minInitialMembers + bird.colorIndex % (maxInitialMembers - minInitialMembers + 1);
    bird.nextScout = 1.4 + random(bird) * 4.5;
    bird.members = Array.from({ length: count }, (_, index) => {
      const angle = bird.phase + index * 2.39996;
      const radius = .014 + .022 * random(bird);
      const laneBias = Math.sin(angle * 1.37);
      return {
        x: Math.cos(angle) * radius, y: Math.sin(angle) * radius,
        vx: bird.vx + Math.cos(angle) * .008, vy: bird.vy + Math.sin(angle) * .008,
        scoutTime: 0,
        energy: 1 / count,
        spacing: .015 + random(bird) * .011,
        laneBias,
        avoidSide: Math.sign(laneBias) || 1,
        cornerClearance: .011 + (radius - .014) * .75,
        drift: random(bird) * Math.PI * 2,
        driftRate: .55 + random(bird) * .95,
      };
    });
  }

  function advanceMembers(bird, box, dx, dy, dt, cursor) {
    bird.nextScout -= dt;
    if (bird.nextScout <= 0) {
      const scout = bird.members[Math.floor(random(bird) * bird.members.length)];
      const angle = Math.atan2(bird.vy, bird.vx) + (random(bird) < .5 ? -1 : 1) * (.65 + random(bird) * 1.4);
      scout.scoutX = Math.cos(angle);
      scout.scoutY = Math.sin(angle);
      scout.scoutTime = 1.45 + random(bird) * .65;
      bird.nextScout = 4.3 + random(bird) * 4.8;
    }

    const heading = Math.atan2(bird.vy, bird.vx);
    const normalX = -Math.sin(heading), normalY = Math.cos(heading);
    const wallRange = .072;
    const velocities = bird.members.map(member => {
      member.scoutTime -= dt;
      const scout = clamp(member.scoutTime / .48, 0, 1);
      member.drift += dt * member.driftRate;
      const x = bird.x + member.x - dx;
      const y = bird.y + member.y - dy;
      let nearest = Math.min(x - (box.screenEdge ?? box.x), box.right - x, wallRange);
      let wallContact;
      for (const barrier of barriers) {
        const contact = nearBarrier(x, y, barrier, nearest);
        if (!contact) continue;
        nearest = contact[2];
        wallContact = contact;
      }
      const wall = clamp(1 - nearest / wallRange, 0, 1);
      const openSpace = 1 - wall;
      const leaderMatch = .38 + .72 * openSpace;
      const driftStrength = 1 - .14 * openSpace;
      let ax = (bird.vx - member.vx) * leaderMatch + .068 * driftStrength * Math.cos(member.drift);
      let ay = (bird.vy - member.vy) * leaderMatch + .049 * driftStrength * Math.sin(member.drift * .81);
      if (wallContact) {
        ax += wallContact[0] * wall * wall * .18;
        ay += wallContact[1] * wall * wall * .18;
      }
      let peers = 0, centerX = 0, centerY = 0, headingX = 0, headingY = 0;
      for (const other of bird.members) {
        if (other === member) continue;
        const dx = member.x - other.x, dy = member.y - other.y;
        const separation = Math.hypot(dx, dy);
        if (separation >= .085) continue;
        if (separation > 1e-5 && wallContact && separation >= nearest &&
            firstBarrier(x, y, -dx / separation, -dy / separation, separation, 0)) continue;
        const weight = 1 - separation / .085;
        peers += weight;
        centerX -= dx * weight;
        centerY -= dy * weight;
        headingX += (other.vx - member.vx) * weight;
        headingY += (other.vy - member.vy) * weight;
        if (separation > 1e-5 && separation < member.spacing) {
          const repel = .27 * (1 - separation / member.spacing) / separation;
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
      const distance = Math.hypot(member.x, member.y);
      const catchup = clamp((distance - .073) / .041, 0, 1);
      const tether = Math.max(0, distance - (.025 + scout * .048 + wall * .016)) * (9 + catchup * 13) / Math.max(.001, distance);
      ax -= member.x * tether;
      ay -= member.y * tether;
      if (scout > 0) {
        ax += member.scoutX * .15 * scout;
        ay += member.scoutY * .15 * scout;
      }
      let flee = 0;
      if (cursor) {
        const offsetX = x - cursor[0], offsetY = y - cursor[1];
        const pointerDistance = Math.hypot(offsetX, offsetY);
        const range = clamp(.15, 98 / unit, 148 / unit);
        if (pointerDistance < range) {
          flee = 1 - pointerDistance / range;
          const strength = 3.24 * flee ** 1.4;
          const side = Math.sign(member.laneBias) || 1;
          ax += strength * (pointerDistance > 1e-5 ? offsetX / pointerDistance : normalX * side);
          ay += strength * (pointerDistance > 1e-5 ? offsetY / pointerDistance : normalY * side);
        }
      }
      const vx = member.vx + ax * dt, vy = member.vy + ay * dt;
      const avoidance = avoidObstacles(member, x, y, vx, vy,
        x + (member.vx + ax * .28) * .72, y + (member.vy + ay * .28) * .72, box, dt, .076, .008);
      const response = Math.sqrt(flee);
      const [steeredX, steeredY] = bank(member, avoidance?.[0] ?? vx, avoidance?.[1] ?? vy,
        dt, .12 + scout * .022 + catchup * .04, .21 + .24 * response, 2.65 + 2.0 * response);
      if (catchup <= 0) return [steeredX, steeredY];
      // Ease away from outward motion if a member gets separated by a turn.
      const nx = member.x / distance, ny = member.y / distance;
      const outward = Math.max(0, (steeredX - bird.vx) * nx + (steeredY - bird.vy) * ny);
      return [steeredX - outward * catchup * nx, steeredY - outward * catchup * ny];
    });

    for (const [i, member] of bird.members.entries()) {
      const [vx, vy] = velocities[i];
      const world = { x: bird.x + member.x - dx + vx * dt, y: bird.y + member.y - dy + vy * dt, vx, vy };
      keepOutside(world, box);
      member.x = world.x - bird.x;
      member.y = world.y - bird.y;
      member.vx = world.vx;
      member.vy = world.vy;
    }
  }

  function centerSchool(bird, box) {
    if (bird.members.length === 0) return;
    const previousX = bird.x, previousY = bird.y;
    let dx = 0, dy = 0;
    for (const member of bird.members) {
      dx += member.x / bird.members.length;
      dy += member.y / bird.members.length;
    }
    bird.x = clamp(bird.x + dx, box.x, box.right);
    bird.y = clamp(bird.y + dy, box.y, box.y + box.h);
    keepOutside(bird, box);
    dx = bird.x - previousX;
    dy = bird.y - previousY;
    for (const member of bird.members) {
      member.x -= dx;
      member.y -= dy;
    }
  }

  function moveMembers(from, to, members, box, counts) {
    // Preserve each boid's position, velocity, tint, and light output through the transfer.
    for (const member of members) {
      member.x += from.x - to.x;
      member.y += from.y - to.y;
      member.scoutTime = 0;
      to.members.push(member);
    }
    from.members = from.members.filter(member => !members.includes(member));
    counts[from.hue] -= members.length;
    counts[to.hue] += members.length;
    centerSchool(to, box);
    centerSchool(from, box);
  }

  function evolveSchools(group, active, cursor, step) {
    const { box, birds } = group;
    const counts = new Array(schoolPalette.length).fill(0);
    for (const bird of birds) counts[bird.hue] += bird.members.length;
    const available = active.filter(bird => {
      bird.hueCooldown = Math.max(0, bird.hueCooldown - step);
      return !bird.hueCooldown && !bird.passage &&
        (!cursor || Math.hypot(bird.x - cursor[0], bird.y - cursor[1]) > .11);
    });

    for (const bird of available) {
      if (bird.members.length < 9 || random(bird) >= step * (.17 + .023 * (bird.members.length - 9))) continue;
      const branch = birds.find(candidate => candidate.members.length === 0);
      if (!branch) break;
      const alternatives = counts.filter((_, index) => index !== bird.hue);
      if (!alternatives.length) continue;
      const least = Math.min(...alternatives);
      const options = counts.flatMap((population, hue) => population === least && hue !== bird.hue ? [hue] : []);
      const hue = options.includes(bird.previousHue) ? bird.previousHue : options[Math.floor(random(bird) * options.length)];
      const angle = Math.atan2(bird.vy, bird.vx) + (random(bird) < .5 ? -1 : 1) * (1.0 + random(bird) * .85);
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const members = [...bird.members].sort((a, b) => (b.x - a.x) * dx + (b.y - a.y) * dy)
        .slice(0, Math.max(3, Math.round(bird.members.length * (.29 + random(bird) * .13))));
      Object.assign(branch, {
        x: bird.x, y: bird.y, vx: bird.vx, vy: bird.vy, hue, previousHue: bird.hue,
        hueCooldown: 5 + random(bird) * 3, passage: undefined, detour: undefined, nextScout: 1.8 + random(bird) * 3,
      });
      moveMembers(bird, branch, members, box, counts);
      branch.targetX = clamp(branch.x + dx * .19, box.x + box.turnMargin, box.right - box.turnMargin);
      branch.targetY = clamp(branch.y + dy * .19, box.y + box.verticalMargin, box.y + box.h - box.verticalMargin);
      branch.courseTime = 2.4;
      bird.hueCooldown = branch.hueCooldown * .7;
    }

    for (let i = 0; i < available.length; i++) {
      const a = available[i];
      if (a.hueCooldown || a.members.length === 0) continue;
      for (let j = i + 1; j < available.length; j++) {
        const b = available[j];
        if (b.hueCooldown || b.members.length === 0) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const distance = Math.hypot(dx, dy);
        if (distance < 1e-5 || distance > .121 || !clearHeading(a.x, a.y, dx / distance, dy / distance, distance, .003, box)) continue;
        const sameHue = a.hue === b.hue;
        if (distance < .084 && a.members.length + b.members.length <= maxMembers &&
            random(a) < step * (sameHue ? 1.03 : .49)) {
          const aJoins = sameHue ? a.members.length <= b.members.length : (counts[a.hue] > counts[b.hue]) === (random(a) < .61);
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
        if (from.members.length < 3 || to.members.length >= maxMembers) continue;
        let candidate;
        let nearest = .080;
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

  function update(time, scroll, height, moving, lightReach, clustered = false) {
    const colors = window.radianceColorStudy?.flock ?? defaultColors;
    if (colors !== lastPalette) {
      schoolPalette = [...new Map(colors.map(color => [color.join(","), color])).values()];
      lastPalette = colors;
    }
    const dt = moving && lastTime !== undefined ? clamp((time - lastTime) / 1000, 0, .065) * .8 : 0;
    lastTime = moving ? time : undefined;
    const steps = Math.ceil(dt / .025);
    const step = dt / Math.max(steps, 1);
    const cursor = pointer && [pointer[0] / unit, scroll + pointer[1] / unit];
    const lights = [];
    for (const group of flightGroups) {
      if (group.hero && !glyphDistance) continue;
      const { box, birds } = group;
      const groupMargin = lightReach + .022;
      if (!box || box.y > scroll + height + groupMargin || box.y + box.h < scroll - groupMargin) continue;
      const inView = bird => bird.y >= scroll - groupMargin - .53 && bird.y <= scroll + height + groupMargin + .53;
      const liveBirds = () => group.school ? birds.filter(bird => bird.members.length && inView(bird)) : birds;
      if (clustered || group.school) {
        for (const [index, bird] of birds.entries()) {
          if (bird.members) continue;
          // Keep the unused school slots available for flocks to split into.
          if (group.school && index % 2 !== 0) bird.members = [];
          else seedMembers(bird);
        }
      }
      if (group.school) {
        let marginCount = 0, total = 0;
        for (const bird of birds) {
          bird.hue = (bird.hue ?? bird.colorIndex) % schoolPalette.length;
          bird.hueCooldown ??= random(bird) * 2.5;
          for (const member of bird.members) {
            member.tint ??= schoolPalette[bird.hue].slice();
            if (bird.x + member.x < box.laneDivider) marginCount++;
            total++;
          }
        }
        if (box.laneDivider && total > 0) {
          // Section dividers force detours through the margin. Correct for time spent there.
          const chance = clamp(.5 + (marginCount / total - .5) * 2.15, .16, .88);
          box.sectionChance += (chance - box.sectionChance) * (1 - Math.exp(-dt * .6));
        }
      }
      for (let i = 0; i < steps; i++) {
        if (group.school) evolveSchools(group, liveBirds(), cursor, step);
        const active = liveBirds();
        const velocities = active.map(bird => steer(bird, group, cursor, step));
        for (const [i, bird] of active.entries()) {
          const { x, y } = bird;
          [bird.vx, bird.vy] = velocities[i];
          bird.x = clamp(bird.x + bird.vx * step, box.passages ? box.x : box.x - .022, box.right + .022);
          bird.y = clamp(bird.y + bird.vy * step, box.y - .022, box.y + box.h + .022);
          keepOutside(bird, box);
          if (clustered || group.school) advanceMembers(bird, box, bird.x - x, bird.y - y, step, cursor);
          if (group.school) {
            const target = schoolPalette[bird.hue];
            const blend = 1 - Math.exp(-step * 3.25);
            for (const member of bird.members) {
              for (let channel = 0; channel < 3; channel++) member.tint[channel] += (target[channel] - member.tint[channel]) * blend;
            }
          }
        }
      }
      for (const bird of liveBirds()) {
        const top = scroll - lightReach, bottom = scroll + height + lightReach;
        const visible = clustered
          ? bird.members.some(member => bird.y + member.y >= top && bird.y + member.y <= bottom)
          : bird.y >= top && bird.y <= bottom;
        if (!visible) continue;
        const palette = group.hero ? heroColors : colors;
        const light = { x: bird.x, y: bird.y, color: palette[bird.colorIndex % palette.length] };
        if (clustered) {
          light.intensity = 0;
          light.extent = 0;
          const colorSum = [0, 0, 0];
          light.members = bird.members.map(member => {
            const color = group.school ? member.tint : light.color;
            light.intensity += member.energy;
            light.extent = Math.max(light.extent, Math.hypot(member.x, member.y));
            for (let channel = 0; channel < 3; channel++) colorSum[channel] += color[channel] * member.energy;
            return { x: Math.min(box.right, bird.x + member.x), y: bird.y + member.y, color, energy: member.energy };
          });
          light.color = colorSum.map(value => value / light.intensity);
        }
        lights.push(light);
      }
    }
    return lights;
  }

  return { maxLights, maxMembers, layout, update };
}
