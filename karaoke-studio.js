// MusicK Party — Pro Online Karaoke Mic Studio (Web Audio DSP + WebRTC Live Broadcast via Firebase)

export class KaraokeStudio {
  constructor({ getRoomCode, getClientId, getNickname, useFirebase, getDb, fbApi, onStatusChange, onToast }) {
    this.getRoomCode = getRoomCode;
    this.getClientId = getClientId;
    this.getNickname = getNickname;
    this.useFirebase = useFirebase;
    this.getDb = getDb;
    this.fbApi = fbApi;
    this.onStatusChange = onStatusChange || (() => {});
    this.onToast = onToast || (() => {});

    this.audioCtx = null;
    this.rawStream = null;
    this.destNode = null; // Processed MediaStreamDestination for WebRTC & Recording
    this.sourceNode = null;
    this.gainNode = null;
    this.bassFilter = null;
    this.trebleFilter = null;
    this.compressor = null;
    this.delayNode = null;
    this.delayFeedback = null;
    this.delayWet = null;
    this.convolver = null;
    this.reverbWet = null;
    this.dryGain = null;
    this.masterOut = null;
    this.monitorGain = null;
    this.analyser = null;

    this.isMicOn = false;
    this.isBroadcasting = false;
    this.monitorEnabled = true;
    this.selectedDeviceId = '';

    this.params = {
      gain: 1.35,
      monitorVol: 1.4,
      echo: 0.15,
      reverb: 0.25,
      bass: 2,
      treble: 3,
      singerListenVol: 1.0,
    };

    // WebRTC peer connections: peerId -> RTCPeerConnection
    this.peers = new Map();
    this.peerUnsubs = new Map();
    this.remoteAudios = new Map();
    this.signalUnsubs = [];
    this.activeBroadcaster = null;
    this.activeBroadcasterSession = '';

    // Recording
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.isRecording = false;
  }

  async listMicrophones() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === 'audioinput');
    } catch (_) {
      return [];
    }
  }

  createReverbImpulse(ctx, seconds = 2.0, decay = 2.4) {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  }

  async startMic(deviceId = '') {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.onToast('เบราว์เซอร์นี้ไม่รองรับไมโครโฟน หรือต้องเปิดผ่าน HTTPS');
      return false;
    }

    this.stopMic();
    this.selectedDeviceId = deviceId;

    try {
      const constraints = {
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false, // Off = lowest possible mic hardware latency
          autoGainControl: false,
          channelCount: 1,
          sampleRate: { ideal: 48000 },
          latency: { ideal: 0.005 },
        },
      };
      try {
        this.rawStream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (_) {
        // Fallback for Bluetooth / strict headsets that reject custom constraints
        this.rawStream = await navigator.mediaDevices.getUserMedia(
          deviceId ? { audio: { deviceId: { ideal: deviceId } } } : { audio: true }
        );
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx({ latencyHint: 'interactive' });
      if (this.audioCtx.state === 'suspended') await this.audioCtx.resume();

      const ctx = this.audioCtx;
      this.sourceNode = ctx.createMediaStreamSource(this.rawStream);

      // Input Gain
      this.gainNode = ctx.createGain();
      this.gainNode.gain.value = this.params.gain;

      // 2-Band Vocal EQ
      this.bassFilter = ctx.createBiquadFilter();
      this.bassFilter.type = 'lowshelf';
      this.bassFilter.frequency.value = 180;
      this.bassFilter.gain.value = this.params.bass;

      this.trebleFilter = ctx.createBiquadFilter();
      this.trebleFilter.type = 'highshelf';
      this.trebleFilter.frequency.value = 3500;
      this.trebleFilter.gain.value = this.params.treble;

      // Vocal Compressor (smooths loud high notes)
      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -18;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.15;

      // Echo (Tight KTV Slapback Delay — low perceived lag)
      this.delayNode = ctx.createDelay(0.5);
      this.delayNode.delayTime.value = 0.16;
      this.delayFeedback = ctx.createGain();
      this.delayFeedback.gain.value = 0.24;
      this.delayWet = ctx.createGain();
      this.delayWet.gain.value = this.params.echo;

      // Hall Reverb (Synthesized Convolver)
      this.convolver = ctx.createConvolver();
      this.convolver.buffer = this.createReverbImpulse(ctx, 1.5, 2.8);
      this.reverbWet = ctx.createGain();
      this.reverbWet.gain.value = this.params.reverb;

      // Dry + Master Bus (Direct dry voice dominates for instant zero-lag feel)
      this.dryGain = ctx.createGain();
      this.dryGain.gain.value = 1.15;

      this.masterOut = ctx.createGain();
      this.masterOut.gain.value = 1.0;

      // Headphone Monitor Gain (Voice Return to singer's ears)
      this.monitorGain = ctx.createGain();
      this.monitorGain.gain.value = this.monitorEnabled ? this.params.monitorVol : 0.0;

      // Analyser for live waveform & VU meter
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 256;

      // Processed Stream Destination (for WebRTC live singing & recording)
      this.destNode = ctx.createMediaStreamDestination();

      // Wire audio graph
      this.sourceNode.connect(this.gainNode);
      this.gainNode.connect(this.bassFilter);
      this.bassFilter.connect(this.trebleFilter);
      this.trebleFilter.connect(this.compressor);

      // Dry path
      this.compressor.connect(this.dryGain);
      this.dryGain.connect(this.masterOut);

      // Echo path
      this.compressor.connect(this.delayNode);
      this.delayNode.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delayNode);
      this.delayNode.connect(this.delayWet);
      this.delayWet.connect(this.masterOut);

      // Reverb path
      this.compressor.connect(this.convolver);
      this.convolver.connect(this.reverbWet);
      this.reverbWet.connect(this.masterOut);

      // Outputs
      this.masterOut.connect(this.analyser);
      this.masterOut.connect(this.destNode);
      this.masterOut.connect(this.monitorGain);
      this.monitorGain.connect(ctx.destination);

      this.isMicOn = true;
      this.onStatusChange(this.getStatus());
      return true;
    } catch (err) {
      console.error('Mic start error:', err);
      this.onToast('ไม่สามารถเปิดไมค์ได้ — กรุณาอนุญาตสิทธิ์ไมโครโฟนในเบราว์เซอร์');
      return false;
    }
  }

  stopMic() {
    if (this.isRecording) this.stopRecording();
    if (this.isBroadcasting) this.stopBroadcast();
    if (this.rawStream) {
      this.rawStream.getTracks().forEach((t) => t.stop());
      this.rawStream = null;
    }
    if (this.audioCtx) {
      try { this.audioCtx.close(); } catch (_) {}
      this.audioCtx = null;
    }
    this.analyser = null;
    this.destNode = null;
    this.isMicOn = false;
    this.onStatusChange(this.getStatus());
  }

  setMonitor(enabled) {
    this.monitorEnabled = Boolean(enabled);
    if (this.monitorGain && this.audioCtx) {
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
      this.monitorGain.gain.setTargetAtTime(this.monitorEnabled ? this.params.monitorVol : 0.0, this.audioCtx.currentTime, 0.02);
    }
    this.onStatusChange(this.getStatus());
  }

  updateParams(next) {
    Object.assign(this.params, next);
    const now = this.audioCtx ? this.audioCtx.currentTime : 0;
    if (this.gainNode) this.gainNode.gain.setTargetAtTime(this.params.gain, now, 0.02);
    if (this.monitorGain && this.monitorEnabled) {
      this.monitorGain.gain.setTargetAtTime(this.params.monitorVol, now, 0.02);
    }
    if (this.delayWet) this.delayWet.gain.setTargetAtTime(this.params.echo, now, 0.02);
    if (this.reverbWet) this.reverbWet.gain.setTargetAtTime(this.params.reverb, now, 0.02);
    if (this.bassFilter) this.bassFilter.gain.setTargetAtTime(this.params.bass, now, 0.02);
    if (this.trebleFilter) this.trebleFilter.gain.setTargetAtTime(this.params.treble, now, 0.02);
    if (typeof next.singerListenVol === 'number') {
      for (const audio of this.remoteAudios.values()) {
        audio.volume = Math.max(0, Math.min(1, next.singerListenVol));
      }
    }
  }

  applyPreset(name) {
    const presets = {
      ktv: { gain: 1.25, echo: 0.32, reverb: 0.42, bass: 3, treble: 3 },
      concert: { gain: 1.2, echo: 0.2, reverb: 0.68, bass: 2, treble: 4 },
      studio: { gain: 1.15, echo: 0.06, reverb: 0.14, bass: 1, treble: 2 },
      dry: { gain: 1.0, echo: 0, reverb: 0, bass: 0, treble: 0 },
    };
    const p = presets[name];
    if (p) this.updateParams(p);
    return p;
  }

  getLevel() {
    if (!this.analyser) return 0;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / data.length) * 3.2);
  }

  getWaveformData() {
    if (!this.analyser) return null;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(data);
    return data;
  }

  // ==================== VOCAL RECORDING ====================
  startRecording() {
    if (!this.destNode || !window.MediaRecorder) {
      this.onToast('กรุณาเปิดไมค์ก่อนเริ่มอัดเสียง');
      return false;
    }
    this.recordedChunks = [];
    try {
      this.mediaRecorder = new MediaRecorder(this.destNode.stream);
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.recordedChunks.push(e.data);
      };
      this.mediaRecorder.onstop = () => {
        if (this.recordedChunks.length > 0) {
          const blob = new Blob(this.recordedChunks, { type: 'audio/webm' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `MusicK-Vocal-${Date.now()}.webm`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          this.onToast('บันทึกไฟล์เสียงร้องเรียบร้อยแล้ว!');
        }
      };
      this.mediaRecorder.start();
      this.isRecording = true;
      this.onStatusChange(this.getStatus());
      return true;
    } catch (_) {
      return false;
    }
  }

  stopRecording() {
    if (this.mediaRecorder && this.isRecording) {
      try { this.mediaRecorder.stop(); } catch (_) {}
    }
    this.isRecording = false;
    this.onStatusChange(this.getStatus());
  }

  // Optimize Opus SDP for ultra-low-latency live vocal streaming (10ms frames)
  tuneLowLatencySdp(sdp) {
    if (!sdp) return sdp;
    return sdp.replace(
      /a=fmtp:(\d+) (.*minptime=.*)/g,
      'a=fmtp:$1 minptime=10;ptime=10;useinbandfec=0;usedtx=0;maxaveragebitrate=64000'
    );
  }

  resumeRemoteAudios() {
    for (const audio of this.remoteAudios.values()) {
      audio.volume = this.params.singerListenVol;
      audio.play().catch(() => {});
    }
  }

  // ==================== WEBRTC LIVE SINGING OVER FIREBASE ====================
  getIceConfig() {
    return {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    };
  }

  attachRoomSignaling(roomCode) {
    this.detachRoomSignaling();
    if (!this.useFirebase() || !this.getDb() || !roomCode) return;

    const db = this.getDb();
    const { ref, onValue, onChildAdded, set, remove } = this.fbApi;
    const myId = this.getClientId();

    // Watch active live singer in room
    const unsubSinger = onValue(ref(db, `rooms/${roomCode}/liveMic`), (snap) => {
      const val = snap.exists() ? snap.val() : null;
      const sessionKey = val && val.clientId ? `${val.clientId}_${val.startedAt || 0}` : '';

      // If broadcaster restarted their session, tear down stale listener peer connection
      if (this.activeBroadcasterSession && this.activeBroadcasterSession !== sessionKey && !this.isBroadcasting) {
        this.closeAllPeers();
        this.clearRemoteAudios();
      }

      this.activeBroadcaster = val;
      this.activeBroadcasterSession = sessionKey;
      this.onStatusChange(this.getStatus());

      // If someone else is broadcasting and we don't have a connection yet, request their stream
      if (val && val.clientId && val.clientId !== myId && !this.peers.has(val.clientId)) {
        const reqRef = ref(db, `rooms/${roomCode}/webrtc/requests/${myId}`);
        set(reqRef, {
          listenerId: myId,
          singerId: val.clientId,
          ts: Date.now(),
        }).catch(() => {});
        try { this.fbApi.onDisconnect(reqRef).remove(); } catch (_) {}
      }
      if (!val || val.clientId === myId) {
        if (!this.isBroadcasting) this.closeAllPeers();
        this.clearRemoteAudios();
      }
    });
    this.signalUnsubs.push(unsubSinger);

    // As a LISTENER: watch offers sent to myId
    const unsubOffers = onValue(ref(db, `rooms/${roomCode}/webrtc/offers/${myId}`), async (snap) => {
      if (!snap.exists()) return;
      const data = snap.val();
      if (!data || !data.sdp || !data.from) return;
      const singerId = data.from;
      if (this.peers.has(singerId)) return;

      const pc = new RTCPeerConnection(this.getIceConfig());
      this.peers.set(singerId, pc);

      pc.ontrack = (ev) => {
        const stream = ev.streams && ev.streams[0];
        if (!stream) return;
        // Minimize WebRTC jitter-buffer playout delay on supported browsers
        if (ev.receiver && 'playoutDelayHint' in ev.receiver) {
          try { ev.receiver.playoutDelayHint = 0.02; } catch (_) {}
        }
        let audio = this.remoteAudios.get(singerId);
        if (!audio) {
          audio = document.createElement('audio');
          audio.autoplay = true;
          audio.playsInline = true;
          this.remoteAudios.set(singerId, audio);
        }
        audio.srcObject = stream;
        audio.volume = this.params.singerListenVol;
        audio.play().catch(() => {});
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          this.fbApi.push(ref(db, `rooms/${roomCode}/webrtc/ice/${singerId}/${myId}`), ev.candidate.toJSON()).catch(() => {});
        }
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: data.sdp }));
        const answer = await pc.createAnswer();
        answer.sdp = this.tuneLowLatencySdp(answer.sdp);
        await pc.setLocalDescription(answer);
        await set(ref(db, `rooms/${roomCode}/webrtc/answers/${singerId}/${myId}`), {
          sdp: answer.sdp,
          from: myId,
          ts: Date.now(),
        });
      } catch (err) {
        console.error('WebRTC listener error:', err);
      }

      const unsubIce = onChildAdded(ref(db, `rooms/${roomCode}/webrtc/ice/${myId}/${singerId}`), (cSnap) => {
        const c = cSnap.val();
        if (c) pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
      });
      this.trackPeerUnsub(singerId, unsubIce);
    });
    this.signalUnsubs.push(unsubOffers);

    // As a SINGER: watch listener requests
    const unsubReqs = onChildAdded(ref(db, `rooms/${roomCode}/webrtc/requests`), async (snap) => {
      const req = snap.val();
      if (!this.isBroadcasting || !this.destNode || !req || req.singerId !== myId) return;
      const listenerId = req.listenerId;
      if (!listenerId || listenerId === myId || this.peers.has(listenerId)) return;

      const pc = new RTCPeerConnection(this.getIceConfig());
      this.peers.set(listenerId, pc);

      this.destNode.stream.getAudioTracks().forEach((track) => pc.addTrack(track, this.destNode.stream));

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          this.fbApi.push(ref(db, `rooms/${roomCode}/webrtc/ice/${listenerId}/${myId}`), ev.candidate.toJSON()).catch(() => {});
        }
      };

      try {
        const offer = await pc.createOffer();
        offer.sdp = this.tuneLowLatencySdp(offer.sdp);
        await pc.setLocalDescription(offer);
        await set(ref(db, `rooms/${roomCode}/webrtc/offers/${listenerId}`), {
          sdp: offer.sdp,
          from: myId,
          ts: Date.now(),
        });
      } catch (err) {
        console.error('WebRTC broadcaster error:', err);
      }

      const unsubAns = onValue(ref(db, `rooms/${roomCode}/webrtc/answers/${myId}/${listenerId}`), (aSnap) => {
        if (!aSnap.exists()) return;
        const ans = aSnap.val();
        if (ans && ans.sdp && pc.signalingState === 'have-local-offer') {
          pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: ans.sdp })).catch(() => {});
        }
      });
      this.trackPeerUnsub(listenerId, unsubAns);

      const unsubIce = onChildAdded(ref(db, `rooms/${roomCode}/webrtc/ice/${myId}/${listenerId}`), (cSnap) => {
        const c = cSnap.val();
        if (c) pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
      });
      this.trackPeerUnsub(listenerId, unsubIce);
    });
    this.signalUnsubs.push(unsubReqs);
  }

  async startBroadcast() {
    if (!this.isMicOn) {
      const ok = await this.startMic(this.selectedDeviceId);
      if (!ok) return false;
    }
    const roomCode = this.getRoomCode();
    if (!this.useFirebase() || !this.getDb() || !roomCode) {
      this.isBroadcasting = true;
      this.onStatusChange(this.getStatus());
      return true;
    }
    const db = this.getDb();
    const { ref, set, remove, onDisconnect } = this.fbApi;
    const myId = this.getClientId();

    await remove(ref(db, `rooms/${roomCode}/webrtc`)).catch(() => {});
    const liveRef = ref(db, `rooms/${roomCode}/liveMic`);
    await set(liveRef, {
      clientId: myId,
      nickname: this.getNickname() || 'Singer',
      startedAt: Date.now(),
    });
    try { onDisconnect(liveRef).remove(); } catch (_) {}

    this.isBroadcasting = true;
    this.onStatusChange(this.getStatus());
    return true;
  }

  trackPeerUnsub(peerId, unsub) {
    if (!this.peerUnsubs.has(peerId)) this.peerUnsubs.set(peerId, []);
    this.peerUnsubs.get(peerId).push(unsub);
  }

  closeAllPeers() {
    for (const pc of this.peers.values()) {
      try { pc.close(); } catch (_) {}
    }
    this.peers.clear();
    for (const list of this.peerUnsubs.values()) {
      list.forEach((u) => { try { u(); } catch (_) {} });
    }
    this.peerUnsubs.clear();
  }

  async stopBroadcast() {
    const wasBroadcasting = this.isBroadcasting;
    this.isBroadcasting = false;
    this.closeAllPeers();

    const roomCode = this.getRoomCode();
    if (this.useFirebase() && this.getDb() && roomCode) {
      const db = this.getDb();
      const { ref, remove } = this.fbApi;
      if (wasBroadcasting || this.activeBroadcaster?.clientId === this.getClientId()) {
        await remove(ref(db, `rooms/${roomCode}/liveMic`)).catch(() => {});
        await remove(ref(db, `rooms/${roomCode}/webrtc`)).catch(() => {});
      }
    }
    this.onStatusChange(this.getStatus());
  }

  clearRemoteAudios() {
    for (const audio of this.remoteAudios.values()) {
      try { audio.pause(); audio.srcObject = null; } catch (_) {}
    }
    this.remoteAudios.clear();
  }

  detachRoomSignaling() {
    this.signalUnsubs.forEach((u) => { try { u(); } catch (_) {} });
    this.signalUnsubs = [];
    this.closeAllPeers();
    this.clearRemoteAudios();
    this.activeBroadcaster = null;
    this.activeBroadcasterSession = '';
  }

  getStatus() {
    return {
      isMicOn: this.isMicOn,
      isBroadcasting: this.isBroadcasting,
      monitorEnabled: this.monitorEnabled,
      isRecording: this.isRecording,
      activeBroadcaster: this.activeBroadcaster,
    };
  }
}
