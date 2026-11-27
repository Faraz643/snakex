// Follower-count to snake size & visual tier scaling
// Snakes NEVER grow or shrink during gameplay — size is fixed from X follower count on join.

const PALETTES = [
  { name: 'Electric Cyan', primary: '#00E5FF', secondary: '#0091EA', glow: 'rgba(0, 229, 255, 0.55)', accent: '#B8F7FF' },
  { name: 'Solar Coral', primary: '#FF5E7E', secondary: '#FF2A5F', glow: 'rgba(255, 94, 126, 0.55)', accent: '#FFD1DC' },
  { name: 'Hyper Lime', primary: '#69F0AE', secondary: '#00C853', glow: 'rgba(105, 240, 174, 0.55)', accent: '#CCFFE5' },
  { name: 'Neon Violet', primary: '#B388FF', secondary: '#7C4DFF', glow: 'rgba(179, 136, 255, 0.55)', accent: '#E8DDFF' },
  { name: 'Mango Pop', primary: '#FFB74D', secondary: '#FF6D00', glow: 'rgba(255, 183, 77, 0.55)', accent: '#FFE8C2' },
  { name: 'Bubblegum', primary: '#FF80AB', secondary: '#F50057', glow: 'rgba(255, 128, 171, 0.55)', accent: '#FFD6E5' },
  { name: 'Sky Pulse', primary: '#40C4FF', secondary: '#2962FF', glow: 'rgba(64, 196, 255, 0.55)', accent: '#D0F0FF' },
  { name: 'Golden Crown', primary: '#FFD740', secondary: '#FFAB00', glow: 'rgba(255, 215, 64, 0.6)', accent: '#FFF3C4' },
  { name: 'Mint Frost', primary: '#64FFDA', secondary: '#00BFA5', glow: 'rgba(100, 255, 218, 0.55)', accent: '#D4FFF4' },
  { name: 'Tangerine', primary: '#FF8A65', secondary: '#FF3D00', glow: 'rgba(255, 138, 101, 0.55)', accent: '#FFDDD2' },
];

function hashString(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function getPaletteForUsername(username = 'player') {
  const idx = hashString(String(username).toLowerCase()) % PALETTES.length;
  return PALETTES[idx];
}

function getSocialTier(followers) {
  const f = Math.max(0, Number(followers) || 0);
  if (f >= 10_000_000) return { label: 'Titan', color: '#FFD740' };
  if (f >= 1_000_000) return { label: 'Mega Star', color: '#FF5E7E' };
  if (f >= 100_000) return { label: 'Icon', color: '#B388FF' };
  if (f >= 10_000) return { label: 'Influencer', color: '#00E5FF' };
  if (f >= 1_000) return { label: 'Creator', color: '#69F0AE' };
  if (f >= 100) return { label: 'Rising', color: '#FFB74D' };
  return { label: 'Newcomer', color: '#94A3B8' };
}

/**
 * Computes fixed snake geometry from X follower count.
 * Uses a smooth log10 curve so 10 followers vs 10K vs 100M all look dramatically
 * different yet remain fun and playable in the same shared arena.
 */
function computeSnakeSpecs(followers, username = '') {
  const count = Math.max(0, Math.floor(Number(followers) || 0));
  // log10(count + 10) ranges from 1.0 (0 followers) to ~9.3 (200M followers)
  const logScore = Math.log10(count + 10) - 1; // 0.0 to ~8.3
  const normalized = Math.min(1, Math.max(0, logScore / 8.2));

  // Body radius (thickness): 13px (0 followers) up to 48px (150M+ followers)
  const radius = Math.round((13 + Math.pow(normalized, 1.15) * 35) * 10) / 10;

  // Segment count (length): 16 segments (tiny) up to 170 segments (colossal)
  const segmentCount = Math.round(16 + Math.pow(normalized, 1.25) * 154);

  // Spacing between consecutive segments proportional to radius for silky smooth overlap
  const segmentSpacing = Math.round(radius * 0.48 * 10) / 10;

  // Smooth, weighty Slither.io turning arc (never twitchy or instant-snapping)
  const baseSpeed = Math.round(230 - normalized * 30); // 230 -> 200 px/sec
  const boostSpeed = Math.round(baseSpeed * 1.6);
  const turnSpeed = Number((4.8 - normalized * 1.5).toFixed(2)); // 4.8 -> 3.3 rad/sec

  // Camera zoom subtly zooms out for huge snakes so the player sees their scale
  const cameraZoom = Number((1.12 - normalized * 0.42).toFixed(2)); // 1.12 -> 0.70

  const tier = getSocialTier(count);
  const palette = getPaletteForUsername(username);

  return {
    followers: count,
    radius,
    segmentCount,
    segmentSpacing,
    totalLengthPx: Math.round(segmentCount * segmentSpacing),
    baseSpeed,
    boostSpeed,
    turnSpeed,
    cameraZoom,
    tier,
    palette,
  };
}

function formatFollowers(n) {
  const num = Math.max(0, Number(n) || 0);
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.floor(num));
}

module.exports = {
  computeSnakeSpecs,
  formatFollowers,
  getPaletteForUsername,
  getSocialTier,
  PALETTES,
};
