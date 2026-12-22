// =========================================================================
// MusicK Party — Firebase Realtime Database Configuration (Connected!)
// =========================================================================

window.MUSICK_FIREBASE_CONFIG = {
  apiKey: "AIzaSyD0jv8yYIBLS7CXVE1cCmn5XNv7Z6bf3mo",
  authDomain: "music-74aa0.firebaseapp.com",
  databaseURL: "https://music-74aa0-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "music-74aa0",
  storageBucket: "music-74aa0.firebasestorage.app",
  messagingSenderId: "363357991635",
  appId: "1:363357991635:web:4b837575e5e08a759e9a26",
  measurementId: "G-BV0NJ61DJ7"
};

// Optional: URL ของ Cloudflare Worker Proxy สำหรับค้นหา & ดึงเพลย์ลิสต์ YouTube (ดูวิธีใน cloudflare-worker-proxy.js)
// ถ้าเว้นว่างไว้ ระบบจะค้นหาผ่านคลังเพลง + Piped YouTube Search อัตโนมัติ!
window.MUSICK_SEARCH_PROXY_URL = "";

// Optional: YouTube Data API v3 Key (แนะนำให้ใส่ใน Cloudflare Worker แทนเพื่อความปลอดภัย)
window.MUSICK_YOUTUBE_API_KEY = "";
