// MusicK Party — 3-Screen Static Edition (Admin Deck + Singer Stage Screen + Guest Mobile)
// Synced in real time via Firebase Realtime Database (with Local Demo BroadcastChannel fallback)

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getDatabase, ref, set, get, update, push, remove, onValue, onChildAdded, onDisconnect, runTransaction, query, limitToLast, orderByChild, endAt, limitToFirst
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';
import { KaraokeStudio } from './karaoke-studio.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BAD_WORDS = [
  'ควย', 'เหี้ย', 'สัส', 'เชี่ย', 'เย็ด', 'หี', 'แม่ง', 'มึง', 'กู', 'อีดอก', 'ไอ้สัตว์', 'ตอแหล', 'ระยำ', 'จัญไร', 'ส้นตีน',
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'pussy', 'cunt', 'motherfucker', 'wtf', 'stfu', 'slut', 'whore'
];

const VENUE_PRESETS = {
  standard: { volumeCap: 100, playbackSpeed: 1, autoFade: true },
  night: { volumeCap: 50, playbackSpeed: 1, autoFade: true },
  chill: { volumeCap: 65, playbackSpeed: 1, autoFade: true },
  hype: { volumeCap: 100, playbackSpeed: 1.25, autoFade: false },
  roadtrip: { volumeCap: 85, playbackSpeed: 1, autoFade: true },
  slowed: { volumeCap: 80, playbackSpeed: 0.75, autoFade: true },
};

// ==================== STATE ====================
const state = {
  lang: localStorage.getItem('musick_lang') || 'th',
  clientId: sessionStorage.getItem('musick_client_id') || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
  useFirebase: false,
  db: null,
  unsubscribers: [],
  bc: typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('musick_local_demo') : null,
  role: null, // 'host' | 'stage' | 'guest'
  roomCode: null,
  hostToken: null,
  nickname: localStorage.getItem('musick_nickname') || '',
  room: null,
  syncInterval: null,
  qrDataUrl: '',
  recapThemeIndex: 0,
  wakeLock: null,
  deferredPwaPrompt: null,
  ytPlayer: null,
  ytMountId: null,
  loadedTrackId: null,
  isMuted: false,
  vizTimer: null,
  seenEvents: new Set(),
  karaoke: null,
  waveRaf: null,
  serverTimeOffset: 0,
  lastSeekTs: 0,
  activeQueueTab: 'upnext', // 'upnext' | 'pending' | 'history'
  activeCatalogTab: 'karaoke', // 'karaoke' | 'party' | 'mine'
  playlistPreviewItems: [],
  lastIndexSyncTs: 0,
  lastPruneTs: 0,
  trackMicBonus: 0,
  micScoreTimer: null,
  adminPin: '',
  pinFailCounts: {},
  pinLockUntil: {},
};

function serverNow() {
  return Date.now() + (state.serverTimeOffset || 0);
}
sessionStorage.setItem('musick_client_id', state.clientId);

const $ = (id) => document.getElementById(id);
const t = (key) => (window.MUSICK_I18N[state.lang] && window.MUSICK_I18N[state.lang][key]) || key;

// ==================== INIT BACKEND ====================
function initBackend() {
  const cfg = window.MUSICK_FIREBASE_CONFIG || {};
  if (cfg.apiKey && cfg.databaseURL && cfg.projectId) {
    try {
      const app = initializeApp(cfg);
      state.db = getDatabase(app);
      state.useFirebase = true;
      // Sync clock with Firebase server to eliminate cross-device clock skew!
      onValue(ref(state.db, '.info/serverTimeOffset'), (snap) => {
        state.serverTimeOffset = Number(snap.val()) || 0;
      });
      $('sync-engine-label').textContent = 'Firebase Realtime • Online';
      $('demo-mode-banner').classList.add('hidden');
      return;
    } catch (err) {
      console.error('Firebase init failed, using Local Demo:', err);
    }
  }
  state.useFirebase = false;
  $('sync-engine-label').textContent = 'Local Demo Mode';
  $('demo-mode-banner').classList.remove('hidden');
}

// ==================== HELPERS ====================
function showToast(text) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  $('toast-container').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[m]));
}

function filterProfanity(text) {
  let clean = String(text || '');
  for (const word of BAD_WORDS) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean.replace(new RegExp(escaped, 'gi'), (m) => '*'.repeat(Math.max(3, m.length)));
  }
  return clean;
}

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 5; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return code;
}

function randomToken() {
  if (crypto.getRandomValues) {
    const arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return String(Date.now()) + Math.random().toString(36).slice(2);
}

async function sha256Hex(str) {
  if (crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Pure-JS non-plaintext fallback for non-HTTPS LAN contexts (never returns raw PIN/token)
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0') +
         ((h1 ^ h2) >>> 0).toString(16).padStart(8, '0') + ((h1 + h2) >>> 0).toString(16).padStart(8, '0');
}

function getPinGuard(code) {
  try {
    const g = JSON.parse(localStorage.getItem(`musick_pin_guard_${code}`) || 'null');
    if (g && typeof g === 'object') return g;
  } catch (_) {}
  return { fails: 0, lockUntil: 0 };
}

function setPinGuard(code, guard) {
  try {
    if (!guard || (guard.fails === 0 && !guard.lockUntil)) {
      localStorage.removeItem(`musick_pin_guard_${code}`);
    } else {
      localStorage.setItem(`musick_pin_guard_${code}`, JSON.stringify(guard));
    }
  } catch (_) {}
}

function isValidPinFormat(pin) {
  return /^[A-Za-z0-9]{4,6}$/.test(String(pin || '').trim());
}

async function hashRoomPin(code, pin) {
  const cleanCode = String(code || '').toUpperCase().trim();
  const cleanPin = String(pin || '').trim();
  return sha256Hex(`musick-pin:${cleanCode}:${cleanPin}`);
}

function generateRandomPin4() {
  if (crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return String(1000 + (arr[0] % 9000));
  }
  return String(1000 + Math.floor(Math.random() * 9000));
}

function saveLastRoomLocal(code, hostToken, nickname, adminPin = null) {
  try {
    // Persist Admin hostToken & adminPin separately per room so Guest tabs never overwrite them
    if (hostToken) {
      localStorage.setItem(`musick_host_token_${code}`, hostToken);
      if (adminPin === '') localStorage.removeItem(`musick_admin_pin_${code}`);
      else if (typeof adminPin === 'string' && adminPin.length > 0) {
        localStorage.setItem(`musick_admin_pin_${code}`, adminPin);
      }
    }
    const dedicatedHostToken = localStorage.getItem(`musick_host_token_${code}`) || null;
    const prevLast = JSON.parse(localStorage.getItem('musick_last_room') || 'null');
    const keepHost = Boolean(hostToken) || (prevLast?.code === code && Boolean(dedicatedHostToken));
    const savedAdminPin = localStorage.getItem(`musick_admin_pin_${code}`) || '';
    localStorage.setItem('musick_last_room', JSON.stringify({
      code,
      hostToken: keepHost ? (hostToken || dedicatedHostToken) : null,
      nickname: nickname || '',
      adminPin: keepHost ? savedAdminPin : '',
      ts: Date.now(),
    }));
  } catch (_) {}
}

function hasStoredHostAccessForRoom(code) {
  try {
    const dedicated = localStorage.getItem(`musick_host_token_${code}`);
    if (dedicated) return dedicated;
    const last = JSON.parse(localStorage.getItem('musick_last_room') || 'null');
    if (!last || last.code !== code || !last.hostToken) return null;
    return last.hostToken;
  } catch (_) {
    return null;
  }
}

// Prevent Firebase INVALID_KEY crash when nicknames contain . # $ [ ] /
function sanitizeFbKey(key) {
  const clean = String(key || 'anon').replace(/[.#$\[\]\/]/g, '_').trim().slice(0, 32);
  return clean || 'anon';
}

function formatDuration(sec) {
  if (!sec || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function extractPlaylistId(input) {
  if (!input) return null;
  const match = String(input).trim().match(/[?&]list=([a-zA-Z0-9_-]{10,})/);
  if (match && !match[1].startsWith('RD')) return match[1];
  if (/^(PL|UU|OL|LL)[a-zA-Z0-9_-]{10,}$/.test(String(input).trim())) return String(input).trim();
  return null;
}

function extractAllYouTubeIds(text) {
  const found = [];
  const seen = new Set();
  const lines = String(text || '').split(/[\r\n,\s]+/).filter(Boolean);
  for (const token of lines) {
    const id = extractYouTubeVideoId(token);
    if (id && !seen.has(id)) {
      seen.add(id);
      found.push(id);
    }
  }
  return found;
}

function playScoreChime(score) {
  if (state.isMuted) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = score >= 95 ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + i * 0.09 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.09 + 0.35);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.09);
      osc.stop(ctx.currentTime + i * 0.09 + 0.38);
    });
    setTimeout(() => ctx.close().catch(() => {}), 1500);
  } catch (_) {}
}

function safeThumbnailUrl(url, videoId) {
  const fallback = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  if (typeof url === 'string' && /^https:\/\//i.test(url)) return url;
  return fallback;
}

function getBaseUrl() {
  return `${location.origin}${location.pathname}`;
}
function getRoomJoinUrl(code) { return `${getBaseUrl()}#/r/${code}`; }
function getStageUrl(code) { return `${getBaseUrl()}#/stage/${code}`; }

function applyFairQueue(queue) {
  if (!Array.isArray(queue) || queue.length <= 2) return queue;
  const buckets = new Map();
  const order = [];
  for (const item of queue) {
    const key = item.addedByClientId || item.addedBy || 'anon';
    if (!buckets.has(key)) { buckets.set(key, []); order.push(key); }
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

function fetchWithTimeout(url, ms = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function extractYouTubeVideoId(input, allowBareId = true) {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (allowBareId && /^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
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
      if (['embed', 'shorts', 'live', 'v'].includes(parts[0]) && /^[a-zA-Z0-9_-]{11}$/.test(parts[1] || '')) return parts[1];
    }
  } catch (_) {}
  const match = trimmed.match(/(?:v=|\/embed\/|\/shorts\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

async function resolveVideoMetadata(videoId) {
  const fallback = {
    videoId,
    title: `YouTube Video (${videoId})`,
    author: 'YouTube',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec: 0,
  };
  try {
    const res = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`);
    if (res.ok) {
      const data = await res.json();
      if (data.title) {
        return {
          videoId,
          title: data.title,
          author: data.author_name || 'YouTube',
          thumbnail: data.thumbnail_url || fallback.thumbnail,
          durationSec: 0,
        };
      }
    }
  } catch (_) {}
  return fallback;
}

function applyI18n() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', t(key));
  });
  if (state.room) renderActiveView();
}

function toggleLang() {
  state.lang = state.lang === 'th' ? 'en' : 'th';
  localStorage.setItem('musick_lang', state.lang);
  applyI18n();
}

function showView(viewId) {
  ['view-landing', 'view-guest-join', 'view-room', 'view-stage'].forEach((id) => {
    $(id).classList.toggle('hidden', id !== viewId);
  });
}

function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }

// ==================== DATA ADAPTER ====================
function normalizeRoom(raw) {
  if (!raw) return null;
  const participants = Object.values(raw.participants || {});
  return {
    code: raw.code,
    name: raw.name || 'MusicK Party',
    hostToken: raw.hostToken || '',
    createdAt: raw.createdAt || Date.now(),
    lastActivity: raw.lastActivity || Date.now(),
    locked: Boolean(raw.locked),
    hasPin: Boolean(raw.hasPin && raw.pinHash),
    pinHash: raw.pinHash || '',
    announcement: raw.announcement || '',
    settings: {
      fairQueue: true,
      approvalMode: false,
      maxPerGuest: 0, // 0 = unlimited
      roomTtlHours: 12, // 12 or 24 hours auto-cleanup
      rhythmLights: 'medium',
      messagesEnabled: true,
      emojisEnabled: true,
      messagePosition: 'bottom',
      messageStyle: 'popup',
      profanityFilter: true,
      volumeCap: 100,
      autoFade: true,
      playbackSpeed: 1,
      ...(raw.settings || {}),
    },
    currentTrack: raw.currentTrack || null,
    queue: Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {}),
    pendingQueue: Array.isArray(raw.pendingQueue) ? raw.pendingQueue : Object.values(raw.pendingQueue || {}),
    history: Array.isArray(raw.history) ? raw.history : Object.values(raw.history || {}),
    playback: raw.playback || { status: 'idle', position: 0, speed: 1, updatedAt: Date.now() },
    participants,
    participantCount: participants.length,
    kicked: raw.kicked || {},
    stats: {
      totalSongsPlayed: raw.stats?.totalSongsPlayed || 0,
      totalReactions: raw.stats?.totalReactions || 0,
      emojiCounts: raw.stats?.emojiCounts || {},
      requesterCounts: raw.stats?.requesterCounts || {},
      mvpScores: raw.stats?.mvpScores || {},
    },
  };
}

function localReadRoom(code) {
  try { return JSON.parse(localStorage.getItem(`musick_demo_room_${code}`) || 'null'); } catch (_) { return null; }
}
function localWriteRoom(code, roomObj) {
  roomObj.lastActivity = Date.now();
  localStorage.setItem(`musick_demo_room_${code}`, JSON.stringify(roomObj));
  if (state.bc) state.bc.postMessage({ type: 'room_updated', code });
  if (state.roomCode === code) {
    state.room = normalizeRoom(roomObj);
    renderActiveView();
  }
}

async function dbCreateRoom(name, initialPin = '') {
  const code = generateRoomCode();
  const hostToken = randomToken();
  const hostTokenHash = await sha256Hex(hostToken);
  const cleanPin = String(initialPin || '').trim();
  const hasPin = Boolean(cleanPin && isValidPinFormat(cleanPin));
  const pinHash = hasPin ? await hashRoomPin(code, cleanPin) : '';
  const roomObj = {
    code,
    name: String(name || 'MusicK Party').trim().slice(0, 40) || 'MusicK Party',
    hostTokenHash,
    createdAt: serverNow(),
    lastActivity: serverNow(),
    locked: hasPin,
    hasPin,
    pinHash,
    announcement: '',
    settings: {
      fairQueue: true, approvalMode: false, maxPerGuest: 0, roomTtlHours: 12,
      rhythmLights: 'medium', messagesEnabled: true, emojisEnabled: true,
      messagePosition: 'bottom', messageStyle: 'popup', profanityFilter: true,
      volumeCap: 100, autoFade: true, playbackSpeed: 1,
    },
    currentTrack: null,
    queue: [],
    pendingQueue: [],
    history: [],
    playback: { status: 'idle', position: 0, speed: 1, updatedAt: serverNow() },
    participants: {},
    kicked: {},
    stats: { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {}, mvpScores: {} },
  };
  if (state.useFirebase) {
    await set(ref(state.db, `rooms/${code}`), roomObj);
    await set(ref(state.db, `roomIndex/${code}`), { code, lastActivity: roomObj.lastActivity }).catch(() => {});
  } else {
    localWriteRoom(code, roomObj);
  }
  return { code, hostToken, room: roomObj };
}

function isRoomExpired(raw) {
  if (!raw) return true;
  const ttlHours = Number(raw.settings?.roomTtlHours) || 12;
  const ttlMs = ttlHours * 60 * 60 * 1000;
  const age = serverNow() - (Number(raw.lastActivity) || Number(raw.createdAt) || 0);
  return age > ttlMs;
}

async function dbGetRoom(code) {
  if (state.useFirebase) {
    const snap = await get(ref(state.db, `rooms/${code}`));
    if (!snap.exists()) return null;
    const raw = snap.val();
    if (isRoomExpired(raw)) {
      await remove(ref(state.db, `rooms/${code}`)).catch(() => {});
      await remove(ref(state.db, `roomIndex/${code}`)).catch(() => {});
      return null;
    }
    return raw;
  }
  const local = localReadRoom(code);
  if (local && isRoomExpired(local)) {
    try { localStorage.removeItem(`musick_demo_room_${code}`); } catch (_) {}
    return null;
  }
  return local;
}

// Atomic transaction mutation on Firebase + throttled roomIndex heartbeat
async function dbMutateRoom(code, mutator) {
  if (state.useFirebase) {
    let result = null;
    let abortedReason = null;
    await runTransaction(ref(state.db, `rooms/${code}`), (raw) => {
      if (!raw) return raw;
      const updated = mutator(raw, (reason) => { abortedReason = reason; });
      if (!updated) return; // abort transaction cleanly
      updated.lastActivity = serverNow();
      result = updated;
      return updated;
    });
    if (result && Date.now() - state.lastIndexSyncTs > 60000) {
      state.lastIndexSyncTs = Date.now();
      set(ref(state.db, `roomIndex/${code}`), { code, lastActivity: result.lastActivity }).catch(() => {});
    }
    return { updated: result, abortedReason };
  }
  const raw = localReadRoom(code);
  if (!raw) return { updated: null, abortedReason: 'NOT_FOUND' };
  let abortedReason = null;
  const updated = mutator(raw, (reason) => { abortedReason = reason; });
  if (!updated) return { updated: null, abortedReason };
  localWriteRoom(code, updated);
  return { updated, abortedReason: null };
}

async function dbSendEvent(code, eventObj) {
  const payload = { ...eventObj, id: randomToken(), ts: serverNow() };
  if (state.useFirebase) {
    await push(ref(state.db, `rooms/${code}/events`), payload);
    if (Date.now() - state.lastPruneTs > 45000) {
      state.lastPruneTs = Date.now();
      pruneRoomStaleData(code).catch(() => {});
    }
  } else {
    handleLiveEvent(payload);
    if (state.bc) state.bc.postMessage({ type: 'room_event', code, event: payload });
  }
}

// Auto-prune old events (>30m or >25 items) & stale WebRTC nodes (>15m) inside active rooms
async function pruneRoomStaleData(code) {
  if (!state.useFirebase || !state.db || !code) return;
  try {
    const evSnap = await get(ref(state.db, `rooms/${code}/events`));
    if (evSnap.exists()) {
      const entries = Object.entries(evSnap.val() || {});
      const cutoff = serverNow() - 30 * 60 * 1000;
      if (entries.length > 25) {
        entries.sort((a, b) => (a[1]?.ts || 0) - (b[1]?.ts || 0));
        const toRemove = entries.slice(0, entries.length - 25);
        for (const [k] of toRemove) {
          await remove(ref(state.db, `rooms/${code}/events/${k}`)).catch(() => {});
        }
      } else {
        for (const [k, v] of entries) {
          if (v?.ts && v.ts < cutoff) {
            await remove(ref(state.db, `rooms/${code}/events/${k}`)).catch(() => {});
          }
        }
      }
    }
    // Prune stale WebRTC signaling if no liveMic is active or mic session is > 2h old
    const micSnap = await get(ref(state.db, `rooms/${code}/liveMic`));
    const micVal = micSnap.exists() ? micSnap.val() : null;
    if (!micVal || (micVal.startedAt && serverNow() - micVal.startedAt > 2 * 60 * 60 * 1000)) {
      await remove(ref(state.db, `rooms/${code}/webrtc`)).catch(() => {});
      if (micVal) await remove(ref(state.db, `rooms/${code}/liveMic`)).catch(() => {});
    }
  } catch (_) {}
}

// Auto-cleanup inactive rooms (>12-24h) across Firebase roomIndex & localStorage
async function cleanupExpiredRooms() {
  const lastRun = Number(localStorage.getItem('musick_last_janitor_ts') || '0');
  if (Date.now() - lastRun < 10 * 60 * 1000) return;
  localStorage.setItem('musick_last_janitor_ts', String(Date.now()));

  // Local Demo sweep
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('musick_demo_room_')) {
        const raw = JSON.parse(localStorage.getItem(k) || 'null');
        if (isRoomExpired(raw)) localStorage.removeItem(k);
      }
    }
  } catch (_) {}

  if (!state.useFirebase || !state.db) return;
  try {
    const minCutoff = serverNow() - 12 * 60 * 60 * 1000;
    const staleQuery = query(ref(state.db, 'roomIndex'), orderByChild('lastActivity'), endAt(minCutoff), limitToFirst(15));
    const snap = await get(staleQuery);
    if (!snap.exists()) return;
    const items = Object.values(snap.val() || {});
    for (const entry of items) {
      if (!entry?.code) continue;
      const roomSnap = await get(ref(state.db, `rooms/${entry.code}`));
      if (!roomSnap.exists()) {
        await remove(ref(state.db, `roomIndex/${entry.code}`)).catch(() => {});
      } else if (isRoomExpired(roomSnap.val())) {
        await remove(ref(state.db, `rooms/${entry.code}`)).catch(() => {});
        await remove(ref(state.db, `roomIndex/${entry.code}`)).catch(() => {});
      }
    }
  } catch (_) {}
}

function cleanupSubscriptions() {
  state.unsubscribers.forEach((u) => { try { u(); } catch (_) {} });
  state.unsubscribers = [];
  clearInterval(state.syncInterval);
}

function destroyPlayer() {
  if (state.ytPlayer) {
    try { state.ytPlayer.destroy(); } catch (_) {}
    state.ytPlayer = null;
    state.ytMountId = null;
    state.loadedTrackId = null;
  }
  const c1 = $('yt-player-container'); if (c1) c1.innerHTML = '';
  const c2 = $('stage-yt-container'); if (c2) c2.innerHTML = '';
}

async function joinRoom({ code, nickname, hostToken = null, mode = 'auto', pin = '' }) {
  const upperCode = String(code || '').toUpperCase().trim();
  const raw = await dbGetRoom(upperCode);
  if (!raw) { showToast(t('toastRoomNotFound')); return { ok: false, reason: 'NOT_FOUND' }; }

  // Allow host's own browser to open Stage Screen smoothly without retyping PIN,
  // while keeping Guest join flows (#/r/CODE, Card 3) strictly as Guest so PIN is enforced!
  const storedHostToken = hostToken || (mode === 'stage' ? hasStoredHostAccessForRoom(upperCode, raw) : null);
  let isHostVerified = false;
  if (storedHostToken) {
    const tokenHash = await sha256Hex(storedHostToken);
    isHostVerified = Boolean(
      (raw.hostTokenHash && tokenHash === raw.hostTokenHash) ||
      (raw.hostToken && storedHostToken === raw.hostToken)
    );
  }

  let role = 'guest';
  if (mode === 'stage') role = 'stage';
  else if (isHostVerified) role = 'host';

  // Enforce PIN protection for non-host guests & external stage screens
  const requiresPin = Boolean(raw.hasPin && raw.pinHash);
  if (requiresPin && role !== 'host' && !isHostVerified) {
    const cachedPinHash = sessionStorage.getItem(`musick_pin_ok_${upperCode}`) || '';
    if (cachedPinHash !== raw.pinHash) {
      const guard = getPinGuard(upperCode);
      if (Date.now() < (guard.lockUntil || 0)) {
        showToast(t('toastPinCooldown'));
        return { ok: false, reason: 'PIN_COOLDOWN' };
      }
      const cleanPin = String(pin || '').trim();
      if (!cleanPin) {
        return { ok: false, reason: 'PIN_REQUIRED', raw };
      }
      const enteredHash = await hashRoomPin(upperCode, cleanPin);
      if (enteredHash !== raw.pinHash) {
        const nextFails = (guard.fails || 0) + 1;
        if (nextFails >= 5) {
          setPinGuard(upperCode, { fails: 0, lockUntil: Date.now() + 15000 });
          showToast(t('toastPinCooldown'));
        } else {
          setPinGuard(upperCode, { fails: nextFails, lockUntil: 0 });
          showToast(t('toastPinWrong'));
        }
        return { ok: false, reason: 'WRONG_PIN', raw };
      }
      // Valid PIN
      setPinGuard(upperCode, { fails: 0, lockUntil: 0 });
      sessionStorage.setItem(`musick_pin_ok_${upperCode}`, raw.pinHash);
    }
  }

  code = upperCode;
  if (role === 'guest') {
    if (raw.kicked && raw.kicked[state.clientId]) { showToast(t('toastKicked')); return { ok: false, reason: 'KICKED' }; }
    // Allow guests into a locked room once they pass the PIN check above!
    // Block only if room is hard-locked without any PIN configured.
    if (raw.locked && !requiresPin && !(raw.participants && raw.participants[state.clientId])) {
      showToast(t('toastRoomHardLocked'));
      return { ok: false, reason: 'LOCKED' };
    }
  }

  cleanupSubscriptions();
  destroyPlayer();

  state.role = role;
  state.roomCode = code;
  state.hostToken = role === 'host' ? storedHostToken : null;
  if (role !== 'host') {
    state.adminPin = '';
  } else {
    try {
      const savedPin = localStorage.getItem(`musick_admin_pin_${code}`) ||
        (JSON.parse(localStorage.getItem('musick_last_room') || 'null')?.code === code
          ? JSON.parse(localStorage.getItem('musick_last_room') || 'null')?.adminPin || ''
          : '');
      if (savedPin && raw.pinHash) {
        const verifyHash = await hashRoomPin(code, savedPin);
        state.adminPin = verifyHash === raw.pinHash ? savedPin : '';
      } else if (!raw.pinHash) {
        state.adminPin = '';
      }
    } catch (_) {}
  }
  state.nickname = role === 'stage' ? 'Stage Screen' : (nickname || (role === 'host' ? 'Admin' : 'Guest'));
  // Start Stage muted so browsers allow instant autoplay, then 1-tap unmute banner unlocks full audio!
  state.isMuted = role === 'guest' || role === 'stage';
  state.seenEvents.clear();

  const participantObj = { clientId: state.clientId, nickname: state.nickname, role, joinedAt: Date.now() };

  if (state.useFirebase) {
    const pRef = ref(state.db, `rooms/${code}/participants/${state.clientId}`);
    await set(pRef, participantObj);
    try { onDisconnect(pRef).remove(); } catch (_) {}

    const unsubRoom = onValue(ref(state.db, `rooms/${code}`), (snap) => {
      if (!snap.exists()) return;
      const val = snap.val();
      if (state.role === 'guest' && val.kicked && val.kicked[state.clientId]) {
        showToast(t('toastKicked')); leaveRoom(); return;
      }
      state.room = normalizeRoom(val);
      renderActiveView();
      syncRemotePlayback(state.room.playback);
    });
    state.unsubscribers.push(unsubRoom);

    const joinedAt = serverNow();
    const recentEventsQuery = query(ref(state.db, `rooms/${code}/events`), limitToLast(20));
    const unsubEvents = onChildAdded(recentEventsQuery, (snap) => {
      const ev = snap.val();
      if (!ev || ev.ts < joinedAt - 2000) return;
      handleLiveEvent(ev);
    });
    state.unsubscribers.push(unsubEvents);
  } else {
    raw.participants = raw.participants || {};
    raw.participants[state.clientId] = participantObj;
    localWriteRoom(code, raw);
    state.room = normalizeRoom(raw);
  }

  if (role !== 'stage') {
    localStorage.setItem('musick_nickname', state.nickname);
    saveLastRoomLocal(code, state.hostToken, state.nickname, role === 'host' ? state.adminPin : '');
  }

  if (role === 'stage') {
    location.hash = `#/stage/${code}`;
    showView('view-stage');
  } else {
    location.hash = `#/r/${code}`;
    showView('view-room');
  }

  renderQrCode(code);
  renderActiveView();
  if (state.karaoke) state.karaoke.attachRoomSignaling(code);

  if (role === 'host' || role === 'stage') {
    state.syncInterval = setInterval(() => {
      // High-precision 1.5s sync from whichever active screen is unmuted
      if (!state.isMuted) broadcastPlayback();
    }, 1500);
  }
  return { ok: true, role };
}

function handleLiveEvent(ev) {
  if (!ev || !ev.id || state.seenEvents.has(ev.id)) return;
  state.seenEvents.add(ev.id);
  if (ev.type === 'reaction' && state.room?.settings?.emojisEnabled !== false) {
    spawnFloatingEmoji(ev.emoji);
  } else if (ev.type === 'party_message' && state.room?.settings?.messagesEnabled !== false) {
    spawnPartyMessage(ev.sender, ev.text);
  } else if (ev.type === 'karaoke_score') {
    showScoreOverlay(ev);
  } else if (ev.type === 'toast' && ev.key === 'TRACK_ADDED' && state.role !== 'stage') {
    showToast(`🎵 ${ev.actor} ${t('toastAdded')} ${ev.title}`);
  } else if (ev.type === 'toast' && ev.key === 'TRACK_PENDING' && state.role === 'host') {
    showToast(`⏳ ${ev.actor} ขอรออนุมัติ: ${ev.title}`);
  }
}

if (state.bc) {
  state.bc.onmessage = (e) => {
    const msg = e.data || {};
    if (!state.useFirebase && state.roomCode && msg.code === state.roomCode) {
      if (msg.type === 'room_updated') {
        const raw = localReadRoom(state.roomCode);
        if (raw) {
          if (state.role === 'guest' && raw.kicked && raw.kicked[state.clientId]) {
            showToast(t('toastKicked')); leaveRoom(); return;
          }
          state.room = normalizeRoom(raw);
          renderActiveView();
          syncRemotePlayback(state.room.playback);
        }
      } else if (msg.type === 'room_event') {
        handleLiveEvent(msg.event);
      }
    }
  };
}

async function leaveRoom() {
  const prevCode = state.roomCode;
  if (state.karaoke) {
    state.karaoke.stopMic();
    state.karaoke.detachRoomSignaling();
  }
  cleanupSubscriptions();
  destroyPlayer();
  if (prevCode) {
    if (state.useFirebase) {
      try { await remove(ref(state.db, `rooms/${prevCode}/participants/${state.clientId}`)); } catch (_) {}
    } else {
      const raw = localReadRoom(prevCode);
      if (raw && raw.participants) { delete raw.participants[state.clientId]; localWriteRoom(prevCode, raw); }
    }
  }
  state.roomCode = null;
  state.room = null;
  state.role = null;
  state.adminPin = '';
  if (state.wakeLock) { try { state.wakeLock.release(); } catch (_) {} state.wakeLock = null; }
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  location.hash = '';
  showView('view-landing');
  checkRejoinButton();
}

// ==================== ROOM ACTIONS ====================
async function addTrackToRoom(track) {
  return addTracksBatchToRoom([track]);
}

async function addTracksBatchToRoom(tracks) {
  if (!state.roomCode || !Array.isArray(tracks) || tracks.length === 0) return { added: 0, pending: 0 };
  const isHost = state.role === 'host';
  const senderName = String(state.nickname || 'Guest').slice(0, 24);
  const items = tracks.slice(0, 40).map((track) => {
    const clean = {
      id: randomToken(),
      videoId: track.videoId,
      title: String(track.title || `YouTube (${track.videoId})`).slice(0, 140),
      author: String(track.author || 'YouTube').slice(0, 80),
      thumbnail: safeThumbnailUrl(track.thumbnail, track.videoId),
      durationSec: Number(track.durationSec) || 0,
      addedBy: senderName,
      addedByClientId: state.clientId,
      addedAt: serverNow(),
      reactionCount: 0,
      micBonus: 0,
    };
    if (window.MusicKHistory) window.MusicKHistory.save(clean);
    return clean;
  });

  let addedCount = 0;
  let pendingCount = 0;
  let firstAddedTitle = '';

  const { updated, abortedReason } = await dbMutateRoom(state.roomCode, (raw, abort) => {
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    raw.pendingQueue = Array.isArray(raw.pendingQueue) ? raw.pendingQueue : Object.values(raw.pendingQueue || {});
    raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {}, mvpScores: {} };
    raw.stats.requesterCounts = raw.stats.requesterCounts || {};

    const maxPerGuest = Number(raw.settings?.maxPerGuest) || 0;
    const approvalMode = Boolean(raw.settings?.approvalMode);

    if (!isHost && maxPerGuest > 0) {
      const activeByMe =
        raw.queue.filter((x) => x.addedByClientId === state.clientId).length +
        raw.pendingQueue.filter((x) => x.addedByClientId === state.clientId).length;
      if (activeByMe >= maxPerGuest) {
        abort('QUOTA_REACHED');
        return null;
      }
    }

    const safeKey = sanitizeFbKey(senderName);
    addedCount = 0;
    pendingCount = 0;

    for (const item of items) {
      if (!isHost && maxPerGuest > 0) {
        const currentMine =
          raw.queue.filter((x) => x.addedByClientId === state.clientId).length +
          raw.pendingQueue.filter((x) => x.addedByClientId === state.clientId).length;
        if (currentMine >= maxPerGuest) break;
      }

      if (!isHost && approvalMode) {
        if (raw.pendingQueue.length >= 100) break;
        raw.pendingQueue.push(item);
        pendingCount++;
        if (!firstAddedTitle) firstAddedTitle = item.title;
      } else {
        if (raw.queue.length >= 300) break;
        raw.stats.requesterCounts[safeKey] = (raw.stats.requesterCounts[safeKey] || 0) + 1;
        if (!raw.currentTrack) {
          raw.currentTrack = item;
          raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
        } else {
          raw.queue.push(item);
          if (raw.settings?.fairQueue) raw.queue = applyFairQueue(raw.queue);
        }
        addedCount++;
        if (!firstAddedTitle) firstAddedTitle = item.title;
      }
    }

    if (addedCount === 0 && pendingCount === 0) {
      abort('QUEUE_FULL');
      return null;
    }
    return raw;
  });

  if (abortedReason === 'QUOTA_REACHED') {
    showToast(t('toastQuotaReached'));
    return { added: 0, pending: 0 };
  }
  if (!updated) return { added: 0, pending: 0 };

  if (pendingCount > 0) {
    showToast(t('toastPendingApproval'));
    await dbSendEvent(state.roomCode, { type: 'toast', key: 'TRACK_PENDING', actor: senderName, title: firstAddedTitle });
  } else if (addedCount > 0) {
    const label = addedCount > 1 ? `${firstAddedTitle} (+${addedCount - 1})` : firstAddedTitle;
    await dbSendEvent(state.roomCode, { type: 'toast', key: 'TRACK_ADDED', actor: senderName, title: label });
  }
  return { added: addedCount, pending: pendingCount };
}

async function approvePendingTrack(trackId, playNow = false) {
  if (state.role !== 'host' || !state.roomCode) return;
  let approvedItem = null;
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.pendingQueue = Array.isArray(raw.pendingQueue) ? raw.pendingQueue : Object.values(raw.pendingQueue || {});
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    raw.history = Array.isArray(raw.history) ? raw.history : Object.values(raw.history || {});
    raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {}, mvpScores: {} };
    raw.stats.requesterCounts = raw.stats.requesterCounts || {};

    const idx = raw.pendingQueue.findIndex((x) => x.id === trackId);
    if (idx === -1) return null;
    const [item] = raw.pendingQueue.splice(idx, 1);
    approvedItem = item;

    const safeKey = sanitizeFbKey(item.addedBy);
    raw.stats.requesterCounts[safeKey] = (raw.stats.requesterCounts[safeKey] || 0) + 1;

    if (playNow) {
      if (raw.currentTrack) raw.history.unshift({ ...raw.currentTrack, playedAt: serverNow() });
      raw.currentTrack = item;
      raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
    } else if (!raw.currentTrack) {
      raw.currentTrack = item;
      raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
    } else {
      raw.queue.push(item);
      if (raw.settings?.fairQueue) raw.queue = applyFairQueue(raw.queue);
    }
    return raw;
  });
  if (approvedItem) showToast(t('toastApproved'));
}

async function rejectPendingTrack(trackId) {
  if (!state.roomCode) return;
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.pendingQueue = (Array.isArray(raw.pendingQueue) ? raw.pendingQueue : Object.values(raw.pendingQueue || {}))
      .filter((x) => x.id !== trackId || (state.role !== 'host' && x.addedByClientId !== state.clientId));
    return raw;
  });
}

async function approveAllPending() {
  if (state.role !== 'host' || !state.roomCode) return;
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.pendingQueue = Array.isArray(raw.pendingQueue) ? raw.pendingQueue : Object.values(raw.pendingQueue || {});
    if (raw.pendingQueue.length === 0) return null;
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {}, mvpScores: {} };
    raw.stats.requesterCounts = raw.stats.requesterCounts || {};

    while (raw.pendingQueue.length > 0 && raw.queue.length < 300) {
      const item = raw.pendingQueue.shift();
      const safeKey = sanitizeFbKey(item.addedBy);
      raw.stats.requesterCounts[safeKey] = (raw.stats.requesterCounts[safeKey] || 0) + 1;
      if (!raw.currentTrack) {
        raw.currentTrack = item;
        raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
      } else {
        raw.queue.push(item);
      }
    }
    if (raw.settings?.fairQueue) raw.queue = applyFairQueue(raw.queue);
    return raw;
  });
  showToast(t('toastApproved'));
}

function computeKaraokeScore(track) {
  const reactions = Number(track.reactionCount) || 0;
  const mic = Number(track.micBonus) || 0;
  // Deterministic + lively score between 82 and 100 boosted by crowd reactions & mic energy
  const seed = String(track.id || track.title || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  const base = 82 + (seed % 5);
  const rawScore = Math.min(100, base + Math.min(11, reactions * 2) + Math.min(7, mic));
  const grade = rawScore >= 97 ? 'S+ GOLDEN MIC' : rawScore >= 93 ? 'S SUPERSTAR' : rawScore >= 88 ? 'A+ CROWD FAVORITE' : 'A NICE VOICE';
  return { score: rawScore, grade, reactions };
}

async function advanceTrack(expectedTrackId = null, withScore = true) {
  if ((state.role !== 'host' && state.role !== 'stage') || !state.roomCode) return;
  let scoreEvent = null;

  await dbMutateRoom(state.roomCode, (raw) => {
    if (expectedTrackId && (!raw.currentTrack || raw.currentTrack.id !== expectedTrackId)) return null;
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    if (!raw.currentTrack && raw.queue.length === 0) return null;
    raw.history = Array.isArray(raw.history) ? raw.history : Object.values(raw.history || {});
    raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {}, mvpScores: {} };
    raw.stats.mvpScores = raw.stats.mvpScores || {};

    if (raw.currentTrack) {
      const finished = raw.currentTrack;
      if (withScore) {
        const res = computeKaraokeScore(finished);
        finished.finalScore = res.score;
        finished.grade = res.grade;
        const singerName = finished.addedBy || 'Singer';
        const safeKey = sanitizeFbKey(singerName);
        const prev = raw.stats.mvpScores[safeKey] || { name: singerName, totalScore: 0, bestScore: 0, songs: 0 };
        raw.stats.mvpScores[safeKey] = {
          name: singerName,
          totalScore: prev.totalScore + res.score,
          bestScore: Math.max(prev.bestScore, res.score),
          songs: prev.songs + 1,
          lastTitle: finished.title,
        };
        scoreEvent = {
          type: 'karaoke_score',
          singer: singerName,
          title: finished.title,
          score: res.score,
          grade: res.grade,
          reactions: res.reactions,
        };
      }
      raw.history.unshift({ ...finished, playedAt: serverNow() });
      if (raw.history.length > 100) raw.history.pop();
      raw.stats.totalSongsPlayed = (raw.stats.totalSongsPlayed || 0) + 1;
    }

    if (raw.queue.length > 0) {
      raw.currentTrack = raw.queue.shift();
      raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
    } else {
      raw.currentTrack = null;
      raw.playback = { status: 'idle', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
    }
    return raw;
  });

  state.trackMicBonus = 0;
  if (scoreEvent) {
    await dbSendEvent(state.roomCode, scoreEvent);
  }
}

async function playQueueItemNow(trackId) {
  if (state.role !== 'host' || !state.roomCode) return;
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    raw.history = Array.isArray(raw.history) ? raw.history : Object.values(raw.history || {});
    raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {}, mvpScores: {} };
    const idx = raw.queue.findIndex((x) => x.id === trackId);
    if (idx === -1) return null;
    const [picked] = raw.queue.splice(idx, 1);
    if (raw.currentTrack) {
      raw.history.unshift({ ...raw.currentTrack, playedAt: serverNow() });
      if (raw.history.length > 100) raw.history.pop();
      raw.stats.totalSongsPlayed = (raw.stats.totalSongsPlayed || 0) + 1;
    }
    raw.currentTrack = picked;
    raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
    return raw;
  });
}

async function updateRoomSettings(patch) {
  if (state.role !== 'host' || !state.roomCode) return;
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.settings = raw.settings || {};
    if (typeof patch.locked === 'boolean') raw.locked = patch.locked;
    if (typeof patch.announcement === 'string') raw.announcement = patch.announcement;
    for (const [k, v] of Object.entries(patch)) {
      if (k !== 'locked' && k !== 'announcement') raw.settings[k] = v;
    }
    if (patch.fairQueue === true && Array.isArray(raw.queue)) raw.queue = applyFairQueue(raw.queue);
    if (patch.playbackSpeed && raw.playback) raw.playback.speed = patch.playbackSpeed;
    return raw;
  });
}

// ==================== YOUTUBE IFRAME PLAYER ====================
window.onYouTubeIframeAPIReady = () => {
  if (state.room && state.room.currentTrack) ensurePlayerAndPlay(state.room.currentTrack);
};

function fadeVolumeTo(targetVol, durationMs = 700) {
  if (!state.ytPlayer || typeof state.ytPlayer.getVolume !== 'function' || state.isMuted) return;
  const startVol = state.ytPlayer.getVolume() || 0;
  const steps = 14;
  let i = 0;
  const timer = setInterval(() => {
    i++;
    const v = Math.round(startVol + ((targetVol - startVol) * i) / steps);
    try { state.ytPlayer.setVolume(Math.max(0, Math.min(100, v))); } catch (_) {}
    if (i >= steps) clearInterval(timer);
  }, durationMs / steps);
}

function applyAudioSettingsToPlayer() {
  if (!state.ytPlayer || !state.room) return;
  const s = state.room.settings || {};
  try {
    if (typeof state.ytPlayer.setPlaybackRate === 'function') state.ytPlayer.setPlaybackRate(s.playbackSpeed || 1);
    if (state.isMuted || state.role === 'guest') {
      state.ytPlayer.mute();
    } else {
      state.ytPlayer.unMute();
      state.ytPlayer.setVolume(s.volumeCap || 100);
    }
  } catch (_) {}
}

function ensurePlayerAndPlay(track) {
  if (!track || !track.videoId) return;
  const isStage = state.role === 'stage';
  const mountId = isStage ? 'stage-yt-container' : 'yt-player-container';
  $(isStage ? 'stage-screen-idle' : 'stage-idle').classList.add('hidden');

  if (!window.YT || !window.YT.Player) {
    setTimeout(() => {
      if (state.room?.currentTrack?.id === track.id) ensurePlayerAndPlay(track);
    }, 350);
    return;
  }

  const targetVol = state.room?.settings?.volumeCap || 100;
  const autoFade = state.room?.settings?.autoFade !== false;
  const speed = state.room?.settings?.playbackSpeed || 1;

  if (!state.ytPlayer || state.ytMountId !== mountId) {
    destroyPlayer();
    state.ytMountId = mountId;
    state.loadedTrackId = track.id;
    state.ytPlayer = new window.YT.Player(mountId, {
      host: 'https://www.youtube-nocookie.com',
      videoId: track.videoId,
      playerVars: {
        autoplay: 1,
        mute: state.isMuted || state.role === 'guest' ? 1 : 0,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        controls: state.role === 'guest' ? 0 : 1,
        origin: location.origin,
      },
      events: {
        onReady: (e) => {
          try {
            e.target.setPlaybackRate(speed);
            if (state.isMuted || state.role === 'guest') {
              e.target.mute();
            } else {
              e.target.unMute();
              if (autoFade) { e.target.setVolume(10); fadeVolumeTo(targetVol, 900); }
              else e.target.setVolume(targetVol);
            }
            e.target.playVideo();
            // Immediately align to live room timestamp on ready
            if (state.room?.playback) {
              setTimeout(() => syncRemotePlayback(state.room.playback, true), 250);
            }
          } catch (_) {}
        },
        onStateChange: (e) => {
          if (state.role === 'host' || state.role === 'stage') {
            if (e.data === window.YT.PlayerState.ENDED) advanceTrack(state.loadedTrackId, true);
            else if (state.role === 'host' && e.data === window.YT.PlayerState.PLAYING) broadcastPlayback('playing');
            else if (state.role === 'host' && e.data === window.YT.PlayerState.PAUSED) broadcastPlayback('paused');
          }
        },
        onError: () => {
          if (state.role === 'host' || state.role === 'stage') {
            setTimeout(() => advanceTrack(state.loadedTrackId, false), 1500);
          }
        },
      },
    });
  } else if (state.loadedTrackId !== track.id) {
    state.loadedTrackId = track.id;
    try {
      if (!state.isMuted && autoFade && state.role !== 'guest') state.ytPlayer.setVolume(10);
      state.ytPlayer.loadVideoById(track.videoId);
      state.ytPlayer.setPlaybackRate(speed);
      if (!state.isMuted && autoFade && state.role !== 'guest') fadeVolumeTo(targetVol, 900);
      else applyAudioSettingsToPlayer();
    } catch (_) {}
  }
}

async function broadcastPlayback(forceStatus) {
  if (!state.ytPlayer || !state.room?.currentTrack || !state.roomCode) return;
  try {
    const ytState = state.ytPlayer.getPlayerState ? state.ytPlayer.getPlayerState() : -1;
    const status = forceStatus || (ytState === 1 ? 'playing' : ytState === 2 ? 'paused' : 'idle');
    const position = state.ytPlayer.getCurrentTime ? state.ytPlayer.getCurrentTime() : 0;
    const playback = { status, position, speed: state.room.settings?.playbackSpeed || 1, updatedAt: serverNow() };
    if (state.useFirebase) {
      await update(ref(state.db, `rooms/${state.roomCode}/playback`), playback);
    } else {
      const raw = localReadRoom(state.roomCode);
      if (raw) { raw.playback = playback; localWriteRoom(state.roomCode, raw); }
    }
  } catch (_) {}
}

function syncRemotePlayback(playback, forceImmediate = false) {
  if (!state.ytPlayer || !playback) return;
  if (state.role === 'host' && !state.isMuted) return; // Admin is local master when unmuted
  try {
    const spd = playback.speed || 1;
    if (typeof state.ytPlayer.setPlaybackRate === 'function') state.ytPlayer.setPlaybackRate(spd);
    if (playback.status === 'playing') {
      const current = state.ytPlayer.getCurrentTime ? state.ytPlayer.getCurrentTime() : 0;
      const elapsed = Math.max(0, (serverNow() - (playback.updatedAt || serverNow())) / 1000);
      const target = (playback.position || 0) + elapsed * spd;
      const drift = Math.abs(current - target);
      const threshold = forceImmediate ? 0.35 : 0.45;
      if (drift > threshold && (forceImmediate || Date.now() - state.lastSeekTs > 2200)) {
        state.lastSeekTs = Date.now();
        state.ytPlayer.seekTo(target, true);
      }
      if (state.ytPlayer.getPlayerState && state.ytPlayer.getPlayerState() !== 1) state.ytPlayer.playVideo();
    } else if (playback.status === 'paused') {
      if (state.ytPlayer.getPlayerState && state.ytPlayer.getPlayerState() === 1) state.ytPlayer.pauseVideo();
    }
  } catch (_) {}
}

// ==================== QR CODE ====================
function generateQrDataUrl(text, size = 420) {
  if (typeof window.qrcode === 'function') {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const margin = Math.round(size * 0.06);
    const cell = (size - margin * 2) / count;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#06070d';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect(
            Math.floor(margin + c * cell),
            Math.floor(margin + r * cell),
            Math.ceil(cell),
            Math.ceil(cell)
          );
        }
      }
    }
    return canvas.toDataURL('image/png');
  }
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=10&data=${encodeURIComponent(text)}`;
}

async function renderQrCode(code) {
  const joinUrl = getRoomJoinUrl(code);
  $('display-join-url').textContent = joinUrl;
  $('qr-zoom-url').textContent = joinUrl;
  $('display-room-code').textContent = code;
  $('qr-zoom-code').textContent = code;
  $('stage-room-code').textContent = code;
  try {
    const dataUrl = generateQrDataUrl(joinUrl, 420);
    state.qrDataUrl = dataUrl;
    $('qr-preview-img').src = dataUrl;
    $('qr-zoom-img').src = dataUrl;
    $('stage-qr-img').src = dataUrl;
  } catch (_) {}
}

// ==================== RENDER VIEWS ====================
function renderActiveView() {
  if (!state.room) return;
  if (state.role === 'stage') renderStageScreenUI();
  else renderRoomUI();
}

function renderStageScreenUI() {
  const room = state.room;
  $('stage-room-name').textContent = room.name;
  $('stage-online-count').textContent = room.participantCount || 1;
  $('stage-room-code').textContent = room.code;

  // Announcement bar
  const annBar = $('stage-announcement-bar');
  if (room.announcement) {
    annBar.textContent = `📢 ${room.announcement}`;
    annBar.classList.remove('hidden');
  } else {
    annBar.classList.add('hidden');
  }

  // Rhythm lights
  const frame = $('stage-video-frame');
  frame.classList.remove('rhythm-off', 'rhythm-slow', 'rhythm-medium', 'rhythm-fast');
  frame.classList.add(`rhythm-${room.settings.rhythmLights || 'medium'}`);

  // Message overlay position
  const msgOv = $('stage-message-overlay');
  msgOv.classList.toggle('pos-top', room.settings.messagePosition === 'top');
  msgOv.classList.toggle('pos-bottom', room.settings.messagePosition !== 'top');

  // Audio button & 1-tap unmute overlay state
  $('btn-stage-audio').classList.toggle('active', !state.isMuted);
  $('stage-audio-label').textContent = state.isMuted ? t('stageAudioMuted') : t('stageAudioOn');
  const unmuteBanner = $('stage-unmute-overlay');
  if (unmuteBanner) {
    unmuteBanner.classList.toggle('hidden', !state.isMuted || !room.currentTrack);
  }

  // Stage MVP Pill
  const topMvp = getSortedMvpList(room)[0];
  const stageMvpPill = $('stage-mvp-pill');
  if (stageMvpPill) {
    if (topMvp) {
      stageMvpPill.textContent = `🏆 MVP: ${topMvp.name} (${topMvp.bestScore})`;
      stageMvpPill.classList.remove('hidden');
    } else {
      stageMvpPill.classList.add('hidden');
    }
  }

  // Now Playing
  if (room.currentTrack) {
    $('stage-now-title').textContent = room.currentTrack.title;
    $('stage-now-singer').textContent = `🎤 ${t('requestedBy')} ${room.currentTrack.addedBy}`;
    $('stage-eq-bars').classList.remove('hidden');
    ensurePlayerAndPlay(room.currentTrack);
    applyAudioSettingsToPlayer();
  } else {
    $('stage-now-title').textContent = '—';
    $('stage-now-singer').textContent = '🎤 —';
    $('stage-eq-bars').classList.add('hidden');
    $('stage-screen-idle').classList.remove('hidden');
    if (state.ytPlayer && state.loadedTrackId) {
      try { state.ytPlayer.stopVideo(); } catch (_) {}
      state.loadedTrackId = null;
    }
  }

  // Up Next 3 Singers Ticker
  const nextList = $('stage-upnext-list');
  nextList.innerHTML = '';
  const upcoming = (room.queue || []).slice(0, 3);
  if (upcoming.length === 0) {
    nextList.innerHTML = `<div style="color:var(--muted); font-size:0.84rem;">${t('stageNoNext')}</div>`;
  } else {
    upcoming.forEach((item, idx) => {
      const chip = document.createElement('div');
      chip.className = 'stage-next-chip';
      chip.innerHTML = `
        <div class="sn-title">#${idx + 1} ${escapeHtml(item.title)}</div>
        <div class="sn-singer">🎤 ${escapeHtml(item.addedBy)}</div>
      `;
      nextList.appendChild(chip);
    });
  }
}

function renderRoomUI() {
  const room = state.room;
  const isHost = state.role === 'host';

  document.querySelectorAll('.host-only').forEach((el) => el.classList.toggle('hidden', !isHost));
  const badge = $('room-role-badge');
  badge.textContent = isHost ? 'Admin' : 'Guest';
  badge.className = `brand-pill ${isHost ? 'admin-pill' : 'guest-pill'}`;

  $('topbar-room-name').textContent = room.name;
  $('topbar-online-count').textContent = room.participantCount || 1;
  $('participant-count-label').textContent = room.participantCount || 1;
  $('guest-muted-banner').classList.toggle('hidden', isHost);

  const isLockedOrPin = Boolean(room.locked || room.hasPin);
  $('room-lock-status').innerHTML = room.hasPin
    ? `🔒 <span>${t('roomLockedWithPin')}</span>`
    : room.locked
      ? `🔒 <span>${t('roomLocked')}</span>`
      : `🔓 <span>${t('roomOpen')}</span>`;
  $('btn-toggle-lock').classList.toggle('locked', isLockedOrPin);
  const lockIcon = $('lock-btn-icon');
  if (lockIcon) lockIcon.textContent = isLockedOrPin ? '🔓' : '🔒';
  $('lock-btn-text').textContent = isLockedOrPin ? t('roomUnlockBtn') : t('roomLocked');
  const pinToolBtn = $('btn-room-pin');
  if (pinToolBtn) pinToolBtn.classList.toggle('pin-active', Boolean(room.hasPin));

  const stageCard = $('stage-card');
  stageCard.classList.remove('rhythm-off', 'rhythm-slow', 'rhythm-medium', 'rhythm-fast');
  stageCard.classList.add(`rhythm-${room.settings.rhythmLights || 'medium'}`);
  document.querySelectorAll('#rhythm-pills .rhythm-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.rhythm === room.settings.rhythmLights);
  });

  const msgOverlay = $('message-overlay');
  msgOverlay.classList.toggle('pos-top', room.settings.messagePosition === 'top');
  msgOverlay.classList.toggle('pos-bottom', room.settings.messagePosition !== 'top');

  $('toggle-fair-queue').checked = Boolean(room.settings.fairQueue);
  if ($('toggle-approval-mode')) $('toggle-approval-mode').checked = Boolean(room.settings.approvalMode);
  if ($('select-max-per-guest')) $('select-max-per-guest').value = String(room.settings.maxPerGuest || 0);
  if ($('select-room-ttl')) $('select-room-ttl').value = String(room.settings.roomTtlHours || 12);
  $('set-emojis-enabled').checked = room.settings.emojisEnabled !== false;
  $('set-messages-enabled').checked = room.settings.messagesEnabled !== false;
  $('set-profanity-filter').checked = room.settings.profanityFilter !== false;
  $('set-msg-position').value = room.settings.messagePosition || 'bottom';
  $('set-msg-style').value = room.settings.messageStyle || 'popup';
  $('tuner-autofade').checked = room.settings.autoFade !== false;
  $('tuner-vol-slider').value = room.settings.volumeCap || 100;
  $('tuner-vol-val').textContent = `${room.settings.volumeCap || 100}%`;
  document.querySelectorAll('#tuner-speed-grid button').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.speed) === Number(room.settings.playbackSpeed || 1));
  });

  if (room.currentTrack) {
    $('now-playing-title').textContent = room.currentTrack.title;
    $('now-playing-sub').textContent = `${room.currentTrack.author} • ${t('requestedBy')} ${room.currentTrack.addedBy}`;
    $('room-eq-bars').classList.remove('hidden');
    ensurePlayerAndPlay(room.currentTrack);
    applyAudioSettingsToPlayer();
  } else {
    $('now-playing-title').textContent = '—';
    $('now-playing-sub').textContent = '';
    $('room-eq-bars').classList.add('hidden');
    $('stage-idle').classList.remove('hidden');
    if (state.ytPlayer && state.loadedTrackId) {
      try { state.ytPlayer.stopVideo(); } catch (_) {}
      state.loadedTrackId = null;
    }
  }
  $('btn-mute-toggle').textContent = state.isMuted ? '🔇' : '🔊';

  // Participants
  const pList = $('participant-list');
  pList.innerHTML = '';
  for (const p of room.participants) {
    const chip = document.createElement('span');
    const cls = p.role === 'host' ? 'is-host' : p.role === 'stage' ? 'is-stage' : '';
    const icon = p.role === 'host' ? '👑' : p.role === 'stage' ? '🎤' : '🎧';
    chip.className = `participant-chip ${cls}`;
    chip.innerHTML = `${icon} ${escapeHtml(p.nickname)}`;
    if (isHost && p.clientId !== state.clientId && p.role !== 'stage') {
      const kick = document.createElement('button');
      kick.className = 'kick-x';
      kick.textContent = '✕';
      kick.onclick = () => {
        if (state.role !== 'host') return;
        dbMutateRoom(state.roomCode, (raw) => {
          raw.kicked = raw.kicked || {};
          raw.kicked[p.clientId] = true;
          if (raw.participants) delete raw.participants[p.clientId];
          return raw;
        });
      };
      chip.appendChild(kick);
    }
    pList.appendChild(chip);
  }

  $('queue-count').textContent = room.queue.length;
  $('history-count').textContent = room.history.length;
  const pendingCount = (room.pendingQueue || []).length;
  const pendingBadge = $('pending-badge');
  if (pendingBadge) {
    pendingBadge.textContent = pendingCount;
    pendingBadge.classList.toggle('hidden', pendingCount === 0);
  }
  const pendingBar = $('pending-actions-bar');
  if (pendingBar) {
    pendingBar.classList.toggle('hidden', state.activeQueueTab !== 'pending' || pendingCount === 0);
  }
  renderQueueList();
  renderPendingList();
  renderHistoryList();
  renderMvpLeaderboard();
}

function getSortedMvpList(room) {
  return Object.values(room?.stats?.mvpScores || {})
    .sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0) || (b.totalScore || 0) - (a.totalScore || 0));
}

function renderMvpLeaderboard() {
  const list = $('mvp-list');
  if (!list || !state.room) return;
  const sorted = getSortedMvpList(state.room).slice(0, 5);
  list.innerHTML = '';
  if (sorted.length === 0) {
    list.innerHTML = `<div class="empty-state" style="padding:14px 8px;">${t('mvpEmpty')}</div>`;
    return;
  }
  const medals = ['🥇', '🥈', '🥉', '4.', '5.'];
  sorted.forEach((m, idx) => {
    const row = document.createElement('div');
    row.className = `mvp-row ${idx === 0 ? 'rank-1' : ''}`;
    row.innerHTML = `
      <div style="min-width:0;">
        <div style="font-weight:700; font-size:0.88rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
          ${medals[idx] || ''} ${escapeHtml(m.name)}
        </div>
        <div style="font-size:0.72rem; color:var(--muted);">
          ${Number(m.songs) || 1} ${state.lang === 'th' ? 'เพลง' : 'songs'} • ${state.lang === 'th' ? 'รวม' : 'total'} ${Number(m.totalScore) || 0}
        </div>
      </div>
      <div class="mvp-score-pill">${Number(m.bestScore) || 0} pts</div>
    `;
    list.appendChild(row);
  });
}

function showScoreOverlay(ev) {
  const targets = [$('room-score-overlay'), $('stage-score-overlay')].filter(Boolean);
  const safeScore = Math.min(100, Math.max(0, Math.round(Number(ev.score) || 90)));
  const safeReactions = Math.max(0, Math.round(Number(ev.reactions) || 0));
  playScoreChime(safeScore);
  targets.forEach((box) => {
    box.innerHTML = `
      <div class="score-card-pop">
        <div class="score-grade">${escapeHtml(ev.grade || 'S SUPERSTAR')}</div>
        <div style="font-size:0.9rem; color:var(--muted);">${escapeHtml(ev.title || '')}</div>
        <div class="score-big-num">${safeScore}<span style="font-size:1.3rem;">/100</span></div>
        <div style="font-size:1rem; font-weight:700; color:#fff;">🎤 ${escapeHtml(ev.singer || 'Singer')}</div>
        <div style="font-size:0.8rem; color:var(--cyan); margin-top:4px;">🔥 ${safeReactions} Crowd Reactions</div>
      </div>
    `;
    box.classList.remove('hidden');
  });
  clearTimeout(state.scoreHideTimer);
  state.scoreHideTimer = setTimeout(() => {
    targets.forEach((box) => box.classList.add('hidden'));
  }, 4800);
}

function renderPendingList() {
  const list = $('pending-list');
  if (!list) return;
  const pending = state.room?.pendingQueue || [];
  const isHost = state.role === 'host';
  list.innerHTML = '';
  if (pending.length === 0) {
    list.innerHTML = `<div class="empty-state">${t('emptyPending')}</div>`;
    return;
  }
  pending.forEach((item, idx) => {
    const row = document.createElement('div');
    const isMine = item.addedByClientId === state.clientId;
    row.className = `queue-item ${isMine ? 'is-mine' : ''}`;
    const canRemove = isHost || isMine;
    row.innerHTML = `
      <div class="queue-idx">${idx + 1}</div>
      <img class="queue-thumb" src="${escapeHtml(safeThumbnailUrl(item.thumbnail, item.videoId))}" alt="" />
      <div class="queue-info">
        <div class="queue-title">${escapeHtml(item.title)}</div>
        <div class="queue-sub">⏳ ${t('requestedBy')} ${escapeHtml(item.addedBy)}</div>
      </div>
      <div class="queue-actions">
        ${isHost ? `<button class="icon-sm-btn" style="background:rgba(34,255,136,0.2); color:var(--green);" data-approve="${item.id}" title="${t('approveBtn')}">✅</button>` : ''}
        ${isHost ? `<button class="icon-sm-btn" data-approve-now="${item.id}" title="${t('playNowBtn')}">▶</button>` : ''}
        ${canRemove ? `<button class="icon-sm-btn del" data-reject="${item.id}" title="${t('rejectBtn')}">✕</button>` : ''}
      </div>
    `;
    list.appendChild(row);
  });
  list.querySelectorAll('[data-approve]').forEach((b) => { b.onclick = () => approvePendingTrack(b.dataset.approve, false); });
  list.querySelectorAll('[data-approve-now]').forEach((b) => { b.onclick = () => approvePendingTrack(b.dataset.approveNow, true); });
  list.querySelectorAll('[data-reject]').forEach((b) => { b.onclick = () => rejectPendingTrack(b.dataset.reject); });
}

function renderQueueList() {
  const list = $('queue-list');
  const queue = state.room?.queue || [];
  const isHost = state.role === 'host';
  list.innerHTML = '';
  if (queue.length === 0) {
    list.innerHTML = `<div class="empty-state">${t('emptyQueue')}</div>`;
    return;
  }
  queue.forEach((item, idx) => {
    const row = document.createElement('div');
    const isMine = item.addedByClientId === state.clientId;
    row.className = `queue-item ${isMine ? 'is-mine' : ''}`;
    const canDelete = isHost || isMine;
    row.innerHTML = `
      <div class="queue-idx">${idx + 1}</div>
      <img class="queue-thumb" src="${escapeHtml(safeThumbnailUrl(item.thumbnail, item.videoId))}" alt="" />
      <div class="queue-info">
        <div class="queue-title">${escapeHtml(item.title)}</div>
        <div class="queue-sub">${escapeHtml(item.author)} • ${t('requestedBy')} ${escapeHtml(item.addedBy)}</div>
      </div>
      <div class="queue-actions">
        ${isHost ? `<button class="icon-sm-btn" data-now="${item.id}" title="${t('playNowBtn')}">▶</button>` : ''}
        ${isHost && idx > 0 ? `<button class="icon-sm-btn" data-up="${item.id}" title="${t('playNextBtn')}">⬆</button>` : ''}
        ${canDelete ? `<button class="icon-sm-btn del" data-del="${item.id}" title="${t('removeBtn')}">✕</button>` : ''}
      </div>
    `;
    list.appendChild(row);
  });

  list.querySelectorAll('[data-now]').forEach((b) => {
    b.onclick = () => playQueueItemNow(b.dataset.now);
  });
  list.querySelectorAll('[data-up]').forEach((b) => {
    b.onclick = () => {
      if (state.role !== 'host') return;
      dbMutateRoom(state.roomCode, (raw) => {
        raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
        const idx = raw.queue.findIndex((x) => x.id === b.dataset.up);
        if (idx > 0) { const [moved] = raw.queue.splice(idx, 1); raw.queue.unshift(moved); }
        return raw;
      });
    };
  });
  list.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = () => dbMutateRoom(state.roomCode, (raw) => {
      raw.queue = (Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {})).filter(
        (x) => x.id !== b.dataset.del || (state.role !== 'host' && x.addedByClientId !== state.clientId)
      );
      return raw;
    });
  });
}

function renderHistoryList() {
  const list = $('history-list');
  const history = state.room?.history || [];
  list.innerHTML = '';
  if (history.length === 0) {
    list.innerHTML = `<div class="empty-state">${t('emptyHistory')}</div>`;
    return;
  }
  history.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'queue-item';
    row.innerHTML = `
      <div class="queue-idx">${idx + 1}</div>
      <img class="queue-thumb" src="${escapeHtml(safeThumbnailUrl(item.thumbnail, item.videoId))}" alt="" />
      <div class="queue-info">
        <div class="queue-title">${escapeHtml(item.title)}</div>
        <div class="queue-sub">${escapeHtml(item.author)} • ${t('requestedBy')} ${escapeHtml(item.addedBy)}</div>
      </div>
      <div class="queue-actions">
        <button class="icon-sm-btn" data-readd="${idx}">+ ${t('readdBtn')}</button>
      </div>
    `;
    list.appendChild(row);
  });
  list.querySelectorAll('[data-readd]').forEach((b) => {
    b.onclick = () => { const track = history[Number(b.dataset.readd)]; if (track) addTrackToRoom(track); };
  });
}

// ==================== EMOJIS & MESSAGES ====================
function spawnFloatingEmoji(emoji) {
  const target = state.role === 'stage' ? $('stage-emoji-overlay') : $('emoji-overlay');
  if (!target) return;
  const el = document.createElement('div');
  el.className = 'floating-emoji';
  el.textContent = String(emoji || '').slice(0, 8);
  el.style.left = `${8 + Math.random() * 84}%`;
  target.appendChild(el);
  setTimeout(() => el.remove(), 2900);
}

function spawnPartyMessage(sender, text) {
  const target = state.role === 'stage' ? $('stage-message-overlay') : $('message-overlay');
  if (!target) return;
  const style = state.room?.settings?.messageStyle || 'popup';
  const el = document.createElement('div');
  if (style === 'scroll') {
    el.className = 'party-msg-marquee';
    el.innerHTML = `<strong style="color:var(--cyan);">${escapeHtml(sender)}:</strong> ${escapeHtml(text)}`;
    target.appendChild(el);
    setTimeout(() => el.remove(), 8600);
  } else {
    el.className = 'party-msg-pill';
    el.innerHTML = `<strong>${escapeHtml(sender)}</strong> ${escapeHtml(text)}`;
    target.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.35s';
      setTimeout(() => el.remove(), 360);
    }, 5500);
  }
}

// ==================== IN-APP SEARCH, CATALOG & PLAYLIST IMPORT ====================
function getLocalCatalogMatches(queryText) {
  const qLower = String(queryText || '').trim().toLowerCase();
  if (!qLower) return [];
  const results = [];
  const seenIds = new Set();
  const localPool = [...(window.MusicKHistory ? window.MusicKHistory.load() : []), ...(window.MUSICK_CATALOG || [])];
  for (const item of localPool) {
    if (!item || !item.videoId || seenIds.has(item.videoId)) continue;
    if (`${item.title} ${item.author}`.toLowerCase().includes(qLower)) {
      seenIds.add(item.videoId);
      results.push({
        videoId: item.videoId,
        title: item.title || `YouTube (${item.videoId})`,
        author: item.author || 'YouTube',
        thumbnail: safeThumbnailUrl(item.thumbnail, item.videoId),
        durationSec: Number(item.durationSec) || 0,
      });
      if (results.length >= 6) break;
    }
  }
  return results;
}

async function searchYouTubeTracks(queryText) {
  const q = String(queryText || '').trim();
  const qLower = q.toLowerCase();
  const results = [];
  const seenIds = new Set();
  const pushUnique = (item) => {
    if (!item || !item.videoId || seenIds.has(item.videoId)) return;
    seenIds.add(item.videoId);
    results.push({
      videoId: item.videoId,
      title: item.title || `YouTube (${item.videoId})`,
      author: item.author || 'YouTube',
      thumbnail: safeThumbnailUrl(item.thumbnail, item.videoId),
      durationSec: Number(item.durationSec) || 0,
    });
  };

  // 1. Optional Custom Cloudflare Worker Proxy
  const proxyUrl = (window.MUSICK_SEARCH_PROXY_URL || '').trim().replace(/\/+$/, '');
  if (proxyUrl) {
    try {
      const r = await fetchWithTimeout(`${proxyUrl}/search?q=${encodeURIComponent(q)}`, 4500);
      if (r.ok) {
        const d = await r.json();
        (d.items || []).forEach(pushUnique);
      }
    } catch (_) {}
  }

  // 2. Optional YouTube Data API v3 Key
  const ytKey = (window.MUSICK_YOUTUBE_API_KEY || '').trim();
  if (results.length === 0 && ytKey) {
    try {
      const api = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=8&q=${encodeURIComponent(q)}&key=${encodeURIComponent(ytKey)}`;
      const r = await fetchWithTimeout(api, 4500);
      if (r.ok) {
        const d = await r.json();
        (d.items || []).forEach((i) => {
          if (i.id?.videoId) {
            pushUnique({
              videoId: i.id.videoId,
              title: i.snippet?.title,
              author: i.snippet?.channelTitle,
              thumbnail: i.snippet?.thumbnails?.medium?.url,
            });
          }
        });
      }
    } catch (_) {}
  }

  // 3. Live Zero-Config CORS YouTube Search via Piped (8s timeout via AbortController for full Safari/mobile support)
  if (results.length === 0) {
    try {
      const r = await fetchWithTimeout(`https://api.piped.private.coffee/search?q=${encodeURIComponent(q)}&filter=videos`, 8000);
      if (r.ok) {
        const d = await r.json();
        (d.items || []).slice(0, 8).forEach((item) => {
          const vid = extractYouTubeVideoId(item.url || '', true);
          if (vid) {
            pushUnique({
              videoId: vid,
              title: item.title,
              author: item.uploaderName || 'YouTube',
              thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
              durationSec: Number(item.duration) || 0,
            });
          }
        });
      }
    } catch (_) {}
  }

  // 4. Local Catalog & Personal Request History Matches
  const localPool = [...(window.MusicKHistory ? window.MusicKHistory.load() : []), ...(window.MUSICK_CATALOG || [])];
  for (const item of localPool) {
    if (`${item.title} ${item.author}`.toLowerCase().includes(qLower)) {
      pushUnique(item);
      if (results.length >= 12) break;
    }
  }
  return results;
}

let activeSearchSeq = 0;
let searchDebounceTimer = null;
let lastRenderedSearchQuery = '';

function renderSearchDropdownResults(cleanQ, items, isLoadingOnline = false) {
  const dd = $('search-dropdown');
  const ytSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQ)}`;
  const ytKaraokeUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQ + ' karaoke')}`;

  dd.classList.remove('hidden');
  dd.innerHTML = '';

  const header = document.createElement('div');
  header.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; font-size:0.8rem; color:var(--muted);';
  let statusText = '';
  if (isLoadingOnline) {
    statusText = items.length > 0
      ? (state.lang === 'th' ? `🔍 พบในคลัง ${items.length} เพลง • กำลังค้นหาเพิ่มจาก YouTube...` : `🔍 ${items.length} local matches • searching YouTube...`)
      : (state.lang === 'th' ? '🔍 กำลังค้นหาเพลง YouTube...' : '🔍 Searching YouTube...');
  } else if (items.length > 0) {
    statusText = state.lang === 'th' ? `พบ ${items.length} เพลง — กด + เพิ่ม เข้าคิวได้เลย` : `Found ${items.length} tracks — tap + Queue`;
  } else {
    statusText = state.lang === 'th' ? 'ไม่พบผลลัพธ์ตรงคำค้น — ค้นหาใน YouTube แล้ววางลิงก์ได้' : 'No instant match — open YouTube & paste link';
  }
  header.innerHTML = `<span>${statusText}</span><button type="button" id="btn-close-search" class="icon-sm-btn">✕</button>`;
  dd.appendChild(header);

  // Quick action buttons right at the top so users never have to scroll to find Karaoke/YouTube/Paste!
  const actionBar = document.createElement('div');
  actionBar.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap; padding-bottom:8px; margin-bottom:6px; border-bottom:1px solid var(--border);';
  actionBar.innerHTML = `
    <a href="${ytKaraokeUrl}" target="_blank" rel="noopener" class="pill-btn mic-launch" style="text-decoration:none; font-size:0.76rem; padding:5px 10px;">🎤 ${state.lang === 'th' ? 'คาราโอเกะ YouTube' : 'YouTube Karaoke'}</a>
    <a href="${ytSearchUrl}" target="_blank" rel="noopener" class="pill-btn active" style="text-decoration:none; font-size:0.76rem; padding:5px 10px;">🔎 ${t('openYtBtn')}</a>
    <button type="button" class="pill-btn" id="btn-paste-clipboard" style="font-size:0.76rem; padding:5px 10px;">📋 ${t('pasteBtn')}</button>
  `;
  dd.appendChild(actionBar);

  items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'search-result-item';
    const dur = formatDuration(item.durationSec);
    row.innerHTML = `
      <img src="${escapeHtml(item.thumbnail)}" alt="" />
      <div class="search-result-info">
        <div class="search-result-title">${escapeHtml(item.title)}</div>
        <div class="search-result-sub">${escapeHtml(item.author)}${dur ? ` • ${dur}` : ''}</div>
      </div>
      <button type="button" class="pill-btn active" style="padding:6px 12px; font-size:0.78rem;">+ ${state.lang === 'th' ? 'เพิ่ม' : 'Queue'}</button>
    `;
    row.querySelector('button').onclick = async () => {
      await addTrackToRoom(item);
      $('input-search').value = '';
      lastRenderedSearchQuery = '';
      dd.classList.add('hidden');
    };
    dd.appendChild(row);
  });

  $('btn-paste-clipboard').onclick = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) { $('input-search').value = clip; handleSearchSubmit(new Event('submit')); }
    } catch (_) { showToast(t('toastInvalidUrl')); }
  };
  $('btn-close-search').onclick = () => dd.classList.add('hidden');
}

async function runKeywordSearch(q) {
  const cleanQ = String(q || '').trim();
  if (!cleanQ) return;
  const seq = ++activeSearchSeq;
  lastRenderedSearchQuery = cleanQ;

  // Instantly show local catalog/history matches + quick actions while fetching live YouTube results
  const localInstant = getLocalCatalogMatches(cleanQ);
  renderSearchDropdownResults(cleanQ, localInstant, true);

  const items = await searchYouTubeTracks(cleanQ);
  if (seq !== activeSearchSeq) return; // ignore stale out-of-order responses
  renderSearchDropdownResults(cleanQ, items, false);
}

async function handleSearchSubmit(e) {
  e.preventDefault();
  clearTimeout(searchDebounceTimer);
  const q = $('input-search').value.trim();
  if (!q) return;

  // Check Playlist URL first
  const plId = extractPlaylistId(q);
  if (plId && !extractYouTubeVideoId(q, false)) {
    openModal('modal-playlist');
    $('input-playlist-source').value = q;
    fetchPlaylistTracks();
    $('input-search').value = '';
    lastRenderedSearchQuery = '';
    $('search-dropdown').classList.add('hidden');
    return;
  }

  // Only treat direct YouTube URLs as instant video IDs (prevents 11-letter words like "TaylorSwift" from breaking search!)
  const videoId = extractYouTubeVideoId(q, false);
  if (videoId) {
    const meta = await resolveVideoMetadata(videoId);
    await addTrackToRoom(meta);
    $('input-search').value = '';
    lastRenderedSearchQuery = '';
    $('search-dropdown').classList.add('hidden');
    return;
  }

  await runKeywordSearch(q);
}

// ==================== CATALOG & MY REQUEST HISTORY ====================
function renderCatalogModal() {
  const list = $('catalog-list');
  if (!list) return;
  const tab = state.activeCatalogTab;
  const filter = ($('input-catalog-filter')?.value || '').trim().toLowerCase();
  $('btn-clear-my-history').classList.toggle('hidden', tab !== 'mine');

  let pool = [];
  if (tab === 'mine') {
    pool = window.MusicKHistory ? window.MusicKHistory.load() : [];
  } else {
    pool = (window.MUSICK_CATALOG || []).filter((x) => x.category === tab);
  }
  if (filter) {
    pool = pool.filter((x) => `${x.title} ${x.author}`.toLowerCase().includes(filter));
  }

  list.innerHTML = '';
  if (pool.length === 0) {
    list.innerHTML = `<div class="empty-state">${tab === 'mine' ? t('catEmptyMine') : t('emptyQueue')}</div>`;
    return;
  }

  pool.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'queue-item';
    const dur = formatDuration(item.durationSec);
    row.innerHTML = `
      <div class="queue-idx">${idx + 1}</div>
      <img class="queue-thumb" src="${escapeHtml(safeThumbnailUrl(item.thumbnail, item.videoId))}" alt="" />
      <div class="queue-info">
        <div class="queue-title">${escapeHtml(item.title)}</div>
        <div class="queue-sub">${escapeHtml(item.author)}${dur ? ` • ${dur}` : ''}</div>
      </div>
      <div class="queue-actions">
        <button class="pill-btn active" style="padding:6px 12px; font-size:0.78rem;" data-cat-add="${idx}">+ ${state.lang === 'th' ? 'ขอเพลง' : 'Queue'}</button>
      </div>
    `;
    list.appendChild(row);
  });

  list.querySelectorAll('[data-cat-add]').forEach((btn) => {
    btn.onclick = async () => {
      const item = pool[Number(btn.dataset.catAdd)];
      if (!item) return;
      const res = await addTrackToRoom(item);
      if (res && (res.added > 0 || res.pending > 0)) {
        const orig = btn.textContent;
        btn.textContent = res.pending > 0 ? '⏳ รออนุมัติ' : '✅ เพิ่มแล้ว';
        setTimeout(() => { btn.textContent = orig; }, 1200);
      }
    };
  });
}

// ==================== PLAYLIST & BATCH IMPORT ====================
async function fetchPlaylistTracks() {
  const rawInput = ($('input-playlist-source')?.value || '').trim();
  const statusEl = $('playlist-status-msg');
  const previewEl = $('playlist-preview-list');
  const importBtn = $('btn-import-playlist');
  const selAllBtn = $('btn-pl-select-all');
  const selNoneBtn = $('btn-pl-select-none');
  if (!rawInput) return;

  statusEl.textContent = state.lang === 'th' ? '⏳ กำลังดึงรายการเพลง...' : '⏳ Loading playlist tracks...';
  previewEl.classList.add('hidden');
  importBtn.classList.add('hidden');
  selAllBtn.classList.add('hidden');
  selNoneBtn.classList.add('hidden');

  let items = [];
  const plId = extractPlaylistId(rawInput);

  if (plId) {
    const proxyUrl = (window.MUSICK_SEARCH_PROXY_URL || '').trim().replace(/\/+$/, '');
    if (proxyUrl) {
      try {
        const r = await fetchWithTimeout(`${proxyUrl}/playlist?id=${encodeURIComponent(plId)}`, 6000);
        if (r.ok) { const d = await r.json(); items = d.items || []; }
      } catch (_) {}
    }
    const ytKey = (window.MUSICK_YOUTUBE_API_KEY || '').trim();
    if (items.length === 0 && ytKey) {
      try {
        const api = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=30&playlistId=${encodeURIComponent(plId)}&key=${encodeURIComponent(ytKey)}`;
        const r = await fetchWithTimeout(api, 6000);
        if (r.ok) {
          const d = await r.json();
          items = (d.items || []).map((i) => ({
            videoId: i.contentDetails?.videoId || i.snippet?.resourceId?.videoId,
            title: i.snippet?.title,
            author: i.snippet?.videoOwnerChannelTitle || i.snippet?.channelTitle || 'YouTube',
            thumbnail: i.snippet?.thumbnails?.medium?.url,
            durationSec: 0,
          })).filter((x) => x.videoId && x.title !== 'Deleted video' && x.title !== 'Private video');
        }
      } catch (_) {}
    }
    if (items.length === 0) {
      try {
        const r = await fetchWithTimeout(`https://api.piped.private.coffee/playlists/${encodeURIComponent(plId)}`, 5000);
        if (r.ok) {
          const d = await r.json();
          items = (d.relatedStreams || []).slice(0, 30).map((s) => {
            const vid = extractYouTubeVideoId(s.url || '');
            return vid ? {
              videoId: vid,
              title: s.title,
              author: s.uploaderName || 'YouTube',
              thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
              durationSec: Number(s.duration) || 0,
            } : null;
          }).filter(Boolean);
        }
      } catch (_) {}
    }
  }

  // Fallback / Direct multi-line YouTube links batch extraction
  if (items.length === 0) {
    const ids = extractAllYouTubeIds(rawInput).slice(0, 25);
    if (ids.length > 0) {
      items = await Promise.all(ids.map((id) => resolveVideoMetadata(id)));
    }
  }

  state.playlistPreviewItems = items;
  if (items.length === 0) {
    statusEl.textContent = state.lang === 'th'
      ? 'ดึงเพลย์ลิสต์อัตโนมัติไม่สำเร็จ (อาจติด CORS ของ YouTube หรือไม่มี Proxy) — แนะนำวางลิงก์เพลงหลายบรรทัดพร้อมกันได้เลยครับ!'
      : 'Could not auto-fetch this playlist (requires Cloudflare Proxy/API Key or paste multiple video links one per line).';
    return;
  }

  statusEl.textContent = state.lang === 'th' ? `พบทั้งหมด ${items.length} เพลง — ติ๊กเลือกเพลงที่ต้องการนำเข้า:` : `Loaded ${items.length} tracks — select tracks to import:`;
  previewEl.innerHTML = '';
  items.forEach((item, idx) => {
    const row = document.createElement('label');
    row.className = 'playlist-check-row';
    row.innerHTML = `
      <input type="checkbox" checked data-pl-idx="${idx}" />
      <img src="${escapeHtml(safeThumbnailUrl(item.thumbnail, item.videoId))}" style="width:52px; height:32px; object-fit:cover; border-radius:6px;" alt="" />
      <div style="flex:1; min-width:0;">
        <div style="font-size:0.84rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(item.title)}</div>
        <div style="font-size:0.72rem; color:var(--muted);">${escapeHtml(item.author)}</div>
      </div>
    `;
    previewEl.appendChild(row);
  });

  previewEl.classList.remove('hidden');
  importBtn.classList.remove('hidden');
  selAllBtn.classList.remove('hidden');
  selNoneBtn.classList.remove('hidden');
}

// ==================== VISUALIZER ====================
function initVisualizer() {
  const container = $('visualizer-bars');
  container.innerHTML = '';
  for (let i = 0; i < 32; i++) {
    const bar = document.createElement('div');
    bar.className = 'viz-bar';
    container.appendChild(bar);
  }
}

function startVisualizer() {
  clearInterval(state.vizTimer);
  const bars = Array.from(document.querySelectorAll('#visualizer-bars .viz-bar'));
  state.vizTimer = setInterval(() => {
    const vol = (state.room?.settings?.volumeCap || 100) / 100;
    const spd = state.room?.settings?.playbackSpeed || 1;
    bars.forEach((bar, i) => {
      const wave = Math.sin(Date.now() * 0.008 * spd + i * 0.45) * 0.5 + 0.5;
      bar.style.height = `${Math.max(10, Math.min(98, (wave * 0.65 + Math.random() * 0.45) * vol * 100))}%`;
    });
  }, 120);
}

// ==================== ROUTING & EVENTS ====================
function checkRejoinButton() {
  const raw = localStorage.getItem('musick_last_room');
  const btn = $('btn-rejoin-last');
  if (!raw) { btn.classList.add('hidden'); return; }
  try {
    const last = JSON.parse(raw);
    if (last.code && Date.now() - last.ts < 3 * 60 * 60 * 1000) {
      btn.classList.remove('hidden');
      btn.textContent = `${t('rejoinBtn')} (#${last.code})`;
      btn.onclick = () => joinRoom({ code: last.code, nickname: last.nickname || 'Admin', hostToken: last.hostToken || null });
    } else btn.classList.add('hidden');
  } catch (_) { btn.classList.add('hidden'); }
}

async function initDirectJoinPage(code, mode = 'guest') {
  const upperCode = String(code || '').toUpperCase().trim();
  showView('view-guest-join');
  $('direct-join-code').textContent = upperCode;
  const isStageMode = mode === 'stage';
  const headingEl = $('direct-join-heading');
  const nickInput = $('input-direct-nickname');
  const pinInput = $('input-direct-pin');
  const pinBadge = $('direct-join-pin-badge');
  const submitBtn = $('btn-direct-submit');

  if (headingEl) headingEl.textContent = isStageMode ? t('pinStageHeading') : t('guestJoinHeading');
  if (nickInput) {
    nickInput.classList.toggle('hidden', isStageMode);
    nickInput.required = !isStageMode;
    nickInput.value = state.nickname || '';
  }
  if (submitBtn) submitBtn.textContent = isStageMode ? t('pinStageBtn') : t('guestBtn');
  if (pinInput) {
    pinInput.value = '';
    pinInput.classList.add('hidden');
    pinInput.required = false;
  }
  if (pinBadge) pinBadge.classList.add('hidden');

  const raw = await dbGetRoom(upperCode);
  if (!raw) {
    $('direct-join-room-status').textContent = t('guestJoinNotFound');
    return;
  }

  const count = Object.keys(raw.participants || {}).length;
  const qLen = (Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {})).length;
  $('direct-join-room-status').textContent = `${raw.name} • 👥 ${count} • 🎵 ${qLen}`;

  const needsPin = Boolean(raw.hasPin && raw.pinHash);
  if (needsPin) {
    if (pinBadge) pinBadge.classList.remove('hidden');
    if (pinInput) {
      pinInput.classList.remove('hidden');
      pinInput.required = true;
      setTimeout(() => pinInput.focus(), 80);
    }
  } else if (raw.locked && !isStageMode) {
    $('direct-join-room-status').textContent = `${raw.name} • ${t('toastRoomHardLocked')}`;
  }

  $('form-direct-join').onsubmit = async (e) => {
    e.preventDefault();
    const res = await joinRoom({
      code: upperCode,
      nickname: isStageMode ? 'Stage Screen' : (nickInput.value.trim() || 'Guest'),
      mode: isStageMode ? 'stage' : 'auto',
      pin: pinInput ? pinInput.value.trim() : '',
    });
    if (res && !res.ok && (res.reason === 'WRONG_PIN' || res.reason === 'PIN_REQUIRED') && pinInput) {
      pinInput.classList.remove('hidden');
      pinInput.required = true;
      pinInput.value = '';
      pinInput.focus();
    }
  };
}

function renderPinSettingsModal() {
  const hasPin = Boolean(state.room?.hasPin);
  const statusBox = $('pin-status-box');
  const currentWrap = $('pin-current-wrap');
  const currentVal = $('pin-current-value');
  const removeBtn = $('btn-remove-room-pin');
  const input = $('input-set-room-pin');

  if (statusBox) {
    statusBox.classList.toggle('is-on', hasPin);
    statusBox.textContent = hasPin ? t('pinStatusOn') : t('pinStatusOff');
  }
  if (currentWrap && currentVal) {
    if (hasPin && state.adminPin) {
      currentVal.textContent = state.adminPin;
      currentWrap.classList.remove('hidden');
    } else {
      currentWrap.classList.add('hidden');
    }
  }
  if (removeBtn) removeBtn.classList.toggle('hidden', !hasPin && !state.room?.locked);
  if (input) input.value = hasPin && state.adminPin ? state.adminPin : '';
}

async function setRoomPin(newPin) {
  if (state.role !== 'host' || !state.roomCode) return false;
  const cleanPin = String(newPin || '').trim();
  if (!isValidPinFormat(cleanPin)) {
    showToast(t('toastPinInvalid'));
    return false;
  }
  const pinHash = await hashRoomPin(state.roomCode, cleanPin);
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.hasPin = true;
    raw.pinHash = pinHash;
    raw.locked = true;
    return raw;
  });
  state.adminPin = cleanPin;
  sessionStorage.setItem(`musick_pin_ok_${state.roomCode}`, pinHash);
  saveLastRoomLocal(state.roomCode, state.hostToken, state.nickname, cleanPin);
  renderPinSettingsModal();
  showToast(`${t('toastPinSaved')} (${cleanPin})`);
  closeModal('modal-pin-settings');
  return true;
}

async function clearRoomPin() {
  if (state.role !== 'host' || !state.roomCode) return;
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.hasPin = false;
    raw.pinHash = '';
    raw.locked = false;
    return raw;
  });
  state.adminPin = '';
  sessionStorage.removeItem(`musick_pin_ok_${state.roomCode}`);
  saveLastRoomLocal(state.roomCode, state.hostToken, state.nickname, '');
  renderPinSettingsModal();
  showToast(t('toastPinRemoved'));
  closeModal('modal-pin-settings');
}

function bindEvents() {
  $('btn-lang-toggle').onclick = toggleLang;
  $('btn-room-lang').onclick = toggleLang;
  $('btn-open-guide').onclick = () => openModal('modal-guide');
  $('btn-footer-guide').onclick = () => openModal('modal-guide');
  $('btn-footer-privacy').onclick = () => openModal('modal-privacy');
  $('btn-scroll-faq').onclick = () => $('section-faq').scrollIntoView({ behavior: 'smooth' });
  $('btn-direct-back').onclick = () => { location.hash = ''; showView('view-landing'); };

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.getAttribute('data-close-modal');
      closeModal(id);
      if (id === 'modal-tuner') clearInterval(state.vizTimer);
    };
  });
  document.querySelectorAll('.modal-backdrop').forEach((bg) => {
    bg.addEventListener('click', (e) => {
      if (e.target === bg) {
        bg.classList.add('hidden');
        if (bg.id === 'modal-tuner') clearInterval(state.vizTimer);
      }
    });
  });

  // Card 1: Create Room (Admin Deck) with optional PIN
  $('form-create-room').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('input-host-room-name').value.trim() || 'MusicK Party';
    const nickname = $('input-host-nickname').value.trim() || 'Admin DJ';
    const pin = ($('input-host-pin')?.value || '').trim();
    if (pin && !isValidPinFormat(pin)) {
      showToast(t('toastPinInvalid'));
      $('input-host-pin')?.focus();
      return;
    }
    const { code, hostToken } = await dbCreateRoom(name, pin);
    state.adminPin = pin;
    await joinRoom({ code, nickname, hostToken });
  };

  // Dedicated 1-Click Online Karaoke Mode Button on Landing Page
  const createKaraokeBtn = $('btn-create-karaoke');
  if (createKaraokeBtn) {
    createKaraokeBtn.onclick = async () => {
      const name = $('input-host-room-name').value.trim() || 'MusicK Karaoke Room';
      const nickname = $('input-host-nickname').value.trim() || 'Singer';
      const pin = ($('input-host-pin')?.value || '').trim();
      if (pin && !isValidPinFormat(pin)) {
        showToast(t('toastPinInvalid'));
        $('input-host-pin')?.focus();
        return;
      }
      const { code, hostToken } = await dbCreateRoom(name, pin);
      state.adminPin = pin;
      await joinRoom({ code, nickname, hostToken });
      // Auto-open Karaoke Mic Studio and turn on mic + voice return!
      if ($('btn-open-karaoke')) $('btn-open-karaoke').click();
      if (state.karaoke) {
        const ok = await state.karaoke.startMic($('mic-device-select')?.value || '');
        if (ok) showToast('🎤 เปิดโหมดคาราโอเกะ + เสียงย้อนกลับเข้าหูฟังแล้ว!');
      }
    };
  }

  // Card 2: Open Dedicated Stage Screen (prompt PIN if protected)
  $('form-open-stage').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('input-stage-code').value.trim().toUpperCase();
    if (code.length < 4) return;
    const res = await joinRoom({ code, nickname: 'Stage Screen', mode: 'stage' });
    if (res && !res.ok && res.reason === 'PIN_REQUIRED') {
      initDirectJoinPage(code, 'stage');
    }
  };

  // Card 3: Join as Party Guest (reset hidden required PIN if room code changes; auto-reveal if required)
  const guestCodeInput = $('input-guest-code');
  const guestPinInput = $('input-guest-pin');
  if (guestCodeInput && guestPinInput) {
    guestCodeInput.addEventListener('input', () => {
      guestPinInput.required = false;
      guestPinInput.value = '';
      guestPinInput.classList.add('hidden');
    });
  }
  $('form-join-room').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('input-guest-code').value.trim().toUpperCase();
    const nickname = $('input-guest-nickname').value.trim() || 'Guest';
    const pinInput = $('input-guest-pin');
    const pin = pinInput ? pinInput.value.trim() : '';
    if (code.length < 4) return;
    const res = await joinRoom({ code, nickname, pin });
    if (res && !res.ok && (res.reason === 'PIN_REQUIRED' || res.reason === 'WRONG_PIN')) {
      if (pinInput) {
        pinInput.classList.remove('hidden');
        pinInput.required = true;
        if (res.reason === 'WRONG_PIN') pinInput.value = '';
        else showToast(t('toastPinRequired'));
        pinInput.focus();
      }
    }
  };

  // Admin PIN Settings Modal
  if ($('btn-room-pin')) {
    $('btn-room-pin').onclick = () => {
      renderPinSettingsModal();
      openModal('modal-pin-settings');
    };
  }
  if ($('btn-random-pin')) {
    $('btn-random-pin').onclick = () => {
      const inp = $('input-set-room-pin');
      if (inp) inp.value = generateRandomPin4();
    };
  }
  if ($('btn-copy-pin')) {
    $('btn-copy-pin').onclick = async () => {
      if (!state.adminPin) return;
      await navigator.clipboard.writeText(state.adminPin);
      showToast(t('toastCopied'));
    };
  }
  if ($('form-save-room-pin')) {
    $('form-save-room-pin').onsubmit = async (e) => {
      e.preventDefault();
      await setRoomPin($('input-set-room-pin')?.value || '');
    };
  }
  if ($('btn-remove-room-pin')) {
    $('btn-remove-room-pin').onclick = clearRoomPin;
  }

  // Launch Stage Screen from Admin Topbar
  $('btn-launch-stage').onclick = () => {
    if (!state.roomCode) return;
    window.open(getStageUrl(state.roomCode), '_blank');
    // Auto-mute Admin monitor so audio plays cleanly on Stage Screen without echo
    state.isMuted = true;
    applyAudioSettingsToPlayer();
    $('btn-mute-toggle').textContent = '🔇';
    showToast(state.lang === 'th' ? 'เปิดจอเวทีแล้ว! (ปิดเสียงมอนิเตอร์แอดมินให้เพื่อไม่ให้เสียงซ้อน)' : 'Stage Screen opened! (Admin monitor muted to avoid echo)');
  };

  $('btn-copy-stage-link').onclick = async () => {
    await navigator.clipboard.writeText(getStageUrl(state.roomCode));
    showToast(t('toastCopied'));
  };

  // Admin Broadcast Announcement
  $('form-admin-announce').onsubmit = async (e) => {
    e.preventDefault();
    const text = $('input-admin-announce').value.trim();
    if (!text) return;
    await updateRoomSettings({ announcement: text });
    showToast(t('toastAnnounced'));
  };
  $('btn-clear-announce').onclick = async () => {
    $('input-admin-announce').value = '';
    await updateRoomSettings({ announcement: '' });
  };

  // Stage Screen HUD buttons
  const unlockStageAudio = () => {
    state.isMuted = false;
    applyAudioSettingsToPlayer();
    if (state.ytPlayer && state.ytPlayer.playVideo) {
      try { state.ytPlayer.playVideo(); } catch (_) {}
    }
    if (state.karaoke) state.karaoke.resumeRemoteAudios();
    renderStageScreenUI();
  };
  const unmuteOv = $('stage-unmute-overlay');
  if (unmuteOv) unmuteOv.onclick = unlockStageAudio;

  $('btn-stage-audio').onclick = () => {
    state.isMuted = !state.isMuted;
    applyAudioSettingsToPlayer();
    if (!state.isMuted) {
      if (state.ytPlayer && state.ytPlayer.playVideo) {
        try { state.ytPlayer.playVideo(); } catch (_) {}
      }
      if (state.karaoke) state.karaoke.resumeRemoteAudios();
    }
    renderStageScreenUI();
  };
  $('btn-stage-fullscreen').onclick = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  };
  $('btn-stage-exit').onclick = leaveRoom;

  // Search & Add (Live debounced search while typing + instant refocus + IME-safe + instant submit)
  $('form-search').onsubmit = handleSearchSubmit;
  let searchComposing = false;
  const triggerLiveSearchFromInput = () => {
    const val = $('input-search').value.trim();
    clearTimeout(searchDebounceTimer);
    if (!val) {
      lastRenderedSearchQuery = '';
      $('search-dropdown').classList.add('hidden');
      return;
    }
    // If a YouTube video or playlist URL is pasted, show a quick 1-click add hint instead of silent blank
    if (val.includes('http') || val.includes('youtu') || extractYouTubeVideoId(val, false) || extractPlaylistId(val)) {
      const dd = $('search-dropdown');
      dd.classList.remove('hidden');
      dd.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 2px; font-size:0.84rem;">
        <span>🔗 ${state.lang === 'th' ? 'ตรวจพบลิงก์ YouTube — กด Enter หรือปุ่มเพื่อเพิ่มเข้าคิวทันที' : 'YouTube link detected — press Enter or click to add'}</span>
        <button type="button" id="btn-instant-add-url" class="pill-btn active" style="padding:5px 12px; font-size:0.78rem;">+ ${state.lang === 'th' ? 'เพิ่มเลย' : 'Add Now'}</button>
      </div>`;
      const btn = $('btn-instant-add-url');
      if (btn) btn.onclick = () => handleSearchSubmit(new Event('submit'));
      return;
    }
    if (val.length < 2) return;
    searchDebounceTimer = setTimeout(() => runKeywordSearch(val), 280);
  };
  $('input-search').addEventListener('compositionstart', () => { searchComposing = true; });
  $('input-search').addEventListener('compositionend', () => { searchComposing = false; triggerLiveSearchFromInput(); });
  $('input-search').addEventListener('input', () => {
    if (searchComposing) return;
    triggerLiveSearchFromInput();
  });
  $('input-search').addEventListener('focus', () => {
    const val = $('input-search').value.trim();
    if (val.length < 2) return;
    const dd = $('search-dropdown');
    if (val === lastRenderedSearchQuery && dd.children.length > 0) {
      dd.classList.remove('hidden');
    } else {
      triggerLiveSearchFromInput();
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-bar-wrap')) $('search-dropdown').classList.add('hidden');
  });

  // Playback Controls (if Admin is muted while Stage plays, toggle play/pause cleanly without overwriting Stage position)
  $('btn-play-pause').onclick = async () => {
    if (!state.ytPlayer || !state.room?.currentTrack) return;
    try {
      const ytState = state.ytPlayer.getPlayerState();
      const willPause = ytState === 1 || state.room?.playback?.status === 'playing';
      if (willPause) {
        state.ytPlayer.pauseVideo();
      } else {
        state.ytPlayer.playVideo();
      }
      if (state.isMuted && state.useFirebase && state.roomCode) {
        await update(ref(state.db, `rooms/${state.roomCode}/playback`), {
          status: willPause ? 'paused' : 'playing',
          updatedAt: serverNow(),
        });
      } else {
        broadcastPlayback(willPause ? 'paused' : 'playing');
      }
    } catch (_) {}
  };
  $('btn-skip-track').onclick = () => advanceTrack(null, false);
  const finishScoreBtn = $('btn-finish-score');
  if (finishScoreBtn) finishScoreBtn.onclick = () => advanceTrack(null, true);
  $('btn-mute-toggle').onclick = () => {
    state.isMuted = !state.isMuted;
    applyAudioSettingsToPlayer();
    $('btn-mute-toggle').textContent = state.isMuted ? '🔇' : '🔊';
  };

  // Reactions & Shoutouts (also boost active track Karaoke score!)
  document.querySelectorAll('#emoji-bar .emoji-btn').forEach((btn) => {
    btn.onclick = async () => {
      if (!state.roomCode || state.room?.settings?.emojisEnabled === false) return;
      const emoji = btn.dataset.emoji;
      await dbSendEvent(state.roomCode, { type: 'reaction', emoji, sender: state.nickname });
      dbMutateRoom(state.roomCode, (raw) => {
        raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {}, mvpScores: {} };
        raw.stats.totalReactions = (raw.stats.totalReactions || 0) + 1;
        raw.stats.emojiCounts = raw.stats.emojiCounts || {};
        raw.stats.emojiCounts[emoji] = (raw.stats.emojiCounts[emoji] || 0) + 1;
        if (raw.currentTrack) {
          raw.currentTrack.reactionCount = (raw.currentTrack.reactionCount || 0) + 1;
        }
        return raw;
      });
    };
  });

  $('form-shoutout').onsubmit = async (e) => {
    e.preventDefault();
    if (!state.roomCode || state.room?.settings?.messagesEnabled === false) return;
    const input = $('input-shoutout');
    let text = input.value.trim();
    if (!text) return;
    if (state.room?.settings?.profanityFilter !== false) text = filterProfanity(text);
    await dbSendEvent(state.roomCode, { type: 'party_message', sender: state.nickname, text });
    input.value = '';
  };

  document.querySelectorAll('#rhythm-pills .rhythm-pill').forEach((b) => {
    b.onclick = () => updateRoomSettings({ rhythmLights: b.dataset.rhythm });
  });

  const switchQueueTab = (tabName) => {
    state.activeQueueTab = tabName;
    $('tab-upnext').classList.toggle('active', tabName === 'upnext');
    $('tab-pending').classList.toggle('active', tabName === 'pending');
    $('tab-history').classList.toggle('active', tabName === 'history');
    $('queue-list').classList.toggle('hidden', tabName !== 'upnext');
    $('pending-list').classList.toggle('hidden', tabName !== 'pending');
    $('history-list').classList.toggle('hidden', tabName !== 'history');
    const pBar = $('pending-actions-bar');
    if (pBar) pBar.classList.toggle('hidden', tabName !== 'pending' || !(state.room?.pendingQueue?.length));
  };
  $('tab-upnext').onclick = () => switchQueueTab('upnext');
  $('tab-pending').onclick = () => switchQueueTab('pending');
  $('tab-history').onclick = () => switchQueueTab('history');

  $('toggle-fair-queue').onchange = (e) => updateRoomSettings({ fairQueue: e.target.checked });
  if ($('toggle-approval-mode')) $('toggle-approval-mode').onchange = (e) => updateRoomSettings({ approvalMode: e.target.checked });
  if ($('select-max-per-guest')) $('select-max-per-guest').onchange = (e) => updateRoomSettings({ maxPerGuest: Number(e.target.value) });
  if ($('select-room-ttl')) $('select-room-ttl').onchange = (e) => updateRoomSettings({ roomTtlHours: Number(e.target.value) });
  if ($('btn-approve-all')) $('btn-approve-all').onclick = approveAllPending;
  $('btn-clear-queue').onclick = () => {
    if (state.role !== 'host') return;
    dbMutateRoom(state.roomCode, (raw) => { raw.queue = []; return raw; });
  };

  // Catalog & Personal Request History Modal
  if ($('btn-open-catalog')) {
    $('btn-open-catalog').onclick = () => {
      openModal('modal-catalog');
      renderCatalogModal();
    };
  }
  const switchCatTab = (tabName) => {
    state.activeCatalogTab = tabName;
    $('cat-tab-karaoke').classList.toggle('active', tabName === 'karaoke');
    $('cat-tab-party').classList.toggle('active', tabName === 'party');
    $('cat-tab-mine').classList.toggle('active', tabName === 'mine');
    renderCatalogModal();
  };
  if ($('cat-tab-karaoke')) $('cat-tab-karaoke').onclick = () => switchCatTab('karaoke');
  if ($('cat-tab-party')) $('cat-tab-party').onclick = () => switchCatTab('party');
  if ($('cat-tab-mine')) $('cat-tab-mine').onclick = () => switchCatTab('mine');
  if ($('input-catalog-filter')) $('input-catalog-filter').oninput = () => renderCatalogModal();
  if ($('btn-clear-my-history')) {
    $('btn-clear-my-history').onclick = () => {
      if (window.MusicKHistory) window.MusicKHistory.clear();
      renderCatalogModal();
      showToast(t('toastLocalCleared'));
    };
  }

  // Playlist / Batch Import Modal
  if ($('btn-open-playlist')) {
    $('btn-open-playlist').onclick = () => openModal('modal-playlist');
  }
  if ($('btn-fetch-playlist')) $('btn-fetch-playlist').onclick = fetchPlaylistTracks;
  if ($('btn-pl-select-all')) {
    $('btn-pl-select-all').onclick = () => {
      document.querySelectorAll('#playlist-preview-list input[type="checkbox"]').forEach((c) => { c.checked = true; });
    };
  }
  if ($('btn-pl-select-none')) {
    $('btn-pl-select-none').onclick = () => {
      document.querySelectorAll('#playlist-preview-list input[type="checkbox"]').forEach((c) => { c.checked = false; });
    };
  }
  if ($('btn-import-playlist')) {
    $('btn-import-playlist').onclick = async () => {
      const selected = [];
      document.querySelectorAll('#playlist-preview-list input[type="checkbox"]:checked').forEach((c) => {
        const item = state.playlistPreviewItems[Number(c.dataset.plIdx)];
        if (item) selected.push(item);
      });
      if (selected.length === 0) return;
      await addTracksBatchToRoom(selected);
      closeModal('modal-playlist');
    };
  }

  $('btn-copy-code').onclick = async () => { await navigator.clipboard.writeText(state.roomCode || ''); showToast(t('toastCopied')); };
  $('btn-copy-link').onclick = async () => { await navigator.clipboard.writeText(getRoomJoinUrl(state.roomCode)); showToast(t('toastCopied')); };
  $('btn-share-link').onclick = async () => {
    const url = getRoomJoinUrl(state.roomCode);
    if (navigator.share) { try { await navigator.share({ title: `${state.room?.name} — MusicK Party`, url }); return; } catch (_) {} }
    await navigator.clipboard.writeText(url);
    showToast(t('toastCopied'));
  };
  $('qr-preview-box').onclick = () => openModal('modal-qr-zoom');
  $('btn-qr-zoom').onclick = () => openModal('modal-qr-zoom');
  $('btn-save-qr').onclick = () => {
    if (!state.qrDataUrl) return;
    const a = document.createElement('a'); a.href = state.qrDataUrl; a.download = `MusicK-QR-${state.roomCode}.png`; a.click();
  };

  $('btn-open-poster').onclick = async () => {
    openModal('modal-poster');
    await window.MusicKCanvas.renderA4Poster($('poster-canvas'), {
      roomCode: state.roomCode, roomName: state.room?.name, joinUrl: getRoomJoinUrl(state.roomCode), qrDataUrl: state.qrDataUrl, lang: state.lang,
    });
  };
  $('btn-download-poster').onclick = () => {
    const a = document.createElement('a'); a.href = $('poster-canvas').toDataURL('image/png'); a.download = `MusicK-A4-Poster-${state.roomCode}.png`; a.click();
  };

  const renderRecap = () => {
    if (!state.room) return;
    window.MusicKCanvas.renderRecapCard($('recap-canvas'), { room: state.room, themeIndex: state.recapThemeIndex, lang: state.lang });
  };
  $('btn-open-recap').onclick = () => { openModal('modal-recap'); renderRecap(); };
  $('btn-recap-random').onclick = () => { state.recapThemeIndex = (state.recapThemeIndex + 1) % window.MusicKCanvas.RECAP_THEMES.length; renderRecap(); };
  $('btn-download-recap').onclick = () => {
    const a = document.createElement('a'); a.href = $('recap-canvas').toDataURL('image/png'); a.download = `MusicK-Recap-${state.roomCode}.png`; a.click();
  };

  $('btn-keep-awake').onclick = async () => {
    if (state.wakeLock) {
      try { await state.wakeLock.release(); } catch (_) {}
      state.wakeLock = null; $('btn-keep-awake').classList.remove('active'); showToast(t('toastWakeOff')); return;
    }
    if ('wakeLock' in navigator) {
      try { state.wakeLock = await navigator.wakeLock.request('screen'); $('btn-keep-awake').classList.add('active'); showToast(t('toastWakeOn')); }
      catch (_) { showToast('Wake Lock not permitted'); }
    }
  };
  // Clicking "Lock Room" always requires setting a PIN (so anyone with the PIN can enter).
  // Clicking "Unlock Room" clears both locked & PIN so the room opens cleanly.
  $('btn-toggle-lock').onclick = () => {
    if (!state.room) return;
    if (state.room.locked || state.room.hasPin) {
      clearRoomPin();
    } else {
      renderPinSettingsModal();
      openModal('modal-pin-settings');
      setTimeout(() => $('input-set-room-pin')?.focus(), 80);
    }
  };

  $('btn-open-tuner').onclick = () => { openModal('modal-tuner'); startVisualizer(); };
  $('tuner-tab-audio').onclick = () => {
    $('tuner-tab-audio').classList.add('active'); $('tuner-tab-presets').classList.remove('active');
    $('tuner-panel-audio').classList.remove('hidden'); $('tuner-panel-presets').classList.add('hidden');
  };
  $('tuner-tab-presets').onclick = () => {
    $('tuner-tab-presets').classList.add('active'); $('tuner-tab-audio').classList.remove('active');
    $('tuner-panel-presets').classList.remove('hidden'); $('tuner-panel-audio').classList.add('hidden');
  };
  $('tuner-autofade').onchange = (e) => updateRoomSettings({ autoFade: e.target.checked });
  $('tuner-vol-slider').oninput = (e) => {
    const val = Number(e.target.value);
    $('tuner-vol-val').textContent = `${val}%`;
    updateRoomSettings({ volumeCap: val });
  };
  document.querySelectorAll('#tuner-speed-grid button').forEach((b) => {
    b.onclick = () => updateRoomSettings({ playbackSpeed: Number(b.dataset.speed) });
  });
  document.querySelectorAll('#tuner-panel-presets .preset-card').forEach((card) => {
    card.onclick = () => {
      const preset = VENUE_PRESETS[card.dataset.preset];
      if (preset) { updateRoomSettings(preset); showToast(`Preset: ${card.querySelector('strong').textContent}`); }
    };
  });

  $('btn-msg-settings').onclick = () => openModal('modal-msg-settings');
  $('set-emojis-enabled').onchange = (e) => updateRoomSettings({ emojisEnabled: e.target.checked });
  $('set-messages-enabled').onchange = (e) => updateRoomSettings({ messagesEnabled: e.target.checked });
  $('set-profanity-filter').onchange = (e) => updateRoomSettings({ profanityFilter: e.target.checked });
  $('set-msg-position').onchange = (e) => updateRoomSettings({ messagePosition: e.target.value });
  $('set-msg-style').onchange = (e) => updateRoomSettings({ messageStyle: e.target.value });

  $('btn-delete-local-data').onclick = () => {
    localStorage.clear(); sessionStorage.clear(); checkRejoinButton(); showToast(t('toastLocalCleared')); closeModal('modal-privacy');
  };
  $('btn-leave-room').onclick = leaveRoom;

  // ==================== KARAOKE MIC STUDIO ====================
  initKaraokeStudio();

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); state.deferredPwaPrompt = e; $('btn-install-pwa').classList.remove('hidden');
  });
  $('btn-install-pwa').onclick = async () => {
    if (!state.deferredPwaPrompt) return;
    state.deferredPwaPrompt.prompt(); await state.deferredPwaPrompt.userChoice;
    state.deferredPwaPrompt = null; $('btn-install-pwa').classList.add('hidden');
  };
}

function initKaraokeStudio() {
  const studio = new KaraokeStudio({
    getRoomCode: () => state.roomCode,
    getClientId: () => state.clientId,
    getNickname: () => state.nickname,
    useFirebase: () => state.useFirebase,
    getDb: () => state.db,
    fbApi: { ref, set, get, update, push, remove, onValue, onChildAdded, onDisconnect },
    onToast: (msg) => showToast(msg),
    onStatusChange: (st) => {
      const micBtn = $('btn-mic-toggle');
      const liveBtn = $('btn-mic-broadcast');
      const recBtn = $('btn-mic-record');
      const statusTxt = $('mic-live-status-text');
      if (micBtn) micBtn.textContent = st.isMicOn ? '⏹ ปิดไมค์' : '🎙️ เปิดไมค์';
      if (liveBtn) liveBtn.textContent = st.isBroadcasting ? '⏹ ลงจากไมค์สด' : '📡 ขึ้นไมค์ร้องสด';
      if (recBtn) recBtn.textContent = st.isRecording ? '⏹ หยุด & เซฟเสียง' : '🔴 อัดเสียง';
      if (statusTxt) {
        statusTxt.textContent = st.isBroadcasting
          ? '🔴 กำลังร้องสดออกลำโพงทั้งห้อง!'
          : st.isMicOn
            ? '🟢 ไมค์พร้อมร้อง (โหมดซ้อมในหูฟัง)'
            : 'ไมค์ปิดอยู่';
        statusTxt.style.color = st.isBroadcasting ? '#f87171' : st.isMicOn ? 'var(--green)' : 'var(--muted)';
      }

      // Live On Mic pill in Room & Stage HUD
      const liveName = st.activeBroadcaster?.nickname || (st.isBroadcasting ? state.nickname : '');
      [$('room-live-mic-badge'), $('stage-live-mic-badge')].forEach((el) => {
        if (!el) return;
        if (liveName) {
          el.textContent = `🔴 LIVE ON MIC: ${liveName}`;
          el.classList.remove('hidden');
        } else {
          el.classList.add('hidden');
        }
      });
    },
  });
  state.karaoke = studio;

  const populateMics = async () => {
    const sel = $('mic-device-select');
    if (!sel) return;
    const devices = await studio.listMicrophones();
    const cur = sel.value;
    sel.innerHTML = `<option value="">Default Microphone / Headset</option>`;
    devices.forEach((d, idx) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Microphone ${idx + 1}`;
      sel.appendChild(opt);
    });
    if (cur) sel.value = cur;
  };

  const drawWaveform = () => {
    const modal = $('modal-karaoke');
    const canvas = $('mic-waveform-canvas');
    if (!modal || modal.classList.contains('hidden') || !canvas) {
      cancelAnimationFrame(state.waveRaf);
      return;
    }
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const data = studio.getWaveformData();
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, '#ff2a85');
    grad.addColorStop(0.5, '#a855f7');
    grad.addColorStop(1, '#00e5ff');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2.5;
    ctx.beginPath();

    if (!data) {
      ctx.moveTo(0, H / 2);
      ctx.lineTo(W, H / 2);
    } else {
      const slice = W / data.length;
      for (let i = 0; i < data.length; i++) {
        const y = (data[i] / 128) * (H / 2);
        if (i === 0) ctx.moveTo(0, y);
        else ctx.lineTo(i * slice, y);
      }
    }
    ctx.stroke();
    state.waveRaf = requestAnimationFrame(drawWaveform);
  };

  const openKaraokeBtn = $('btn-open-karaoke');
  if (openKaraokeBtn) {
    openKaraokeBtn.onclick = async () => {
      openModal('modal-karaoke');
      await populateMics();
      cancelAnimationFrame(state.waveRaf);
      drawWaveform();
    };
  }

  $('mic-device-select').onchange = async (e) => {
    if (studio.isMicOn) await studio.startMic(e.target.value);
  };

  $('btn-mic-toggle').onclick = async () => {
    if (studio.isMicOn) {
      studio.stopMic();
    } else {
      const ok = await studio.startMic($('mic-device-select').value);
      if (ok) {
        await populateMics();
        showToast('🎙️ เปิดไมค์คาราโอเกะแล้ว! (ใส่หูฟังเพื่อเสียงชัดไร้หอน)');
      }
    }
  };

  $('btn-mic-broadcast').onclick = async () => {
    if (studio.isBroadcasting) {
      await studio.stopBroadcast();
      showToast('ลงจากไมค์ร้องสดแล้ว');
    } else {
      const ok = await studio.startBroadcast();
      if (ok) {
        await populateMics();
        showToast('🔴 กำลังขึ้นไมค์ร้องสดให้ทั้งห้องฟัง!');
      }
    }
  };

  $('btn-mic-record').onclick = () => {
    if (studio.isRecording) studio.stopRecording();
    else studio.startRecording();
  };

  $('mic-monitor-toggle').onchange = (e) => studio.setMonitor(e.target.checked);

  $('slider-monitor-vol').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-monitor-vol').textContent = `${v}%`;
    studio.updateParams({ monitorVol: v / 100 });
  };

  $('slider-karaoke-music').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-karaoke-music').textContent = `${v}%`;
    if (state.ytPlayer && typeof state.ytPlayer.setVolume === 'function') {
      try { state.ytPlayer.setVolume(v); } catch (_) {}
    }
  };

  const syncSliders = (p) => {
    $('slider-mic-gain').value = Math.round(p.gain * 100);
    $('val-mic-gain').textContent = `${Math.round(p.gain * 100)}%`;
    $('slider-mic-echo').value = Math.round(p.echo * 100);
    $('val-mic-echo').textContent = `${Math.round(p.echo * 100)}%`;
    $('slider-mic-reverb').value = Math.round(p.reverb * 100);
    $('val-mic-reverb').textContent = `${Math.round(p.reverb * 100)}%`;
    $('slider-mic-bass').value = p.bass;
    $('val-mic-bass').textContent = `${p.bass >= 0 ? '+' : ''}${p.bass} dB`;
    $('slider-mic-treble').value = p.treble;
    $('val-mic-treble').textContent = `${p.treble >= 0 ? '+' : ''}${p.treble} dB`;
  };

  document.querySelectorAll('#karaoke-presets button').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('#karaoke-presets button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const p = studio.applyPreset(btn.dataset.vpreset);
      if (p) syncSliders(p);
    };
  });

  $('slider-mic-gain').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-mic-gain').textContent = `${v}%`;
    studio.updateParams({ gain: v / 100 });
  };
  $('slider-mic-echo').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-mic-echo').textContent = `${v}%`;
    studio.updateParams({ echo: v / 100 });
  };
  $('slider-mic-reverb').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-mic-reverb').textContent = `${v}%`;
    studio.updateParams({ reverb: v / 100 });
  };
  $('slider-mic-bass').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-mic-bass').textContent = `${v >= 0 ? '+' : ''}${v} dB`;
    studio.updateParams({ bass: v });
  };
  $('slider-mic-treble').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-mic-treble').textContent = `${v >= 0 ? '+' : ''}${v} dB`;
    studio.updateParams({ treble: v });
  };
  $('slider-singer-vol').oninput = (e) => {
    const v = Number(e.target.value);
    $('val-singer-vol').textContent = `${v}%`;
    studio.updateParams({ singerListenVol: v / 100 });
  };
}

async function handleHashRoute() {
  const stageMatch = location.hash.match(/^#\/stage\/([A-Za-z0-9]{4,8})$/i);
  if (stageMatch) {
    const code = stageMatch[1].toUpperCase();
    if (state.roomCode !== code || state.role !== 'stage') {
      const res = await joinRoom({ code, nickname: 'Stage Screen', mode: 'stage' });
      if (res && !res.ok && res.reason === 'PIN_REQUIRED') {
        initDirectJoinPage(code, 'stage');
      }
    }
    return;
  }
  const guestMatch = location.hash.match(/^#\/r\/([A-Za-z0-9]{4,8})$/i);
  if (guestMatch && !state.roomCode) {
    initDirectJoinPage(guestMatch[1].toUpperCase(), 'guest');
    return;
  }
  if (!guestMatch && !stageMatch && !state.roomCode) {
    showView('view-landing');
  }
}

function boot() {
  initBackend();
  initVisualizer();
  bindEvents();
  applyI18n();
  checkRejoinButton();
  cleanupExpiredRooms();
  // Periodic mic activity bonus for Karaoke Scoring while singing
  state.micScoreTimer = setInterval(() => {
    if (state.roomCode && state.room?.currentTrack && state.karaoke?.isMicOn && state.karaoke.getLevel() > 0.08) {
      if ((state.room.currentTrack.micBonus || 0) < 7) {
        dbMutateRoom(state.roomCode, (raw) => {
          if (!raw.currentTrack) return null;
          raw.currentTrack.micBonus = Math.min(7, (raw.currentTrack.micBonus || 0) + 1);
          return raw;
        });
      }
    }
  }, 8000);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  window.addEventListener('hashchange', handleHashRoute);
  handleHashRoute();
}

boot();
