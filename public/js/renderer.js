import { getCircularAvatarSprite } from './avatars.js';

export function formatFollowers(n) {
  const num = Math.max(0, Number(n) || 0);
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.floor(num));
}

export class ArenaRenderer {
  constructor(canvas, minimapCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas.getContext('2d');
    this.isMobile = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    this.dpr = 1;
    this.particles = [];
    this.hexPattern = null;
    this.orbSprites = new Map(); // color -> offscreen glowing orb canvas
    this.labelSprites = new Map(); // handle|size -> offscreen @username canvas
    this.frameCount = 0;

    this.resize();
    this.buildHexPattern();
  }

  getOrbSprite(color) {
    let sprite = this.orbSprites.get(color);
    if (sprite) return sprite;
    const size = 48;
    const half = size / 2;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');

    // Outer halo
    const grad = g.createRadialGradient(half, half, 2, half, half, half);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.28, color);
    grad.addColorStop(0.55, color + '55');
    grad.addColorStop(1, color + '00');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(half, half, half, 0, Math.PI * 2);
    g.fill();

    this.orbSprites.set(color, c);
    return c;
  }

  getLabelSprite(handleText, fontSize) {
    const key = `${handleText}|${fontSize}`;
    let sprite = this.labelSprites.get(key);
    if (sprite) return sprite;

    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    const font = `800 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
    g.font = font;
    const textW = Math.ceil(g.measureText(handleText).width);
    const pad = Math.ceil(fontSize * 0.5);
    c.width = textW + pad * 2;
    c.height = Math.ceil(fontSize * 1.6);

    g.font = font;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = Math.max(2.6, fontSize * 0.26);
    g.strokeStyle = 'rgba(9, 13, 26, 0.9)';
    g.lineJoin = 'round';
    g.strokeText(handleText, c.width / 2, c.height / 2);
    g.fillStyle = '#ffffff';
    g.fillText(handleText, c.width / 2, c.height / 2);

    this.labelSprites.set(key, c);
    return c;
  }

  resize() {
    this.isMobile = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    // Cap mobile DPR to 1.0 for locked 60fps fill-rate on phone GPUs
    this.dpr = this.isMobile ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  buildHexPattern() {
    // Crisp subtle hexagonal tile inspired by Slither.io's iconic arena floor
    const r = 46;
    const dx = r * 1.5;
    const dy = r * Math.sqrt(3);
    const tile = document.createElement('canvas');
    tile.width = Math.ceil(dx * 2);
    tile.height = Math.ceil(dy);
    const tctx = tile.getContext('2d');

    tctx.fillStyle = '#0d1428';
    tctx.fillRect(0, 0, tile.width, tile.height);

    const drawHex = (cx, cy) => {
      tctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i;
        const x = cx + (r - 3) * Math.cos(ang);
        const y = cy + (r - 3) * Math.sin(ang);
        if (i === 0) tctx.moveTo(x, y);
        else tctx.lineTo(x, y);
      }
      tctx.closePath();
      tctx.fillStyle = '#111a33';
      tctx.fill();
      tctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      tctx.lineWidth = 1.5;
      tctx.stroke();
    };

    drawHex(0, 0);
    drawHex(dx, dy / 2);
    drawHex(dx * 2, 0);
    drawHex(0, dy);
    drawHex(dx * 2, dy);

    this.hexPattern = this.ctx.createPattern(tile, 'repeat');
  }

  spawnBoostParticle(snake) {
    if (this.particles.length > 160) return;
    const tailIdx = Math.min(snake.pts.length - 2, Math.max(2, Math.floor(snake.pts.length * 0.2)));
    const x = snake.pts[tailIdx];
    const y = snake.pts[tailIdx + 1];
    this.particles.push({
      x: x + (Math.random() - 0.5) * snake.r * 0.9,
      y: y + (Math.random() - 0.5) * snake.r * 0.9,
      vx: (Math.random() - 0.5) * 30,
      vy: (Math.random() - 0.5) * 30,
      r: 2.5 + Math.random() * 3.5,
      color: snake.pal.primary,
      life: 1,
    });
  }

  spawnDeathBurst(x, y, color = '#00E5FF') {
    for (let i = 0; i < 36; i++) {
      const ang = (Math.PI * 2 * i) / 36 + Math.random() * 0.2;
      const spd = 60 + Math.random() * 210;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 4 + Math.random() * 6,
        color,
        life: 1.2,
      });
    }
  }

  render({ snakes, orbs = [], myId, hoveredId, camera, arenaRadius, dt, timeSec = 0, joystick = null }) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    // Clear with deep void outside arena
    ctx.fillStyle = '#070b17';
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(camera.zoom, camera.zoom);
    ctx.translate(-camera.x, -camera.y);

    const viewHalfW = w / (2 * camera.zoom) + 120;
    const viewHalfH = h / (2 * camera.zoom) + 120;

    // 1. Arena floor clipped to circle
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, arenaRadius, 0, Math.PI * 2);
    ctx.clip();

    if (this.hexPattern) {
      ctx.fillStyle = this.hexPattern;
      ctx.fillRect(
        camera.x - viewHalfW,
        camera.y - viewHalfH,
        viewHalfW * 2,
        viewHalfH * 2
      );
    }

    // Subtle concentric arena rings to convey spatial scale
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.06)';
    ctx.lineWidth = 2;
    for (let ring = 600; ring < arenaRadius; ring += 600) {
      ctx.beginPath();
      ctx.arc(0, 0, ring, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Glowing arena boundary wall (fast layered stroke instead of slow shadowBlur on mobile)
    ctx.beginPath();
    ctx.arc(0, 0, arenaRadius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 94, 126, 0.28)';
    ctx.lineWidth = 26;
    ctx.stroke();
    ctx.strokeStyle = '#ff5e7e';
    ctx.lineWidth = 8;
    ctx.stroke();

    // 1.5. Glowing Slither.io Food & Death-Loot Orbs (pre-rendered sprites = 10x faster on mobile!)
    const minX = camera.x - viewHalfW;
    const maxX = camera.x + viewHalfW;
    const minY = camera.y - viewHalfH;
    const maxY = camera.y + viewHalfH;

    for (let i = 0; i < orbs.length; i++) {
      const o = orbs[i];
      if (o.x < minX || o.x > maxX || o.y < minY || o.y > maxY) continue;
      const pulse = 1 + Math.sin(timeSec * 3.8 + o.phase) * 0.14;
      const drawR = o.r * 2.2 * pulse;
      const sprite = this.getOrbSprite(o.c);
      ctx.drawImage(sprite, o.x - drawR, o.y - drawR, drawR * 2, drawR * 2);
    }

    // 2. Boost sparkle particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt * 2.1;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      ctx.globalAlpha = p.life * 0.65;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 3. Draw snakes (smaller snakes underneath larger titans so giant snakes feel monumental,
    //    with your own snake drawn near top for clarity)
    const sorted = [...snakes].sort((a, b) => {
      if (a.id === myId) return 1;
      if (b.id === myId) return -1;
      return a.r - b.r;
    });

    const mySnake = snakes.find((s) => s.id === myId) || null;

    for (const snake of sorted) {
      if (snake.b && Math.random() < 0.55) {
        this.spawnBoostParticle(snake);
      }
      this.drawSnake(ctx, snake, snake.id === myId, snake.id === hoveredId, { minX, maxX, minY, maxY });
    }

    ctx.restore();

    // Mobile virtual joystick indicator (screen-space, ultra-crisp)
    if (joystick && joystick.active) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(joystick.originX, joystick.originY, 44, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.45)';
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(joystick.knobX, joystick.knobY, 18, 0, Math.PI * 2);
      ctx.fillStyle = joystick.sprinting ? 'rgba(255, 94, 126, 0.85)' : 'rgba(0, 229, 255, 0.75)';
      ctx.fill();
      ctx.restore();
    }

    // 5. Render Circular Minimap (throttled to ~10fps on mobile to save GPU)
    this.frameCount++;
    if (!this.isMobile || this.frameCount % 6 === 0) {
      this.renderMinimap(snakes, myId, arenaRadius);
    }
  }

  drawSnake(ctx, snake, isMe, isHovered, bounds = null) {
    const pts = snake.pts;
    const count = pts.length / 2;
    if (count < 2) return;

    const r = snake.r;
    const pal = snake.pal;
    const avatarSprite = getCircularAvatarSprite(snake.av, snake.u, snake.dn);

    // Soft outer glow when boosting or hovered
    if (snake.b || isHovered) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 1; i < count; i++) {
        ctx.lineTo(pts[i * 2], pts[i * 2 + 1]);
      }
      ctx.strokeStyle = pal.glow;
      ctx.lineWidth = r * 2.35;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Draw base body segments from tail to neck (viewport-culled for 60fps on mobile)
    const pad = r * 2.5;
    for (let i = count - 1; i >= 1; i--) {
      const x = pts[i * 2];
      const y = pts[i * 2 + 1];
      if (bounds && (x < bounds.minX - pad || x > bounds.maxX + pad || y < bounds.minY - pad || y > bounds.maxY + pad)) {
        continue;
      }

      const tailRatio = i / (count - 1);
      const taper = tailRatio > 0.78 ? 1 - ((tailRatio - 0.78) / 0.22) * 0.5 : 1;
      const segR = Math.max(4, r * taper);

      const band = Math.sin(i * 0.48) * 0.5 + 0.5;
      ctx.fillStyle = band > 0.5 ? pal.primary : pal.secondary;

      ctx.beginPath();
      ctx.arc(x, y, segR, 0, Math.PI * 2);
      ctx.fill();

      if (!this.isMobile && i % 2 === 0) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
        ctx.beginPath();
        ctx.arc(x - segR * 0.22, y - segR * 0.25, segR * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Repeating Profile Pic medallions + pre-rendered @username sprites along the body
    // ZERO ctx.clip() and ZERO ctx.strokeText() calls per frame!
    const handleText = `@${snake.u}`;
    const fontSize = Math.max(9, Math.min(18, Math.round(r * 0.62)));
    const labelSprite = this.getLabelSprite(handleText, fontSize);
    const avatarStep = Math.max(8, Math.round(9 + Math.min(6, handleText.length * 0.35)));
    const textOffset = Math.floor(avatarStep / 2);
    const maxBodyIdx = Math.floor(count * 0.9);

    for (let i = maxBodyIdx; i >= 4; i--) {
      const x = pts[i * 2];
      const y = pts[i * 2 + 1];

      if (bounds && (x < bounds.minX - pad || x > bounds.maxX + pad || y < bounds.minY - pad || y > bounds.maxY + pad)) {
        continue;
      }

      const tailRatio = i / (count - 1);
      const taper = tailRatio > 0.78 ? 1 - ((tailRatio - 0.78) / 0.22) * 0.5 : 1;
      const segR = Math.max(5, r * taper);

      const mod = (i - 4) % avatarStep;
      if (mod === 0) {
        const picR = segR * 0.9;
        ctx.drawImage(avatarSprite, x - picR, y - picR, picR * 2, picR * 2);
      } else if (mod === textOffset && segR >= 10) {
        const prevIdx = Math.max(0, i - 2);
        const nextIdx = Math.min(count - 1, i + 2);
        let tangent = Math.atan2(
          pts[prevIdx * 2 + 1] - pts[nextIdx * 2 + 1],
          pts[prevIdx * 2] - pts[nextIdx * 2]
        );
        if (tangent > Math.PI / 2 || tangent < -Math.PI / 2) {
          tangent += Math.PI;
        }

        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(tangent);
        ctx.drawImage(labelSprite, -labelSprite.width / 2, -labelSprite.height / 2);
        ctx.restore();
      }
    }

    // Draw Snake Head = Pre-clipped Circular X Profile Picture!
    const hx = pts[0];
    const hy = pts[1];
    const headR = r * 1.18;

    // Directional nose chevron
    const noseDist = headR + 6;
    const nx = hx + Math.cos(snake.a) * noseDist;
    const ny = hy + Math.sin(snake.a) * noseDist;
    ctx.save();
    ctx.translate(nx, ny);
    ctx.rotate(snake.a);
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.moveTo(7, 0);
    ctx.lineTo(-4, -6);
    ctx.lineTo(-4, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Fast layered glow ring behind head (no shadowBlur!)
    ctx.beginPath();
    ctx.arc(hx, hy, headR + (snake.b ? 11 : 6), 0, Math.PI * 2);
    ctx.fillStyle = pal.glow;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(hx, hy, headR + 3, 0, Math.PI * 2);
    ctx.fillStyle = isHovered ? '#ffffff' : pal.primary;
    ctx.fill();

    ctx.drawImage(avatarSprite, hx - headR, hy - headR, headR * 2, headR * 2);

    // Crisp rim stroke around avatar
    ctx.beginPath();
    ctx.arc(hx, hy, headR, 0, Math.PI * 2);
    ctx.strokeStyle = isMe ? '#ffffff' : pal.accent;
    ctx.lineWidth = Math.max(2, r * 0.11);
    ctx.stroke();

    // Spawn-protection shield ring (brief 2.2s grace period on join/respawn)
    if (snake.sp) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(hx, hy, headR + 10, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.75)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([6, 6]);
      ctx.stroke();
      ctx.restore();
    }

    // Verified blue checkmark badge on the rim of verified X accounts
    if (snake.v) {
      const bx = hx + headR * 0.72;
      const by = hy + headR * 0.72;
      const br = Math.max(7, Math.min(13, headR * 0.28));
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fillStyle = '#1d9bf0';
      ctx.fill();
      ctx.strokeStyle = '#0b1020';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = `800 ${Math.round(br * 1.25)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('✓', bx, by + 0.5);
    }
  }

  drawNameplate(ctx, snake, alpha, isMe, isHovered) {
    const hx = snake.pts[0];
    const hy = snake.pts[1];
    const headR = snake.r * 1.18;

    const handleText = `@${snake.u}`;
    const followersText = `${formatFollowers(snake.f)} followers`;

    ctx.save();
    ctx.globalAlpha = alpha;

    ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
    const handleW = ctx.measureText(handleText).width;
    ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
    const subW = ctx.measureText(followersText).width;

    const padX = 10;
    const pillW = Math.max(handleW, subW) + padX * 2;
    const pillH = 36;
    const px = hx - pillW / 2;
    const py = hy - headR - pillH - 12;

    // Rounded pill background
    ctx.fillStyle = isHovered ? 'rgba(15, 23, 42, 0.94)' : 'rgba(10, 15, 30, 0.78)';
    ctx.strokeStyle = isMe
      ? '#00e5ff'
      : isHovered
      ? '#ffffff'
      : 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = isHovered || isMe ? 1.6 : 1;

    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 10);
    ctx.fill();
    ctx.stroke();

    // Handle
    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(handleText, hx, py + 12);

    // Follower count
    ctx.fillStyle = snake.pal.primary;
    ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(followersText, hx, py + 26);

    ctx.restore();
  }

  renderMinimap(snakes, myId, arenaRadius) {
    const ctx = this.minimapCtx;
    const size = this.minimapCanvas.width;
    const half = size / 2;
    const mapR = half - 6;

    ctx.clearRect(0, 0, size, size);

    // Arena disc
    ctx.beginPath();
    ctx.arc(half, half, mapR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 16, 34, 0.9)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 94, 126, 0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Subtle crosshair
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(half - mapR, half);
    ctx.lineTo(half + mapR, half);
    ctx.moveTo(half, half - mapR);
    ctx.lineTo(half, half + mapR);
    ctx.stroke();

    for (const s of snakes) {
      const mx = half + (s.pts[0] / arenaRadius) * mapR;
      const my = half + (s.pts[1] / arenaRadius) * mapR;
      const dotR = Math.max(2.2, Math.min(6.5, s.r * 0.13));

      ctx.beginPath();
      ctx.arc(mx, my, dotR, 0, Math.PI * 2);
      ctx.fillStyle = s.id === myId ? '#ffffff' : s.pal.primary;
      ctx.fill();

      if (s.id === myId) {
        ctx.beginPath();
        ctx.arc(mx, my, dotR + 3, 0, Math.PI * 2);
        ctx.strokeStyle = '#00e5ff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }
  }
}
