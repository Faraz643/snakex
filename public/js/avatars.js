// Avatar loader with CORS-safe proxy and crisp monogram fallback

const avatarImageCache = new Map(); // key -> { img, loaded, failed }
const fallbackCanvasCache = new Map(); // username -> HTMLCanvasElement

const AVATAR_GRADIENTS = [
  ['#00E5FF', '#2979FF'],
  ['#FF5E7E', '#FF2A5F'],
  ['#69F0AE', '#00BFA5'],
  ['#B388FF', '#651FFF'],
  ['#FFB74D', '#FF6D00'],
  ['#FF80AB', '#D500F9'],
  ['#40C4FF', '#00B0FF'],
  ['#FFD740', '#FF9100'],
];

function hashStr(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = (h * 33) ^ str.charCodeAt(i);
  }
  return Math.abs(h);
}

export function getFallbackAvatarCanvas(username = 'X', displayName = '') {
  const key = `${username}|${displayName}`;
  if (fallbackCanvasCache.has(key)) return fallbackCanvasCache.get(key);

  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');

  const [c1, c2] = AVATAR_GRADIENTS[hashStr(username.toLowerCase()) % AVATAR_GRADIENTS.length];
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, c1);
  grad.addColorStop(1, c2);

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle glossy top highlight
  const shine = ctx.createRadialGradient(size * 0.3, size * 0.25, 4, size * 0.3, size * 0.25, size * 0.75);
  shine.addColorStop(0, 'rgba(255,255,255,0.35)');
  shine.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = shine;
  ctx.fillRect(0, 0, size, size);

  // Crisp initials
  const label = (displayName || username || 'X').replace(/^@/, '').trim();
  const parts = label.split(/[\s_]+/).filter(Boolean);
  const initials = parts.length >= 2
    ? (parts[0][0] + parts[1][0]).toUpperCase()
    : label.slice(0, 2).toUpperCase();

  ctx.fillStyle = '#090d1a';
  ctx.font = '800 48px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials, size / 2, size / 2 + 2);

  fallbackCanvasCache.set(key, c);
  return c;
}

export function getFallbackAvatarDataUrl(username, displayName) {
  return getFallbackAvatarCanvas(username, displayName).toDataURL('image/png');
}

export function resolveAvatarSrc(rawUrl) {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('/')) return rawUrl;
  // Route remote X / unavatar URLs through same-origin proxy for CORS-safe Canvas drawing
  return `/api/avatar-proxy?url=${encodeURIComponent(rawUrl)}`;
}

/**
 * Returns an HTMLImageElement or HTMLCanvasElement ready to draw on 2D canvas.
 */
export function getSnakeAvatarDrawable(rawUrl, username, displayName) {
  if (!rawUrl) {
    return getFallbackAvatarCanvas(username, displayName);
  }

  let entry = avatarImageCache.get(rawUrl);
  if (!entry) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    entry = { img, loaded: false, failed: false };
    avatarImageCache.set(rawUrl, entry);

    img.onload = () => {
      entry.loaded = true;
    };
    img.onerror = () => {
      entry.failed = true;
    };
    img.src = resolveAvatarSrc(rawUrl);
  }

  if (entry.loaded && !entry.failed && entry.img.naturalWidth > 0) {
    return entry.img;
  }
  return getFallbackAvatarCanvas(username, displayName);
}
