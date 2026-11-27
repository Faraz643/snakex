require('dotenv').config();
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const { WebSocketServer } = require('ws');
const { GameEngine, ARENA_RADIUS, AMBIENT_PROFILES } = require('./gameEngine');
const { computeSnakeSpecs } = require('./sizing');
const { lookupXProfile, isHandleCached } = require('./anyapi');

const PORT = Number(process.env.PORT) || 3000;
const ANYAPI_KEY = (process.env.ANYAPI_KEY || '').trim();
const X_CLIENT_ID = process.env.X_CLIENT_ID || '';
const X_CLIENT_SECRET = process.env.X_CLIENT_SECRET || '';
const X_REDIRECT_URI = process.env.X_REDIRECT_URI || `http://localhost:${PORT}/auth/x/callback`;
const ENABLE_AMBIENT_BOTS = process.env.ENABLE_AMBIENT_BOTS !== 'false';

const isXOAuthConfigured = Boolean(X_CLIENT_ID);
const isAnyApiConfigured = Boolean(ANYAPI_KEY);

// In-memory session and PKCE stores (lightweight, zero external DB required)
const sessions = new Map(); // sessionId -> { user, createdAt }
const oauthStates = new Map(); // state -> { codeVerifier, createdAt }

function createSession(res, user) {
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { user, createdAt: Date.now() });
  res.cookie('snakex_sid', sid, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000,
  });
  return sid;
}

function getSessionFromCookieHeader(cookieHeader = '') {
  const match = cookieHeader.match(/(?:^|;\s*)snakex_sid=([^;]+)/);
  if (!match) return null;
  return sessions.get(decodeURIComponent(match[1])) || null;
}

function base64UrlEncode(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const app = express();
app.set('trust proxy', 1); // Accurate client IP behind Render / reverse proxies
app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public')));

// Per-IP rate limiter for uncached AnyAPI lookups: max 2 uncached lookups per IP per 10 minutes
const LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const MAX_UNCACHED_LOOKUPS_PER_IP = 2;
const ipLookupTimestamps = new Map(); // ip -> number[]

function checkAndRecordUncachedLookup(ip) {
  const now = Date.now();
  const list = (ipLookupTimestamps.get(ip) || []).filter((ts) => now - ts < LOOKUP_WINDOW_MS);
  if (list.length >= MAX_UNCACHED_LOOKUPS_PER_IP) {
    ipLookupTimestamps.set(ip, list);
    return false;
  }
  list.push(now);
  ipLookupTimestamps.set(ip, list);
  return true;
}

// Game & auth configuration for frontend
app.get('/api/config', (req, res) => {
  const sid = req.cookies?.snakex_sid;
  const session = sid ? sessions.get(sid) : null;
  res.json({
    xOAuthConfigured: isXOAuthConfigured,
    anyApiConfigured: isAnyApiConfigured,
    arenaRadius: ARENA_RADIUS,
    botsEnabled: engine.ambientBotsEnabled,
    user: session ? session.user : null,
  });
});

// Real X profile lookup via AnyAPI (cached 24h on disk so respawns/refreshes cost $0)
app.post('/api/lookup-x', async (req, res) => {
  try {
    let rawInput = String(req.body?.handle || req.body?.username || '').trim();
    const urlMatch = rawInput.match(/(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,24})/i);
    const handle = (urlMatch ? urlMatch[1] : rawInput.replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '')).slice(0, 24);

    if (!handle) {
      return res.status(400).json({ ok: false, error: 'Enter a valid X profile link or @handle.' });
    }

    // Enforce max 2 uncached lookups per IP (cached handles are always free & unlimited!)
    if (!isHandleCached(handle)) {
      const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
      if (!checkAndRecordUncachedLookup(clientIp)) {
        return res.status(429).json({
          ok: false,
          error: 'Lookup limit reached (max 2 new X profiles per 10 min). Try again shortly or reuse your previous handle.',
        });
      }
    }

    const { profile, cached } = await lookupXProfile(handle, ANYAPI_KEY);
    const user = {
      id: `x_${profile.username.toLowerCase()}`,
      ...profile,
    };
    createSession(res, user);
    res.json({
      ok: true,
      cached,
      user,
      specs: computeSnakeSpecs(user.followers, user.username),
    });
  } catch (err) {
    console.error('AnyAPI lookup error:', err.message);
    res.status(502).json({ ok: false, error: err.message });
  }
});

// Preview snake sizing for any follower count
app.get('/api/preview-size', (req, res) => {
  const followers = Math.max(0, Number(req.query.followers) || 0);
  const username = String(req.query.username || 'player');
  res.json(computeSnakeSpecs(followers, username));
});

// Start real X OAuth 2.0 (PKCE) flow
app.get('/auth/x', (req, res) => {
  if (!isXOAuthConfigured) {
    return res.redirect('/?error=x_oauth_not_configured');
  }

  const state = crypto.randomBytes(16).toString('hex');
  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(crypto.createHash('sha256').update(codeVerifier).digest());

  oauthStates.set(state, { codeVerifier, createdAt: Date.now() });

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: X_CLIENT_ID,
    redirect_uri: X_REDIRECT_URI,
    scope: 'tweet.read users.read',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  res.redirect(`https://x.com/i/oauth2/authorize?${params.toString()}`);
});

// X OAuth 2.0 callback
app.get('/auth/x/callback', async (req, res) => {
  try {
    const { code, state, error } = req.query;
    if (error) {
      return res.redirect(`/?error=${encodeURIComponent(String(error))}`);
    }
    const stored = oauthStates.get(String(state));
    if (!stored || !code) {
      return res.redirect('/?error=invalid_oauth_state');
    }
    oauthStates.delete(String(state));

    // Exchange authorization code for access token
    const tokenHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (X_CLIENT_SECRET) {
      const basic = Buffer.from(`${X_CLIENT_ID}:${X_CLIENT_SECRET}`).toString('base64');
      tokenHeaders.Authorization = `Basic ${basic}`;
    }

    const tokenBody = new URLSearchParams({
      code: String(code),
      grant_type: 'authorization_code',
      client_id: X_CLIENT_ID,
      redirect_uri: X_REDIRECT_URI,
      code_verifier: stored.codeVerifier,
    });

    const tokenResp = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers: tokenHeaders,
      body: tokenBody.toString(),
    });

    if (!tokenResp.ok) {
      const text = await tokenResp.text();
      console.error('X token exchange failed:', tokenResp.status, text);
      return res.redirect('/?error=x_token_failed');
    }

    const tokenData = await tokenResp.json();
    const accessToken = tokenData.access_token;

    // Fetch authenticated X profile with follower count & profile image
    const meResp = await fetch(
      'https://api.x.com/2/users/me?user.fields=profile_image_url,public_metrics,name,username,verified',
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );

    if (!meResp.ok) {
      const text = await meResp.text();
      console.error('X /2/users/me failed:', meResp.status, text);
      return res.redirect('/?error=x_profile_failed');
    }

    const meJson = await meResp.json();
    const u = meJson.data;
    // Upgrade _normal (48x48) X avatar to _400x400 for crisp rendering on the snake head
    const hiResAvatar = u.profile_image_url
      ? u.profile_image_url.replace('_normal', '_400x400')
      : '';

    const user = {
      id: u.id,
      username: u.username,
      displayName: u.name || u.username,
      followers: u.public_metrics?.followers_count ?? 0,
      avatar: hiResAvatar,
      verified: Boolean(u.verified),
      authProvider: 'x',
    };

    createSession(res, user);
    res.redirect('/?connected=x');
  } catch (err) {
    console.error('X OAuth callback error:', err);
    res.redirect('/?error=oauth_exception');
  }
});

// Demo / Custom X Account login (accepts full x.com/handle link or @handle, auto-loads real X avatar)
app.post('/auth/demo', (req, res) => {
  let rawInput = String(req.body?.username || 'player').trim();
  const urlMatch = rawInput.match(/(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,24})/i);
  const rawUsername = (urlMatch ? urlMatch[1] : rawInput.replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '')).slice(0, 24) || 'player';

  const displayName = String(req.body?.displayName || rawUsername).trim().slice(0, 40) || rawUsername;
  const followers = Math.max(0, Math.min(500_000_000, Math.floor(Number(req.body?.followers) || 0)));
  const avatar = String(req.body?.avatar || '').trim().slice(0, 500) || `https://unavatar.io/x/${encodeURIComponent(rawUsername)}`;
  const verified = Boolean(req.body?.verified) || followers >= 100_000;

  const user = {
    id: `demo_${crypto.randomBytes(4).toString('hex')}`,
    username: rawUsername,
    displayName,
    followers,
    avatar,
    verified,
    authProvider: 'demo',
  };

  createSession(res, user);
  res.json({ ok: true, user, specs: computeSnakeSpecs(followers, rawUsername) });
});

app.post('/auth/logout', (req, res) => {
  const sid = req.cookies?.snakex_sid;
  if (sid) sessions.delete(sid);
  res.clearCookie('snakex_sid');
  res.json({ ok: true });
});

// Toggle ambient X bots on/off
app.post('/api/bots', (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  engine.setAmbientBotsEnabled(enabled);
  res.json({ ok: true, botsEnabled: engine.ambientBotsEnabled });
});

// CORS-safe avatar proxy so Canvas can draw remote X profile pictures cleanly
const avatarCache = new Map(); // url -> { buf, contentType, ts }
const ALLOWED_AVATAR_HOSTS = new Set([
  'pbs.twimg.com',
  'abs.twimg.com',
  'unavatar.io',
  'avatars.githubusercontent.com',
]);

app.get('/api/avatar-proxy', async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '');
    const parsed = new URL(rawUrl);
    if (!['https:', 'http:'].includes(parsed.protocol) || !ALLOWED_AVATAR_HOSTS.has(parsed.hostname)) {
      return res.status(400).end();
    }

    const cached = avatarCache.get(rawUrl);
    if (cached && Date.now() - cached.ts < 30 * 60 * 1000) {
      res.set('Content-Type', cached.contentType);
      res.set('Cache-Control', 'public, max-age=1800');
      return res.send(cached.buf);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    const upstream = await fetch(rawUrl, { signal: controller.signal });
    clearTimeout(timeout);

    if (!upstream.ok) return res.status(404).end();

    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return res.status(400).end();

    const arrBuf = await upstream.arrayBuffer();
    const buf = Buffer.from(arrBuf);
    if (buf.length > 2 * 1024 * 1024) return res.status(413).end();

    avatarCache.set(rawUrl, { buf, contentType, ts: Date.now() });
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=1800');
    res.send(buf);
  } catch {
    res.status(404).end();
  }
});

// Create HTTP + WebSocket server
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const engine = new GameEngine({ enableAmbientBots: ENABLE_AMBIENT_BOTS });
engine.start();

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  const session = getSessionFromCookieHeader(req.headers.cookie || '');
  engine.addSocket(ws);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'join') {
      // Prefer authenticated server session, or fall back to explicit join payload for demo flexibility
      const profile = session?.user || {
        username: String(msg.username || 'guest').replace(/^@+/, '').slice(0, 24) || 'guest',
        displayName: String(msg.displayName || msg.username || 'Guest').slice(0, 40),
        followers: Math.max(0, Math.min(500_000_000, Math.floor(Number(msg.followers) || 0))),
        avatar: String(msg.avatar || '').slice(0, 500),
        verified: Boolean(msg.verified),
      };

      const snake = engine.addPlayer(ws, profile);
      ws.send(
        JSON.stringify({
          type: 'welcome',
          id: snake.id,
          x: Math.round(snake.x),
          y: Math.round(snake.y),
          angle: Number(snake.angle.toFixed(3)),
          arenaRadius: engine.arenaRadius,
          specs: snake.specs,
          profile: {
            username: snake.username,
            displayName: snake.displayName,
            followers: snake.followers,
            avatar: snake.avatar,
            verified: snake.verified,
          },
        })
      );
    } else if (msg.type === 'input') {
      engine.handleInput(ws, msg);
    } else if (msg.type === 'leave') {
      engine.removePlayer(ws);
    }
  });

  ws.on('close', () => {
    engine.removeSocket(ws);
  });
});

// WebSocket keepalive heartbeat (keeps Render proxy alive & cleans up ghost sockets)
const wsHeartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      engine.removeSocket(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

wss.on('close', () => clearInterval(wsHeartbeat));

server.listen(PORT, () => {
  console.log(`SnakeX multiplayer server running at http://localhost:${PORT}`);
  console.log(`AnyAPI X Profile Lookup: ${isAnyApiConfigured ? 'ENABLED (24h cache active)' : 'OFF (set ANYAPI_KEY in .env to auto-fetch real X followers)'}`);
});
