// Client-side Canvas Generators for A4 Printable QR Poster & Party Recap Card

window.MusicKCanvas = {
  // Draw rounded rect helper
  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  },

  loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  },

  // 1. Printable A4 QR Poster (1240 x 1754 @ 150 DPI)
  async renderA4Poster(canvas, { roomCode, roomName, joinUrl, qrDataUrl, lang }) {
    const W = 1240;
    const H = 1754;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // White print-friendly background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // Top rainbow neon accent bar
    const topGrad = ctx.createLinearGradient(0, 0, W, 0);
    topGrad.addColorStop(0, '#ff2a85');
    topGrad.addColorStop(0.35, '#9b51e0');
    topGrad.addColorStop(0.7, '#00d2ff');
    topGrad.addColorStop(1, '#39ff14');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 32);

    // Outer subtle border
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 4;
    this.roundRect(ctx, 56, 72, W - 112, H - 144, 36);
    ctx.stroke();

    // Brand Header
    ctx.textAlign = 'center';
    ctx.font = '800 88px "Prompt", sans-serif';
    ctx.fillStyle = topGrad;
    ctx.fillText('MusicK Party', W / 2, 210);

    // Room Name
    ctx.font = '700 44px "Prompt", sans-serif';
    ctx.fillStyle = '#111827';
    ctx.fillText(roomName || 'MusicK Party', W / 2, 290);

    // Subtitle
    ctx.font = '600 38px "Prompt", sans-serif';
    ctx.fillStyle = '#4b5563';
    const subText = lang === 'th'
      ? 'สแกน QR เพื่อขอเพลง YouTube เข้าคิวได้เลย!'
      : 'Scan QR to Queue YouTube Songs Together!';
    ctx.fillText(subText, W / 2, 365);

    // QR Container with neon frame
    const qrBoxSize = 680;
    const qrX = (W - qrBoxSize) / 2;
    const qrY = 430;

    ctx.fillStyle = topGrad;
    this.roundRect(ctx, qrX - 14, qrY - 14, qrBoxSize + 28, qrBoxSize + 28, 44);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    this.roundRect(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 32);
    ctx.fill();

    if (qrDataUrl) {
      try {
        const img = await this.loadImage(qrDataUrl);
        ctx.drawImage(img, qrX + 36, qrY + 36, qrBoxSize - 72, qrBoxSize - 72);
      } catch (_) {}
    }

    // Room Code Pill
    const codeY = 1210;
    ctx.fillStyle = '#0d0f17';
    this.roundRect(ctx, W / 2 - 300, codeY - 78, 600, 128, 28);
    ctx.fill();

    ctx.font = '700 28px "Prompt", sans-serif';
    ctx.fillStyle = '#9ca3af';
    ctx.fillText(lang === 'th' ? 'รหัสห้อง / ROOM CODE' : 'ROOM CODE', W / 2, codeY - 34);

    ctx.font = '800 66px "Prompt", monospace';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(roomCode.split('').join(' '), W / 2, codeY + 32);

    // Join URL
    ctx.font = '500 30px "Prompt", sans-serif';
    ctx.fillStyle = '#6b7280';
    ctx.fillText(joinUrl, W / 2, 1340);

    // 3 Quick Steps Box
    ctx.fillStyle = '#f8fafc';
    this.roundRect(ctx, 120, 1390, W - 240, 210, 24);
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    ctx.stroke();

    const steps = lang === 'th'
      ? ['1. เปิดกล้องมือถือสแกน QR', '2. ใส่ชื่อเล่น ไม่ต้องสมัคร', '3. วางลิงก์หรือค้นหาเพลงได้เลย']
      : ['1. Scan QR with Phone Camera', '2. Pick a Nickname (No Login)', '3. Paste or Search YouTube'];

    ctx.font = '600 30px "Prompt", sans-serif';
    ctx.fillStyle = '#1f2937';
    steps.forEach((s, idx) => {
      ctx.fillText(s, W / 2, 1455 + idx * 54);
    });

    // Footer
    ctx.font = '500 24px "Prompt", sans-serif';
    ctx.fillStyle = '#9ca3af';
    ctx.fillText('Powered by MusicK Party — Zero-Signup Collaborative Music Queue', W / 2, 1665);
  },

  // 2. Party Recap Card (1080 x 1350 Instagram/Story Friendly)
  RECAP_THEMES: [
    { name: 'Neon Cyber', bg1: '#0d0f17', bg2: '#1f1035', accent1: '#ff2a85', accent2: '#00d2ff', tag: 'ELECTRIC NIGHT' },
    { name: 'Sunset Groove', bg1: '#180c18', bg2: '#33121e', accent1: '#ff8a00', accent2: '#ff2a85', tag: 'GOLDEN VIBES' },
    { name: 'Toxic Club', bg1: '#081512', bg2: '#0f2922', accent1: '#39ff14', accent2: '#00d2ff', tag: 'NONSTOP HYPE' },
    { name: 'Gold VIP', bg1: '#14110b', bg2: '#292010', accent1: '#ffd000', accent2: '#ff8a00', tag: 'VIP LOUNGE' },
  ],

  renderRecapCard(canvas, { room, themeIndex = 0, lang = 'th' }) {
    const W = 1080;
    const H = 1350;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const theme = this.RECAP_THEMES[themeIndex % this.RECAP_THEMES.length];

    // Background Gradient
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, theme.bg1);
    bgGrad.addColorStop(1, theme.bg2);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Ambient glowing circles
    const glow1 = ctx.createRadialGradient(200, 220, 10, 200, 220, 420);
    glow1.addColorStop(0, theme.accent1 + '44');
    glow1.addColorStop(1, 'transparent');
    ctx.fillStyle = glow1;
    ctx.fillRect(0, 0, W, H);

    const glow2 = ctx.createRadialGradient(880, 1100, 10, 880, 1100, 480);
    glow2.addColorStop(0, theme.accent2 + '44');
    glow2.addColorStop(1, 'transparent');
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, W, H);

    // Neon Border Frame
    const borderGrad = ctx.createLinearGradient(0, 0, W, H);
    borderGrad.addColorStop(0, theme.accent1);
    borderGrad.addColorStop(1, theme.accent2);
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 10;
    this.roundRect(ctx, 40, 40, W - 80, H - 80, 44);
    ctx.stroke();

    // Header Badge
    ctx.textAlign = 'center';
    ctx.fillStyle = borderGrad;
    this.roundRect(ctx, W / 2 - 190, 96, 380, 56, 28);
    ctx.fill();
    ctx.font = '800 26px "Prompt", sans-serif';
    ctx.fillStyle = '#0d0f17';
    ctx.fillText(`★ ${theme.tag} ★`, W / 2, 134);

    // Brand & Room Name
    ctx.font = '800 76px "Prompt", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(room.name || 'MusicK Party', W / 2, 245);

    ctx.font = '600 30px "Prompt", sans-serif';
    ctx.fillStyle = '#9ca3af';
    const dateStr = new Date().toLocaleDateString(lang === 'th' ? 'th-TH' : 'en-US', {
      day: 'numeric', month: 'short', year: 'numeric',
    });
    ctx.fillText(`MusicK Party  •  #${room.code}  •  ${dateStr}`, W / 2, 300);

    // 3 Stat Cards
    const totalPlayed = (room.stats?.totalSongsPlayed || 0) + (room.currentTrack ? 1 : 0);
    const totalQueued = totalPlayed + (room.queue?.length || 0);
    const totalReacts = room.stats?.totalReactions || 0;
    const guests = room.participantCount || 1;

    const statsData = [
      { label: lang === 'th' ? 'เพลงทั้งหมด' : 'TOTAL SONGS', value: String(totalQueued) },
      { label: lang === 'th' ? 'คนร่วมปาร์ตี้' : 'PARTY CREW', value: String(guests) },
      { label: lang === 'th' ? 'รีแอคชั่น' : 'REACTIONS', value: String(totalReacts) },
    ];

    statsData.forEach((st, i) => {
      const boxW = 290;
      const gap = 28;
      const startX = (W - (boxW * 3 + gap * 2)) / 2;
      const x = startX + i * (boxW + gap);
      const y = 360;

      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      this.roundRect(ctx, x, y, boxW, 170, 26);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = '800 68px "Prompt", sans-serif';
      ctx.fillStyle = borderGrad;
      ctx.fillText(st.value, x + boxW / 2, y + 96);

      ctx.font = '600 22px "Prompt", sans-serif';
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(st.label, x + boxW / 2, y + 142);
    });

    // Top DJs & Karaoke MVP
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    this.roundRect(ctx, 88, 575, W - 176, 235, 28);
    ctx.fill();

    const mvpList = Object.values(room.stats?.mvpScores || {})
      .sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0) || (b.totalScore || 0) - (a.totalScore || 0))
      .slice(0, 3);

    if (mvpList.length > 0) {
      ctx.font = '700 30px "Prompt", sans-serif';
      ctx.fillStyle = '#ffd43b';
      ctx.fillText(lang === 'th' ? '🏆 Karaoke MVP คะแนนสูงสุด' : '🏆 Karaoke MVP Leaderboard', 128, 632);
      const medals = ['🥇', '🥈', '🥉'];
      mvpList.forEach((m, idx) => {
        ctx.font = '600 30px "Prompt", sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`${medals[idx]}  ${m.name}`, 128, 692 + idx * 46);
        ctx.textAlign = 'right';
        ctx.fillStyle = theme.accent2;
        ctx.fillText(`${m.bestScore} pts (${m.songs || 1})`, W - 128, 692 + idx * 46);
        ctx.textAlign = 'left';
      });
    } else {
      ctx.font = '700 30px "Prompt", sans-serif';
      ctx.fillStyle = theme.accent1;
      ctx.fillText(lang === 'th' ? '🎧 Top DJs ของงานนี้' : '🎧 Top DJs of the Night', 128, 632);

      const reqEntries = Object.entries(room.stats?.requesterCounts || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);

      if (reqEntries.length === 0) {
        ctx.font = '500 28px "Prompt", sans-serif';
        ctx.fillStyle = '#9ca3af';
        ctx.fillText(lang === 'th' ? 'ยังไม่มีข้อมูลการขอเพลง — เริ่มขอเพลงแรกเลย!' : 'No songs requested yet — drop the first track!', 128, 710);
      } else {
        const medals = ['🥇', '🥈', '🥉'];
        reqEntries.forEach(([name, count], idx) => {
          ctx.font = '600 30px "Prompt", sans-serif';
          ctx.fillStyle = '#ffffff';
          ctx.fillText(`${medals[idx]}  ${name}`, 128, 692 + idx * 46);
          ctx.textAlign = 'right';
          ctx.fillStyle = theme.accent2;
          ctx.fillText(`${count} ${lang === 'th' ? 'เพลง' : 'tracks'}`, W - 128, 692 + idx * 46);
          ctx.textAlign = 'left';
        });
      }
    }

    // Highlight Tracks
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    this.roundRect(ctx, 88, 845, W - 176, 330, 28);
    ctx.fill();

    ctx.font = '700 30px "Prompt", sans-serif';
    ctx.fillStyle = theme.accent2;
    ctx.fillText(lang === 'th' ? '🎵 เพลงไฮไลต์ในปาร์ตี้' : '🎵 Party Track Highlights', 128, 902);

    const tracks = [];
    if (room.currentTrack) tracks.push(room.currentTrack);
    for (const h of room.history || []) tracks.push(h);
    for (const q of room.queue || []) tracks.push(q);
    const uniqueTracks = tracks.slice(0, 4);

    if (uniqueTracks.length === 0) {
      ctx.font = '500 28px "Prompt", sans-serif';
      ctx.fillStyle = '#9ca3af';
      ctx.fillText(lang === 'th' ? 'พร้อมเปิดฟลอร์แล้ว!' : 'Ready to hit the dancefloor!', 128, 990);
    } else {
      uniqueTracks.forEach((t, idx) => {
        const title = t.title.length > 42 ? t.title.slice(0, 41) + '…' : t.title;
        ctx.font = '600 27px "Prompt", sans-serif';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(`${idx + 1}. ${title}`, 128, 962 + idx * 52);
      });
    }

    // Top Emojis & Footer
    ctx.textAlign = 'center';
    const topEmojis = Object.entries(room.stats?.emojiCounts || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([e, c]) => `${e} ${c}`)
      .join('   •   ');

    ctx.font = '600 28px "Prompt", sans-serif';
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(topEmojis || '🔥  🎉  ❤️  💃  🎤', W / 2, 1235);

    ctx.font = '700 24px "Prompt", sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText('MusicK Party  •  Scan QR & Queue Songs Together', W / 2, 1288);
  },
};
