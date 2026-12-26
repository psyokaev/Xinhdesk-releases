// Xinhdesk Web: giao diện. Kết nối, kiểm mật khẩu và giao thức nằm trong pkg/ (Rust biên dịch sang WebAssembly).
import init, { connect } from './pkg/xinhdesk_web.js?v=20261226-1902';
// deploy.ps1 thay "dev" bằng số phiên bản mỗi lần đăng: Safari (nhất là trang đã thêm vào Màn hình chính) giữ tệp cũ rất
// lâu, tên tệp đổi thì buộc tải bản mới.
const VERSION = '20261226-1902';

const $ = (id) => document.getElementById(id);
const store = {
  get: (k) => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} },
  del: (k) => { try { localStorage.removeItem(k); } catch (_) {} },
};
const status = (t, bad) => { $('status').textContent = t; $('status').className = bad ? 'err' : ''; };
// Chấm trạng thái như thanh bên của app: xám chưa kết nối, vàng đang nối, xanh đang điều khiển.
const state = (t, kind) => { $('state').textContent = t; $('dot').className = 'dot ' + (kind || ''); };
const ready = init({ module_or_path: new URL('./pkg/xinhdesk_web_bg.wasm?v=' + VERSION, import.meta.url) });
$('ver').textContent = 'Bản trang ' + VERSION;
$('code').value = store.get('xd_code');
// Mã QR trên máy tính (khi máy tính ở mạng công cộng) mở trang với #id=…&pw=…: điền sẵn rồi tự kết nối. Xoá ngay khỏi
// thanh địa chỉ để mật khẩu không nằm lại trong lịch sử trình duyệt. Phần sau # không bao giờ gửi lên máy chủ trang.
const qs = new URLSearchParams(location.hash.slice(1));
if (qs.get('id')) {
  const id = qs.get('id').trim().toUpperCase();
  $('code').value = id;
  $('pw').value = qs.get('pw') || '';
  history.replaceState(null, '', location.pathname);
  // Chỉ tự nối khi đúng máy đã nhớ trên điện thoại này: link lạ (kẻ gian gửi, trỏ tới máy của hắn) thì bắt xem ID rồi
  // tự bấm Kết nối, không để mình gõ nhầm vào máy người khác.
  if ($('pw').value && id === store.get('xd_code')) setTimeout(() => $('f').requestSubmit(), 0);
  else status('Kiểm tra ID ' + id + ' đúng là máy tính của bạn (xem ở trang Kết nối trên máy tính), rồi bấm Kết nối.');
}

let sess = null, alive = false, right = false;

// Thao tác gom lại gửi một lần, gửi xong mới gửi đợt sau (không dồn ứ trên mạng chậm).
let queue = [], sending = false;
function send(o) { queue.push(JSON.stringify(o)); if (!sending) flush(); }
async function flush() {
  if (!queue.length || !sess) { sending = false; return; }
  sending = true;
  const lines = queue.join('\n') + '\n';
  queue = [];
  try { await sess.send_input(lines); } catch (e) { return lost(e); }
  flush();
}

// Hình: luôn xin trước AHEAD khung (máy tính trả lần lượt), nên mạng có độ trễ vẫn nhiều khung/giây. Khung về chậm thì
// tự giảm cỡ ảnh, nhanh thì tăng lại.
const AHEAD = 3;
const AHEAD_H264 = 6; // khung H.264 nhỏ: xin trước nhiều hơn để che độ trễ của máy chuyển tiếp
// H.264 (WebCodecs, Safari 16.4+, Chrome, Firefox 130+): khung sau chỉ chứa phần thay đổi, vài KB thay cho cả ảnh JPEG,
// nên qua máy chuyển tiếp (giới hạn băng thông) vẫn nhiều khung/giây. Trình duyệt không có thì dùng JPEG.
async function h264ok() {
  if (!('VideoDecoder' in window)) return false;
  try { return (await VideoDecoder.isConfigSupported({ codec: 'avc1.4D0028', optimizeForLatency: true })).supported; } catch (_) { return false; }
}
async function framesH264() {
  const cv = $('cv'), g = cv.getContext('2d');
  $('s').style.display = 'none'; cv.style.display = ''; surf = cv;
  let fw = 0, fh = 0, waitKey = true, askKey = true, ts = 0, dec = null;
  const make = () => {
    dec = new VideoDecoder({
      output: (f) => { if (cv.width !== fw || cv.height !== fh) { cv.width = fw; cv.height = fh; } g.drawImage(f, 0, 0, fw, fh, 0, 0, fw, fh); f.close(); $('msg').style.display = 'none'; },
      error: () => { waitKey = askKey = true; make(); }, // giải lỗi: xin khung khoá, giải lại từ đầu
    });
    dec.configure({ codec: 'avc1.4D0028', optimizeForLatency: true });
  };
  make();
  const width = () => Math.max(320, Math.min(Math.round(innerWidth * devicePixelRatio), 1600));
  const ask = () => { const k = askKey; askKey = false; return sess.request_h264(width(), k); };
  try { for (let i = 0; i < AHEAD_H264; i++) await ask(); } catch (e) { return lost(e); }
  while (alive) {
    let b;
    try { b = await sess.next_frame(); await ask(); } catch (e) { return lost(e); }
    if (b.length <= 5) continue; // máy tính chưa có khung (bộ nén bận, chưa chụp được)
    const key = b[0] === 1, w = b[1] | (b[2] << 8), h = b[3] | (b[4] << 8);
    if (w !== fw || h !== fh) { fw = w; fh = h; if (!key) { waitKey = askKey = true; continue; } }
    if (waitKey && !key) continue;
    if (key) waitKey = false;
    try { dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: (ts += 33333), data: b.subarray(5) })); } catch (_) { waitKey = askKey = true; make(); }
  }
  try { dec.close(); } catch (_) {}
}
async function frames() {
  if (await h264ok()) return framesH264();
  let width = 1280, url = '', last = performance.now();
  const ask = () => sess.request(Math.max(320, Math.min(width, Math.round(innerWidth * devicePixelRatio), 1920)), 50);
  try { for (let i = 0; i < AHEAD; i++) await ask(); } catch (e) { return lost(e); }
  while (alive) {
    let jpg;
    try { jpg = await sess.next_frame(); await ask(); } catch (e) { return lost(e); }
    const now = performance.now(), ms = now - last;
    last = now;
    width = ms > 400 ? Math.max(640, width - 160) : ms < 120 ? Math.min(1920, width + 160) : width;
    if (!jpg.length) { $('msg').textContent = 'Máy tính không chụp được màn hình (đang khoá hoặc hiện hộp UAC?)'; $('msg').style.display = ''; continue; }
    const next = URL.createObjectURL(new Blob([jpg], { type: 'image/jpeg' }));
    await new Promise((ok) => { $('s').onload = ok; $('s').onerror = ok; $('s').src = next; });
    if (url) URL.revokeObjectURL(url);
    url = next;
    $('msg').style.display = 'none';
  }
}

function lost(e) {
  if (!alive) return;
  alive = false;
  stopCam(); stopMic();
  show(false);
  status('Mất kết nối: ' + (e && e.message ? e.message : e), true);
  state('Chưa kết nối');
}

function show(on) {
  $('login').style.display = on ? 'none' : '';
  $('view').style.display = on ? 'flex' : 'none';
}

$('f').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const code = $('code').value.trim().toUpperCase(), pw = $('pw').value;
  $('go').disabled = true;
  const t0 = performance.now();
  status('Đang tìm máy tính…');
  state('Đang kết nối…', 'warn');
  try {
    await ready;
    let stage = '';
    const step = (s) => { stage = s; status('Đang ' + s + '…'); };
    const timeout = new Promise((_, no) => setTimeout(() => no(new Error('Quá 60 giây vẫn chưa nối được, kẹt ở bước: ' + stage + '. Kiểm tra máy tính đang bật Xinhdesk và có mạng, hoặc thử mạng khác (4G/Wi-Fi).')), 60000));
    sess = await Promise.race([connect(code, pw, store.get('xd_key'), step), timeout]);
    store.set('xd_key', sess.key());
    if ($('remember').checked) store.set('xd_code', code); else store.del('xd_code');
    $('pw').value = '';
    status('');
    $('title').textContent = 'Đang điều khiển ' + code;
    state('Đang điều khiển ' + code, 'good');
    alive = true;
    show(true);
    frames();
  } catch (e) {
    // Đủ chi tiết để chụp màn hình gửi lại: bước bị kẹt, thời gian, trình duyệt, bản trang.
    status(String(e && e.message ? e.message : e) + ' — sau ' + ((performance.now() - t0) / 1000).toFixed(1) + ' giây; ' + navigator.userAgent + '; bản trang ' + VERSION, true);
    state('Chưa kết nối');
  } finally {
    $('go').disabled = false;
  }
});

$('bye').onclick = () => { stopCam(); stopMic(); alive = false; try { sess && sess.close(); } catch (_) {} sess = null; show(false); status('Đã ngắt.'); state('Chưa kết nối'); };

// Chạm như trang điện thoại cùng mạng: chạm = bấm, giữ lâu = chuột phải, hai ngón kéo = cuộn.
const img = $('s'), cv0 = $('cv');
let surf = img; // phần đang hiện hình (ảnh JPEG hoặc canvas H.264)
const on = (ev, fn, o) => { img.addEventListener(ev, fn, o); cv0.addEventListener(ev, fn, o); };
function pos(t) { const r = surf.getBoundingClientRect(); return { x: (t.clientX - r.left) / r.width, y: (t.clientY - r.top) / r.height }; }
let sx = 0, sy = 0, moved = false, lp = null, two = false, ly = 0;
on('touchstart', (e) => {
  e.preventDefault();
  if (e.touches.length == 2) { two = true; ly = e.touches[0].clientY; return; }
  two = false;
  const t = e.touches[0], p = pos(t);
  sx = t.clientX; sy = t.clientY; moved = false;
  send({ t: 'm', x: p.x, y: p.y });
  lp = setTimeout(() => { lp = null; send({ t: 'b', b: 1, d: true }); send({ t: 'b', b: 1, d: false }); }, 600);
}, { passive: false });
on('touchmove', (e) => {
  e.preventDefault();
  if (two && e.touches.length == 2) {
    const y = e.touches[0].clientY;
    if (Math.abs(y - ly) > 12) { send({ t: 'w', d: y > ly ? 120 : -120 }); ly = y; }
    return;
  }
  const t = e.touches[0];
  if (Math.hypot(t.clientX - sx, t.clientY - sy) > 8) { moved = true; if (lp) { clearTimeout(lp); lp = null; } }
  const p = pos(t);
  send({ t: 'm', x: p.x, y: p.y });
}, { passive: false });
on('touchend', (e) => {
  e.preventDefault();
  if (two) return;
  if (lp) {
    clearTimeout(lp); lp = null;
    if (!moved) {
      const b = right ? 1 : 0;
      send({ t: 'b', b, d: true }); send({ t: 'b', b, d: false });
      right = false; $('br').classList.remove('on');
    }
  }
}, { passive: false });
on('mousedown', (e) => { const p = pos(e); send({ t: 'm', x: p.x, y: p.y }); send({ t: 'b', b: e.button == 2 ? 1 : 0, d: true }); });
on('mouseup', (e) => send({ t: 'b', b: e.button == 2 ? 1 : 0, d: false }));
on('mousemove', (e) => { if (e.buttons) { const p = pos(e); send({ t: 'm', x: p.x, y: p.y }); } });
on('wheel', (e) => { e.preventDefault(); send({ t: 'w', d: e.deltaY > 0 ? -120 : 120 }); }, { passive: false });
on('contextmenu', (e) => e.preventDefault());

const kb = $('kb');
$('kbbtn').onclick = () => kb.focus();
kb.addEventListener('input', () => { if (kb.value) { send({ t: 's', s: kb.value }); kb.value = ''; } });
kb.addEventListener('keydown', (e) => {
  if (e.key == 'Enter') { send({ t: 'k', vk: 13 }); e.preventDefault(); }
  if (e.key == 'Backspace' && !kb.value) send({ t: 'k', vk: 8 });
});
document.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => send({ t: 'k', vk: +b.dataset.k }));
$('br').onclick = (e) => { right = !right; e.target.classList.toggle('on', right); };

// Điện thoại làm camera, micro cho máy tính: hình và tiếng đi qua kết nối đã mã hoá, máy tính đưa vào camera ảo
// "Xinhdesk Camera" và micro ảo VB-Cable (Zoom, Meet, Teams chọn chúng như thiết bị thật).
let camStream = null, micStream = null, micCtx = null;
async function toggleCam() {
  if (camStream) { stopCam(); return; }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } });
    const v = $('cam');
    v.srcObject = camStream;
    await v.play();
    await sess.start_cam();
    $('cambtn').classList.add('on');
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    while (camStream && alive) {
      const t0 = performance.now();
      if (v.videoWidth) {
        c.width = v.videoWidth; c.height = v.videoHeight;
        g.drawImage(v, 0, 0);
        const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.7));
        if (blob && camStream) await sess.cam_frame(new Uint8Array(await blob.arrayBuffer()));
      }
      // Khoảng 15 khung/giây; mạng chậm thì tự thưa đi (gửi xong mới chụp khung sau).
      await new Promise((ok) => setTimeout(ok, Math.max(0, 66 - (performance.now() - t0))));
    }
  } catch (e) {
    stopCam();
    alert('Không mở được camera: ' + (e && e.message ? e.message : e));
  }
}
function stopCam() {
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null;
  try { sess && sess.stop_cam(); } catch (_) {}
  $('cambtn').classList.remove('on');
}
async function toggleMic() {
  if (micStream) { stopMic(); return; }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    micCtx = new (window.AudioContext || window.webkitAudioContext)();
    await sess.start_mic(micCtx.sampleRate);
    const src = micCtx.createMediaStreamSource(micStream);
    const node = micCtx.createScriptProcessor(2048, 1, 1);
    let busy = false, pending = [];
    node.onaudioprocess = (ev) => {
      const f = ev.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-1, Math.min(1, f[i])) * 32767;
      pending.push(new Uint8Array(pcm.buffer));
      if (pending.length > 8) pending.shift(); // mạng nghẽn: bỏ tiếng cũ, giữ trễ thấp
      if (!busy) send();
    };
    async function send() {
      busy = true;
      while (pending.length && micStream) {
        const chunk = pending.shift();
        try { await sess.mic_pcm(chunk); } catch (_) { break; }
      }
      busy = false;
    }
    src.connect(node);
    node.connect(micCtx.destination); // không nối thì trình duyệt không chạy bộ xử lý (đầu ra im lặng)
    $('micbtn').classList.add('on');
  } catch (e) {
    stopMic();
    alert('Không mở được micro: ' + (e && e.message ? e.message : e));
  }
}
function stopMic() {
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  micStream = null;
  if (micCtx) micCtx.close();
  micCtx = null;
  try { sess && sess.stop_mic(); } catch (_) {}
  $('micbtn').classList.remove('on');
}
$('cambtn').onclick = toggleCam;
$('micbtn').onclick = toggleMic;
