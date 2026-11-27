import { ArenaRenderer, formatFollowers } from './renderer.js';
import { getFallbackAvatarDataUrl, getSnakeAvatarDrawable, resolveAvatarSrc } from './avatars.js';

// DOM references
const arenaCanvas = document.getElementById('arenaCanvas');
const minimapCanvas = document.getElementById('minimapCanvas');
const reconnectBanner = document.getElementById('reconnectBanner');
const joinOverlay = document.getElementById('joinOverlay');
const hud = document.getElementById('hud');
const hoverTooltip = document.getElementById('hoverTooltip');

const demoForm = document.getElementById('demoForm');
const lookupNotice = document.getElementById('lookupNotice');
const manualFieldsGrid = document.getElementById('manualFieldsGrid');
const sizePreviewBox = document.getElementById('sizePreviewBox');
const enterArenaBtn = document.getElementById('enterArenaBtn');
const inputUsername = document.getElementById('inputUsername');
const inputFollowers = document.getElementById('inputFollowers');
const inputDisplayName = document.getElementById('inputDisplayName');
const previewCanvas = document.getElementById('previewCanvas');
const previewHandle = document.getElementById('previewHandle');
const previewTier = document.getElementById('previewTier');
const previewThickness = document.getElementById('previewThickness');
const previewLength = document.getElementById('previewLength');

let anyApiEnabled = false;

const hudLength = document.getElementById('hudLength');
const hudRank = document.getElementById('hudRank');
const onlineBadge = document.getElementById('onlineBadge');
const leaderboardList = document.getElementById('leaderboardList');
const mobileBoostBtn = document.getElementById('mobileBoostBtn');

const deathOverlay = document.getElementById('deathOverlay');
const deathTitle = document.getElementById('deathTitle');
const deathSub = document.getElementById('deathSub');
const deathLength = document.getElementById('deathLength');
const deathTime = document.getElementById('deathTime');
const followKillerBtn = document.getElementById('followKillerBtn');
const followKillerText = document.getElementById('followKillerText');
const postResultBtn = document.getElementById('postResultBtn');
const playAgainBtn = document.getElementById('playAgainBtn');
const deathSwitchBtn = document.getElementById('deathSwitchBtn');

const tooltipAvatar = document.getElementById('tooltipAvatar');
const tooltipDisplayName = document.getElementById('tooltipDisplayName');
const tooltipVerified = document.getElementById('tooltipVerified');
const tooltipHandle = document.getElementById('tooltipHandle');
const tooltipFollowers = document.getElementById('tooltipFollowers');
const tooltipTier = document.getElementById('tooltipTier');

function parseXHandle(raw) {
  let s = String(raw || '').trim();
  if (!s) return 'player';
  const urlMatch = s.match(/(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,24})/i);
  if (urlMatch) {
    s = urlMatch[1];
  } else {
    s = s.replace(/^@+/, '').replace(/[^A-Za-z0-9_]/g, '');
  }
  return s.slice(0, 24) || 'player';
}

function getAutoXAvatarUrl(handle) {
  return `https://unavatar.io/x/${encodeURIComponent(handle)}`;
}

// Game state
const renderer = new ArenaRenderer(arenaCanvas, minimapCanvas);
let ws = null;
let myId = null;
let arenaRadius = 2500;
let currentUser = null;
let interpolatedSnakes = new Map();
let interpolatedOrbs = new Map();
let hoveredSnakeId = null;
let deathCameraHoldUntil = 0;

// Camera
const camera = { x: 0, y: 0, zoom: 0.9, targetZoom: 0.9 };

// Controls state (Mouse + WASD/Arrows + Shift/Space/Click sprint + Smooth Slither.io Mobile Joystick)
const mouse = { x: window.innerWidth / 2, y: window.innerHeight / 2, active: false, down: false };
const keys = new Set();
let desiredAngle = 0;
let lastInputSent = 0;
let lastTouchTimestamp = 0;

// Smooth Slither.io-style virtual joystick for mobile
const joystick = {
  active: false,
  touchId: null,
  originX: 0,
  originY: 0,
  knobX: 0,
  knobY: 0,
  sprinting: false,
};
let lastTouchTapTime = 0;
let mobileBtnSprint = false;

window.addEventListener('resize', () => renderer.resize());
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => renderer.resize());
}

// Mouse steering & click sprint (ignore synthetic mouse events right after touch)
arenaCanvas.addEventListener('mousemove', (e) => {
  if (performance.now() - lastTouchTimestamp < 600) return;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  mouse.active = true;
});

arenaCanvas.addEventListener('mousedown', (e) => {
  if (performance.now() - lastTouchTimestamp < 600) return;
  if (e.button === 0) mouse.down = true;
});

window.addEventListener('mouseup', () => {
  mouse.down = false;
});

// Dedicated mobile boost button (right thumb)
if (mobileBoostBtn) {
  mobileBoostBtn.addEventListener(
    'touchstart',
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      mobileBtnSprint = true;
      mobileBoostBtn.classList.add('active');
    },
    { passive: false }
  );
  const stopBtnSprint = (e) => {
    e.preventDefault();
    mobileBtnSprint = false;
    mobileBoostBtn.classList.remove('active');
  };
  mobileBoostBtn.addEventListener('touchend', stopBtnSprint, { passive: false });
  mobileBoostBtn.addEventListener('touchcancel', stopBtnSprint, { passive: false });
}

// Mobile virtual joystick steering + double-tap-hold / two-finger sprint
arenaCanvas.addEventListener(
  'touchstart',
  (e) => {
    e.preventDefault();
    lastTouchTimestamp = performance.now();

    // Second finger anywhere on canvas activates instant sprint!
    if (e.touches.length >= 2) {
      joystick.sprinting = true;
      return;
    }

    const t = e.changedTouches[0];
    if (!t) return;

    joystick.active = true;
    joystick.touchId = t.identifier;
    joystick.originX = t.clientX;
    joystick.originY = t.clientY;
    joystick.knobX = t.clientX;
    joystick.knobY = t.clientY;

    // Double-tap & hold within 320ms activates sprint (normal single-finger drag NEVER accidentally sprints!)
    const now = performance.now();
    if (now - lastTouchTapTime < 320) {
      joystick.sprinting = true;
    } else {
      joystick.sprinting = false;
    }
    lastTouchTapTime = now;
  },
  { passive: false }
);

arenaCanvas.addEventListener(
  'touchmove',
  (e) => {
    e.preventDefault();
    lastTouchTimestamp = performance.now();
    if (!joystick.active) return;

    for (let i = 0; i < e.touches.length; i++) {
      const t = e.touches[i];
      if (t.identifier === joystick.touchId) {
        const dx = t.clientX - joystick.originX;
        const dy = t.clientY - joystick.originY;
        const dist = Math.hypot(dx, dy);
        const maxR = 44;

        if (dist > 6) {
          desiredAngle = Math.atan2(dy, dx);
        }

        // Smoothly clamp knob inside joystick ring (and gently follow if dragged far, like Slither.io!)
        if (dist > maxR) {
          const pull = dist - maxR;
          joystick.originX += (dx / dist) * pull * 0.45;
          joystick.originY += (dy / dist) * pull * 0.45;
          joystick.knobX = joystick.originX + (dx / dist) * maxR;
          joystick.knobY = joystick.originY + (dy / dist) * maxR;
        } else {
          joystick.knobX = t.clientX;
          joystick.knobY = t.clientY;
        }
        break;
      }
    }
  },
  { passive: false }
);

function handleTouchEnd(e) {
  lastTouchTimestamp = performance.now();
  // If fewer than 2 fingers remain and we weren't double-tap sprinting, stop 2-finger sprint
  if (e.touches.length === 0) {
    joystick.active = false;
    joystick.touchId = null;
    joystick.sprinting = false;
  } else {
    // Check if steering finger lifted
    let stillHoldingSteering = false;
    for (let i = 0; i < e.touches.length; i++) {
      if (e.touches[i].identifier === joystick.touchId) {
        stillHoldingSteering = true;
        break;
      }
    }
    if (!stillHoldingSteering) {
      const t = e.touches[0];
      joystick.touchId = t.identifier;
      joystick.originX = t.clientX;
      joystick.originY = t.clientY;
      joystick.knobX = t.clientX;
      joystick.knobY = t.clientY;
      joystick.sprinting = false;
    } else if (e.touches.length < 2) {
      joystick.sprinting = false;
    }
  }
}

arenaCanvas.addEventListener('touchend', handleTouchEnd, { passive: true });
arenaCanvas.addEventListener('touchcancel', handleTouchEnd, { passive: true });

// Keyboard directional controls (WASD / Arrow keys) + Shift / Space sprint
window.addEventListener('keydown', (e) => {
  if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  const k = e.key.toLowerCase();
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'shift'].includes(k)) {
    keys.add(k);
    if (k !== ' ' && k !== 'shift') mouse.active = false;
  }
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.key.toLowerCase());
});

window.addEventListener('blur', () => {
  keys.clear();
  mouse.down = false;
  joystick.active = false;
  joystick.sprinting = false;
  mobileBtnSprint = false;
});

function computeInputAngle() {
  if (joystick.active) {
    return desiredAngle;
  }

  let kx = 0;
  let ky = 0;
  if (keys.has('w') || keys.has('arrowup')) ky -= 1;
  if (keys.has('s') || keys.has('arrowdown')) ky += 1;
  if (keys.has('a') || keys.has('arrowleft')) kx -= 1;
  if (keys.has('d') || keys.has('arrowright')) kx += 1;

  if (kx !== 0 || ky !== 0) {
    desiredAngle = Math.atan2(ky, kx);
    return desiredAngle;
  }

  if (mouse.active) {
    const dx = mouse.x - window.innerWidth / 2;
    const dy = mouse.y - window.innerHeight / 2;
    if (Math.hypot(dx, dy) > 8) {
      desiredAngle = Math.atan2(dy, dx);
    }
  }
  return desiredAngle;
}

function isBoostPressed() {
  return mouse.down || keys.has('shift') || keys.has(' ') || joystick.sprinting || mobileBtnSprint;
}

function setImgWithFallback(imgEl, rawUrl, username, displayName) {
  const fallback = getFallbackAvatarDataUrl(username, displayName);
  if (!rawUrl) {
    imgEl.src = fallback;
    return;
  }
  imgEl.onerror = () => {
    imgEl.onerror = null;
    imgEl.src = fallback;
  };
  imgEl.src = resolveAvatarSrc(rawUrl);
}

// ---------- WebSocket Connection ----------
function connectWebSocket() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener('open', () => {
    reconnectBanner.classList.add('hidden');
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }

    if (msg.type === 'welcome') {
      myId = msg.id;
      arenaRadius = msg.arenaRadius;
      camera.targetZoom = msg.specs.cameraZoom;
      hudLength.textContent = String(msg.specs.segmentCount * 10);
      joinOverlay.classList.add('hidden');
      deathOverlay.classList.add('hidden');
      hud.classList.remove('hidden');
    } else if (msg.type === 'died') {
      myId = null;
      deathCameraHoldUntil = performance.now() + 2500;
      renderer.spawnDeathBurst(msg.deathX, msg.deathY, msg.color);
      showDeathOverlay(msg);
    } else if (msg.type === 'state') {
      arenaRadius = msg.arenaRadius;
      syncInterpolatedSnakes(msg.snakes);
      if (msg.orbs) {
        syncFullOrbs(msg.orbs);
      } else {
        applyOrbDeltas(msg.orbAdd, msg.orbMove, msg.orbDel);
      }
      updateLeaderboard(msg.leaderboard, msg.totalCount);
    }
  });

  ws.addEventListener('close', () => {
    reconnectBanner.classList.remove('hidden');
    setTimeout(connectWebSocket, 1500);
  });
}

function syncInterpolatedSnakes(serverSnakes) {
  const seen = new Set();
  for (const s of serverSnakes) {
    seen.add(s.id);
    const existing = interpolatedSnakes.get(s.id);
    if (!existing) {
      interpolatedSnakes.set(s.id, {
        ...s,
        pts: [...s.pts],
        targetPts: s.pts,
      });
    } else {
      existing.r = s.r;
      existing.a = s.a;
      existing.b = s.b;
      existing.be = s.be;
      existing.m = s.m;
      existing.sp = s.sp;
      existing.zoom = s.zoom;
      while (existing.pts.length < s.pts.length) {
        const lastX = existing.pts[existing.pts.length - 2] ?? s.pts[0];
        const lastY = existing.pts[existing.pts.length - 1] ?? s.pts[1];
        existing.pts.push(lastX, lastY);
      }
      if (existing.pts.length > s.pts.length) {
        existing.pts.length = s.pts.length;
      }
      existing.targetPts = s.pts;
    }
  }
  for (const id of interpolatedSnakes.keys()) {
    if (!seen.has(id)) {
      interpolatedSnakes.delete(id);
    }
  }
}

function syncFullOrbs(serverOrbs) {
  interpolatedOrbs.clear();
  for (let i = 0; i < serverOrbs.length; i++) {
    const [id, x, y, r, c, loot, phase] = serverOrbs[i];
    interpolatedOrbs.set(id, { id, x, y, tx: x, ty: y, r, c, loot, phase });
  }
}

function applyOrbDeltas(adds, moves, dels) {
  if (dels) {
    for (let i = 0; i < dels.length; i++) {
      interpolatedOrbs.delete(dels[i]);
    }
  }
  if (adds) {
    for (let i = 0; i < adds.length; i++) {
      const [id, x, y, r, c, loot, phase] = adds[i];
      interpolatedOrbs.set(id, { id, x, y, tx: x, ty: y, r, c, loot, phase });
    }
  }
  if (moves) {
    for (let i = 0; i < moves.length; i++) {
      const [id, x, y] = moves[i];
      const ex = interpolatedOrbs.get(id);
      if (ex) {
        ex.tx = x;
        ex.ty = y;
      }
    }
  }
}

function showDeathOverlay(msg) {
  hoverTooltip.classList.add('hidden');
  const finalLen = msg.stats?.finalLength ?? 0;
  const secs = msg.stats?.timeAliveSec ?? 0;

  if (msg.reason === 'wall') {
    deathTitle.textContent = 'Hit the Arena Wall!';
    deathSub.textContent = 'Stay inside the glowing red boundary.';
    followKillerBtn.classList.add('hidden');
  } else if (msg.killer) {
    deathTitle.textContent = `Eliminated by @${msg.killer.username}`;
    deathSub.textContent = `${msg.killer.displayName} (${formatFollowers(msg.killer.followers)} followers) cut you off!`;
    followKillerBtn.href = `https://x.com/intent/follow?screen_name=${encodeURIComponent(msg.killer.username)}`;
    followKillerText.textContent = `Follow @${msg.killer.username} on 𝕏`;
    followKillerBtn.classList.remove('hidden');
  } else {
    deathTitle.textContent = 'You Were Eliminated!';
    deathSub.textContent = 'Jump back in and climb the leaderboard.';
    followKillerBtn.classList.add('hidden');
  }

  deathLength.textContent = String(finalLen);
  deathTime.textContent = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;

  const tweetText = msg.killer
    ? `I reached ${finalLen} length in SnakeX before @${msg.killer.username} cut me off! 🐍`
    : `I reached ${finalLen} length in SnakeX! 🐍`;
  postResultBtn.href = `https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}`;

  setTimeout(() => {
    if (!myId && joinOverlay.classList.contains('hidden')) {
      deathOverlay.classList.remove('hidden');
    }
  }, 650);
}

function joinArenaWithProfile(profile) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    setTimeout(() => joinArenaWithProfile(profile), 250);
    return;
  }
  ws.send(
    JSON.stringify({
      type: 'join',
      username: profile.username,
      displayName: profile.displayName,
      followers: profile.followers,
      avatar: profile.avatar,
      verified: profile.verified,
    })
  );
}

// ---------- Leaderboard Updates (Top 7, diffed so mobile DOM & images aren't rebuilt 3x/sec!) ----------
let lastLbRender = 0;
let lastLbKey = '';
function updateLeaderboard(entries, totalCount) {
  const now = performance.now();
  if (now - lastLbRender < 900) return;
  lastLbRender = now;

  const top7 = entries.slice(0, 7);
  onlineBadge.textContent = `${totalCount} live`;

  if (myId) {
    const idx = entries.findIndex((e) => e.id === myId);
    hudRank.textContent = idx >= 0 ? `#${idx + 1}` : `#${totalCount}`;
  }

  const key = top7.map((e) => `${e.id}:${e.m}`).join('|') + `|${myId}`;
  if (key === lastLbKey) return;
  lastLbKey = key;

  leaderboardList.innerHTML = '';
  top7.forEach((entry, idx) => {
    const li = document.createElement('li');
    li.className = `lb-item${entry.id === myId ? ' is-me' : ''}`;

    const rank = document.createElement('span');
    rank.className = 'lb-rank';
    rank.textContent = String(idx + 1);

    const img = document.createElement('img');
    img.className = 'lb-avatar';
    setImgWithFallback(img, entry.av, entry.u, entry.dn);

    const handle = document.createElement('span');
    handle.className = 'lb-handle';
    handle.textContent = `@${entry.u}`;

    const count = document.createElement('span');
    count.className = 'lb-followers';
    count.textContent = String(entry.m ?? formatFollowers(entry.f));

    li.append(rank, img, handle, count);
    leaderboardList.appendChild(li);
  });
}

// ---------- Hover Detection ----------
function screenToWorld(sx, sy) {
  return {
    x: (sx - window.innerWidth / 2) / camera.zoom + camera.x,
    y: (sy - window.innerHeight / 2) / camera.zoom + camera.y,
  };
}

function updateHoverTooltip(snakes) {
  if (!joinOverlay.classList.contains('hidden') || !deathOverlay.classList.contains('hidden')) {
    hoveredSnakeId = null;
    hoverTooltip.classList.add('hidden');
    return;
  }

  const world = screenToWorld(mouse.x, mouse.y);
  let hit = null;
  let bestDist = Infinity;

  for (const s of snakes) {
    const pts = s.pts;
    const hitRadius = s.r * 1.45 + 10;
    for (let i = 0; i < pts.length; i += 4) {
      const d = Math.hypot(world.x - pts[i], world.y - pts[i + 1]);
      if (d < hitRadius && d < bestDist) {
        bestDist = d;
        hit = s;
      }
    }
  }

  if (hit) {
    if (hoveredSnakeId !== hit.id) {
      hoveredSnakeId = hit.id;
      setImgWithFallback(tooltipAvatar, hit.av, hit.u, hit.dn);
      tooltipAvatar.style.borderColor = hit.pal.primary;
      tooltipDisplayName.textContent = hit.dn;
      tooltipHandle.textContent = `@${hit.u}`;
      tooltipVerified.classList.toggle('hidden', !hit.v);
      tooltipFollowers.textContent = Number(hit.f).toLocaleString();
      tooltipTier.textContent = hit.tier.label;
      tooltipTier.style.color = hit.tier.color;
    }
    const clampedX = Math.min(window.innerWidth - 250, Math.max(12, mouse.x));
    const clampedY = Math.min(window.innerHeight - 90, Math.max(70, mouse.y));
    hoverTooltip.style.left = `${clampedX}px`;
    hoverTooltip.style.top = `${clampedY}px`;
    hoverTooltip.classList.remove('hidden');
  } else {
    hoveredSnakeId = null;
    hoverTooltip.classList.add('hidden');
  }
}

// ---------- Main 60fps Animation Loop ----------
let lastFrame = performance.now();

function frame(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  const lerpAlpha = Math.min(1, dt * 18);
  const snakesArr = [];
  for (const s of interpolatedSnakes.values()) {
    const cur = s.pts;
    const tgt = s.targetPts;
    for (let i = 0; i < cur.length; i++) {
      cur[i] += (tgt[i] - cur[i]) * lerpAlpha;
    }
    snakesArr.push(s);
  }

  const orbLerp = Math.min(1, dt * 16);
  const orbsArr = [];
  for (const o of interpolatedOrbs.values()) {
    o.x += (o.tx - o.x) * orbLerp;
    o.y += (o.ty - o.y) * orbLerp;
    orbsArr.push(o);
  }

  const me = myId ? interpolatedSnakes.get(myId) : null;
  if (me) {
    camera.x += (me.pts[0] - camera.x) * Math.min(1, dt * 10);
    camera.y += (me.pts[1] - camera.y) * Math.min(1, dt * 10);
    camera.targetZoom = me.zoom || 0.9;
    camera.zoom += (camera.targetZoom - camera.zoom) * Math.min(1, dt * 3);

    if (typeof me.m === 'number') hudLength.textContent = String(me.m);

    if (ws && ws.readyState === WebSocket.OPEN && now - lastInputSent > 38) {
      lastInputSent = now;
      ws.send(
        JSON.stringify({
          type: 'input',
          angle: computeInputAngle(),
          boost: isBoostPressed(),
        })
      );
    }
  } else if (now > deathCameraHoldUntil) {
    const t = now * 0.00018;
    camera.x = Math.cos(t) * 420;
    camera.y = Math.sin(t) * 420;
    camera.zoom = 0.72;
  }

  updateHoverTooltip(snakesArr);

  renderer.render({
    snakes: snakesArr,
    orbs: orbsArr,
    myId,
    hoveredId: hoveredSnakeId,
    camera,
    arenaRadius,
    dt,
    timeSec: now * 0.001,
    joystick,
  });

  requestAnimationFrame(frame);
}

// ---------- Join Modal & Live Size Preview ----------
let previewTimer = null;
let latestPreviewState = null;

async function refreshSizePreview() {
  const followers = Math.max(0, Number(inputFollowers.value) || 0);
  const username = parseXHandle(inputUsername.value);
  const displayName = inputDisplayName.value.trim() || username;
  const avatarUrl = getAutoXAvatarUrl(username);

  if (previewHandle) previewHandle.textContent = `@${username}`;

  try {
    const res = await fetch(
      `/api/preview-size?followers=${encodeURIComponent(followers)}&username=${encodeURIComponent(username)}`
    );
    const specs = await res.json();
    previewTier.textContent = specs.tier.label;
    previewTier.style.color = specs.tier.color;
    previewThickness.textContent = `Thickness: ${Math.round(specs.radius * 2)}px`;
    previewLength.textContent = `Length: ${specs.segmentCount} segs (${specs.totalLengthPx}px)`;
    latestPreviewState = { specs, username, displayName, avatarUrl };
    drawPreviewSnake(specs, username, displayName, avatarUrl);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (latestPreviewState && latestPreviewState.username === username) {
        drawPreviewSnake(specs, username, displayName, avatarUrl, img);
      }
    };
    img.src = resolveAvatarSrc(avatarUrl);
  } catch {
    // Ignore transient preview errors
  }
}

function drawPreviewSnake(specs, username, displayName, avatarUrl, loadedImg = null) {
  const ctx = previewCanvas.getContext('2d');
  const w = previewCanvas.width;
  const h = previewCanvas.height;
  ctx.clearRect(0, 0, w, h);

  const r = Math.min(24, Math.max(8, specs.radius * 0.54));
  const segCount = Math.min(36, Math.max(8, Math.round(specs.segmentCount * 0.24)));
  const spacing = Math.min(10, (w - 90) / segCount);
  const headX = w - 42;
  const cy = h / 2;

  for (let i = segCount - 1; i >= 1; i--) {
    const x = headX - i * spacing;
    const y = cy + Math.sin(i * 0.55) * 8;
    const taper = i / segCount > 0.7 ? 1 - ((i / segCount - 0.7) / 0.3) * 0.5 : 1;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(3, r * taper), 0, Math.PI * 2);
    ctx.fillStyle = i % 2 === 0 ? specs.palette.primary : specs.palette.secondary;
    ctx.fill();
  }

  const headR = r * 1.22;
  const drawable = loadedImg || getSnakeAvatarDrawable(avatarUrl, username, displayName);
  ctx.save();
  ctx.beginPath();
  ctx.arc(headX, cy, headR, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(drawable, headX - headR, cy - headR, headR * 2, headR * 2);
  ctx.restore();

  ctx.beginPath();
  ctx.arc(headX, cy, headR, 0, Math.PI * 2);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.stroke();
}

inputFollowers.addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshSizePreview, 80);
});
inputUsername.addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshSizePreview, 160);
});
inputDisplayName.addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshSizePreview, 160);
});

demoForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  lookupNotice.classList.add('hidden');
  const username = parseXHandle(inputUsername.value);

  if (anyApiEnabled) {
    enterArenaBtn.disabled = true;
    enterArenaBtn.textContent = `Fetching @${username}...`;
    try {
      const res = await fetch('/api/lookup-x', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: username }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not fetch X profile.');
      }
      currentUser = data.user;
      joinArenaWithProfile(data.user);
    } catch (err) {
      lookupNotice.textContent = err.message;
      lookupNotice.classList.remove('hidden');
    } finally {
      enterArenaBtn.disabled = false;
      enterArenaBtn.textContent = 'Enter Arena';
    }
    return;
  }

  const payload = {
    username,
    displayName: inputDisplayName.value.trim() || username,
    followers: Math.max(0, Math.floor(Number(inputFollowers.value) || 0)),
    avatar: getAutoXAvatarUrl(username),
  };

  const res = await fetch('/auth/demo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (data.ok) {
    currentUser = data.user;
    joinArenaWithProfile(data.user);
  }
});

playAgainBtn.addEventListener('click', () => {
  deathOverlay.classList.add('hidden');
  if (currentUser) {
    joinArenaWithProfile(currentUser);
  } else {
    joinOverlay.classList.remove('hidden');
  }
});

deathSwitchBtn.addEventListener('click', () => {
  deathOverlay.classList.add('hidden');
  hud.classList.add('hidden');
  joinOverlay.classList.remove('hidden');
});

// ---------- Bootstrap ----------
async function init() {
  connectWebSocket();
  requestAnimationFrame(frame);

  try {
    const cfg = await (await fetch('/api/config')).json();
    anyApiEnabled = Boolean(cfg.anyApiConfigured);
    if (anyApiEnabled) {
      // Hide manual follower input — real followers are fetched automatically on submit (cached 24h)
      manualFieldsGrid.classList.add('hidden');
      inputFollowers.required = false;
      sizePreviewBox.classList.add('hidden');
    }
  } catch {
    // Fallback to manual mode
  }

  if (!anyApiEnabled) {
    refreshSizePreview();
  }
}

init();
