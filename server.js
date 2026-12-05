const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

// Simple .env loader (no extra dependency needed)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (!(key in process.env)) process.env[key] = val;
    }
  }
}

const PORT = Number(process.env.PORT) || 3000;
const YOUTUBE_API_KEY = (process.env.YOUTUBE_API_KEY || '').trim();
const ROOM_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours inactivity TTL
const MAX_PARTICIPANTS = 200;
const MAX_QUEUE_SIZE = 300;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Global runtime metrics
const globalMetrics = {
  totalSessions: 1248,
  totalSongsQueued: 8420,
  startedAt: Date.now(),
};

// In-memory rooms store
const rooms = new Map();
// Simple search cache (30 min TTL) to conserve YouTube API quota
const searchCache = new Map();
const SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;

// Thai & English profanity filter word list
const BAD_WORDS = [
  'ควย', 'เหี้ย', 'สัส', 'เชี่ย', 'เย็ด', 'หี', 'แม่ง', 'มึง', 'กู', 'อีดอก', 'ไอ้สัตว์', 'ตอแหล', 'ระยำ', 'จัญไร', 'ส้นตีน',
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'pussy', 'cunt', 'motherfucker', 'wtf', 'stfu', 'slut', 'whore'
];

function filterProfanity(text) {
  let clean = String(text || '');
  for (const word of BAD_WORDS) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'gi');
    clean = clean.replace(regex, (m) => '*'.repeat(Math.max(3, m.length)));
  }
  return clean;
}

function generateRoomCode() {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
}

function createRoom(roomName = 'MusicK Party', hostNickname = 'Host') {
  const code = generateRoomCode();
  const hostToken = crypto.randomBytes(16).toString('hex');
  const room = {
    code,
    name: String(roomName || 'MusicK Party').trim().slice(0, 40) || 'MusicK Party',
    hostToken,
    hostNickname: String(hostNickname || 'Host').trim().slice(0, 24) || 'Host',
    createdAt: Date.now(),
    lastActivity: Date.now(),
    locked: false,
    passcode: '',
    settings: {
      fairQueue: true,
      maxDurationSec: 0, // 0 = no limit, 300 = 5m, 480 = 8m, 600 = 10m
      rhythmLights: 'medium', // off | slow | medium | fast
      messagesEnabled: true,
      emojisEnabled: true,
      messagePosition: 'bottom', // top | bottom
      messageStyle: 'popup', // popup | scroll
      profanityFilter: true,
      volumeCap: 100,
      autoFade: true,
      playbackSpeed: 1,
    },
    currentTrack: null,
    queue: [],
    history: [],
    playback: {
      status: 'idle', // idle | playing | paused
      position: 0,
      speed: 1,
      updatedAt: Date.now(),
    },
    participants: new Map(), // clientId -> { clientId, nickname, role, joinedAt, ws }
    kickedClientIds: new Set(),
    stats: {
      totalSongsPlayed: 0,
      totalReactions: 0,
      emojiCounts: {},
      requesterCounts: {},
    },
  };
  rooms.set(code, room);
  globalMetrics.totalSessions += 1;
  return room;
}

function applyFairQueue(queue) {
  if (!Array.isArray(queue) || queue.length <= 2) return queue;
  const buckets = new Map();
  const order = [];
  for (const item of queue) {
    const key = item.addedByClientId || item.addedBy || 'anon';
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key).push(item);
  }
  const result = [];
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const key of order) {
      const list = buckets.get(key);
      if (list && list.length > 0) {
        result.push(list.shift());
        if (list.length > 0) remaining = true;
      }
    }
  }
  return result;
}

function serializeRoom(room) {
  const participants = [];
  for (const p of room.participants.values()) {
    participants.push({
      clientId: p.clientId,
      nickname: p.nickname,
      role: p.role,
      joinedAt: p.joinedAt,
    });
  }
  return {
    code: room.code,
    name: room.name,
    createdAt: room.createdAt,
    locked: room.locked,
    hasPasscode: Boolean(room.passcode),
    settings: room.settings,
    currentTrack: room.currentTrack,
    queue: room.queue,
    history: room.history,
    playback: room.playback,
    participants,
    participantCount: participants.length,
    stats: room.stats,
  };
}

function broadcastRoom(room, payload, excludeClientId = null) {
  const data = JSON.stringify(payload);
  for (const [cid, p] of room.participants.entries()) {
    if (excludeClientId && cid === excludeClientId) continue;
    if (p.ws && p.ws.readyState === 1) {
      try {
        p.ws.send(data);
      } catch (_) {}
    }
  }
}

function broadcastState(room) {
  room.lastActivity = Date.now();
  broadcastRoom(room, { type: 'room_state', room: serializeRoom(room) });
}

function advanceTrack(room) {
  if (room.currentTrack) {
    room.history.unshift({
      ...room.currentTrack,
      playedAt: Date.now(),
    });
    if (room.history.length > 200) room.history.pop();
    room.stats.totalSongsPlayed += 1;
  }
  if (room.queue.length > 0) {
    room.currentTrack = room.queue.shift();
    room.playback = {
      status: 'playing',
      position: 0,
      speed: room.settings.playbackSpeed || 1,
      updatedAt: Date.now(),
    };
  } else {
    room.currentTrack = null;
    room.playback = {
      status: 'idle',
      position: 0,
      speed: room.settings.playbackSpeed || 1,
      updatedAt: Date.now(),
    };
  }
  broadcastState(room);
}

// YouTube helpers
function extractYouTubeVideoId(input) {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = url.pathname.slice(1).split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.endsWith('youtube.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live', 'v'].includes(parts[0]) && /^[a-zA-Z0-9_-]{11}$/.test(parts[1] || '')) {
        return parts[1];
      }
    }
  } catch (_) {}
  const match = trimmed.match(/(?:v=|\/embed\/|\/shorts\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

function parseISODuration(iso) {
  if (!iso) return 0;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

async function resolveVideoMetadata(videoId) {
  const fallback = {
    videoId,
    title: `YouTube Video (${videoId})`,
    author: 'YouTube',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec: 0,
  };

  if (YOUTUBE_API_KEY) {
    try {
      const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(YOUTUBE_API_KEY)}`;
      const res = await fetch(apiUrl, { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        const data = await res.json();
        const item = data.items && data.items[0];
        if (item) {
          return {
            videoId,
            title: item.snippet.title || fallback.title,
            author: item.snippet.channelTitle || fallback.author,
            thumbnail: item.snippet.thumbnails?.high?.url || item.snippet.thumbnails?.medium?.url || fallback.thumbnail,
            durationSec: parseISODuration(item.contentDetails?.duration),
          };
        }
      }
    } catch (_) {}
  }

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`;
    const res = await fetch(oembedUrl, { signal: AbortSignal.timeout(4500) });
    if (res.ok) {
      const data = await res.json();
      return {
        videoId,
        title: data.title || fallback.title,
        author: data.author_name || fallback.author,
        thumbnail: data.thumbnail_url || fallback.thumbnail,
        durationSec: 0,
      };
    }
  } catch (_) {}

  return fallback;
}

// ==================== REST API ====================

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, name: 'MusicK Party', uptime: process.uptime(), hasYoutubeApiKey: Boolean(YOUTUBE_API_KEY) });
});

app.get('/api/stats', (_req, res) => {
  let onlineUsers = 0;
  for (const r of rooms.values()) {
    onlineUsers += r.participants.size;
  }
  res.json({
    activeRooms: rooms.size,
    onlineUsers: Math.max(onlineUsers, 1),
    totalSessions: globalMetrics.totalSessions,
    totalSongsQueued: globalMetrics.totalSongsQueued,
  });
});

app.post('/api/rooms', (req, res) => {
  const { name, nickname } = req.body || {};
  const room = createRoom(name, nickname);
  res.status(201).json({
    code: room.code,
    hostToken: room.hostToken,
    room: serializeRoom(room),
  });
});

app.get('/api/rooms/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase().trim();
  const room = rooms.get(code);
  if (!room) {
    return res.status(404).json({ error: 'ROOM_NOT_FOUND' });
  }
  res.json({
    code: room.code,
    name: room.name,
    locked: room.locked,
    hasPasscode: Boolean(room.passcode),
    participantCount: room.participants.size,
    queueLength: room.queue.length,
    currentTrack: room.currentTrack,
  });
});

app.get('/api/qr', async (req, res) => {
  const text = String(req.query.text || '').trim();
  if (!text) return res.status(400).json({ error: 'MISSING_TEXT' });
  const size = Math.min(Math.max(Number(req.query.size) || 320, 128), 1024);
  try {
    const dataUrl = await QRCode.toDataURL(text, {
      width: size,
      margin: 2,
      color: { dark: '#0d0f17', light: '#ffffff' },
      errorCorrectionLevel: 'M',
    });
    res.json({ dataUrl });
  } catch (err) {
    res.status(500).json({ error: 'QR_GENERATION_FAILED' });
  }
});

app.post('/api/resolve-video', async (req, res) => {
  const { input } = req.body || {};
  const videoId = extractYouTubeVideoId(input);
  if (!videoId) {
    return res.status(400).json({ error: 'INVALID_YOUTUBE_URL' });
  }
  const meta = await resolveVideoMetadata(videoId);
  res.json({ item: meta });
});

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ items: [], fallback: false });

  // Direct URL or Video ID support inside search bar
  const directId = extractYouTubeVideoId(q);
  if (directId) {
    const meta = await resolveVideoMetadata(directId);
    return res.json({ items: [meta], fallback: false, isDirectLink: true });
  }

  if (!YOUTUBE_API_KEY) {
    return res.json({
      items: [],
      fallback: true,
      reason: 'NO_API_KEY',
    });
  }

  const cacheKey = q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL_MS) {
    return res.json({ items: cached.items, fallback: false, cached: true });
  }

  try {
    const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=8&q=${encodeURIComponent(q)}&key=${encodeURIComponent(YOUTUBE_API_KEY)}`;
    const searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(6000) });
    if (searchRes.status === 403 || searchRes.status === 429) {
      return res.status(200).json({ items: [], fallback: true, reason: 'QUOTA_EXCEEDED' });
    }
    if (!searchRes.ok) {
      return res.status(200).json({ items: [], fallback: true, reason: 'SEARCH_ERROR' });
    }
    const searchData = await searchRes.json();
    const rawItems = searchData.items || [];
    const ids = rawItems.map((i) => i.id?.videoId).filter(Boolean);

    let durations = {};
    if (ids.length > 0) {
      try {
        const detUrl = `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids.join(',')}&key=${encodeURIComponent(YOUTUBE_API_KEY)}`;
        const detRes = await fetch(detUrl, { signal: AbortSignal.timeout(5000) });
        if (detRes.ok) {
          const detData = await detRes.json();
          for (const d of detData.items || []) {
            durations[d.id] = parseISODuration(d.contentDetails?.duration);
          }
        }
      } catch (_) {}
    }

    const items = rawItems
      .filter((i) => i.id?.videoId)
      .map((i) => ({
        videoId: i.id.videoId,
        title: i.snippet?.title || 'Untitled',
        author: i.snippet?.channelTitle || 'YouTube',
        thumbnail: i.snippet?.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${i.id.videoId}/hqdefault.jpg`,
        durationSec: durations[i.id.videoId] || 0,
      }));

    searchCache.set(cacheKey, { ts: Date.now(), items });
    if (searchCache.size > 300) {
      const oldestKey = searchCache.keys().next().value;
      searchCache.delete(oldestKey);
    }

    res.json({ items, fallback: false });
  } catch (err) {
    res.json({ items: [], fallback: true, reason: 'NETWORK_ERROR' });
  }
});

// SPA routes
app.get(['/', '/en', '/r/:code', '/guide/party-queue', '/faq'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ==================== HTTP + WEBSOCKET SERVER ====================

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  let currentRoom = null;
  let currentClientId = null;

  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (_) {
      return;
    }

    const { type } = msg;

    if (type === 'join') {
      const code = String(msg.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: 'error', code: 'ROOM_NOT_FOUND' }));
        return;
      }

      const clientId = String(msg.clientId || crypto.randomUUID()).slice(0, 64);
      const isHost = Boolean(msg.hostToken && msg.hostToken === room.hostToken);

      if (!isHost) {
        if (room.kickedClientIds.has(clientId)) {
          ws.send(JSON.stringify({ type: 'error', code: 'KICKED' }));
          return;
        }
        if (room.locked && !room.participants.has(clientId)) {
          if (!room.passcode || String(msg.passcode || '') !== room.passcode) {
            ws.send(JSON.stringify({ type: 'error', code: 'ROOM_LOCKED', hasPasscode: Boolean(room.passcode) }));
            return;
          }
        }
        if (room.participants.size >= MAX_PARTICIPANTS && !room.participants.has(clientId)) {
          ws.send(JSON.stringify({ type: 'error', code: 'ROOM_FULL' }));
          return;
        }
      }

      const nickname = String(msg.nickname || (isHost ? 'Host' : 'Guest')).trim().slice(0, 24) || (isHost ? 'Host' : 'Guest');
      currentRoom = room;
      currentClientId = clientId;

      room.participants.set(clientId, {
        clientId,
        nickname,
        role: isHost ? 'host' : 'guest',
        joinedAt: Date.now(),
        ws,
      });
      room.lastActivity = Date.now();

      ws.send(JSON.stringify({
        type: 'joined',
        role: isHost ? 'host' : 'guest',
        clientId,
        room: serializeRoom(room),
      }));

      broadcastState(room);
      return;
    }

    if (!currentRoom || !currentClientId) return;
    const room = currentRoom;
    const participant = room.participants.get(currentClientId);
    if (!participant) return;
    const isHost = participant.role === 'host';
    room.lastActivity = Date.now();

    switch (type) {
      case 'add_track': {
        if (room.queue.length >= MAX_QUEUE_SIZE) {
          ws.send(JSON.stringify({ type: 'error', code: 'QUEUE_FULL' }));
          return;
        }
        const track = msg.track || {};
        const videoId = extractYouTubeVideoId(track.videoId);
        if (!videoId) {
          ws.send(JSON.stringify({ type: 'error', code: 'INVALID_VIDEO' }));
          return;
        }
        const durationSec = Number(track.durationSec) || 0;
        if (!isHost && room.settings.maxDurationSec > 0 && durationSec > room.settings.maxDurationSec) {
          ws.send(JSON.stringify({
            type: 'error',
            code: 'DURATION_EXCEEDED',
            maxDurationSec: room.settings.maxDurationSec,
          }));
          return;
        }
        const item = {
          id: crypto.randomUUID(),
          videoId,
          title: String(track.title || `YouTube (${videoId})`).slice(0, 140),
          author: String(track.author || 'YouTube').slice(0, 80),
          thumbnail: track.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          durationSec,
          addedBy: participant.nickname,
          addedByClientId: currentClientId,
          addedAt: Date.now(),
        };

        // Track stats for Party Recap Card
        room.stats.requesterCounts[participant.nickname] = (room.stats.requesterCounts[participant.nickname] || 0) + 1;
        globalMetrics.totalSongsQueued += 1;

        if (!room.currentTrack) {
          room.currentTrack = item;
          room.playback = {
            status: 'playing',
            position: 0,
            speed: room.settings.playbackSpeed || 1,
            updatedAt: Date.now(),
          };
        } else {
          room.queue.push(item);
          if (room.settings.fairQueue) {
            room.queue = applyFairQueue(room.queue);
          }
        }
        broadcastState(room);
        broadcastRoom(room, {
          type: 'toast',
          key: 'TRACK_ADDED',
          actor: participant.nickname,
          title: item.title,
        });
        break;
      }

      case 'remove_track': {
        const trackId = String(msg.trackId || '');
        const idx = room.queue.findIndex((t) => t.id === trackId);
        if (idx !== -1) {
          const item = room.queue[idx];
          if (isHost || item.addedByClientId === currentClientId) {
            room.queue.splice(idx, 1);
            broadcastState(room);
          }
        }
        break;
      }

      case 'play_next': {
        if (!isHost) return;
        const trackId = String(msg.trackId || '');
        const idx = room.queue.findIndex((t) => t.id === trackId);
        if (idx > 0) {
          const [item] = room.queue.splice(idx, 1);
          room.queue.unshift(item);
          broadcastState(room);
        }
        break;
      }

      case 'clear_queue': {
        if (!isHost) return;
        room.queue = [];
        broadcastState(room);
        break;
      }

      case 'skip_track': {
        if (!isHost) return;
        advanceTrack(room);
        break;
      }

      case 'track_ended': {
        if (!isHost) return;
        if (room.currentTrack && msg.trackId && room.currentTrack.id !== msg.trackId) return;
        advanceTrack(room);
        break;
      }

      case 'playback_sync': {
        if (!isHost) return;
        room.playback = {
          status: ['playing', 'paused', 'idle'].includes(msg.status) ? msg.status : room.playback.status,
          position: Number(msg.position) || 0,
          speed: Number(msg.speed) || room.settings.playbackSpeed || 1,
          updatedAt: Date.now(),
        };
        broadcastRoom(room, { type: 'playback_sync', playback: room.playback }, currentClientId);
        break;
      }

      case 'update_settings': {
        if (!isHost) return;
        const next = msg.settings || {};
        if (typeof next.fairQueue === 'boolean') {
          room.settings.fairQueue = next.fairQueue;
          if (room.settings.fairQueue) {
            room.queue = applyFairQueue(room.queue);
          }
        }
        if (typeof next.maxDurationSec === 'number') {
          room.settings.maxDurationSec = Math.max(0, Math.min(3600, next.maxDurationSec));
        }
        if (['off', 'slow', 'medium', 'fast'].includes(next.rhythmLights)) {
          room.settings.rhythmLights = next.rhythmLights;
        }
        if (typeof next.messagesEnabled === 'boolean') room.settings.messagesEnabled = next.messagesEnabled;
        if (typeof next.emojisEnabled === 'boolean') room.settings.emojisEnabled = next.emojisEnabled;
        if (['top', 'bottom'].includes(next.messagePosition)) room.settings.messagePosition = next.messagePosition;
        if (['popup', 'scroll'].includes(next.messageStyle)) room.settings.messageStyle = next.messageStyle;
        if (typeof next.profanityFilter === 'boolean') room.settings.profanityFilter = next.profanityFilter;
        if (typeof next.volumeCap === 'number') room.settings.volumeCap = Math.max(10, Math.min(100, next.volumeCap));
        if (typeof next.autoFade === 'boolean') room.settings.autoFade = next.autoFade;
        if ([0.75, 1, 1.25, 1.5].includes(Number(next.playbackSpeed))) {
          room.settings.playbackSpeed = Number(next.playbackSpeed);
          room.playback.speed = room.settings.playbackSpeed;
        }
        if (typeof next.locked === 'boolean') room.locked = next.locked;
        if (typeof next.passcode === 'string') room.passcode = next.passcode.trim().slice(0, 12);
        if (typeof next.roomName === 'string' && next.roomName.trim()) {
          room.name = next.roomName.trim().slice(0, 40);
        }
        broadcastState(room);
        break;
      }

      case 'kick_participant': {
        if (!isHost) return;
        const targetId = String(msg.clientId || '');
        if (!targetId || targetId === currentClientId) return;
        const target = room.participants.get(targetId);
        if (target) {
          room.kickedClientIds.add(targetId);
          if (target.ws && target.ws.readyState === 1) {
            target.ws.send(JSON.stringify({ type: 'kicked' }));
            target.ws.close();
          }
          room.participants.delete(targetId);
          broadcastState(room);
        }
        break;
      }

      case 'reaction': {
        if (!room.settings.emojisEnabled) return;
        const allowed = ['🔥', '🎉', '❤️', '💃', '🎤', '🍻', '⚡', '👏'];
        const emoji = allowed.includes(msg.emoji) ? msg.emoji : '🔥';
        room.stats.totalReactions += 1;
        room.stats.emojiCounts[emoji] = (room.stats.emojiCounts[emoji] || 0) + 1;
        broadcastRoom(room, {
          type: 'reaction',
          emoji,
          sender: participant.nickname,
          id: crypto.randomUUID(),
        });
        break;
      }

      case 'party_message': {
        if (!room.settings.messagesEnabled) return;
        let text = String(msg.text || '').trim().slice(0, 100);
        if (!text) return;
        if (room.settings.profanityFilter) {
          text = filterProfanity(text);
        }
        broadcastRoom(room, {
          type: 'party_message',
          text,
          sender: participant.nickname,
          id: crypto.randomUUID(),
          ts: Date.now(),
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom && currentClientId) {
      const p = currentRoom.participants.get(currentClientId);
      if (p && p.ws === ws) {
        currentRoom.participants.delete(currentClientId);
        broadcastState(currentRoom);
      }
    }
  });
});

// Heartbeat & 3-hour TTL room cleanup
const heartbeatInterval = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (room.participants.size === 0 && now - room.lastActivity > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}, 30000);

wss.on('close', () => clearInterval(heartbeatInterval));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🎵 MusicK Party server running at http://localhost:${PORT}`);
  if (!YOUTUBE_API_KEY) {
    console.log('ℹ️  YOUTUBE_API_KEY not set: direct YouTube link/ID paste works out of the box!');
  }
});
