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
  const maxMembers = 8;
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
    let best = -Infinity;
    for (let i = 0; i < 5; i++) {
      const angle = heading + (random(bird) - .5) * (i < 3 ? 2.65 : Math.PI * 2);
      const reach = .11 + random(bird) * .25;
      const x = clamp(bird.x + Math.cos(angle) * reach, box.x + box.turnMargin, box.right - box.turnMargin);
      const y = clamp(bird.y + Math.sin(angle) * reach, box.y + box.verticalMargin, box.y + box.h - box.verticalMargin);
      const distance = Math.hypot(x - bird.x, y - bird.y);
      const blocked = barriers.some(barrier => nearBarrier(x, y, barrier, .018));
      const towardMargin = box.passages ? .087 * (box.right - x) / (box.right - box.x) : 0;
      const progress = distance + .036 * Math.cos(angle - heading) + towardMargin - (blocked ? .25 : 0);
      if (progress > best) {
        best = progress;
        bird.targetX = x;
        bird.targetY = y;
      }
    }
    bird.courseTime = 2.6 + random(bird) * 2.4;
    if (box.passages?.length) {
      const direction = Math.sign(bird.targetY - bird.y);
      const path = box.passages.filter(gate => direction * (gate.y - bird.y) > 0 && direction * (bird.targetY - gate.y) > 0);
      if (path.length) {
        const gate = direction > 0 ? path[0] : path[path.length - 1];
        bird.passage = { ...gate, direction, aligned: false };
        bird.courseTime = 7;
      }
    }
  }

  function followPassage(bird) {
    const gate = bird.passage;
    if (!gate) return false;
    const progress = (bird.y - gate.y) * gate.direction;
    if (progress > .059 || bird.courseTime <= 0) {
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
      const outerLane = viewportWidth >= 781 ? viewportWidth * .28 / unit : Infinity;
      const right = Math.min(outerLane, ...connected.map(([, box]) => box.right));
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
      corridor = { x: edge, screenEdge: 4 / unit, right, y: top, w: right - edge, h: (last.bottom + window.scrollY) / unit - top, passages };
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
              if (gate) Object.assign(bird.passage, gate);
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

  function clearHeading(x, y, dx, dy, lookahead, padding, box) {
    const endX = x + dx * lookahead, endY = y + dy * lookahead;
    if (endX > box.right - padding || endX < box.x + padding ||
        endY < box.y + padding || endY > box.y + box.h - padding) return false;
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
      if (near <= far) return false;
    }
    return true;
  }

  const searchAngles = [.28, .49, .73, 1.02, 1.36, 1.76, 2.18, 2.65];
  function openHeading(agent, x, y, box, lookahead, padding) {
    const speed = Math.hypot(agent.vx, agent.vy);
    if (speed < .012) return;
    const dx = agent.vx / speed, dy = agent.vy / speed;
    if (clearHeading(x, y, dx, dy, lookahead, padding, box)) return;
    const heading = Math.atan2(dy, dx);
    const side = agent.avoidSide ?? 1;
    for (const offset of searchAngles) {
      for (const sign of [side, -side]) {
        const angle = heading + offset * sign;
        const dirX = Math.cos(angle), dirY = Math.sin(angle);
        if (!clearHeading(x, y, dirX, dirY, lookahead, padding, box)) continue;
        agent.avoidSide = sign;
        return [dirX, dirY];
      }
    }
    const centerX = (box.x + box.right) * .5 - x;
    const centerY = box.y + box.h * .5 - y;
    const length = Math.max(.001, Math.hypot(centerX, centerY));
    return [centerX / length, centerY / length];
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
    const courseX = bird.targetX - bird.x;
    const courseY = bird.targetY - bird.y;
    const drive = cruise / Math.max(.025, Math.hypot(courseX, courseY));
    let ax = (courseX * drive - bird.vx) * 2.55;
    let ay = (courseY * drive - bird.vy) * 2.55;
    let nearby = 0, meanX = 0, meanY = 0, meanVX = 0, meanVY = 0;
    for (const other of birds) {
      if (other === bird) continue;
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
        const influence = Math.min(nearby, 1);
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
      const range = clamp(.16, 95 / unit, 165 / unit);
      flee = Math.max(0, 1 - distance / range);
      const strength = 1.35 * flee ** 1.4;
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
    const detour = openHeading(bird, bird.x, bird.y, box, .082, .013);
    if (detour) {
      ax += (detour[0] * cruise - bird.vx) * 5.8;
      ay += (detour[1] * cruise - bird.vy) * 5.8;
    }
    const springMargin = box.verticalMargin;
    const approachingRight = Math.max(0, bird.vx);
    const rightClearance = box.right - (bird.x + approachingRight * .39);
    const turn = 1 - clamp(rightClearance / box.turnMargin, 0, 1);
    ax -= turn * (Math.max(0, ax) + approachingRight * 5 + .32);
    ax += Math.max(0, box.x + box.turnMargin - bird.x) * 12;
    ay += (clamp(bird.y, box.y + springMargin, box.y + box.h - springMargin) - bird.y) * 12;

    const vx = bird.vx + ax * dt;
    const vy = bird.vy + ay * dt;
    return bank(bird, vx, vy, dt, cruise * 1.18 + .085 * flee, .23, 2.15);
  }

  function seedMembers(bird) {
    const count = 5 + bird.colorIndex % (maxMembers - 4);
    bird.nextScout = 1.4 + random(bird) * 4.5;
    bird.members = Array.from({ length: count }, (_, index) => {
      const angle = bird.phase + index * 2.39996;
      const radius = .014 + .022 * random(bird);
      return {
        x: Math.cos(angle) * radius, y: Math.sin(angle) * radius,
        vx: bird.vx + Math.cos(angle) * .008, vy: bird.vy + Math.sin(angle) * .008,
        scoutTime: 0,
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

    const velocities = bird.members.map(member => {
      member.scoutTime -= dt;
      const scout = clamp(member.scoutTime / .48, 0, 1);
      let ax = (bird.vx - member.vx) * 1.15;
      let ay = (bird.vy - member.vy) * 1.15;
      let peers = 0, centerX = 0, centerY = 0, headingX = 0, headingY = 0;
      for (const other of bird.members) {
        if (other === member) continue;
        const dx = member.x - other.x, dy = member.y - other.y;
        const separation = Math.hypot(dx, dy);
        if (separation <= 1e-5 || separation >= .085) continue;
        const weight = 1 - separation / .085;
        peers += weight;
        centerX -= dx * weight;
        centerY -= dy * weight;
        headingX += (other.vx - member.vx) * weight;
        headingY += (other.vy - member.vy) * weight;
        if (separation < .021) {
          const repel = .29 * (1 - separation / .021) / separation;
          ax += dx * repel;
          ay += dy * repel;
        }
      }
      if (peers > 0) {
        const follow = (1 - scout * .88) / Math.max(peers, .65);
        ax += (headingX * 2.4 + centerX * 3.6) * follow;
        ay += (headingY * 2.4 + centerY * 3.6) * follow;
      }
      const distance = Math.hypot(member.x, member.y);
      const catchup = clamp((distance - .073) / .041, 0, 1);
      const tether = Math.max(0, distance - (.026 + scout * .048)) * (9 + catchup * 13) / Math.max(.001, distance);
      ax -= member.x * tether;
      ay -= member.y * tether;
      if (scout > 0) {
        ax += member.scoutX * .15 * scout;
        ay += member.scoutY * .15 * scout;
      }
      const x = bird.x + member.x - dx;
      const y = bird.y + member.y - dy;
      if (cursor) {
        const offsetX = x - cursor[0], offsetY = y - cursor[1];
        const pointerDistance = Math.hypot(offsetX, offsetY);
        const range = clamp(.12, 72 / unit, 110 / unit);
        if (pointerDistance < range && pointerDistance > 1e-5) {
          const flee = .95 * (1 - pointerDistance / range) ** 1.4 / pointerDistance;
          ax += offsetX * flee;
          ay += offsetY * flee;
        }
      }
      const detour = openHeading(member, x, y, box, .063, .008);
      if (detour) {
        ax += (detour[0] * .086 - member.vx) * 4.6;
        ay += (detour[1] * .086 - member.vy) * 4.6;
      }
      const vx = member.vx + ax * dt, vy = member.vy + ay * dt;
      const [steeredX, steeredY] = bank(member, vx, vy, dt, .12 + scout * .022 + catchup * .04, .21, 2.65);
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

  function changeHue(bird, hue, counts) {
    counts[bird.hue]--;
    counts[hue]++;
    bird.previousHue = bird.hue;
    bird.hue = hue;
    bird.hueCooldown = 6 + random(bird) * 5;
  }

  function evolveSchools(group, active, cursor, step) {
    if (schoolPalette.length < 2) return;
    const counts = new Array(schoolPalette.length).fill(0);
    for (const bird of group.birds) counts[bird.hue]++;
    const softLimit = Math.max(3, Math.ceil(group.birds.length / counts.length) + 1);
    const available = active.filter(bird => {
      bird.hueCooldown = Math.max(0, bird.hueCooldown - step);
      return !bird.hueCooldown && !bird.passage &&
        (!cursor || Math.hypot(bird.x - cursor[0], bird.y - cursor[1]) > .11);
    });

    for (const bird of available) {
      const smallest = Math.min(...counts);
      const surplus = counts[bird.hue] - smallest;
      if (surplus < 2 || random(bird) >= step * (smallest === 0 ? .26 : .10) * Math.min(2, surplus - 1)) continue;
      let neighbor;
      let nearest = .14;
      for (const other of group.birds) {
        if (other === bird || other.hue !== bird.hue) continue;
        const distance = Math.hypot(other.x - bird.x, other.y - bird.y);
        if (distance < nearest) {
          nearest = distance;
          neighbor = other;
        }
      }
      if (!neighbor && smallest > 0 && counts[bird.hue] <= softLimit) continue;
      const options = counts.flatMap((count, hue) => count === smallest ? [hue] : []);
      const hue = options.includes(bird.previousHue) ? bird.previousHue : options[Math.floor(random(bird) * options.length)];
      changeHue(bird, hue, counts);
      if (!neighbor) continue;
      const angle = Math.atan2(bird.y - neighbor.y, bird.x - neighbor.x) + (random(bird) - .5) * .85;
      const { box } = group;
      bird.targetX = clamp(bird.x + Math.cos(angle) * .16, box.x + box.turnMargin, box.right - box.turnMargin);
      bird.targetY = clamp(bird.y + Math.sin(angle) * .16, box.y + box.verticalMargin, box.y + box.h - box.verticalMargin);
      bird.courseTime = 1.9;
    }

    for (let i = 0; i < available.length; i++) {
      const a = available[i];
      if (a.hueCooldown) continue;
      for (let j = i + 1; j < available.length; j++) {
        const b = available[j];
        if (b.hueCooldown || a.hue === b.hue) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const distance = Math.hypot(dx, dy);
        if (distance < 1e-5 || distance > .109 || !clearHeading(a.x, a.y, dx / distance, dy / distance, distance, .003, group.box)) continue;
        if (random(a) >= step * (.40 + .34 * (1 - distance / .109))) continue;
        const smaller = counts[a.hue] <= counts[b.hue] ? a : b;
        const larger = smaller === a ? b : a;
        const receiving = counts[larger.hue] >= softLimit || random(a) < .55 ? smaller : larger;
        if (counts[receiving.hue] >= softLimit) continue;
        const joining = receiving === a ? b : a;
        changeHue(joining, receiving.hue, counts);
        receiving.hueCooldown = joining.hueCooldown * .72;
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
    const dt = moving && lastTime !== undefined ? clamp((time - lastTime) / 1000, 0, .065) : 0;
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
      const active = box.passages
        ? birds.filter(bird => bird.y >= scroll - groupMargin - .53 && bird.y <= scroll + height + groupMargin + .53)
        : birds;
      if (clustered) {
        for (const bird of active) if (!bird.members) seedMembers(bird);
      }
      if (group.school) {
        for (const bird of birds) {
          bird.hue = (bird.hue ?? bird.colorIndex) % schoolPalette.length;
          bird.hueCooldown ??= random(bird) * 2.5;
          bird.tint ??= schoolPalette[bird.hue].slice();
        }
      }
      for (let i = 0; i < steps; i++) {
        if (group.school) evolveSchools(group, active, cursor, step);
        const velocities = active.map(bird => steer(bird, group, cursor, step));
        for (const [i, bird] of active.entries()) {
          const { x, y } = bird;
          [bird.vx, bird.vy] = velocities[i];
          bird.x = clamp(bird.x + bird.vx * step, box.passages ? box.x : box.x - .022, box.right + .022);
          bird.y = clamp(bird.y + bird.vy * step, box.y - .022, box.y + box.h + .022);
          keepOutside(bird, box);
          if (clustered) advanceMembers(bird, box, bird.x - x, bird.y - y, step, cursor);
          if (group.school) {
            const target = schoolPalette[bird.hue];
            const blend = 1 - Math.exp(-step * 3.25);
            for (let channel = 0; channel < 3; channel++) bird.tint[channel] += (target[channel] - bird.tint[channel]) * blend;
          }
        }
      }
      for (const bird of active) {
        if (bird.y < scroll - lightReach || bird.y > scroll + height + lightReach) continue;
        const palette = group.hero ? heroColors : colors;
        const light = { x: bird.x, y: bird.y, color: group.school ? bird.tint.slice() : palette[bird.colorIndex % palette.length] };
        if (clustered) {
          light.members = bird.members.map(member => [Math.min(box.right, bird.x + member.x), bird.y + member.y]);
        }
        lights.push(light);
      }
    }
    return lights;
  }

  return { maxLights, maxMembers, layout, update };
}
