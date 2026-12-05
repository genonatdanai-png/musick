# คู่มือเอา MusicK Party (HTML ล้วน + Firebase) ขึ้นออนไลน์ฟรี 🚀

โฟลเดอร์นี้เป็น **HTML/CSS/JS ล้วน 100%** ไม่ต้องใช้ Node.js ไม่หลับ 24 ชม. อัปขึ้น **Netlify** หรือ **GitHub Pages** ได้ทันที

---

## ขั้นตอนที่ 1: สร้าง Firebase Realtime Database (ฟรี 2 นาที)
1. เข้า [https://console.firebase.google.com](https://console.firebase.google.com) ล็อกอินด้วย Google แล้วกด **Create a project** (ตั้งชื่อเช่น `musick-party`)
2. เมนูซ้ายไปที่ **Build → Realtime Database** → กด **Create Database**
   - เลือกโซน **Singapore (`asia-southeast1`)** เพื่อความเร็วในไทย
   - เลือก **Start in test mode** แล้วกด Enable
   - *(แนะนำ)* ไปที่แท็บ **Rules** แล้ววางกฎจากไฟล์ `database.rules.json` แล้วกด **Publish**
3. ไปที่ไอคอนเฟือง **Project Settings** (ซ้ายบน) → เลื่อนลงมาที่ **Your apps** → กดไอคอน **`</>` (Web)** → ตั้งชื่อแอป `MusicK` → กด Register app
4. คัดลอกค่า `firebaseConfig` มาวางในไฟล์ **`firebase-config.js`** ในโฟลเดอร์นี้ (อย่าลืมให้มี `databaseURL` ด้วยนะครับ)

---

## ขั้นตอนที่ 2: เอาขึ้นออนไลน์ (เลือกวิธีที่ชอบ)

### วิธี A: ลากวาง 10 วินาทีด้วย Netlify Drop (ง่ายที่สุด!)
1. เข้า [https://app.netlify.com/drop](https://app.netlify.com/drop)
2. ลากทั้งโฟลเดอร์ **`musick-static`** ไปวางในหน้าเว็บ
3. รอ 10 วินาที ได้ลิงก์ `https://xxxx.netlify.app` พร้อมใช้งานทั่วโลกทันที! (เปลี่ยนชื่อเว็บได้ฟรีใน Site Settings)

### วิธี B: อัปขึ้น GitHub Pages (ฟรีตลอดชีพ)
1. สร้าง Repository ใหม่บน GitHub (เช่น `musick`)
2. อัปโหลดไฟล์ทั้งหมดในโฟลเดอร์ **`musick-static`** ขึ้นไป (หรือใช้ `git push`)
3. เข้า **Settings → Pages** → เลือก Source เป็น **Deploy from a branch** → เลือก `main` / `/ (root)` → กด **Save**
4. รอ 1 นาที จะได้ลิงก์ `https://<ชื่อ-github-คุณ>.github.io/musick/` สแกน QR เล่นได้ทันที!
