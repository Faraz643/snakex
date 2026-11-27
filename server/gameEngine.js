const crypto = require('crypto');
const { computeSnakeSpecs } = require('./sizing');

const ARENA_RADIUS = 2500;
const TICK_RATE = 30;
const DT = 1 / TICK_RATE;
const TARGET_AMBIENT_ORBS = 400;
const MAX_TOTAL_ORBS = 950;
const SPAWN_PROTECTION_MS = 2200;

const ORB_COLORS = [
  '#00E5FF',
  '#FF5E7E',
  '#69F0AE',
  '#B388FF',
  '#FFB74D',
  '#FFD740',
  '#FF80AB',
  '#40C4FF',
  '#64FFDA',
];

// 12 ambient Guest bots across varied sizes that revive after death (never shown on leaderboard)
const AMBIENT_PROFILES = [
  { username: 'guest_101', displayName: 'Guest 101', followers: 40, verified: false, avatar: '' },
  { username: 'guest_102', displayName: 'Guest 102', followers: 120, verified: false, avatar: '' },
  { username: 'guest_103', displayName: 'Guest 103', followers: 350, verified: false, avatar: '' },
  { username: 'guest_104', displayName: 'Guest 104', followers: 800, verified: false, avatar: '' },
  { username: 'guest_105', displayName: 'Guest 105', followers: 2_500, verified: false, avatar: '' },
  { username: 'guest_106', displayName: 'Guest 106', followers: 6_000, verified: false, avatar: '' },
  { username: 'guest_107', displayName: 'Guest 107', followers: 18_000, verified: false, avatar: '' },
  { username: 'guest_108', displayName: 'Guest 108', followers: 55_000, verified: false, avatar: '' },
  { username: 'guest_109', displayName: 'Guest 109', followers: 140_000, verified: false, avatar: '' },
  { username: 'guest_110', displayName: 'Guest 110', followers: 420_000, verified: false, avatar: '' },
  { username: 'guest_111', displayName: 'Guest 111', followers: 1_200_000, verified: false, avatar: '' },
  { username: 'guest_112', displayName: 'Guest 112', followers: 4_500_000, verified: false, avatar: '' },
];

function normalizeAngle(angle) {
  while (angle > Math.PI) angle -= Math.PI * 2;
  while (angle < -Math.PI) angle += Math.PI * 2;
  return angle;
}

class GameEngine {
  constructor({ enableAmbientBots = true } = {}) {
    this.arenaRadius = ARENA_RADIUS;
    this.snakes = new Map(); // id -> snake
    this.clients = new Map(); // ws -> playerId
    this.playerSockets = new Map(); // playerId -> ws
    this.sockets = new Set(); // all connected sockets
    this.orbs = new Map(); // orbId -> orb
    this.nextOrbId = 1;
    this.pendingOrbAdds = [];
    this.pendingOrbDels = [];
    this.pendingOrbMoves = [];
    this.ambientBotsEnabled = enableAmbientBots;
    this.botRespawnTimers = new Map();
    this.tickInterval = null;
    this.tickCount = 0;

    this.replenishOrbs();
    if (this.ambientBotsEnabled) {
      this.spawnAmbientBots();
    }
  }

  start() {
    if (this.tickInterval) return;
    this.tickInterval = setInterval(() => this.tick(), 1000 / TICK_RATE);
  }

  stop() {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  spawnOrb({ x, y, val = 1, r = 6, color = null, isLoot = false } = {}) {
    if (this.orbs.size >= MAX_TOTAL_ORBS) {
      if (!isLoot) return null;
      // Always guarantee death-loot orbs appear: evict an old ambient orb (or oldest orb) to make room
      let evictedId = null;
      for (const [oldId, oldOrb] of this.orbs.entries()) {
        if (!oldOrb.loot) {
          evictedId = oldId;
          break;
        }
      }
      if (evictedId === null) {
        evictedId = this.orbs.keys().next().value;
      }
      if (evictedId !== undefined) {
        this.orbs.delete(evictedId);
        this.pendingOrbDels.push(evictedId);
      }
    }
    const id = this.nextOrbId++;
    let ox = x;
    let oy = y;
    if (ox === undefined || oy === undefined) {
      const dist = Math.sqrt(Math.random()) * (this.arenaRadius - 90);
      const ang = Math.random() * Math.PI * 2;
      ox = Math.cos(ang) * dist;
      oy = Math.sin(ang) * dist;
    }
    const orb = {
      id,
      x: Math.round(ox),
      y: Math.round(oy),
      val,
      r: Math.round(r * 10) / 10,
      c: color || ORB_COLORS[Math.floor(Math.random() * ORB_COLORS.length)],
      loot: isLoot ? 1 : 0,
      phase: Number((Math.random() * Math.PI * 2).toFixed(2)),
    };
    this.orbs.set(id, orb);
    this.pendingOrbAdds.push([orb.id, orb.x, orb.y, orb.r, orb.c, orb.loot, orb.phase]);
    return orb;
  }

  replenishOrbs() {
    let ambientCount = 0;
    for (const o of this.orbs.values()) {
      if (!o.loot) ambientCount++;
    }
    while (ambientCount < TARGET_AMBIENT_ORBS && this.orbs.size < MAX_TOTAL_ORBS) {
      const roll = Math.random();
      const val = roll > 0.9 ? 3 : roll > 0.65 ? 2 : 1;
      const r = val === 3 ? 9.5 : val === 2 ? 7.2 : 5.2;
      this.spawnOrb({ val, r, isLoot: false });
      ambientCount++;
    }
  }

  spawnAmbientBots() {
    for (const profile of AMBIENT_PROFILES) {
      const id = `bot_${profile.username.toLowerCase()}`;
      if (!this.snakes.has(id)) {
        this.createSnake({
          id,
          username: profile.username,
          displayName: profile.displayName,
          followers: profile.followers,
          avatar: profile.avatar,
          verified: profile.verified,
          isBot: true,
        });
      }
    }
  }

  setAmbientBotsEnabled(enabled) {
    this.ambientBotsEnabled = Boolean(enabled);
    if (this.ambientBotsEnabled) {
      this.spawnAmbientBots();
    } else {
      for (const timer of this.botRespawnTimers.values()) clearTimeout(timer);
      this.botRespawnTimers.clear();
      for (const [id, snake] of this.snakes.entries()) {
        if (snake.isBot) this.snakes.delete(id);
      }
    }
  }

  findSafestSpawnPoint(snakeRadius = 20) {
    const candidates = 28;
    let bestX = 0;
    let bestY = 0;
    let bestClearance = -Infinity;
    let bestNearestX = 0;
    let bestNearestY = 0;

    for (let c = 0; c < candidates; c++) {
      const dist = Math.sqrt(Math.random()) * (this.arenaRadius * 0.72);
      const ang = Math.random() * Math.PI * 2;
      const cx = Math.cos(ang) * dist;
      const cy = Math.sin(ang) * dist;

      let minClearance = this.arenaRadius - dist - snakeRadius;
      let nearestX = 0;
      let nearestY = 0;
      let hasSnake = false;

      for (const other of this.snakes.values()) {
        hasSnake = true;
        const segs = other.segments;
        const step = Math.max(1, Math.floor(segs.length / 18));
        for (let i = 0; i < segs.length; i += step) {
          const d = Math.hypot(cx - segs[i].x, cy - segs[i].y) - other.radius - snakeRadius;
          if (d < minClearance) {
            minClearance = d;
            nearestX = segs[i].x;
            nearestY = segs[i].y;
          }
        }
      }

      if (minClearance > bestClearance) {
        bestClearance = minClearance;
        bestX = cx;
        bestY = cy;
        bestNearestX = hasSnake ? nearestX : 0;
        bestNearestY = hasSnake ? nearestY : 0;
      }
    }

    // Face away from the nearest snake (or inward if near outer arena)
    let heading = Math.random() * Math.PI * 2 - Math.PI;
    if (this.snakes.size > 0) {
      heading = Math.atan2(bestY - bestNearestY, bestX - bestNearestX);
      // If facing directly into outer wall, bias gently inward
      if (Math.hypot(bestX + Math.cos(heading) * 250, bestY + Math.sin(heading) * 250) > this.arenaRadius - 250) {
        heading = Math.atan2(-bestY, -bestX);
      }
    }

    return { startX: bestX, startY: bestY, heading };
  }

  createSnake({ id, username, displayName, followers, avatar, verified = false, isBot = false }) {
    const specs = computeSnakeSpecs(followers, username);
    const { startX, startY, heading } = this.findSafestSpawnPoint(specs.radius);

    const segments = [];
    for (let i = 0; i < specs.segmentCount; i++) {
      segments.push({
        x: startX - Math.cos(heading) * i * specs.segmentSpacing,
        y: startY - Math.sin(heading) * i * specs.segmentSpacing,
      });
    }

    // Mass drives smooth growth & shrinking during gameplay; starts from X follower size!
    const initialMass = specs.segmentCount * 10;

    const snake = {
      id,
      username,
      displayName: displayName || username,
      followers: specs.followers,
      avatar: avatar || '',
      verified: Boolean(verified),
      isBot,
      specs,
      // Dynamic Slither.io growth properties
      mass: initialMass,
      minMass: 120, // Minimum playable length (12 segments)
      radius: specs.radius,
      segmentSpacing: specs.segmentSpacing,
      baseSpeed: specs.baseSpeed,
      boostSpeed: specs.boostSpeed,
      turnSpeed: specs.turnSpeed,
      cameraZoom: specs.cameraZoom,
      orbsEaten: 0,
      kills: 0,
      boostDropAccum: 0,
      spawnProtectionUntil: Date.now() + SPAWN_PROTECTION_MS,

      x: startX,
      y: startY,
      angle: heading,
      targetAngle: heading,
      boosting: false,
      isBoostingActive: false,
      segments,

      aiTimer: Math.random() * 1.5,
      aiTurnBias: (Math.random() - 0.5) * 0.8,
      joinedAt: Date.now(),
    };

    this.snakes.set(id, snake);
    return snake;
  }

  syncSnakeSizeFromMass(snake) {
    const targetSegs = Math.max(12, Math.min(320, Math.floor(snake.mass / 10)));

    // Smooth Slither.io logarithmic growth curve so early & mid-game growth is immediately visible
    const growthNorm = Math.min(1, Math.max(0, Math.log10(Math.max(100, snake.mass) / 100) / 1.7)); // 0 at 100 mass -> 1 at 5000 mass
    const targetRadius = Math.round((13 + Math.pow(growthNorm, 1.15) * 42) * 10) / 10; // 13px -> 55px
    snake.radius += (targetRadius - snake.radius) * 0.14;
    snake.segmentSpacing = Math.round(snake.radius * 0.48 * 10) / 10;

    // Slither.io dynamic camera zoom: noticeably widens FOV as your snake grows thicker/longer!
    // 1.15 (tiny) -> 0.88 (medium) -> 0.68 (large) -> 0.48 (giant)
    snake.cameraZoom = Number((1.15 - Math.pow(growthNorm, 0.85) * 0.67).toFixed(3));

    // Dynamic Slither.io speed & turn radius:
    // - Turn speed widens smoothly as you grow thicker (tiny = nimble 5.2 rad/s, giant = majestic 2.7 rad/s)
    // - Speed scales gently upward with size so wider zoom never makes a huge snake feel sluggish,
    //   and boost gives a crisp ~1.72x burst!
    snake.turnSpeed = Number((5.2 - growthNorm * 2.5).toFixed(2));
    snake.baseSpeed = Math.round(225 + growthNorm * 45); // 225 -> 270 px/sec
    snake.boostSpeed = Math.round(snake.baseSpeed * 1.72); // 387 -> 464 px/sec

    // Grow tail smoothly when targetSegs > segments.length
    while (snake.segments.length < targetSegs) {
      const tail = snake.segments[snake.segments.length - 1];
      snake.segments.push({ x: tail.x, y: tail.y });
    }
    // Trim tail smoothly when boosting shrinks mass
    while (snake.segments.length > targetSegs && snake.segments.length > 12) {
      snake.segments.pop();
    }
  }

  addSocket(ws) {
    this.sockets.add(ws);
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(this.buildSnapshot({ fullOrbs: true })));
    }
  }

  removeSocket(ws) {
    this.sockets.delete(ws);
    this.removePlayer(ws);
  }

  addPlayer(ws, profile) {
    this.removePlayer(ws);

    const id = `p_${crypto.randomBytes(6).toString('hex')}`;
    const snake = this.createSnake({
      id,
      username: profile.username,
      displayName: profile.displayName || profile.name || profile.username,
      followers: profile.followers,
      avatar: profile.avatar || profile.profile_image_url || '',
      verified: Boolean(profile.verified),
      isBot: false,
    });

    this.clients.set(ws, id);
    this.playerSockets.set(id, ws);
    return snake;
  }

  removePlayer(ws) {
    const playerId = this.clients.get(ws);
    if (playerId) {
      this.snakes.delete(playerId);
      this.clients.delete(ws);
      this.playerSockets.delete(playerId);
    }
  }

  handleInput(ws, payload) {
    const playerId = this.clients.get(ws);
    if (!playerId) return;
    const snake = this.snakes.get(playerId);
    if (!snake) return;

    if (typeof payload.angle === 'number' && Number.isFinite(payload.angle)) {
      snake.targetAngle = normalizeAngle(payload.angle);
    }
    if (typeof payload.boost === 'boolean') {
      snake.boosting = payload.boost;
    }
  }

  killSnake(victim, killer = null, reason = 'collision') {
    if (!this.snakes.has(victim.id)) return;
    this.snakes.delete(victim.id);

    if (killer && killer.id !== victim.id) {
      killer.kills = (killer.kills || 0) + 1;
    }

    // Burst victim's body into lush, glowing high-value death-loot orbs!
    const segs = victim.segments;
    const step = Math.max(1, Math.floor(segs.length / 42));
    for (let i = 0; i < segs.length; i += step) {
      const seg = segs[i];
      const jitter = victim.radius * 0.7;
      this.spawnOrb({
        x: seg.x + (Math.random() - 0.5) * jitter,
        y: seg.y + (Math.random() - 0.5) * jitter,
        val: 6,
        r: Math.min(13.5, Math.max(8, victim.radius * 0.36)),
        color: i % 2 === 0 ? victim.specs.palette.primary : victim.specs.palette.accent,
        isLoot: true,
      });
    }

    // Notify human player of their elimination so client shows smooth Game Over / Respawn UI
    const ws = this.playerSockets.get(victim.id);
    if (ws) {
      this.clients.delete(ws);
      this.playerSockets.delete(victim.id);
      if (ws.readyState === 1) {
        ws.send(
          JSON.stringify({
            type: 'died',
            reason,
            killer: killer
              ? { username: killer.username, displayName: killer.displayName, followers: killer.followers, isBot: killer.isBot }
              : null,
            stats: {
              finalLength: Math.round(victim.mass),
              orbsEaten: victim.orbsEaten,
              kills: victim.kills,
              timeAliveSec: Math.max(1, Math.round((Date.now() - victim.joinedAt) / 1000)),
            },
            deathX: Math.round(victim.x),
            deathY: Math.round(victim.y),
            color: victim.specs.palette.primary,
          })
        );
      }
    }

    // Schedule ambient bot respawn after a few seconds
    if (victim.isBot && this.ambientBotsEnabled) {
      const profile = AMBIENT_PROFILES.find((p) => `bot_${p.username.toLowerCase()}` === victim.id);
      if (profile) {
        const timer = setTimeout(() => {
          this.botRespawnTimers.delete(victim.id);
          if (this.ambientBotsEnabled && !this.snakes.has(victim.id)) {
            this.createSnake({
              id: victim.id,
              username: profile.username,
              displayName: profile.displayName,
              followers: profile.followers,
              avatar: profile.avatar,
              verified: profile.verified,
              isBot: true,
            });
          }
        }, 4000 + Math.random() * 3500);
        this.botRespawnTimers.set(victim.id, timer);
      }
    }
  }

  updateBotAI(snake) {
    snake.aiTimer -= DT;
    const distFromCenter = Math.hypot(snake.x, snake.y);

    // 1. Urgent arena wall avoidance
    if (distFromCenter > this.arenaRadius - 360) {
      snake.targetAngle = Math.atan2(-snake.y, -snake.x);
      snake.boosting = false;
      snake.aiTimer = 0.4;
      return;
    }

    // 2. Dodge nearby enemy snake bodies ahead of us
    const lookAhead = snake.radius * 3.5 + 115;
    const probeX = snake.x + Math.cos(snake.angle) * lookAhead;
    const probeY = snake.y + Math.sin(snake.angle) * lookAhead;
    for (const other of this.snakes.values()) {
      if (other.id === snake.id) continue;
      const step = Math.max(2, Math.floor(other.segments.length / 22));
      for (let i = 0; i < other.segments.length; i += step) {
        const seg = other.segments[i];
        const d = Math.hypot(probeX - seg.x, probeY - seg.y);
        if (d < other.radius + snake.radius + 70) {
          const awayAngle = Math.atan2(snake.y - seg.y, snake.x - seg.x);
          snake.targetAngle = awayAngle;
          snake.boosting = snake.mass > 220 && d < other.radius + snake.radius + 35;
          snake.aiTimer = 0.25;
          return;
        }
      }
    }

    // 3. Seek nearest tasty orb / death loot
    if (snake.aiTimer <= 0) {
      let bestOrb = null;
      let bestScore = -Infinity;
      for (const orb of this.orbs.values()) {
        const d = Math.hypot(orb.x - snake.x, orb.y - snake.y);
        if (d > 480) continue;
        const score = orb.val * 55 - d;
        if (score > bestScore) {
          bestScore = score;
          bestOrb = orb;
        }
      }

      if (bestOrb) {
        snake.targetAngle = Math.atan2(bestOrb.y - snake.y, bestOrb.x - snake.x);
        snake.boosting = bestOrb.loot === 1 && snake.mass > 200 && Math.random() < 0.4;
        snake.aiTimer = 0.35 + Math.random() * 0.45;
      } else {
        snake.aiTimer = 1.0 + Math.random() * 2.0;
        snake.aiTurnBias = (Math.random() - 0.5) * 1.3;
        snake.targetAngle = normalizeAngle(snake.angle + snake.aiTurnBias);
        snake.boosting = false;
      }
    }
  }

  updateSnakePhysics(snake) {
    if (snake.isBot) {
      this.updateBotAI(snake);
    }

    const angleDiff = normalizeAngle(snake.targetAngle - snake.angle);
    const maxTurn = snake.turnSpeed * DT;
    if (Math.abs(angleDiff) <= maxTurn) {
      snake.angle = snake.targetAngle;
    } else {
      snake.angle = normalizeAngle(snake.angle + Math.sign(angleDiff) * maxTurn);
    }

    // Classic Slither.io boost: spends mass and drops glowing orbs behind the tail!
    const canBoost = snake.mass > snake.minMass + 12;
    const isActuallyBoosting = snake.boosting && canBoost;
    snake.isBoostingActive = isActuallyBoosting;

    if (isActuallyBoosting) {
      const drain = 18 * DT;
      snake.mass = Math.max(snake.minMass, snake.mass - drain);
      snake.boostDropAccum += drain;
      if (snake.boostDropAccum >= 5.5) {
        snake.boostDropAccum -= 5.5;
        const tail = snake.segments[snake.segments.length - 1];
        this.spawnOrb({
          x: tail.x + (Math.random() - 0.5) * 10,
          y: tail.y + (Math.random() - 0.5) * 10,
          val: 2,
          r: 5.5,
          color: snake.specs.palette.primary,
          isLoot: false,
        });
      }
    }

    const speed = isActuallyBoosting ? snake.boostSpeed : snake.baseSpeed;

    snake.x += Math.cos(snake.angle) * speed * DT;
    snake.y += Math.sin(snake.angle) * speed * DT;

    // Update head & follow-the-leader body segments
    const segs = snake.segments;
    segs[0].x = snake.x;
    segs[0].y = snake.y;

    const spacing = snake.segmentSpacing;
    for (let i = 1; i < segs.length; i++) {
      const prev = segs[i - 1];
      const curr = segs[i];
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.0001) {
        curr.x = prev.x + (dx / d) * spacing;
        curr.y = prev.y + (dy / d) * spacing;
      }
    }

    this.syncSnakeSizeFromMass(snake);
  }

  handleOrbEating() {
    for (const snake of this.snakes.values()) {
      const headR = snake.radius * 1.18;
      const eatDist = headR + 14;
      const pullDist = headR + 58;

      for (const [orbId, orb] of this.orbs.entries()) {
        const dx = snake.x - orb.x;
        const dy = snake.y - orb.y;
        const dist = Math.hypot(dx, dy);

        if (dist <= eatDist + orb.r) {
          snake.mass = Math.min(5000, snake.mass + orb.val * 3.8);
          snake.orbsEaten += 1;
          this.orbs.delete(orbId);
          this.pendingOrbDels.push(orbId);
        } else if (dist < pullDist) {
          // Smooth magnetic glide into the snake's mouth!
          const pull = 0.22;
          orb.x = Math.round(orb.x + dx * pull);
          orb.y = Math.round(orb.y + dy * pull);
          this.pendingOrbMoves.push([orb.id, orb.x, orb.y]);
        }
      }
    }
  }

  handleCollisions() {
    const now = Date.now();
    const toKill = []; // { victim, killer, reason }
    const snakeList = Array.from(this.snakes.values());

    for (const snake of snakeList) {
      const isProtected = now < snake.spawnProtectionUntil;

      // 1. Arena boundary wall collision (instant Slither.io elimination!)
      const distFromCenter = Math.hypot(snake.x, snake.y);
      if (distFromCenter + snake.radius * 0.85 >= this.arenaRadius) {
        if (isProtected) {
          // Gently bounce protected spawns inward
          const nx = snake.x / distFromCenter;
          const ny = snake.y / distFromCenter;
          snake.x = nx * (this.arenaRadius - snake.radius - 10);
          snake.y = ny * (this.arenaRadius - snake.radius - 10);
          snake.angle = Math.atan2(-ny, -nx);
        } else {
          toKill.push({ victim: snake, killer: null, reason: 'wall' });
          continue;
        }
      }

      if (isProtected) continue;

      // 2. Head vs other snakes' bodies
      const headR = snake.radius * 0.92;
      let hitKiller = null;

      for (const other of snakeList) {
        if (other.id === snake.id) continue;
        if (now < other.spawnProtectionUntil) continue;

        const segs = other.segments;
        // Quick bounding check against head/body
        const hitDist = headR + other.radius * 0.85;
        const hitDistSq = hitDist * hitDist;

        for (let i = 0; i < segs.length; i++) {
          const dx = snake.x - segs[i].x;
          const dy = snake.y - segs[i].y;
          if (dx * dx + dy * dy < hitDistSq) {
            // If head-to-head (i === 0), larger snake survives
            if (i === 0 && snake.mass > other.mass * 1.05) {
              continue;
            }
            hitKiller = other;
            break;
          }
        }
        if (hitKiller) break;
      }

      if (hitKiller) {
        toKill.push({ victim: snake, killer: hitKiller, reason: 'snake' });
      }
    }

    for (const { victim, killer, reason } of toKill) {
      this.killSnake(victim, killer, reason);
    }
  }

  buildSnapshot({ fullOrbs = false } = {}) {
    const now = Date.now();
    const snakesPayload = [];
    const leaderboard = [];
    let humanCount = 0;

    for (const s of this.snakes.values()) {
      if (!s.isBot) humanCount++;

      const pts = new Array(s.segments.length * 2);
      for (let i = 0; i < s.segments.length; i++) {
        pts[i * 2] = Math.round(s.segments[i].x);
        pts[i * 2 + 1] = Math.round(s.segments[i].y);
      }

      const lengthScore = Math.round(s.mass);
      const boostPct = Math.min(100, Math.max(0, Math.round(((s.mass - s.minMass) / 180) * 100)));

      snakesPayload.push({
        id: s.id,
        u: s.username,
        dn: s.displayName,
        f: s.followers,
        m: lengthScore,
        av: s.avatar,
        v: s.verified,
        bot: s.isBot,
        r: Math.round(s.radius * 10) / 10,
        spg: s.segmentSpacing,
        spd: s.isBoostingActive ? s.boostSpeed : s.baseSpeed,
        a: Number(s.angle.toFixed(3)),
        b: Boolean(s.isBoostingActive),
        be: boostPct,
        sp: now < s.spawnProtectionUntil ? 1 : 0,
        pal: s.specs.palette,
        tier: s.specs.tier,
        zoom: s.cameraZoom,
        pts,
      });

      // Only real human players appear on the leaderboard (including human guests!)
      if (!s.isBot) {
        leaderboard.push({
          id: s.id,
          u: s.username,
          dn: s.displayName,
          f: s.followers,
          m: lengthScore,
          av: s.avatar,
          v: s.verified,
          bot: false,
          color: s.specs.palette.primary,
          tier: s.specs.tier,
        });
      }
    }

    leaderboard.sort((a, b) => b.m - a.m);

    const payload = {
      type: 'state',
      t: now,
      arenaRadius: this.arenaRadius,
      humanCount,
      totalCount: this.snakes.size,
      botsEnabled: this.ambientBotsEnabled,
      leaderboard: leaderboard.slice(0, 7),
      snakes: snakesPayload,
    };

    if (fullOrbs) {
      const orbsPayload = [];
      for (const o of this.orbs.values()) {
        orbsPayload.push([o.id, o.x, o.y, o.r, o.c, o.loot, o.phase]);
      }
      payload.orbs = orbsPayload;
    } else {
      if (this.pendingOrbAdds.length) payload.orbAdd = this.pendingOrbAdds;
      if (this.pendingOrbDels.length) payload.orbDel = this.pendingOrbDels;
      if (this.pendingOrbMoves.length) payload.orbMove = this.pendingOrbMoves;
    }

    return payload;
  }

  tick() {
    this.tickCount++;
    for (const snake of this.snakes.values()) {
      this.updateSnakePhysics(snake);
    }

    this.handleOrbEating();
    this.handleCollisions();

    if (this.tickCount % 15 === 0) {
      this.replenishOrbs();
    }

    if (this.sockets.size > 0) {
      const snapshot = JSON.stringify(this.buildSnapshot({ fullOrbs: false }));
      for (const ws of this.sockets) {
        if (ws.readyState === 1) {
          ws.send(snapshot);
        }
      }
    }

    // Clear per-tick orb delta buffers
    this.pendingOrbAdds = [];
    this.pendingOrbDels = [];
    this.pendingOrbMoves = [];
  }
}

module.exports = { GameEngine, ARENA_RADIUS, AMBIENT_PROFILES };
