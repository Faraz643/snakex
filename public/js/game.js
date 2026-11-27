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
const playGuestBtn = document.getElementById('playGuestBtn');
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
const deathGuestBtn = document.getElementById('deathGuestBtn');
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

// Game state — True Slither.io Snapshot Interpolation (zero rubber-banding, zero teleports!)
const renderer = new ArenaRenderer(arenaCanvas, minimapCanvas);
let ws = null;
let myId = null;
let mySpecs = null;
let pendingJoinProfile = null;
let arenaRadius = 2500;
let currentUser = null;
const INTERP_DELAY_MS = 75; // ~2.2 server ticks buffer — absorbs mobile 4G jitter completely
const snapshotBuffer = []; // [{ recvTime, snakes: Map<id, snake> }]
let interpolatedOrbs = new Map();
let hoveredSnakeId = null;
let deathCameraHoldUntil = 0;

function normalizeAngle(angle) {
  while (angle > Math.PI) angle -= Math.PI * 2;
  while (angle < -Math.PI) angle += Math.PI * 2;
  return angle;
}

function lerpAngle(a, b, t) {
  return normalizeAngle(a + normalizeAngle(b - a) * t);
}

// Camera
const camera = { x: 0, y: 0, zoom: 0.9, targetZoom: 0.9 };

// Controls state (Instant Desktop Mouse/Keys + Instant Slither.io Mobile Direct-Touch Steering)
const mouse = { x: window.innerWidth / 2, y: window.innerHeight / 2, active: false, down: false };
const keys = new Set();
let desiredAngle = 0;
let lastInputSent = 0;
let lastSentAngle = null;
let lastSentBoost = null;
let lastTouchTimestamp = 0;

// Mobile touch state (tap/drag anywhere steers instantly toward finger relative to screen center!)
let touchActive = false;
let touchSprinting = false;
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
  if (e.button === 0) {
    mouse.down = true;
    sendInputNow();
  }
});

window.addEventListener('mouseup', () => {
  if (mouse.down) {
    mouse.down = false;
    sendInputNow();
  }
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
      sendInputNow();
    },
    { passive: false }
  );
  const stopBtnSprint = (e) => {
    e.preventDefault();
    mobileBtnSprint = false;
    mobileBoostBtn.classList.remove('active');
    sendInputNow();
  };
  mobileBoostBtn.addEventListener('touchend', stopBtnSprint, { passive: false });
  mobileBoostBtn.addEventListener('touchcancel', stopBtnSprint, { passive: false });
}

function updateAngleFromScreenPoint(cx, cy) {
  const dx = cx - window.innerWidth / 2;
  const dy = cy - window.innerHeight / 2;
  if (dx * dx + dy * dy > 16) {
    desiredAngle = Math.atan2(dy, dx);
  }
}

// Instant Slither.io Mobile Touch: tap or drag ANYWHERE to steer directly toward your finger!
arenaCanvas.addEventListener(
  'touchstart',
  (e) => {
    e.preventDefault();
    lastTouchTimestamp = performance.now();
    touchActive = true;

    if (e.touches.length >= 2) {
      touchSprinting = true;
      sendInputNow();
      return;
    }

    const t = e.touches[0];
    if (t) updateAngleFromScreenPoint(t.clientX, t.clientY);

    // Double-tap & hold within 320ms activates sprint
    const now = performance.now();
    touchSprinting = now - lastTouchTapTime < 320;
    lastTouchTapTime = now;
    sendInputNow();
  },
  { passive: false }
);

arenaCanvas.addEventListener(
  'touchmove',
  (e) => {
    e.preventDefault();
    lastTouchTimestamp = performance.now();
    const t = e.touches[0];
    if (t) updateAngleFromScreenPoint(t.clientX, t.clientY);
  },
  { passive: false }
);

function handleTouchEnd(e) {
  lastTouchTimestamp = performance.now();
  if (e.touches.length === 0) {
    touchActive = false;
    touchSprinting = false;
    sendInputNow();
  } else if (e.touches.length < 2) {
    touchSprinting = false;
    sendInputNow();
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
    sendInputNow();
  }
});

window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (keys.delete(k)) {
    sendInputNow();
  }
});

window.addEventListener('blur', () => {
  keys.clear();
  mouse.down = false;
  touchActive = false;
  touchSprinting = false;
  mobileBtnSprint = false;
});

function computeInputAngle() {
  if (touchActive) {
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
    updateAngleFromScreenPoint(mouse.x, mouse.y);
  }
  return desiredAngle;
}

function isBoostPressed() {
  return mouse.down || keys.has('shift') || keys.has(' ') || touchSprinting || mobileBtnSprint;
}

function sendInputNow(force = false) {
  if (!myId || !ws || ws.readyState !== WebSocket.OPEN) return;
  const now = performance.now();
  const ang = computeInputAngle();
  const boost = isBoostPressed();
  const boostChanged = boost !== lastSentBoost;
  const angleChanged = lastSentAngle === null || Math.abs(normalizeAngle(ang - lastSentAngle)) > 0.025;

  if (!force && !boostChanged && now - lastInputSent < 28) return;
  if (!force && !boostChanged && !angleChanged && now - lastInputSent < 120) return;

  lastInputSent = now;
  lastSentAngle = ang;
  lastSentBoost = boost;
  ws.send(JSON.stringify({ type: 'input', angle: Number(ang.toFixed(3)), boost }));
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
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener('open', () => {
    reconnectBanner.classList.add('hidden');
    if (pendingJoinProfile) {
      const p = pendingJoinProfile;
      pendingJoinProfile = null;
      joinArenaWithProfile(p);
    }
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
      mySpecs = msg.specs;
      arenaRadius = msg.arenaRadius;
      camera.targetZoom = msg.specs.cameraZoom;
      if (typeof msg.x === 'number' && typeof msg.y === 'number') {
        camera.x = msg.x;
        camera.y = msg.y;
      }
      if (typeof msg.angle === 'number') {
        desiredAngle = msg.angle;
      }
      lastSentAngle = null;
      lastSentBoost = null;
      hudLength.textContent = String(msg.specs.segmentCount * 10);
      playAgainBtn.disabled = false;
      playAgainBtn.textContent = 'Play Again';
      joinOverlay.classList.add('hidden');
      deathOverlay.classList.add('hidden');
      hud.classList.remove('hidden');
    } else if (msg.type === 'died') {
      myId = null;
      mySpecs = null;
      deathCameraHoldUntil = performance.now() + 2500;
      renderer.spawnDeathBurst(msg.deathX, msg.deathY, msg.color);
      showDeathOverlay(msg);
    } else if (msg.type === 'state') {
      arenaRadius = msg.arenaRadius;
      pushServerSnapshot(msg.snakes);
      if (msg.orbs) {
        syncFullOrbs(msg.orbs);
      } else {
        applyOrbDeltas(msg.orbAdd, msg.orbMove, msg.orbDel);
      }
      updateLeaderboard(msg.leaderboard, msg.humanCount);
    }
  });

  ws.addEventListener('close', () => {
    reconnectBanner.classList.remove('hidden');
    setTimeout(connectWebSocket, 1200);
  });
}

function pushServerSnapshot(serverSnakes) {
  const recvTime = performance.now();
  const map = new Map();
  for (let i = 0; i < serverSnakes.length; i++) {
    map.set(serverSnakes[i].id, serverSnakes[i]);
  }
  snapshotBuffer.push({ recvTime, snakes: map });
  // Keep only the last 8 snapshots (~260ms)
  while (snapshotBuffer.length > 8) {
    snapshotBuffer.shift();
  }
}

/**
 * Computes silky-smooth interpolated snake positions at (now - INTERP_DELAY_MS).
 * Mathematically eliminates rubber-banding, freezing, and glitchy teleports!
 */
function buildInterpolatedSnakes(now) {
  if (snapshotBuffer.length === 0) return [];

  const renderTime = now - INTERP_DELAY_MS;
  let snapA = snapshotBuffer[0];
  let snapB = snapshotBuffer[snapshotBuffer.length - 1];

  for (let i = 0; i < snapshotBuffer.length - 1; i++) {
    if (snapshotBuffer[i].recvTime <= renderTime && snapshotBuffer[i + 1].recvTime >= renderTime) {
      snapA = snapshotBuffer[i];
      snapB = snapshotBuffer[i + 1];
      break;
    }
  }

  // If renderTime is slightly past the latest snapshot (brief packet delay), clamp t to [0, 1.25]
  const span = Math.max(1, snapB.recvTime - snapA.recvTime);
  const t = snapA === snapB ? 1 : Math.max(0, Math.min(1.25, (renderTime - snapA.recvTime) / span));

  const out = [];
  for (const [id, b] of snapB.snakes.entries()) {
    const a = snapA.snakes.get(id);
    if (!a) {
      out.push(b);
      continue;
    }

    const bPts = b.pts;
    const aPts = a.pts;
    const len = bPts.length;
    const pts = new Array(len);

    for (let i = 0; i < len; i += 2) {
      const ax = i < aPts.length ? aPts[i] : aPts[aPts.length - 2];
      const ay = i + 1 < aPts.length ? aPts[i + 1] : aPts[aPts.length - 1];
      pts[i] = ax + (bPts[i] - ax) * t;
      pts[i + 1] = ay + (bPts[i + 1] - ay) * t;
    }

    out.push({
      ...b,
      a: lerpAngle(a.a, b.a, Math.min(1, t)),
      r: a.r + (b.r - a.r) * Math.min(1, t),
      pts,
    });
  }
  return out;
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
    const killerIsGuestOrBot = Boolean(msg.killer.isBot || /^guest_/i.test(msg.killer.username));
    deathTitle.textContent = killerIsGuestOrBot
      ? `Eliminated by ${msg.killer.displayName}`
      : `Eliminated by @${msg.killer.username}`;
    deathSub.textContent = killerIsGuestOrBot
      ? `${msg.killer.displayName} cut you off!`
      : `${msg.killer.displayName} (${formatFollowers(msg.killer.followers)} followers) cut you off!`;
    if (killerIsGuestOrBot) {
      followKillerBtn.classList.add('hidden');
    } else {
      followKillerBtn.href = `https://x.com/intent/follow?screen_name=${encodeURIComponent(msg.killer.username)}`;
      followKillerText.textContent = `Follow @${msg.killer.username} on 𝕏`;
      followKillerBtn.classList.remove('hidden');
    }
  } else {
    deathTitle.textContent = 'You Were Eliminated!';
    deathSub.textContent = 'Jump back in and climb the leaderboard.';
    followKillerBtn.classList.add('hidden');
  }

  deathLength.textContent = String(finalLen);
  deathTime.textContent = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;

  const killerIsGuestOrBot = Boolean(msg.killer && (msg.killer.isBot || /^guest_/i.test(msg.killer.username)));
  const tweetText = msg.killer
    ? killerIsGuestOrBot
      ? `I reached ${finalLen} length in SlitherX! 🐍\nPlay now: https://slitherx.onrender.com/`
      : `I reached ${finalLen} length in SlitherX before @${msg.killer.username} cut me off! 🐍\nPlay now: https://slitherx.onrender.com/`
    : `I reached ${finalLen} length in SlitherX! 🐍\nPlay now: https://slitherx.onrender.com/`;
  postResultBtn.href = `https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}`;

  setTimeout(() => {
    if (!myId && joinOverlay.classList.contains('hidden')) {
      deathOverlay.classList.remove('hidden');
    }
  }, 650);
}

function joinArenaWithProfile(profile) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    pendingJoinProfile = profile;
    connectWebSocket();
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

const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

function updateHoverTooltip(snakes) {
  if (isTouchDevice || !joinOverlay.classList.contains('hidden') || !deathOverlay.classList.contains('hidden')) {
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

  const snakesArr = buildInterpolatedSnakes(now);

  const orbLerp = Math.min(1, dt * 18);
  const orbsArr = [];
  for (const o of interpolatedOrbs.values()) {
    o.x += (o.tx - o.x) * orbLerp;
    o.y += (o.ty - o.y) * orbLerp;
    orbsArr.push(o);
  }

  const me = myId ? snakesArr.find((s) => s.id === myId) : null;
  if (me) {
    // Silky camera lock on your interpolated snake head
    const camLerp = Math.min(1, dt * 18);
    camera.x += (me.pts[0] - camera.x) * camLerp;
    camera.y += (me.pts[1] - camera.y) * camLerp;

    // Scale zoom cleanly for smaller/mobile viewports so you always see a wide Slither.io arena view
    const minDim = Math.min(window.innerWidth, window.innerHeight);
    const viewportScale = Math.min(1.05, Math.max(0.62, minDim / 780));
    camera.targetZoom = (me.zoom || 0.9) * viewportScale;
    camera.zoom += (camera.targetZoom - camera.zoom) * Math.min(1, dt * 2.2);

    if (typeof me.m === 'number') hudLength.textContent = String(me.m);
    sendInputNow();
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

const LOCAL_CACHE_KEY = 'snakex_profiles_v1';
const LOCAL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function getLocalCachedProfile(handle) {
  try {
    const store = JSON.parse(localStorage.getItem(LOCAL_CACHE_KEY) || '{}');
    const entry = store[String(handle || '').toLowerCase()];
    if (entry && Date.now() - entry.ts < LOCAL_CACHE_TTL_MS && entry.user) {
      return entry.user;
    }
  } catch {
    // Ignore storage errors (private mode, etc.)
  }
  return null;
}

function saveLocalCachedProfile(user) {
  try {
    const store = JSON.parse(localStorage.getItem(LOCAL_CACHE_KEY) || '{}');
    store[String(user.username || '').toLowerCase()] = { user, ts: Date.now() };
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage errors
  }
}

demoForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  lookupNotice.classList.add('hidden');
  const username = parseXHandle(inputUsername.value);

  if (anyApiEnabled) {
    // Check browser localStorage cache first (instant 0ms join & $0 API cost even after Render sleeps!)
    const localUser = getLocalCachedProfile(username);
    if (localUser) {
      currentUser = localUser;
      joinArenaWithProfile(localUser);
      return;
    }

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
      saveLocalCachedProfile(data.user);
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

function joinAsGuest() {
  const num = Math.floor(100 + Math.random() * 900);
  const guest = {
    username: `guest_${num}`,
    displayName: `Guest ${num}`,
    followers: 50,
    avatar: '',
    verified: false,
    authProvider: 'guest',
  };
  currentUser = guest;
  joinArenaWithProfile(guest);
}

if (playGuestBtn) {
  playGuestBtn.addEventListener('click', () => {
    joinAsGuest();
  });
}

playAgainBtn.addEventListener('click', () => {
  if (currentUser) {
    playAgainBtn.disabled = true;
    playAgainBtn.textContent = 'Respawning...';
    joinArenaWithProfile(currentUser);
  } else {
    deathOverlay.classList.add('hidden');
    joinOverlay.classList.remove('hidden');
  }
});

if (deathGuestBtn) {
  deathGuestBtn.addEventListener('click', () => {
    deathGuestBtn.disabled = true;
    deathGuestBtn.textContent = 'Joining...';
    joinAsGuest();
    setTimeout(() => {
      deathGuestBtn.disabled = false;
      deathGuestBtn.textContent = 'Play as Guest';
    }, 1500);
  });
}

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
  } catch {
    anyApiEnabled = false;
  }

  if (!anyApiEnabled) {
    manualFieldsGrid.classList.remove('hidden');
    sizePreviewBox.classList.remove('hidden');
    inputFollowers.required = true;
    refreshSizePreview();
  }
}

init();
