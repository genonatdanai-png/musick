# MusicK Party 🎵

Zero-signup collaborative YouTube music/MV queue web app with QR code sharing, real-time WebSocket sync, Audio Tuner, Printable A4 QR Poster, Party Recap Card, and PWA support.

## Features
- **Speaker Host & Party Guest** modes (up to 200 guests, 300 songs in queue)
- **QR Code & 5-char Room Code** (`/r/<CODE>`), QR Zoom, Save QR PNG, and **Printable A4 QR Poster**
- **Real-Time YouTube Playback Sync** via YouTube IFrame Player + WebSocket
- **Fair Queue (Take Turns)** interleaving, max song duration limit, Up Next & History tabs
- **Party Interactions**: Floating emoji reactions, pop-up/marquee shoutout messages, Thai/EN profanity filter, Rhythm Lights ambiance
- **Audio Tuner & Vibe**: 32-bar visualizer, Auto-Fade transitions, Speaker Volume Cap, Vibe Speed (`0.75x`–`1.5x`), and 6 Venue Presets
- **Party Recap Card**: Shareable neon summary card with randomizable themes & PNG download
- **TV Mode**, **Keep Awake** (Screen Wake Lock), **Thai / English** instant switch, and **PWA** installable app

## Quick Start
```bash
npm install
npm start
```
Open `http://localhost:3000` in your browser.

### Optional: Enable In-App YouTube Keyword Search
1. Copy `.env.example` to `.env`
2. Add your `YOUTUBE_API_KEY` (YouTube Data API v3)
3. Restart `npm start`

*(Without an API key, pasting any YouTube link or Video ID works unlimited out of the box!)*
