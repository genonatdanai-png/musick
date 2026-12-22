// =========================================================================
// Optional: Cloudflare Worker Proxy for Private YouTube Search & Playlist Import
// =========================================================================
// วิธีใช้ (ฟรี 100,000 req/วัน บน Cloudflare Workers):
// 1. สมัคร/เข้า https://dash.cloudflare.com -> Workers & Pages -> Create Worker
// 2. วางโค้ดไฟล์นี้ลงไป แล้วกด Deploy
// 3. ไปที่ Settings -> Variables -> Add variable: YOUTUBE_API_KEY = <คีย์ของคุณ> (ไม่ใส่ก็ได้ โหมด Playlist RSS ยังใช้ได้ฟรี!)
// 4. นำ URL ของ Worker (เช่น https://musick-yt.yourname.workers.dev) ไปใส่ใน firebase-config.js (MUSICK_SEARCH_PROXY_URL)

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const url = new URL(request.url);
    const ytKey = env.YOUTUBE_API_KEY || '';

    // 1. Search endpoint: /search?q=...
    if (url.pathname === '/search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return new Response(JSON.stringify({ items: [] }), { headers: cors });
      if (!ytKey) return new Response(JSON.stringify({ items: [], reason: 'NO_API_KEY' }), { headers: cors });

      const api = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=10&q=${encodeURIComponent(q)}&key=${encodeURIComponent(ytKey)}`;
      const res = await fetch(api);
      if (!res.ok) return new Response(JSON.stringify({ items: [], reason: `HTTP_${res.status}` }), { headers: cors });
      const data = await res.json();
      const items = (data.items || [])
        .filter((i) => i.id?.videoId)
        .map((i) => ({
          videoId: i.id.videoId,
          title: i.snippet?.title || 'YouTube Video',
          author: i.snippet?.channelTitle || 'YouTube',
          thumbnail: i.snippet?.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${i.id.videoId}/hqdefault.jpg`,
          durationSec: 0,
        }));
      return new Response(JSON.stringify({ items }), { headers: cors });
    }

    // 2. Playlist endpoint: /playlist?id=PL...
    if (url.pathname === '/playlist') {
      const id = (url.searchParams.get('id') || '').trim();
      if (!id) return new Response(JSON.stringify({ items: [] }), { headers: cors });

      if (ytKey) {
        const api = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=30&playlistId=${encodeURIComponent(id)}&key=${encodeURIComponent(ytKey)}`;
        const res = await fetch(api);
        if (res.ok) {
          const data = await res.json();
          const items = (data.items || [])
            .map((i) => ({
              videoId: i.contentDetails?.videoId || i.snippet?.resourceId?.videoId,
              title: i.snippet?.title || 'YouTube Video',
              author: i.snippet?.videoOwnerChannelTitle || i.snippet?.channelTitle || 'YouTube',
              thumbnail: i.snippet?.thumbnails?.medium?.url || '',
              durationSec: 0,
            }))
            .filter((x) => x.videoId && x.title !== 'Deleted video' && x.title !== 'Private video');
          return new Response(JSON.stringify({ items }), { headers: cors });
        }
      }

      // Free fallback via official YouTube RSS XML (latest 15 tracks, zero quota!)
      const rssUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(id)}`;
      const rssRes = await fetch(rssUrl);
      if (!rssRes.ok) return new Response(JSON.stringify({ items: [], reason: 'PLAYLIST_NOT_FOUND' }), { headers: cors });
      const xml = await rssRes.text();
      const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];
      const items = entries.map((m) => {
        const block = m[1];
        const vid = (block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/) || [])[1] || '';
        const title = (block.match(/<title>([^<]+)<\/title>/) || [])[1] || '';
        const author = (block.match(/<name>([^<]+)<\/name>/) || [])[1] || 'YouTube';
        return {
          videoId: vid,
          title: title.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
          author,
          thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          durationSec: 0,
        };
      }).filter((x) => x.videoId);
      return new Response(JSON.stringify({ items }), { headers: cors });
    }

    return new Response(JSON.stringify({ ok: true, service: 'MusicK Search & Playlist Proxy' }), { headers: cors });
  },
};
