(() => {
  // ==================== STATE ====================
  const state = {
    lang: localStorage.getItem('musick_lang') || (location.pathname.startsWith('/en') ? 'en' : 'th'),
    clientId: sessionStorage.getItem('musick_client_id') || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
    role: null, // 'host' | 'guest'
    roomCode: null,
    hostToken: null,
    nickname: localStorage.getItem('musick_nickname') || '',
    room: null,
    ws: null,
    reconnectTimer: null,
    syncInterval: null,
    qrDataUrl: '',
    activeQueueTab: 'upnext', // 'upnext' | 'history'
    recapThemeIndex: 0,
    wakeLock: null,
    deferredPwaPrompt: null,
    ytReady: false,
    ytPlayer: null,
    loadedTrackId: null,
    isMuted: false,
    vizTimer: null,
  };
  sessionStorage.setItem('musick_client_id', state.clientId);

  const $ = (id) => document.getElementById(id);
  const t = (key) => (window.MUSICK_I18N[state.lang] && window.MUSICK_I18N[state.lang][key]) || key;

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

  function formatDuration(sec) {
    if (!sec || sec <= 0) return '';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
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
    if (state.room) renderRoomUI();
  }

  function toggleLang() {
    state.lang = state.lang === 'th' ? 'en' : 'th';
    localStorage.setItem('musick_lang', state.lang);
    applyI18n();
  }

  function showView(viewId) {
    ['view-landing', 'view-guest-join', 'view-room'].forEach((id) => {
      $(id).classList.toggle('hidden', id !== viewId);
    });
    if (viewId !== 'view-room') {
      document.body.classList.remove('tv-mode');
    }
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  // ==================== YOUTUBE IFRAME PLAYER ====================
  window.onYouTubeIframeAPIReady = () => {
    state.ytReady = true;
    if (state.room && state.room.currentTrack) {
      ensurePlayerAndPlay(state.room.currentTrack);
    }
  };

  function fadeVolumeTo(targetVol, durationMs = 700) {
    if (!state.ytPlayer || typeof state.ytPlayer.getVolume !== 'function' || state.isMuted || state.role !== 'host') return;
    const startVol = state.ytPlayer.getVolume() || 0;
    const steps = 14;
    const stepMs = durationMs / steps;
    let i = 0;
    const timer = setInterval(() => {
      i++;
      const v = Math.round(startVol + ((targetVol - startVol) * i) / steps);
      try { state.ytPlayer.setVolume(Math.max(0, Math.min(100, v))); } catch (_) {}
      if (i >= steps) clearInterval(timer);
    }, stepMs);
  }

  function applyAudioSettingsToPlayer() {
    if (!state.ytPlayer || !state.room) return;
    const s = state.room.settings || {};
    try {
      if (typeof state.ytPlayer.setPlaybackRate === 'function') {
        state.ytPlayer.setPlaybackRate(s.playbackSpeed || 1);
      }
      if (state.role === 'host') {
        if (state.isMuted) {
          state.ytPlayer.mute();
        } else {
          state.ytPlayer.unMute();
          state.ytPlayer.setVolume(s.volumeCap || 100);
        }
      } else {
        state.ytPlayer.mute();
      }
    } catch (_) {}
  }

  function ensurePlayerAndPlay(track) {
    if (!track || !track.videoId) return;
    $('stage-idle').classList.add('hidden');

    if (!window.YT || !window.YT.Player) {
      // Fallback if YouTube IFrame API script hasn't loaded yet
      return;
    }

    const targetVol = state.room?.settings?.volumeCap || 100;
    const autoFade = state.room?.settings?.autoFade !== false;
    const speed = state.room?.settings?.playbackSpeed || 1;

    if (!state.ytPlayer) {
      state.loadedTrackId = track.id;
      state.ytPlayer = new window.YT.Player('yt-player-container', {
        host: 'https://www.youtube-nocookie.com',
        videoId: track.videoId,
        playerVars: {
          autoplay: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          controls: state.role === 'host' ? 1 : 0,
        },
        events: {
          onReady: (e) => {
            try {
              e.target.setPlaybackRate(speed);
              if (state.role === 'guest' || state.isMuted) {
                e.target.mute();
              } else {
                e.target.unMute();
                if (autoFade) {
                  e.target.setVolume(10);
                  fadeVolumeTo(targetVol, 900);
                } else {
                  e.target.setVolume(targetVol);
                }
              }
              e.target.playVideo();
            } catch (_) {}
          },
          onStateChange: (e) => {
            if (state.role === 'host') {
              if (e.data === window.YT.PlayerState.ENDED) {
                sendWs({ type: 'track_ended', trackId: state.loadedTrackId });
              } else if (e.data === window.YT.PlayerState.PLAYING) {
                broadcastHostPlayback('playing');
              } else if (e.data === window.YT.PlayerState.PAUSED) {
                broadcastHostPlayback('paused');
              }
            }
          },
          onError: () => {
            if (state.role === 'host') {
              showToast('Video unavailable for embed — skipping to next track');
              setTimeout(() => sendWs({ type: 'skip_track' }), 1500);
            }
          },
        },
      });
    } else if (state.loadedTrackId !== track.id) {
      state.loadedTrackId = track.id;
      try {
        if (state.role === 'host' && autoFade && !state.isMuted) {
          state.ytPlayer.setVolume(10);
        }
        state.ytPlayer.loadVideoById(track.videoId);
        state.ytPlayer.setPlaybackRate(speed);
        if (state.role === 'host' && autoFade && !state.isMuted) {
          fadeVolumeTo(targetVol, 900);
        } else {
          applyAudioSettingsToPlayer();
        }
      } catch (_) {}
    }
  }

  function broadcastHostPlayback(forceStatus) {
    if (state.role !== 'host' || !state.ytPlayer || !state.room?.currentTrack) return;
    try {
      const ytState = state.ytPlayer.getPlayerState ? state.ytPlayer.getPlayerState() : -1;
      const status = forceStatus || (ytState === 1 ? 'playing' : ytState === 2 ? 'paused' : 'idle');
      const pos = state.ytPlayer.getCurrentTime ? state.ytPlayer.getCurrentTime() : 0;
      const speed = state.room.settings?.playbackSpeed || 1;
      sendWs({ type: 'playback_sync', status, position: pos, speed });
    } catch (_) {}
  }

  function syncGuestPlayback(playback) {
    if (state.role !== 'guest' || !state.ytPlayer || !playback) return;
    try {
      state.ytPlayer.mute();
      if (typeof state.ytPlayer.setPlaybackRate === 'function') {
        state.ytPlayer.setPlaybackRate(playback.speed || 1);
      }
      if (playback.status === 'playing') {
        const current = state.ytPlayer.getCurrentTime ? state.ytPlayer.getCurrentTime() : 0;
        const elapsed = (Date.now() - (playback.updatedAt || Date.now())) / 1000;
        const target = (playback.position || 0) + Math.max(0, elapsed * (playback.speed || 1));
        if (Math.abs(current - target) > 1.5) {
          state.ytPlayer.seekTo(target, true);
        }
        if (state.ytPlayer.getPlayerState && state.ytPlayer.getPlayerState() !== 1) {
          state.ytPlayer.playVideo();
        }
      } else if (playback.status === 'paused') {
        if (state.ytPlayer.getPlayerState && state.ytPlayer.getPlayerState() === 1) {
          state.ytPlayer.pauseVideo();
        }
      }
    } catch (_) {}
  }

  // ==================== WEBSOCKET ====================
  function sendWs(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  function connectRoomWs({ code, nickname, hostToken = null, passcode = '' }) {
    if (state.ws) {
      try { state.ws.close(); } catch (_) {}
    }
    clearTimeout(state.reconnectTimer);
    clearInterval(state.syncInterval);

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'join',
        code,
        clientId: state.clientId,
        nickname,
        hostToken,
        passcode,
      }));
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }

      switch (msg.type) {
        case 'joined':
          state.role = msg.role;
          state.roomCode = msg.room.code;
          state.room = msg.room;
          state.isMuted = state.role === 'guest';
          localStorage.setItem('musick_nickname', nickname);
          localStorage.setItem('musick_last_room', JSON.stringify({
            code: msg.room.code,
            hostToken: state.hostToken,
            nickname,
            ts: Date.now(),
          }));
          if (location.pathname !== `/r/${msg.room.code}`) {
            history.replaceState({}, '', `/r/${msg.room.code}`);
          }
          showView('view-room');
          loadRoomQr(msg.room.code);
          renderRoomUI();
          if (state.role === 'host') {
            state.syncInterval = setInterval(() => broadcastHostPlayback(), 3000);
          }
          break;

        case 'room_state':
          state.room = msg.room;
          renderRoomUI();
          break;

        case 'playback_sync':
          if (state.room) state.room.playback = msg.playback;
          syncGuestPlayback(msg.playback);
          break;

        case 'reaction':
          spawnFloatingEmoji(msg.emoji);
          break;

        case 'party_message':
          spawnPartyMessage(msg.sender, msg.text);
          break;

        case 'toast':
          if (msg.key === 'TRACK_ADDED') {
            showToast(`🎵 ${msg.actor} ${t('toastAdded')} ${msg.title}`);
          }
          break;

        case 'kicked':
          showToast(t('toastKicked'));
          leaveRoom();
          break;

        case 'error':
          if (msg.code === 'ROOM_NOT_FOUND') showToast(t('toastRoomNotFound'));
          else if (msg.code === 'ROOM_LOCKED') showToast(t('toastRoomLocked'));
          else if (msg.code === 'KICKED') showToast(t('toastKicked'));
          else if (msg.code === 'DURATION_EXCEEDED') showToast(t('toastDurationExceeded'));
          else showToast(`Error: ${msg.code}`);
          break;
      }
    };

    ws.onclose = () => {
      if (state.roomCode && !$('view-room').classList.contains('hidden')) {
        state.reconnectTimer = setTimeout(() => {
          connectRoomWs({ code: state.roomCode, nickname: state.nickname, hostToken: state.hostToken });
        }, 2500);
      }
    };
  }

  function leaveRoom() {
    clearTimeout(state.reconnectTimer);
    clearInterval(state.syncInterval);
    state.roomCode = null;
    state.room = null;
    state.loadedTrackId = null;
    if (state.ws) {
      try { state.ws.close(); } catch (_) {}
      state.ws = null;
    }
    if (state.ytPlayer) {
      try { state.ytPlayer.destroy(); } catch (_) {}
      state.ytPlayer = null;
      $('yt-player-container').innerHTML = '';
    }
    if (state.wakeLock) {
      try { state.wakeLock.release(); } catch (_) {}
      state.wakeLock = null;
    }
    history.replaceState({}, '', '/');
    showView('view-landing');
    checkRejoinButton();
  }

  // ==================== ROOM UI RENDERING ====================
  async function loadRoomQr(code) {
    const joinUrl = `${location.origin}/r/${code}`;
    $('display-join-url').textContent = joinUrl;
    $('qr-zoom-url').textContent = joinUrl;
    $('display-room-code').textContent = code;
    $('qr-zoom-code').textContent = code;
    try {
      const res = await fetch(`/api/qr?text=${encodeURIComponent(joinUrl)}&size=420`);
      const data = await res.json();
      if (data.dataUrl) {
        state.qrDataUrl = data.dataUrl;
        $('qr-preview-img').src = data.dataUrl;
        $('qr-zoom-img').src = data.dataUrl;
      }
    } catch (_) {}
  }

  function renderRoomUI() {
    const room = state.room;
    if (!room) return;
    const isHost = state.role === 'host';

    document.querySelectorAll('.host-only').forEach((el) => {
      el.classList.toggle('hidden', !isHost);
    });

    $('room-role-badge').textContent = isHost ? 'Host' : 'Guest';
    $('topbar-room-name').textContent = room.name;
    $('topbar-online-count').textContent = room.participantCount || 1;
    $('participant-count-label').textContent = room.participantCount || 1;
    $('guest-muted-banner').classList.toggle('hidden', isHost);

    // Lock status
    $('room-lock-status').innerHTML = room.locked
      ? `🔒 <span>${t('roomLocked')}</span>`
      : `🔓 <span>${t('roomOpen')}</span>`;
    $('btn-toggle-lock').classList.toggle('locked', room.locked);
    $('lock-btn-text').textContent = room.locked ? t('roomOpen') : t('roomLocked');

    // Rhythm Lights
    const stageCard = $('stage-card');
    stageCard.classList.remove('rhythm-off', 'rhythm-slow', 'rhythm-medium', 'rhythm-fast');
    stageCard.classList.add(`rhythm-${room.settings.rhythmLights || 'medium'}`);
    document.querySelectorAll('#rhythm-pills .rhythm-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.rhythm === room.settings.rhythmLights);
    });

    // Message overlay position
    const msgOverlay = $('message-overlay');
    msgOverlay.classList.toggle('pos-top', room.settings.messagePosition === 'top');
    msgOverlay.classList.toggle('pos-bottom', room.settings.messagePosition !== 'top');

    // Sync settings modal controls
    $('toggle-fair-queue').checked = Boolean(room.settings.fairQueue);
    $('select-max-duration').value = String(room.settings.maxDurationSec || 0);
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

    // Now Playing & Video Stage
    if (room.currentTrack) {
      $('now-playing-title').textContent = room.currentTrack.title;
      const dur = formatDuration(room.currentTrack.durationSec);
      $('now-playing-sub').textContent = `${room.currentTrack.author}${dur ? ` • ${dur}` : ''} • ${t('requestedBy')} ${room.currentTrack.addedBy}`;
      ensurePlayerAndPlay(room.currentTrack);
      applyAudioSettingsToPlayer();
    } else {
      $('now-playing-title').textContent = '—';
      $('now-playing-sub').textContent = '';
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
    for (const p of room.participants || []) {
      const chip = document.createElement('span');
      chip.className = `participant-chip ${p.role === 'host' ? 'is-host' : ''}`;
      chip.innerHTML = `${p.role === 'host' ? '👑' : '🎧'} ${escapeHtml(p.nickname)}`;
      if (isHost && p.clientId !== state.clientId) {
        const kick = document.createElement('button');
        kick.className = 'kick-x';
        kick.textContent = '✕';
        kick.title = t('kickBtn');
        kick.onclick = () => sendWs({ type: 'kick_participant', clientId: p.clientId });
        chip.appendChild(kick);
      }
      pList.appendChild(chip);
    }

    // Queue & History
    $('queue-count').textContent = (room.queue || []).length;
    $('history-count').textContent = (room.history || []).length;
    renderQueueList();
    renderHistoryList();
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[m]));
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
      row.className = 'queue-item';
      const dur = formatDuration(item.durationSec);
      const canDelete = isHost || item.addedByClientId === state.clientId;
      row.innerHTML = `
        <div class="queue-idx">${idx + 1}</div>
        <img class="queue-thumb" src="${escapeHtml(item.thumbnail)}" alt="" />
        <div class="queue-info">
          <div class="queue-title">${escapeHtml(item.title)}</div>
          <div class="queue-sub">${escapeHtml(item.author)}${dur ? ` • ${dur}` : ''} • ${t('requestedBy')} ${escapeHtml(item.addedBy)}</div>
        </div>
        <div class="queue-actions">
          ${isHost && idx > 0 ? `<button class="icon-sm-btn" data-up="${item.id}" title="${t('playNextBtn')}">⬆</button>` : ''}
          ${canDelete ? `<button class="icon-sm-btn del" data-del="${item.id}" title="${t('removeBtn')}">✕</button>` : ''}
        </div>
      `;
      list.appendChild(row);
    });

    list.querySelectorAll('[data-up]').forEach((b) => {
      b.onclick = () => sendWs({ type: 'play_next', trackId: b.dataset.up });
    });
    list.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = () => sendWs({ type: 'remove_track', trackId: b.dataset.del });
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
      b.onclick = () => {
        const track = history[Number(b.dataset.readd)];
        if (track) sendWs({ type: 'add_track', track });
      };
    });
  }

  // ==================== EMOJIS & MESSAGES ====================
  function spawnFloatingEmoji(emoji) {
    const el = document.createElement('div');
    el.className = 'floating-emoji';
    el.textContent = emoji;
    el.style.left = `${10 + Math.random() * 80}%`;
    $('emoji-overlay').appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  function spawnPartyMessage(sender, text) {
    const style = state.room?.settings?.messageStyle || 'popup';
    const el = document.createElement('div');
    if (style === 'scroll') {
      el.className = 'party-msg-marquee';
      el.innerHTML = `<strong style="color:var(--cyan);">${escapeHtml(sender)}:</strong> ${escapeHtml(text)}`;
      $('message-overlay').appendChild(el);
      setTimeout(() => el.remove(), 8200);
    } else {
      el.className = 'party-msg-pill';
      el.innerHTML = `<strong>${escapeHtml(sender)}</strong> ${escapeHtml(text)}`;
      $('message-overlay').appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.35s';
        setTimeout(() => el.remove(), 360);
      }, 5000);
    }
  }

  // ==================== SEARCH & PASTE YOUTUBE ====================
  async function handleSearchSubmit(e) {
    e.preventDefault();
    const q = $('input-search').value.trim();
    if (!q) return;
    const dd = $('search-dropdown');
    dd.classList.remove('hidden');
    dd.innerHTML = `<div style="padding:12px; text-align:center; color:var(--muted);">Searching...</div>`;

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();

      if (data.isDirectLink && data.items && data.items[0]) {
        sendWs({ type: 'add_track', track: data.items[0] });
        $('input-search').value = '';
        dd.classList.add('hidden');
        return;
      }

      if (data.fallback || !data.items || data.items.length === 0) {
        const msg = data.reason === 'QUOTA_EXCEEDED' ? t('searchFallbackQuota') : t('searchFallbackNoKey');
        const ytSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
        dd.innerHTML = `
          <div style="padding:8px; display:flex; flex-direction:column; gap:10px;">
            <div style="font-size:0.84rem; color:var(--muted); line-height:1.5;">${escapeHtml(msg)}</div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <a href="${ytSearchUrl}" target="_blank" rel="noopener" class="pill-btn active" style="text-decoration:none;">🔎 ${t('openYtBtn')}</a>
              <button type="button" class="pill-btn" id="btn-paste-clipboard">📋 ${t('pasteBtn')}</button>
              <button type="button" class="pill-btn" id="btn-close-search">✕</button>
            </div>
          </div>
        `;
        const pasteBtn = $('btn-paste-clipboard');
        if (pasteBtn) {
          pasteBtn.onclick = async () => {
            try {
              const clip = await navigator.clipboard.readText();
              if (clip) {
                $('input-search').value = clip;
                handleSearchSubmit(new Event('submit'));
              }
            } catch (_) {
              showToast(t('toastInvalidUrl'));
            }
          };
        }
        const closeBtn = $('btn-close-search');
        if (closeBtn) closeBtn.onclick = () => dd.classList.add('hidden');
        return;
      }

      dd.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; font-size:0.8rem; color:var(--muted);">
        <span>${t('searchResultsTitle')}</span>
        <button type="button" id="btn-close-search" class="icon-sm-btn">✕</button>
      </div>`;
      data.items.forEach((item) => {
        const row = document.createElement('div');
        row.className = 'search-result-item';
        const dur = formatDuration(item.durationSec);
        row.innerHTML = `
          <img src="${escapeHtml(item.thumbnail)}" alt="" />
          <div class="search-result-info">
            <div class="search-result-title">${escapeHtml(item.title)}</div>
            <div class="search-result-sub">${escapeHtml(item.author)}${dur ? ` • ${dur}` : ''}</div>
          </div>
          <button type="button" class="pill-btn active">${t('addToQueueBtn')}</button>
        `;
        row.querySelector('button').onclick = () => {
          sendWs({ type: 'add_track', track: item });
          $('input-search').value = '';
          dd.classList.add('hidden');
        };
        dd.appendChild(row);
      });
      $('btn-close-search').onclick = () => dd.classList.add('hidden');
    } catch (_) {
      dd.classList.add('hidden');
      showToast(t('toastInvalidUrl'));
    }
  }

  // ==================== AUDIO TUNER & VISUALIZER ====================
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
    stopVisualizer();
    const bars = Array.from(document.querySelectorAll('#visualizer-bars .viz-bar'));
    state.vizTimer = setInterval(() => {
      const vol = (state.room?.settings?.volumeCap || 100) / 100;
      const spd = state.room?.settings?.playbackSpeed || 1;
      const playing = state.room?.playback?.status === 'playing' || true;
      bars.forEach((bar, i) => {
        const wave = Math.sin(Date.now() * 0.008 * spd + i * 0.45) * 0.5 + 0.5;
        const rand = Math.random() * 0.45;
        const h = playing ? Math.max(10, Math.min(98, (wave * 0.65 + rand) * vol * 100)) : 12;
        bar.style.height = `${h}%`;
      });
    }, 120);
  }

  function stopVisualizer() {
    clearInterval(state.vizTimer);
  }

  const VENUE_PRESETS = {
    standard: { volumeCap: 100, playbackSpeed: 1, autoFade: true },
    night: { volumeCap: 50, playbackSpeed: 1, autoFade: true },
    chill: { volumeCap: 65, playbackSpeed: 1, autoFade: true },
    hype: { volumeCap: 100, playbackSpeed: 1.25, autoFade: false },
    roadtrip: { volumeCap: 85, playbackSpeed: 1, autoFade: true },
    slowed: { volumeCap: 80, playbackSpeed: 0.75, autoFade: true },
  };

  // ==================== LANDING & ROUTING ====================
  async function loadLiveStats() {
    try {
      const res = await fetch('/api/stats');
      const data = await res.json();
      $('stat-online').textContent = Number(data.onlineUsers || 1).toLocaleString();
      $('stat-sessions').textContent = Number(data.totalSessions || 1248).toLocaleString();
      $('stat-songs').textContent = Number(data.totalSongsQueued || 8420).toLocaleString();
    } catch (_) {}
  }

  function checkRejoinButton() {
    const raw = localStorage.getItem('musick_last_room');
    const btn = $('btn-rejoin-last');
    if (!raw) {
      btn.classList.add('hidden');
      return;
    }
    try {
      const last = JSON.parse(raw);
      if (last.code && Date.now() - last.ts < 3 * 60 * 60 * 1000) {
        btn.classList.remove('hidden');
        btn.textContent = `${t('rejoinBtn')} (#${last.code})`;
        btn.onclick = () => {
          state.hostToken = last.hostToken || null;
          state.nickname = last.nickname || 'Host';
          connectRoomWs({ code: last.code, nickname: state.nickname, hostToken: state.hostToken });
        };
      } else {
        btn.classList.add('hidden');
      }
    } catch (_) {
      btn.classList.add('hidden');
    }
  }

  async function initDirectJoinPage(code) {
    showView('view-guest-join');
    $('direct-join-code').textContent = code;
    $('input-direct-nickname').value = state.nickname || '';
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
      if (!res.ok) {
        $('direct-join-room-status').textContent = t('guestJoinNotFound');
        return;
      }
      const info = await res.json();
      $('direct-join-room-status').textContent = `${info.name} • 👥 ${info.participantCount} • 🎵 ${info.queueLength}`;
      $('input-direct-passcode').classList.toggle('hidden', !info.hasPasscode);
    } catch (_) {
      $('direct-join-room-status').textContent = t('guestJoinNotFound');
    }

    $('form-direct-join').onsubmit = (e) => {
      e.preventDefault();
      const nick = $('input-direct-nickname').value.trim() || 'Guest';
      const passcode = $('input-direct-passcode').value.trim();
      state.nickname = nick;
      state.hostToken = null;
      connectRoomWs({ code, nickname: nick, passcode });
    };
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    $('btn-lang-toggle').onclick = toggleLang;
    $('btn-room-lang').onclick = toggleLang;
    $('btn-open-guide').onclick = () => openModal('modal-guide');
    $('btn-footer-guide').onclick = () => openModal('modal-guide');
    $('btn-footer-privacy').onclick = () => openModal('modal-privacy');
    $('btn-scroll-faq').onclick = () => $('section-faq').scrollIntoView({ behavior: 'smooth' });
    $('btn-direct-back').onclick = () => {
      history.replaceState({}, '', '/');
      showView('view-landing');
    };

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute('data-close-modal');
        closeModal(id);
        if (id === 'modal-tuner') stopVisualizer();
      };
    });

    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) {
          bg.classList.add('hidden');
          if (bg.id === 'modal-tuner') stopVisualizer();
        }
      });
    });

    // Create Room (Host)
    $('form-create-room').onsubmit = async (e) => {
      e.preventDefault();
      const name = $('input-host-room-name').value.trim() || 'MusicK Party';
      const nickname = $('input-host-nickname').value.trim() || 'DJ Host';
      try {
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, nickname }),
        });
        const data = await res.json();
        state.hostToken = data.hostToken;
        state.nickname = nickname;
        connectRoomWs({ code: data.code, nickname, hostToken: data.hostToken });
      } catch (_) {
        showToast('Could not create room');
      }
    };

    // Join Room (Guest)
    $('form-join-room').onsubmit = (e) => {
      e.preventDefault();
      const code = $('input-guest-code').value.trim().toUpperCase();
      const nickname = $('input-guest-nickname').value.trim() || 'Guest';
      if (code.length < 4) return;
      state.hostToken = null;
      state.nickname = nickname;
      connectRoomWs({ code, nickname });
    };

    // Search & Add
    $('form-search').onsubmit = handleSearchSubmit;
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search-bar-wrap')) {
        $('search-dropdown').classList.add('hidden');
      }
    });

    // Playback Controls
    $('btn-play-pause').onclick = () => {
      if (!state.ytPlayer || !state.room?.currentTrack) return;
      try {
        const st = state.ytPlayer.getPlayerState();
        if (st === 1) state.ytPlayer.pauseVideo();
        else state.ytPlayer.playVideo();
      } catch (_) {}
    };
    $('btn-skip-track').onclick = () => sendWs({ type: 'skip_track' });
    $('btn-mute-toggle').onclick = () => {
      state.isMuted = !state.isMuted;
      applyAudioSettingsToPlayer();
      $('btn-mute-toggle').textContent = state.isMuted ? '🔇' : '🔊';
    };

    // Emojis & Shoutouts
    document.querySelectorAll('#emoji-bar .emoji-btn').forEach((btn) => {
      btn.onclick = () => sendWs({ type: 'reaction', emoji: btn.dataset.emoji });
    });

    $('form-shoutout').onsubmit = (e) => {
      e.preventDefault();
      const input = $('input-shoutout');
      const text = input.value.trim();
      if (!text) return;
      sendWs({ type: 'party_message', text });
      input.value = '';
    };

    // Rhythm Lights
    document.querySelectorAll('#rhythm-pills .rhythm-pill').forEach((btn) => {
      btn.onclick = () => sendWs({ type: 'update_settings', settings: { rhythmLights: btn.dataset.rhythm } });
    });

    // Queue Tabs & Rules
    $('tab-upnext').onclick = () => {
      state.activeQueueTab = 'upnext';
      $('tab-upnext').classList.add('active');
      $('tab-history').classList.remove('active');
      $('queue-list').classList.remove('hidden');
      $('history-list').classList.add('hidden');
    };
    $('tab-history').onclick = () => {
      state.activeQueueTab = 'history';
      $('tab-history').classList.add('active');
      $('tab-upnext').classList.remove('active');
      $('history-list').classList.remove('hidden');
      $('queue-list').classList.add('hidden');
    };

    $('toggle-fair-queue').onchange = (e) => sendWs({ type: 'update_settings', settings: { fairQueue: e.target.checked } });
    $('select-max-duration').onchange = (e) => sendWs({ type: 'update_settings', settings: { maxDurationSec: Number(e.target.value) } });
    $('btn-clear-queue').onclick = () => sendWs({ type: 'clear_queue' });

    // QR & Host Tools
    $('btn-copy-code').onclick = async () => {
      await navigator.clipboard.writeText(state.roomCode || '');
      showToast(t('toastCopied'));
    };
    $('btn-copy-link').onclick = async () => {
      await navigator.clipboard.writeText(`${location.origin}/r/${state.roomCode}`);
      showToast(t('toastCopied'));
    };
    $('btn-share-link').onclick = async () => {
      const url = `${location.origin}/r/${state.roomCode}`;
      if (navigator.share) {
        try { await navigator.share({ title: `${state.room?.name} — MusicK Party`, url }); return; } catch (_) {}
      }
      await navigator.clipboard.writeText(url);
      showToast(t('toastCopied'));
    };
    $('qr-preview-box').onclick = () => openModal('modal-qr-zoom');
    $('btn-qr-zoom').onclick = () => openModal('modal-qr-zoom');
    $('btn-save-qr').onclick = () => {
      if (!state.qrDataUrl) return;
      const a = document.createElement('a');
      a.href = state.qrDataUrl;
      a.download = `MusicK-QR-${state.roomCode}.png`;
      a.click();
    };

    // Printable A4 Poster
    $('btn-open-poster').onclick = async () => {
      openModal('modal-poster');
      await window.MusicKCanvas.renderA4Poster($('poster-canvas'), {
        roomCode: state.roomCode,
        roomName: state.room?.name,
        joinUrl: `${location.origin}/r/${state.roomCode}`,
        qrDataUrl: state.qrDataUrl,
        lang: state.lang,
      });
    };
    $('btn-download-poster').onclick = () => {
      const a = document.createElement('a');
      a.href = $('poster-canvas').toDataURL('image/png');
      a.download = `MusicK-A4-Poster-${state.roomCode}.png`;
      a.click();
    };

    // Party Recap Card
    const renderRecap = () => {
      if (!state.room) return;
      window.MusicKCanvas.renderRecapCard($('recap-canvas'), {
        room: state.room,
        themeIndex: state.recapThemeIndex,
        lang: state.lang,
      });
    };
    $('btn-open-recap').onclick = () => {
      openModal('modal-recap');
      renderRecap();
    };
    $('btn-recap-random').onclick = () => {
      state.recapThemeIndex = (state.recapThemeIndex + 1) % window.MusicKCanvas.RECAP_THEMES.length;
      renderRecap();
    };
    $('btn-download-recap').onclick = () => {
      const a = document.createElement('a');
      a.href = $('recap-canvas').toDataURL('image/png');
      a.download = `MusicK-Recap-${state.roomCode}.png`;
      a.click();
    };

    // Keep Awake (Screen Wake Lock API)
    $('btn-keep-awake').onclick = async () => {
      if (state.wakeLock) {
        try { await state.wakeLock.release(); } catch (_) {}
        state.wakeLock = null;
        $('btn-keep-awake').classList.remove('active');
        showToast(t('toastWakeOff'));
        return;
      }
      if ('wakeLock' in navigator) {
        try {
          state.wakeLock = await navigator.wakeLock.request('screen');
          $('btn-keep-awake').classList.add('active');
          showToast(t('toastWakeOn'));
        } catch (_) {
          showToast('Wake Lock not permitted');
        }
      } else {
        showToast('Wake Lock not supported on this browser');
      }
    };

    // Lock / Unlock Room
    $('btn-toggle-lock').onclick = () => {
      if (!state.room) return;
      sendWs({ type: 'update_settings', settings: { locked: !state.room.locked } });
    };

    // TV Mode
    $('btn-tv-mode').onclick = () => {
      const active = document.body.classList.toggle('tv-mode');
      $('btn-tv-mode').classList.toggle('active', active);
      if (active && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else if (!active && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };

    // Audio Tuner Modal
    $('btn-open-tuner').onclick = () => {
      openModal('modal-tuner');
      startVisualizer();
    };
    $('tuner-tab-audio').onclick = () => {
      $('tuner-tab-audio').classList.add('active');
      $('tuner-tab-presets').classList.remove('active');
      $('tuner-panel-audio').classList.remove('hidden');
      $('tuner-panel-presets').classList.add('hidden');
    };
    $('tuner-tab-presets').onclick = () => {
      $('tuner-tab-presets').classList.add('active');
      $('tuner-tab-audio').classList.remove('active');
      $('tuner-panel-presets').classList.remove('hidden');
      $('tuner-panel-audio').classList.add('hidden');
    };
    $('tuner-autofade').onchange = (e) => sendWs({ type: 'update_settings', settings: { autoFade: e.target.checked } });
    $('tuner-vol-slider').oninput = (e) => {
      const val = Number(e.target.value);
      $('tuner-vol-val').textContent = `${val}%`;
      sendWs({ type: 'update_settings', settings: { volumeCap: val } });
    };
    document.querySelectorAll('#tuner-speed-grid button').forEach((btn) => {
      btn.onclick = () => sendWs({ type: 'update_settings', settings: { playbackSpeed: Number(btn.dataset.speed) } });
    });
    document.querySelectorAll('#tuner-panel-presets .preset-card').forEach((card) => {
      card.onclick = () => {
        const preset = VENUE_PRESETS[card.dataset.preset];
        if (preset) {
          sendWs({ type: 'update_settings', settings: preset });
          showToast(`Preset: ${card.querySelector('strong').textContent}`);
        }
      };
    });

    // Messages & Emoji Settings Modal
    $('btn-msg-settings').onclick = () => openModal('modal-msg-settings');
    $('set-emojis-enabled').onchange = (e) => sendWs({ type: 'update_settings', settings: { emojisEnabled: e.target.checked } });
    $('set-messages-enabled').onchange = (e) => sendWs({ type: 'update_settings', settings: { messagesEnabled: e.target.checked } });
    $('set-profanity-filter').onchange = (e) => sendWs({ type: 'update_settings', settings: { profanityFilter: e.target.checked } });
    $('set-msg-position').onchange = (e) => sendWs({ type: 'update_settings', settings: { messagePosition: e.target.value } });
    $('set-msg-style').onchange = (e) => sendWs({ type: 'update_settings', settings: { messageStyle: e.target.value } });

    // Privacy: Delete Local Data
    $('btn-delete-local-data').onclick = () => {
      localStorage.removeItem('musick_lang');
      localStorage.removeItem('musick_nickname');
      localStorage.removeItem('musick_last_room');
      sessionStorage.removeItem('musick_client_id');
      checkRejoinButton();
      showToast(t('toastLocalCleared'));
      closeModal('modal-privacy');
    };

    // Leave Room
    $('btn-leave-room').onclick = leaveRoom;

    // PWA Install
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredPwaPrompt = e;
      $('btn-install-pwa').classList.remove('hidden');
    });
    $('btn-install-pwa').onclick = async () => {
      if (!state.deferredPwaPrompt) return;
      state.deferredPwaPrompt.prompt();
      await state.deferredPwaPrompt.userChoice;
      state.deferredPwaPrompt = null;
      $('btn-install-pwa').classList.add('hidden');
    };
  }

  // ==================== BOOT ====================
  function boot() {
    initVisualizer();
    bindEvents();
    applyI18n();
    loadLiveStats();
    checkRejoinButton();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    const match = location.pathname.match(/^\/r\/([A-Za-z0-9]{4,8})$/i);
    if (match) {
      initDirectJoinPage(match[1].toUpperCase());
    } else {
      showView('view-landing');
    }
  }

  boot();
})();
