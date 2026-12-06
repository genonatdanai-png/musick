// MusicK Party — 3-Screen Static Edition (Admin Deck + Singer Stage Screen + Guest Mobile)
// Synced in real time via Firebase Realtime Database (with Local Demo BroadcastChannel fallback)

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getDatabase, ref, set, get, update, push, remove, onValue, onChildAdded, onDisconnect, runTransaction, query, limitToLast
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
  return str;
}

// Prevent Firebase INVALID_KEY crash when nicknames contain . # $ [ ] /
function sanitizeFbKey(key) {
  const clean = String(key || 'anon').replace(/[.#$\[\]\/]/g, '_').trim().slice(0, 32);
  return clean || 'anon';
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
    announcement: raw.announcement || '',
    settings: {
      fairQueue: true,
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

async function dbCreateRoom(name) {
  const code = generateRoomCode();
  const hostToken = randomToken();
  const hostTokenHash = await sha256Hex(hostToken);
  const roomObj = {
    code,
    name: String(name || 'MusicK Party').trim().slice(0, 40) || 'MusicK Party',
    hostTokenHash,
    createdAt: serverNow(),
    lastActivity: serverNow(),
    locked: false,
    announcement: '',
    settings: {
      fairQueue: true, rhythmLights: 'medium', messagesEnabled: true, emojisEnabled: true,
      messagePosition: 'bottom', messageStyle: 'popup', profanityFilter: true,
      volumeCap: 100, autoFade: true, playbackSpeed: 1,
    },
    currentTrack: null,
    queue: [],
    history: [],
    playback: { status: 'idle', position: 0, speed: 1, updatedAt: serverNow() },
    participants: {},
    kicked: {},
    stats: { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {} },
  };
  if (state.useFirebase) await set(ref(state.db, `rooms/${code}`), roomObj);
  else localWriteRoom(code, roomObj);
  return { code, hostToken, room: roomObj };
}

async function dbGetRoom(code) {
  if (state.useFirebase) {
    const snap = await get(ref(state.db, `rooms/${code}`));
    return snap.exists() ? snap.val() : null;
  }
  return localReadRoom(code);
}

// Atomic transaction mutation on Firebase to prevent race conditions & never wipe liveMic/webrtc/events!
async function dbMutateRoom(code, mutator) {
  if (state.useFirebase) {
    let result = null;
    await runTransaction(ref(state.db, `rooms/${code}`), (raw) => {
      if (!raw) return raw;
      const updated = mutator(raw);
      if (!updated) return; // abort transaction cleanly
      updated.lastActivity = serverNow();
      result = updated;
      return updated;
    });
    return result;
  }
  const raw = localReadRoom(code);
  if (!raw) return null;
  const updated = mutator(raw);
  if (!updated) return null;
  localWriteRoom(code, updated);
  return updated;
}

async function dbSendEvent(code, eventObj) {
  const payload = { ...eventObj, id: randomToken(), ts: serverNow() };
  if (state.useFirebase) {
    await push(ref(state.db, `rooms/${code}/events`), payload);
  } else {
    handleLiveEvent(payload);
    if (state.bc) state.bc.postMessage({ type: 'room_event', code, event: payload });
  }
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

async function joinRoom({ code, nickname, hostToken = null, mode = 'auto' }) {
  const raw = await dbGetRoom(code);
  if (!raw) { showToast(t('toastRoomNotFound')); return; }

  let role = 'guest';
  if (mode === 'stage') role = 'stage';
  else if (hostToken) {
    const tokenHash = await sha256Hex(hostToken);
    if ((raw.hostTokenHash && tokenHash === raw.hostTokenHash) || (raw.hostToken && hostToken === raw.hostToken)) {
      role = 'host';
    }
  }

  if (role === 'guest') {
    if (raw.kicked && raw.kicked[state.clientId]) { showToast(t('toastKicked')); return; }
    if (raw.locked && !(raw.participants && raw.participants[state.clientId])) { showToast(t('toastRoomLocked')); return; }
  }

  cleanupSubscriptions();
  destroyPlayer();

  state.role = role;
  state.roomCode = code;
  state.hostToken = role === 'host' ? hostToken : null;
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
    localStorage.setItem('musick_last_room', JSON.stringify({
      code, hostToken: state.hostToken, nickname: state.nickname, ts: Date.now(),
    }));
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
}

function handleLiveEvent(ev) {
  if (!ev || !ev.id || state.seenEvents.has(ev.id)) return;
  state.seenEvents.add(ev.id);
  if (ev.type === 'reaction' && state.room?.settings?.emojisEnabled !== false) {
    spawnFloatingEmoji(ev.emoji);
  } else if (ev.type === 'party_message' && state.room?.settings?.messagesEnabled !== false) {
    spawnPartyMessage(ev.sender, ev.text);
  } else if (ev.type === 'toast' && ev.key === 'TRACK_ADDED' && state.role !== 'stage') {
    showToast(`🎵 ${ev.actor} ${t('toastAdded')} ${ev.title}`);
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
  if (state.wakeLock) { try { state.wakeLock.release(); } catch (_) {} state.wakeLock = null; }
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  location.hash = '';
  showView('view-landing');
  checkRejoinButton();
}

// ==================== ROOM ACTIONS ====================
async function addTrackToRoom(track) {
  if (!state.roomCode) return;
  const item = {
    id: randomToken(),
    videoId: track.videoId,
    title: String(track.title || `YouTube (${track.videoId})`).slice(0, 140),
    author: String(track.author || 'YouTube').slice(0, 80),
    thumbnail: safeThumbnailUrl(track.thumbnail, track.videoId),
    durationSec: Number(track.durationSec) || 0,
    addedBy: String(state.nickname || 'Guest').slice(0, 24),
    addedByClientId: state.clientId,
    addedAt: serverNow(),
  };

  await dbMutateRoom(state.roomCode, (raw) => {
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    if (raw.queue.length >= 300) return null;
    raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {} };
    raw.stats.requesterCounts = raw.stats.requesterCounts || {};
    const safeKey = sanitizeFbKey(item.addedBy);
    raw.stats.requesterCounts[safeKey] = (raw.stats.requesterCounts[safeKey] || 0) + 1;

    if (!raw.currentTrack) {
      raw.currentTrack = item;
      raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: serverNow() };
    } else {
      raw.queue.push(item);
      if (raw.settings?.fairQueue) raw.queue = applyFairQueue(raw.queue);
    }
    return raw;
  });

  await dbSendEvent(state.roomCode, { type: 'toast', key: 'TRACK_ADDED', actor: item.addedBy, title: item.title });
}

async function advanceTrack(expectedTrackId = null) {
  if ((state.role !== 'host' && state.role !== 'stage') || !state.roomCode) return;
  await dbMutateRoom(state.roomCode, (raw) => {
    if (expectedTrackId && raw.currentTrack && raw.currentTrack.id !== expectedTrackId) return null;
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    raw.history = Array.isArray(raw.history) ? raw.history : Object.values(raw.history || {});
    raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {} };
    if (raw.currentTrack) {
      raw.history.unshift({ ...raw.currentTrack, playedAt: Date.now() });
      if (raw.history.length > 200) raw.history.pop();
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
}

async function playQueueItemNow(trackId) {
  if (state.role !== 'host' || !state.roomCode) return;
  await dbMutateRoom(state.roomCode, (raw) => {
    raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
    raw.history = Array.isArray(raw.history) ? raw.history : Object.values(raw.history || {});
    const idx = raw.queue.findIndex((x) => x.id === trackId);
    if (idx === -1) return null;
    const [picked] = raw.queue.splice(idx, 1);
    if (raw.currentTrack) {
      raw.history.unshift({ ...raw.currentTrack, playedAt: Date.now() });
    }
    raw.currentTrack = picked;
    raw.playback = { status: 'playing', position: 0, speed: raw.settings?.playbackSpeed || 1, updatedAt: Date.now() };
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
            if (e.data === window.YT.PlayerState.ENDED) advanceTrack(state.loadedTrackId);
            else if (state.role === 'host' && e.data === window.YT.PlayerState.PLAYING) broadcastPlayback('playing');
            else if (state.role === 'host' && e.data === window.YT.PlayerState.PAUSED) broadcastPlayback('paused');
          }
        },
        onError: () => {
          if (state.role === 'host' || state.role === 'stage') {
            setTimeout(() => advanceTrack(state.loadedTrackId), 1500);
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

  $('room-lock-status').innerHTML = room.locked
    ? `🔒 <span>${t('roomLocked')}</span>`
    : `🔓 <span>${t('roomOpen')}</span>`;
  $('btn-toggle-lock').classList.toggle('locked', room.locked);
  $('lock-btn-text').textContent = room.locked ? t('roomOpen') : t('roomLocked');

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
      kick.onclick = () => dbMutateRoom(state.roomCode, (raw) => {
        raw.kicked = raw.kicked || {};
        raw.kicked[p.clientId] = true;
        if (raw.participants) delete raw.participants[p.clientId];
        return raw;
      });
      chip.appendChild(kick);
    }
    pList.appendChild(chip);
  }

  $('queue-count').textContent = room.queue.length;
  $('history-count').textContent = room.history.length;
  renderQueueList();
  renderHistoryList();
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
      <img class="queue-thumb" src="${escapeHtml(item.thumbnail)}" alt="" />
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
    b.onclick = () => dbMutateRoom(state.roomCode, (raw) => {
      raw.queue = Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {});
      const idx = raw.queue.findIndex((x) => x.id === b.dataset.up);
      if (idx > 0) { const [moved] = raw.queue.splice(idx, 1); raw.queue.unshift(moved); }
      return raw;
    });
  });
  list.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = () => dbMutateRoom(state.roomCode, (raw) => {
      raw.queue = (Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {})).filter((x) => x.id !== b.dataset.del);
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
      <img class="queue-thumb" src="${escapeHtml(item.thumbnail)}" alt="" />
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
  el.textContent = emoji;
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

// ==================== SEARCH / PASTE YOUTUBE ====================
async function handleSearchSubmit(e) {
  e.preventDefault();
  const q = $('input-search').value.trim();
  if (!q) return;

  const videoId = extractYouTubeVideoId(q);
  if (videoId) {
    const meta = await resolveVideoMetadata(videoId);
    await addTrackToRoom(meta);
    $('input-search').value = '';
    $('search-dropdown').classList.add('hidden');
    return;
  }

  const dd = $('search-dropdown');
  const ytSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
  const ytKaraokeUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q + ' karaoke')}`;
  dd.classList.remove('hidden');
  dd.innerHTML = `
    <div style="padding:8px; display:flex; flex-direction:column; gap:10px;">
      <div style="font-size:0.84rem; color:var(--muted); line-height:1.5;">
        ${state.lang === 'th'
          ? 'กดค้นหาใน YouTube แล้วคัดลอกลิงก์เพลงมาวางได้เลย (ไม่จำกัดโควต้า!)'
          : 'Open YouTube to find your song, then copy & paste the link here (unlimited!).'}
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <a href="${ytKaraokeUrl}" target="_blank" rel="noopener" class="pill-btn mic-launch" style="text-decoration:none;">🎤 ${state.lang === 'th' ? 'ค้นหาคาราโอเกะ YouTube' : 'YouTube Karaoke'}</a>
        <a href="${ytSearchUrl}" target="_blank" rel="noopener" class="pill-btn active" style="text-decoration:none;">🔎 ${t('openYtBtn')}</a>
        <button type="button" class="pill-btn" id="btn-paste-clipboard">📋 ${t('pasteBtn')}</button>
        <button type="button" class="pill-btn" id="btn-close-search">✕</button>
      </div>
    </div>
  `;
  $('btn-paste-clipboard').onclick = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) { $('input-search').value = clip; handleSearchSubmit(new Event('submit')); }
    } catch (_) { showToast(t('toastInvalidUrl')); }
  };
  $('btn-close-search').onclick = () => dd.classList.add('hidden');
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

async function initDirectJoinPage(code) {
  showView('view-guest-join');
  $('direct-join-code').textContent = code;
  $('input-direct-nickname').value = state.nickname || '';
  const raw = await dbGetRoom(code);
  if (!raw) {
    $('direct-join-room-status').textContent = t('guestJoinNotFound');
  } else {
    const count = Object.keys(raw.participants || {}).length;
    const qLen = (Array.isArray(raw.queue) ? raw.queue : Object.values(raw.queue || {})).length;
    $('direct-join-room-status').textContent = `${raw.name} • 👥 ${count} • 🎵 ${qLen}`;
  }
  $('form-direct-join').onsubmit = (e) => {
    e.preventDefault();
    joinRoom({ code, nickname: $('input-direct-nickname').value.trim() || 'Guest' });
  };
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

  // Card 1: Create Room (Admin Deck)
  $('form-create-room').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('input-host-room-name').value.trim() || 'MusicK Party';
    const nickname = $('input-host-nickname').value.trim() || 'Admin DJ';
    const { code, hostToken } = await dbCreateRoom(name);
    await joinRoom({ code, nickname, hostToken });
  };

  // Dedicated 1-Click Online Karaoke Mode Button on Landing Page
  const createKaraokeBtn = $('btn-create-karaoke');
  if (createKaraokeBtn) {
    createKaraokeBtn.onclick = async () => {
      const name = $('input-host-room-name').value.trim() || 'MusicK Karaoke Room';
      const nickname = $('input-host-nickname').value.trim() || 'Singer';
      const { code, hostToken } = await dbCreateRoom(name);
      await joinRoom({ code, nickname, hostToken });
      // Auto-open Karaoke Mic Studio and turn on mic + voice return!
      if ($('btn-open-karaoke')) $('btn-open-karaoke').click();
      if (state.karaoke) {
        const ok = await state.karaoke.startMic($('mic-device-select')?.value || '');
        if (ok) showToast('🎤 เปิดโหมดคาราโอเกะ + เสียงย้อนกลับเข้าหูฟังแล้ว!');
      }
    };
  }

  // Card 2: Open Dedicated Stage Screen
  $('form-open-stage').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('input-stage-code').value.trim().toUpperCase();
    if (code.length < 4) return;
    await joinRoom({ code, nickname: 'Stage Screen', mode: 'stage' });
  };

  // Card 3: Join as Party Guest
  $('form-join-room').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('input-guest-code').value.trim().toUpperCase();
    const nickname = $('input-guest-nickname').value.trim() || 'Guest';
    if (code.length < 4) return;
    await joinRoom({ code, nickname });
  };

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
    if (!state.isMuted && state.ytPlayer && state.ytPlayer.playVideo) {
      try { state.ytPlayer.playVideo(); } catch (_) {}
    }
    renderStageScreenUI();
  };
  $('btn-stage-fullscreen').onclick = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  };
  $('btn-stage-exit').onclick = leaveRoom;

  // Search & Add
  $('form-search').onsubmit = handleSearchSubmit;
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-bar-wrap')) $('search-dropdown').classList.add('hidden');
  });

  // Playback Controls
  $('btn-play-pause').onclick = () => {
    if (!state.ytPlayer || !state.room?.currentTrack) return;
    try {
      if (state.ytPlayer.getPlayerState() === 1) {
        state.ytPlayer.pauseVideo();
        broadcastPlayback('paused');
      } else {
        state.ytPlayer.playVideo();
        broadcastPlayback('playing');
      }
    } catch (_) {}
  };
  $('btn-skip-track').onclick = () => advanceTrack();
  $('btn-mute-toggle').onclick = () => {
    state.isMuted = !state.isMuted;
    applyAudioSettingsToPlayer();
    $('btn-mute-toggle').textContent = state.isMuted ? '🔇' : '🔊';
  };

  // Reactions & Shoutouts
  document.querySelectorAll('#emoji-bar .emoji-btn').forEach((btn) => {
    btn.onclick = async () => {
      if (!state.roomCode || state.room?.settings?.emojisEnabled === false) return;
      const emoji = btn.dataset.emoji;
      await dbSendEvent(state.roomCode, { type: 'reaction', emoji, sender: state.nickname });
      dbMutateRoom(state.roomCode, (raw) => {
        raw.stats = raw.stats || { totalSongsPlayed: 0, totalReactions: 0, emojiCounts: {}, requesterCounts: {} };
        raw.stats.totalReactions = (raw.stats.totalReactions || 0) + 1;
        raw.stats.emojiCounts = raw.stats.emojiCounts || {};
        raw.stats.emojiCounts[emoji] = (raw.stats.emojiCounts[emoji] || 0) + 1;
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

  $('tab-upnext').onclick = () => {
    $('tab-upnext').classList.add('active'); $('tab-history').classList.remove('active');
    $('queue-list').classList.remove('hidden'); $('history-list').classList.add('hidden');
  };
  $('tab-history').onclick = () => {
    $('tab-history').classList.add('active'); $('tab-upnext').classList.remove('active');
    $('history-list').classList.remove('hidden'); $('queue-list').classList.add('hidden');
  };

  $('toggle-fair-queue').onchange = (e) => updateRoomSettings({ fairQueue: e.target.checked });
  $('btn-clear-queue').onclick = () => dbMutateRoom(state.roomCode, (raw) => { raw.queue = []; return raw; });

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
  $('btn-toggle-lock').onclick = () => { if (state.room) updateRoomSettings({ locked: !state.room.locked }); };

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

function handleHashRoute() {
  const stageMatch = location.hash.match(/^#\/stage\/([A-Za-z0-9]{4,8})$/i);
  if (stageMatch) {
    const code = stageMatch[1].toUpperCase();
    if (state.roomCode !== code || state.role !== 'stage') {
      joinRoom({ code, nickname: 'Stage Screen', mode: 'stage' });
    }
    return;
  }
  const guestMatch = location.hash.match(/^#\/r\/([A-Za-z0-9]{4,8})$/i);
  if (guestMatch && !state.roomCode) {
    initDirectJoinPage(guestMatch[1].toUpperCase());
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
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  window.addEventListener('hashchange', handleHashRoute);
  handleHashRoute();
}

boot();
