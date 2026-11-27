# SnakeX

A multiplayer browser game inspired by **Slither.io**, where your **X (formerly Twitter) follower count** determines your snake's size and length.

## Core Mechanics
- **X Account Authentication**: Connect your X account via OAuth 2.0 (PKCE) — or jump straight in using Demo/Custom X mode.
- **Follower-Based Snake Size**: Your X follower count sets both your snake's thickness and length on join (logarithmic scaling from tiny Newcomer snakes to colossal 100M+ Titans).
- **Profile Picture as Head**: Each snake's head renders the player's actual X profile picture (with CORS-safe proxy and crisp monogram fallback).
- **No Food, No Growth**: Snakes never eat, grow, or shrink during gameplay. Size is strictly locked to your X follower count.
- **Real-Time Multiplayer Arena**: Synchronized 30Hz WebSocket server + 60fps interpolated HTML5 Canvas client. Open multiple tabs or share on your network to roam together.
- **Smooth Controls**: Steer with **Mouse** or **WASD / Arrow Keys**, and hold **Click / Space** for a stamina-based cruise boost (never shrinks your snake).
- **Social Inspection**: Hover over or approach any snake to see their X `@username`, display name, follower count, and social tier, plus a live Clout Leaderboard and circular minimap.

## Quick Start

```bash
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000) in your browser (open multiple tabs to test live multiplayer).

## Enabling Live X (Twitter) OAuth 2.0

1. Copy `.env.example` to `.env`.
2. Create an app in the [X Developer Portal](https://developer.x.com/en/portal/dashboard) and enable **OAuth 2.0** (Web App).
3. Add Callback URI: `http://localhost:3000/auth/x/callback`.
4. Set `X_CLIENT_ID` and `X_CLIENT_SECRET` in `.env`, then restart the server.
