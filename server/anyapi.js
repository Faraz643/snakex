const fs = require('fs');
const path = require('path');

const ANYAPI_BASE = 'https://api.getanyapi.com';
const CACHE_FILE = path.join(__dirname, '..', 'profile-cache.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours so respawns/refreshes cost $0

let cache = {};
try {
  if (fs.existsSync(CACHE_FILE)) {
    cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) || {};
  }
} catch {
  cache = {};
}

function saveCache() {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save profile cache:', err.message);
  }
}

let discoveredInputField = null;

async function getProfileInputField(apiKey) {
  if (discoveredInputField) return discoveredInputField;
  try {
    const resp = await fetch(`${ANYAPI_BASE}/v1/apis/twitter.profile`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (resp.ok) {
      const schema = await resp.json();
      const props =
        schema?.inputSchema?.properties ||
        schema?.input_schema?.properties ||
        schema?.schema?.input?.properties ||
        {};
      const keys = Object.keys(props);
      for (const candidate of ['handle', 'username', 'screen_name', 'user']) {
        if (keys.includes(candidate)) {
          discoveredInputField = candidate;
          return discoveredInputField;
        }
      }
      if (keys.length > 0) {
        discoveredInputField = keys[0];
        return discoveredInputField;
      }
    }
  } catch {
    // Fallback to 'handle'
  }
  discoveredInputField = 'handle';
  return discoveredInputField;
}

function extractProfileFields(raw, fallbackUsername) {
  // Unwrap AnyAPI /v1/run envelope: { result: { found, data: { handle, displayName, followers, avatarUrl, verified } } }
  // or { data: { found, data: { ... } } } or { found, data: { ... } }
  const envelope = raw?.result || raw?.output || raw;
  if (envelope && envelope.found === false) {
    throw new Error(`X account @${fallbackUsername} was not found (${envelope.reason || 'not_found'}).`);
  }

  const obj =
    envelope?.data?.data ||
    envelope?.data?.user ||
    envelope?.data?.profile ||
    envelope?.data ||
    raw?.data?.data ||
    raw?.data ||
    raw?.profile ||
    raw?.user ||
    raw ||
    {};

  const username =
    String(obj.handle || obj.screen_name || obj.username || fallbackUsername)
      .replace(/^@+/, '')
      .trim() || fallbackUsername;

  const displayName = String(obj.displayName || obj.name || obj.display_name || username).trim() || username;

  const rawFollowers =
    obj.followers ??
    obj.followers_count ??
    obj.followersCount ??
    obj.public_metrics?.followers_count ??
    obj.stats?.followers ??
    0;

  const followers = Math.max(0, Math.floor(Number(String(rawFollowers).replace(/,/g, '')) || 0));

  let avatar =
    obj.avatarUrl ||
    obj.avatar_url ||
    obj.profile_image_url_https ||
    obj.profile_image_url ||
    obj.avatar ||
    '';

  if (typeof avatar === 'string' && avatar.includes('_normal')) {
    avatar = avatar.replace('_normal', '_400x400');
  }
  if (!avatar) {
    avatar = `https://unavatar.io/x/${encodeURIComponent(username)}`;
  }

  const verified = Boolean(
    obj.verified ||
      obj.is_blue_verified ||
      obj.blue_verified ||
      obj.isVerified ||
      obj.verification?.verified
  );

  return {
    username,
    displayName,
    followers,
    avatar,
    verified,
    authProvider: 'anyapi',
  };
}

/**
 * Looks up a real X profile via AnyAPI with 24h persistent disk cache.
 * Only hits AnyAPI once per unique handle per 24 hours.
 */
async function lookupXProfile(rawHandle, apiKey) {
  const handle = String(rawHandle || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9_]/g, '')
    .slice(0, 24);

  if (!handle) {
    throw new Error('Please enter a valid X handle or profile link.');
  }

  const key = handle.toLowerCase();
  const cached = cache[key];
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return { profile: cached.profile, cached: true };
  }

  if (!apiKey) {
    throw new Error('ANYAPI_KEY is not configured.');
  }

  // Schema verified: input field is always "handle" (skipping extra metadata round-trip cuts latency in half!)
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  let resp;
  try {
    resp = await fetch(`${ANYAPI_BASE}/v1/run/twitter.profile`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ handle }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`AnyAPI lookup failed (${resp.status}): ${errText.slice(0, 180)}`);
  }

  const json = await resp.json();
  const profile = extractProfileFields(json, handle);

  cache[key] = { profile, ts: Date.now() };
  saveCache();

  return { profile, cached: false };
}

function isHandleCached(rawHandle) {
  const key = String(rawHandle || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9_]/g, '')
    .slice(0, 24)
    .toLowerCase();
  if (!key) return false;
  const cached = cache[key];
  return Boolean(cached && Date.now() - cached.ts < CACHE_TTL_MS);
}

module.exports = { lookupXProfile, isHandleCached };
