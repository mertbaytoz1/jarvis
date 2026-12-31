/* =========================================================
   J.A.R.V.I.S — kişisel asistan (iPhone · iPad · PC)
   Tek dosyalık istemci uygulaması. Sunucu gerekmez.
   ========================================================= */
'use strict';
const JARVIS_VERSION = '18';

/* ---------- yardımcılar ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const decodeHtml = s => { const t = document.createElement('textarea'); t.innerHTML = s || ''; return t.value; };

/* ---------- ayarlar (yalnız bu cihaz) ---------- */
const DEFAULTS = {
  geminiKey: '', groqKey: '', orKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  groqModel: 'openai/gpt-oss-120b',
  orModel: 'openrouter/free',
  clientId: '', deviceName: isIOS ? (/iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && !/iPhone/.test(navigator.userAgent) ? 'iPad' : 'iPhone') : 'Bilgisayar',
  ytKey: '', ytMode: 'auto', tavilyKey: '',
  voice: '', rate: 1.0, wake: false, deviceId: uid(), googleWanted: false
};
const S = Object.assign({}, DEFAULTS, load('jarvis.settings', {}));
// kapatılmış eski varsayılan modelleri güncelle
const RETIRED = { geminiModel: ['gemini-2.5-flash', 'gemini-2.0-flash'], groqModel: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'], orModel: ['meta-llama/llama-3.3-70b-instruct:free'] };
Object.entries(RETIRED).forEach(([k, old]) => { if (old.includes(S[k])) S[k] = DEFAULTS[k]; });
save('jarvis.settings', S);

/* ---------- hafıza (cihazlar arası senkron) ---------- */
const MEM0 = { profile: { name: '', hitap: 'efendim', vip: '', about: '', city: '', briefTime: '08:30', proactive: 'az', updated: 0 }, facts: [], removed: [], history: [], devices: {}, sent: [], updated: 0,
  mem: { people: [], traits: [], episodes: [], loops: [], habits: { opens: [], acts: {} }, interview: { done: false, answers: {} }, digestAt: 0, learned: {}, briefedOn: '' } };
let M = Object.assign(structuredClone(MEM0), load('jarvis.mem', {}));
const saveMem = () => { M.updated = Date.now(); save('jarvis.mem', M); scheduleSync(); };

/* ---------- canlı durum ---------- */
let state = 'idle';             // idle | listening | thinking | speaking
let token = null, tokenExp = 0; // Google erişim belirteci
let mails = [], tasks = [];
let activeBrain = '—';
let agent = null;               // PC ajanı durumu
let fileResults = [];          // son dosya arama sonuçları
let pending = [];              // konuşmadan sonra çalışacak uzun işler
let weather = null, events = [], news = null, wa = null, cloudSt = null, cloudChecked = 0;

/* ---------- zaman (her şey cihazın yerel saatinden) ---------- */
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;   // yerel tarih (UTC değil)
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
const dayPart = h => h < 5 ? 'gece' : h < 11 ? 'sabah' : h < 14 ? 'öğle' : h < 18 ? 'öğleden sonra' : h < 22 ? 'akşam' : 'gece';
const longDate = d => d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const clock = d => d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
function timeBlock() {
  const now = new Date(), rows = [];
  for (let i = -1; i < 8; i++) {
    const d = new Date(now); d.setDate(d.getDate() + i);
    const tag = { '-1': 'dün', 0: 'BUGÜN', 1: 'yarın', 2: 'öbür gün' }[i] || '';
    rows.push(`${tag ? tag + ': ' : ''}${d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' })} = ${ymd(d)}`);
  }
  return `ZAMAN (kesin bilgi, kullanıcının cihaz saatinden alındı; eğitim verilerindeki tarihleri DEĞİL bunu kullan):
Şu an: ${longDate(now)}, saat ${clock(now)} (${dayPart(now.getHours())})${TZ ? ', saat dilimi ' + TZ : ''}.
Gün tablosu ("yarın", "cuma", "haftaya salı" gibi ifadeleri bu tabloyla tarihe çevir):
${rows.join('\n')}
${now.getHours() < 5 ? 'Not: Şu an gece yarısını geçti. Kullanıcı "yarın" derse uyandıktan sonraki günü, yani BUGÜN\'ün tarihini kastediyor olabilir; emin değilsen hangi günü kastettiğini sor.\n' : ''}Selamlaşmayı saate göre yap (gece "günaydın" deme). Sohbet geçmişindeki mesajların başındaki [ ] içindeki zaman, o mesajın ne zaman yazıldığını gösterir; eski mesajlardaki "bugün/yarın" ifadelerini o güne göre yorumla.`;
}
function msgStamp(t) {
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(ymd(now)) - new Date(ymd(d))) / 864e5);
  return `[${days === 0 ? 'bugün' : days === 1 ? 'dün' : d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', weekday: 'long' })} ${clock(d)}] `;
}
function timeAnswer(t) {
  const s = t.toLocaleLowerCase('tr'), now = new Date(), h = M.profile.hitap || 'efendim';
  if (/saat kaç|saati söyle|saat ne/.test(s)) return `Saat ${clock(now)}, ${h}.`;
  if (/(bugün|bu gün).*(günlerden|ayın kaçı|tarih|ne günü|hangi gün)|günlerden ne|tarih ne|bugünün tarihi|ayın kaçı|hangi gündeyiz/.test(s)) return `Bugün ${longDate(now)}, ${h}.`;
  if (/yarın (günlerden|ne günü|hangi gün|ayın kaçı)/.test(s)) { const d = new Date(now); d.setDate(d.getDate() + 1); return `Yarın ${longDate(d)}.`; }
  return null;
}

/* =========================================================
   ARAYÜZ
   ========================================================= */
function tickClock() {
  const d = new Date();
  $('#clk').textContent = d.toLocaleTimeString('tr-TR');
  $('#dt').textContent = d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
}
setInterval(tickClock, 1000); tickClock();

let toastT;
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms);
}

function addLog(role, text, from) {
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  el.innerHTML = esc(text) + (from && role !== 'sys' ? ` <span style="font-size:11px;color:var(--dim)">· ${esc(from)}</span>` : '');
  const log = $('#log'); log.appendChild(el); log.scrollTop = log.scrollHeight;
  while (log.children.length > 60) log.firstChild.remove();
}

function chip(id, on, label, warn) {
  const c = $(id); c.classList.toggle('on', !!on); c.classList.toggle('warn', !!warn);
  c.innerHTML = '<i></i>' + esc(label);
}
function refreshChips() {
  chip('#cBrain', activeBrain !== '—', 'BEYİN: ' + activeBrain.toUpperCase(), !hasBrain());
  chip('#cGoogle', !!token, token ? 'GOOGLE: BAĞLI' : 'GOOGLE: BAĞLI DEĞİL', !token && S.clientId);
  const others = Object.entries(M.devices).filter(([id, d]) => id !== S.deviceId && Date.now() - d.last < 3 * 60e3);
  chip('#cDev', others.length, 'CİHAZLAR: ' + (others.length + 1) + (others.length ? ' (' + others.map(o => o[1].name).join(', ') + ')' : ''));
  chip('#cWake', S.wake && SR, S.wake ? '"HEY JARVIS": AÇIK' : '"HEY JARVIS": KAPALI');
  if (typeof CAM !== 'undefined' && camSupported()) chip('#cCam', CAM.on && CAM.presence === 'owner', !CAM.on ? 'KAMERA: KAPALI' : !faceData() ? 'KAMERA: YÜZ TANITILMADI' : CAM.presence === 'owner' ? 'KAMERA: ' + (M.profile.name || 'SEN').toLocaleUpperCase('tr') + (CAM.strangerWithOwner ? ' +1' : '') : CAM.presence === 'stranger' ? 'KAMERA: TANINMAYAN KİŞİ · GİZLİ' : 'KAMERA: KİMSE YOK', CAM.on && CAM.presence === 'stranger');
  else if ($('#cCam')) $('#cCam').style.display = 'none';
  const cl = cloudSt && Date.now() - cloudSt.last < 45 * 60e3;
  chip('#cCloud', cl, cloudSt ? 'BULUT BEYİN: ' + (cl ? 'AKTİF' : 'DURDU') : 'BULUT BEYİN: YOK', cloudSt && !cl);
  chip('#cAgent', agentOnline(), agent ? 'PC AJANI: ' + (agentOnline() ? 'ÇEVRİMİÇİ' : 'ÇEVRİMDIŞI') : 'PC AJANI: YOK', agent && !agentOnline());
}
function setState(s, label) {
  state = s;
  $('#stateLbl').textContent = label || ({ idle: 'BEKLEMEDE', listening: 'DİNLİYORUM', thinking: 'ANALİZ EDİYORUM', speaking: 'KONUŞUYOR' })[s];
  $('#mic').classList.toggle('rec', s === 'listening');
}

/* mobil sekmeler */
$$('.tabs button').forEach(b => b.onclick = () => {
  $$('.tabs button').forEach(x => x.classList.toggle('act', x === b));
  ['pMail', 'core', 'pTask'].forEach(id => $('#' + id).classList.toggle('show', id === b.dataset.tab));
  if (b.dataset.tab === 'core') sizeCanvas();
});

/* =========================================================
   SES EFEKTLERİ (Web Audio)
   ========================================================= */
let AC;
function blip(freqs, dur = .09, type = 'sine', vol = .06) {
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    let t = AC.currentTime;
    freqs.forEach(f => {
      const o = AC.createOscillator(), g = AC.createGain();
      o.type = type; o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
      o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur); t += dur * .8;
    });
  } catch {}
}
const fx = {
  boot: () => blip([220, 330, 440, 660, 880], .12, 'triangle', .05),
  listen: () => blip([660, 990], .07),
  stop: () => blip([880, 520], .07),
  ok: () => blip([740, 1100], .06, 'triangle'),
  err: () => blip([300, 200], .12, 'sawtooth', .04)
};

/* =========================================================
   REAKTÖR ANİMASYONU
   ========================================================= */
const cv = $('#reactor'), ctx = cv.getContext('2d');
let level = 0, target = 0;
function sizeCanvas() {
  const r = cv.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr);
}
new ResizeObserver(sizeCanvas).observe(cv);

function draw(ts) {
  const t = ts / 1000, w = cv.width, h = cv.height, cx = w / 2, cy = h / 2;
  const R = Math.min(w, h) * .44;
  const amber = state === 'listening';
  const col = (a) => amber ? `rgba(255,179,71,${a})` : `rgba(62,240,255,${a})`;
  const spd = { idle: 1, listening: 1.8, thinking: 4, speaking: 2 }[state];

  if (state === 'speaking') target = .45 + .55 * Math.abs(Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1));
  else if (state === 'listening') target = .25 + .35 * Math.abs(Math.sin(t * 5));
  else if (state === 'thinking') target = .3;
  else target = .08 + .05 * Math.sin(t * 1.5);
  level += (target - level) * .15;

  ctx.clearRect(0, 0, w, h);
  ctx.save(); ctx.translate(cx, cy);
  ctx.shadowBlur = R * .06; ctx.shadowColor = col(.8);

  // dış tik halkası
  ctx.save(); ctx.rotate(t * .08 * spd);
  for (let i = 0; i < 120; i++) {
    const a = i / 120 * Math.PI * 2, big = i % 10 === 0;
    ctx.strokeStyle = col(big ? .9 : .35); ctx.lineWidth = big ? R * .012 : R * .006;
    ctx.beginPath(); ctx.moveTo(Math.cos(a) * R, Math.sin(a) * R);
    ctx.lineTo(Math.cos(a) * (R - (big ? R * .07 : R * .03)), Math.sin(a) * (R - (big ? R * .07 : R * .03))); ctx.stroke();
  }
  ctx.restore();

  // tarama yayı (düşünürken)
  if (state === 'thinking') {
    ctx.save(); ctx.rotate(t * 3);
    const g = ctx.createConicGradient ? ctx.createConicGradient(0, 0, 0) : null;
    if (g) { g.addColorStop(0, col(.0)); g.addColorStop(.85, col(.0)); g.addColorStop(1, col(.35)); ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, R * .93, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
  }

  // segmentli halka
  ctx.save(); ctx.rotate(-t * .25 * spd);
  ctx.lineWidth = R * .045; ctx.strokeStyle = col(.75);
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2;
    ctx.beginPath(); ctx.arc(0, 0, R * .82, a, a + Math.PI * 2 / 6 * .72); ctx.stroke();
  }
  ctx.restore();

  // kesikli halka
  ctx.save(); ctx.rotate(t * .5 * spd);
  ctx.setLineDash([R * .02, R * .03]); ctx.lineWidth = R * .015; ctx.strokeStyle = col(.5);
  ctx.beginPath(); ctx.arc(0, 0, R * .71, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
  ctx.restore();

  // iç üçlü yay
  ctx.save(); ctx.rotate(-t * .9 * spd);
  ctx.lineWidth = R * .02; ctx.strokeStyle = col(.9);
  for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2; ctx.beginPath(); ctx.arc(0, 0, R * .58, a, a + 1.4); ctx.stroke(); }
  ctx.restore();

  // radyal ses çubukları
  const N = 72;
  for (let i = 0; i < N; i++) {
    const a = i / N * Math.PI * 2 + t * .2;
    const n = .5 + .5 * Math.sin(i * 1.7 + t * 9) * Math.sin(i * .45 - t * 4);
    const len = R * (.03 + level * .16 * n);
    const r0 = R * .34;
    ctx.strokeStyle = col(.35 + .6 * n * level + .1); ctx.lineWidth = R * .014;
    ctx.beginPath(); ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * (r0 + len), Math.sin(a) * (r0 + len)); ctx.stroke();
  }

  // çekirdek
  const pr = R * (.2 + level * .07);
  const cg = ctx.createRadialGradient(0, 0, 0, 0, 0, pr * 1.7);
  cg.addColorStop(0, amber ? 'rgba(255,240,210,1)' : 'rgba(225,255,255,1)');
  cg.addColorStop(.35, col(.85)); cg.addColorStop(1, col(0));
  ctx.fillStyle = cg; ctx.beginPath(); ctx.arc(0, 0, pr * 1.7, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = R * .012; ctx.strokeStyle = col(.9);
  ctx.beginPath(); ctx.arc(0, 0, pr * 1.15, 0, Math.PI * 2); ctx.stroke();

  // yörünge noktaları
  for (let k = 0; k < 2; k++) {
    const a = t * (k ? -1.3 : .9) * spd, rr = R * (k ? .71 : .95);
    ctx.fillStyle = k ? 'rgba(255,179,71,.95)' : col(1);
    ctx.beginPath(); ctx.arc(Math.cos(a) * rr, Math.sin(a) * rr, R * .018, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

/* =========================================================
   KONUŞMA (TTS)
   ========================================================= */
let voices = [];
function loadVoices() {
  voices = speechSynthesis.getVoices();
  const sel = $('#sVoice'); if (!sel) return;
  const tr = voices.filter(v => /^tr/i.test(v.lang)), other = voices.filter(v => !/^tr/i.test(v.lang));
  sel.innerHTML = '<option value="">Otomatik (Türkçe)</option>' +
    tr.map(v => `<option value="${esc(v.name)}">★ ${esc(v.name)} (${v.lang})</option>`).join('') +
    other.map(v => `<option value="${esc(v.name)}">${esc(v.name)} (${v.lang})</option>`).join('');
  sel.value = S.voice;
}
if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }

function pickVoice() {
  if (S.voice) { const v = voices.find(v => v.name === S.voice); if (v) return v; }
  const tr = voices.filter(v => /^tr/i.test(v.lang));
  return tr.find(v => /enhanced|premium|neural|natural/i.test(v.name)) || tr[0] || null;
}

function speak(text) {
  return new Promise(resolve => {
    if (!('speechSynthesis' in window) || !text) return resolve();
    stopRec(true);
    speechSynthesis.cancel();
    const parts = text.replace(/\s+/g, ' ').match(/[^.!?…]+[.!?…]*/g) || [text];
    const v = pickVoice();
    setState('speaking');
    ytDuck(true);
    parts.forEach((p, i) => {
      const u = new SpeechSynthesisUtterance(p.trim());
      u.lang = 'tr-TR'; if (v) u.voice = v; u.rate = +S.rate || 1; u.pitch = .95;
      if (i === parts.length - 1) u.onend = u.onerror = () => { ytDuck(false); setState('idle'); resumeWake(); resolve(); };
      speechSynthesis.speak(u);
    });
  });
}

/* =========================================================
   DİNLEME (STT) — bas-konuş + "Hey Jarvis"
   ========================================================= */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, recMode = null, awaitCmd = 0, wakeTimer;
const WAKE = /(?:^|\s)(?:hey\s+|hay\s+|hi\s+)?(?:jarvis|carvis|çarvis|jarviz|cervis|ciarvis|jarviş|cavis)(?=$|[\s,.!?])[,.!?]?\s*/i;

function stopRec(silent) {
  clearTimeout(wakeTimer);
  if (rec) { rec.onend = null; try { rec.abort(); } catch {} rec = null; }
  if (!silent && recMode === 'ptt') fx.stop();
  recMode = null;
  if (state === 'listening') setState('idle');
}

function startRec(mode) {
  if (!SR) { toast('Bu tarayıcı konuşma tanımayı desteklemiyor. Klavyedeki mikrofonla dikte edebilirsiniz.'); $('#txt').focus(); return; }
  stopRec(true);
  rec = new SR(); recMode = mode;
  rec.lang = 'tr-TR'; rec.interimResults = true; rec.continuous = mode === 'wake'; rec.maxAlternatives = 1;
  let finalText = '';
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) {
        const said = r[0].transcript.trim();
        if (mode === 'ptt') finalText += ' ' + said;
        else onWakeHeard(said);
      } else interim += r[0].transcript;
    }
    if (mode === 'ptt' || awaitCmd > Date.now()) $('#live').textContent = (finalText + ' ' + interim).trim();
  };
  rec.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { toast('Mikrofon izni verilmedi.'); S.wake = false; save('jarvis.settings', S); refreshChips(); }
  };
  rec.onend = () => {
    const m = recMode; rec = null; recMode = null;
    if (m === 'ptt') {
      setState('idle'); $('#live').textContent = '';
      if (finalText.trim()) handleUser(finalText.trim());
    } else if (m === 'wake') { wakeTimer = setTimeout(resumeWake, 300); }
  };
  try { rec.start(); } catch { return; }
  if (mode === 'ptt') { setState('listening'); fx.listen(); }
}

function onWakeHeard(said) {
  if (awaitCmd > Date.now()) { awaitCmd = 0; setState('idle'); $('#live').textContent = ''; handleUser(said); return; }
  const m = said.match(WAKE);
  if (!m) return;
  const cmd = said.slice(m.index + m[0].length).trim();
  fx.listen();
  if (cmd.length > 2) handleUser(cmd);
  else { awaitCmd = Date.now() + 8000; setState('listening', 'EMRİNİZİ BEKLİYORUM'); speakShort(); }
}
async function speakShort() {
  await speak(['Buyurun.', 'Dinliyorum.', 'Emredin.'][Math.floor(Math.random() * 3)]);
  awaitCmd = Date.now() + 8000; setState('listening', 'EMRİNİZİ BEKLİYORUM');
}
function resumeWake() {
  if (S.wake && SR && !rec && state !== 'speaking' && state !== 'thinking' && !document.hidden) startRec('wake');
}
document.addEventListener('visibilitychange', () => document.hidden ? stopRec(true) : resumeWake());

$('#mic').onclick = () => {
  if (state === 'speaking') { speechSynthesis.cancel(); setState('idle'); return; }
  if (recMode === 'ptt') { try { rec.stop(); } catch {} return; }
  startRec('ptt');
};
$('#reactor').onclick = () => $('#mic').click();
$('#txt').addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.value.trim()) { const v = e.target.value.trim(); e.target.value = ''; handleUser(v); }
});
$$('.q[data-cmd]').forEach(b => b.onclick = () => handleUser(b.dataset.cmd));
$$('.q[data-music]').forEach(b => b.onclick = () => music(b.dataset.music));

/* =========================================================
   BEYİN YÖNLENDİRİCİ — birden fazla servis, otomatik yedek
   ========================================================= */
const hasBrain = () => !!(S.geminiKey || S.groqKey || S.orKey);

function providers() {
  const list = [];
  const full = s => typeof s === 'function' ? s(false) : s, short = s => typeof s === 'function' ? s(true) : s;
  if (S.geminiKey) list.push({ name: 'Gemini', gemini: true, call: (s, m, o) => callGeminiChain(full(s), m, o) });
  // Groq ücretsiz planda dakikada 8.000 token: kısa talimat + son 6 mesaj
  if (S.groqKey) list.push({ name: 'Groq', mk: 'groqModel', call: (s, m) => callOpenAI('https://api.groq.com/openai/v1/chat/completions', S.groqKey, S.groqModel, short(s), m.slice(-6)), discover: discoverGroq });
  if (S.orKey) list.push({ name: 'OpenRouter', mk: 'orModel', call: (s, m) => callOpenAI('https://openrouter.ai/api/v1/chat/completions', S.orKey, S.orModel, short(s), m.slice(-10), { 'HTTP-Referer': location.origin, 'X-Title': 'Jarvis' }), discover: discoverOpenRouter });
  return list;
}

async function fetchJSON(url, opts, ms = 25000) {
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${r.status} ${j.error?.message || j.error || ''}`.trim());
    return j;
  } finally { clearTimeout(tm); }
}

async function callGemini(sys, msgs, model) {
  const contents = [];
  msgs.forEach(m => {
    const role = m.role === 'user' ? 'user' : 'model';
    if (contents.length && contents.at(-1).role === role) contents.at(-1).parts[0].text += '\n' + m.content;
    else contents.push({ role, parts: [{ text: m.content }] });
  });
  if (contents[0]?.role !== 'user') contents.unshift({ role: 'user', parts: [{ text: '(oturum başladı)' }] });
  const j = await fetchJSON(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': S.geminiKey },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents, generationConfig: { temperature: .7, maxOutputTokens: 4096 } })
  });
  const txt = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
  if (!txt) throw new Error('boş cevap');
  return txt;
}

async function callOpenAI(url, key, model, sys, msgs, extra = {}) {
  const j = await fetchJSON(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, ...extra },
    body: JSON.stringify({ model, temperature: .7, max_tokens: 4096, ...(/gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {}), messages: [{ role: 'system', content: sys }, ...msgs] })
  });
  const txt = j.choices?.[0]?.message?.content?.trim();
  if (!txt) throw new Error('boş cevap');
  return txt;
}

const MODEL_GONE = /404|not.?found|decommission|deprecat|does not exist|no longer|model_not_found|invalid model|not a valid model|not supported|unknown model|no endpoints/i;

/* Gemini: ücretsiz kota MODEL BAŞINA ayrı ve Pasifik saatiyle gece yarısı (TR ~11:00) sıfırlanır.
   Bir model dolunca aynı anahtarla sıradaki modele geçilir. Günlük işler: önce kotası geniş "Lite";
   PDF ve uzun anlatım: önce güçlü model. */
const GEM_DEFAULT = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash'];
let geminiLast = '';
const gemX = () => load('jarvis.gemx', {});
function gemMark(m, ms) { const x = gemX(); x[m] = Date.now() + ms; save('jarvis.gemx', x); }
function msToQuotaReset() {           // Pasifik gece yarısı ≈ 08:00 UTC (kış)
  const n = new Date(), r = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 8, 1, 0));
  if (r <= n) r.setUTCDate(r.getUTCDate() + 1);
  return r - n;
}
async function refreshGemList() {
  const j = await fetchJSON('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': S.geminiKey } });
  const ver = n => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const list = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => m.name.replace(/^models\//, ''))
    .filter(n => /^gemini-[\d.]+-flash(-lite)?$/.test(n))
    .sort((a, b) => ver(b) - ver(a));
  if (list.length) save('jarvis.gemlist', { t: Date.now(), list });
}
function gemOrder(quality) {
  const base = load('jarvis.gemlist', null)?.list || GEM_DEFAULT;
  const all = [...new Set([S.geminiModel, ...base].filter(Boolean))];
  const lite = all.filter(m => /lite/.test(m)), strong = all.filter(m => !/lite/.test(m));
  const x = gemX();
  return (quality ? [...strong, ...lite] : [...lite, ...strong]).filter(m => !(x[m] > Date.now()));
}
async function callGeminiChain(sys, msgs, opt = {}) {
  const gl = load('jarvis.gemlist', null);
  if (!gl || Date.now() - gl.t > 3 * 864e5) await refreshGemList().catch(() => {});
  let last = null;
  for (const m of gemOrder(opt.quality).slice(0, 6)) {
    try { const out = await callGemini(sys, msgs, m); geminiLast = m; return out; }
    catch (e) {
      last = e;
      if (/^429/.test(e.message)) { gemMark(m, /minute|PerMinute|RPM/i.test(e.message) ? 65e3 : msToQuotaReset()); continue; }
      if (MODEL_GONE.test(e.message)) { gemMark(m, 7 * 864e5); continue; }
      throw e;
    }
  }
  throw last || new Error('429 Gemini modellerinin günlük ücretsiz kotası doldu');
}
async function discoverGroq() {
  const j = await fetchJSON('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + S.groqKey } });
  const ids = (j.data || []).filter(m => m.active !== false).map(m => m.id).filter(i => !/whisper|guard|tts|orpheus|playai|compound/i.test(i));
  return ['openai/gpt-oss-120b', 'qwen/qwen3.6-27b', 'openai/gpt-oss-20b'].find(i => ids.includes(i)) || ids.find(i => /gpt-oss|qwen|llama|kimi/i.test(i)) || ids[0];
}
async function discoverOpenRouter() {
  const j = await fetchJSON('https://openrouter.ai/api/v1/models', {});
  const ids = (j.data || []).map(m => m.id);
  if (ids.includes('openrouter/free')) return 'openrouter/free';
  const free = ids.filter(i => i.endsWith(':free'));
  return free.find(i => /gpt-oss-120b/.test(i)) || free.find(i => /llama|qwen|gemma|deepseek|mistral/i.test(i)) || free[0];
}

async function think(sys, msgs, opt = {}) {
  const errs = [];
  for (const p of providers()) {
    try {
      let out;
      try { out = await p.call(sys, msgs, opt); }
      catch (e) {
        if (p.gemini || !MODEL_GONE.test(e.message)) throw e;
        const m = await p.discover().catch(() => null);
        if (!m || m === S[p.mk]) throw e;
        addLog('sys', `◆ ${p.name} modeli güncellendi: ${S[p.mk]} → ${m}`);
        S[p.mk] = m; save('jarvis.settings', S);
        out = await p.call(sys, msgs, opt);
      }
      const label = p.gemini ? 'Gemini ' + geminiLast.replace(/^gemini-/, '').replace('-flash-lite', ' Lite').replace('-flash', '') : p.name;
      if (activeBrain !== label) { activeBrain = label; refreshChips(); }
      return out;
    } catch (e) { errs.push(p.name + ': ' + e.message); console.warn(p.name, e); }
  }
  activeBrain = '—'; refreshChips();
  throw new Error(errs.join(' | ') || 'anahtar yok');
}

function systemPrompt(userText = '', compact = false) {
  const p = M.profile, now = new Date();
  const wantNews = /brifing|haber|gündem|günaydın|spor|siyaset|maç|seçim|meclis|neler oluyor|bugün neler/i.test(userText);
  const mailCtx = mails.slice(0, compact ? 4 : 8).map((m, i) => `${i + 1}. [önem ${m.score}] ${m.from} — "${m.subject}" — ${m.snippet.slice(0, 140)} (${m.ago})`).join('\n') || (token ? 'Okunmamış önemli mail yok.' : 'Google bağlı değil.');
  const stale = mails.filter(m => m.hours >= 24).length;
  const taskCtx = tasks.map(t => `- ${t.title}${t.due ? ' (son tarih ' + t.due + ')' : ''}`).join('\n') || (token ? 'Liste boş.' : 'Google bağlı değil.');
  return `${timeBlock()}

Sen JARVIS'sin: ${p.name || 'kullanıcının'} kişisel yapay zeka asistanısın. Kullanıcıya "${p.hitap || 'efendim'}" diye hitap et.
Kişiliğin: sakin, zeki, son derece kibar, ince ve kuru bir espri anlayışı olan sadık bir asistan. Her zaman Türkçe konuş.
Cevapların SESLİ okunacak: markdown, yıldız, emoji, madde işareti, link kullanma.
Cevap uzunluğu: günlük işlerde (görev, müzik, mail, selamlaşma) 1-3 kısa cümle; brifingde en fazla 10 cümle.
BİLGİ SORULARINDA ("X kimdir", "Y nedir", "anlat", "açıkla", "farkı ne", "nasıl çalışır", felsefe, tarih, bilim, edebiyat, din, sanat, genel kültür) bilgili bir hoca gibi doyurucu ve doğru anlat: 6-12 cümle, akıcı paragraflar; birden fazla madde varsa "Birincisi…, İkincisi…" diye sırala ve her birini birer cümleyle açıkla. Kullanıcı "detaylı/uzun anlat" derse 15-20 cümleye çıkabilirsin. Bu tür kalıcı, genel bilgiler için internette arama gerekmez; kendi bilginle cevap ver ama emin olmadığın ayrıntıyı (tarih, rakam) uydurma.
Konuştuğun cihaz: ${S.deviceName}.

${memoryContext(userText, compact)}
${camContext()}
Önemli kişiler (mail): ${p.vip || '(belirtilmedi)'}

GÜNCEL DURUM:
Okunmamış önemli mailler:
${mailCtx}
${stale ? `Dikkat: ${stale} önemli mail 1 günden uzun süredir okunmamış; uygun olduğunda hatırlat.` : ''}
Yapılacaklar:
${taskCtx}
Hava durumu: ${weatherText() || 'bilinmiyor'}
Bugünkü takvim:
${calendarText() || (token ? 'Bugün takvimde etkinlik yok.' : 'Google bağlı değil.')}
${wantNews ? newsContext(compact) : ''}
WHATSAPP (bilgisayardaki bildirimlerden):
${whatsappContext(compact)}
Şu an çalan müzik: ${ytCur && $('#yt').classList.contains('on') ? `${ytCur.title} — ${ytCur.channel}${ytQueue.length > 1 ? ` (sırada ${ytQueue.length - ytIdx - 1} şarkı daha)` : ''}` : 'yok'}
Bilgisayar ajanı: ${agent ? (agentOnline() ? `çevrimiçi (${agent.name}, ${agent.files} dosya dizinli)` : 'çevrimdışı, bilgisayar kapalı veya uykuda olabilir') : 'kurulmamış'}
Son dosya arama sonuçları:
${fileResults.map(f => `${f.n}. ${f.name} — ${f.folder} — ${f.date}`).join('\n') || '(yok)'}

EYLEMLER: Bir iş yapman gerektiğinde cevabının EN SONUNA, her biri ayrı satırda olacak şekilde şu komutları ekle. Bu satırlar sesli okunmaz:
[[GOREV_EKLE: görev metni | YYYY-AA-GG]]   (tarih yoksa | ve sonrasını yazma)
[[GOREV_TAMAM: listedeki görevin adı]]
[[HATIRLA: kullanıcı hakkında kalıcı, önemli bilgi]]   (kendisi, tercihleri, alışkanlıkları, hedefleri hakkında önemli bir şey söylediğinde veya "bunu hatırla" dediğinde; zaten bildiğin şeyi tekrar ekleme)
[[KISI: ad | ilişkisi | kısa not | doğum günü GG.AA]]   (hayatındaki biri hakkında yeni bilgi öğrendiğinde; bilinmeyen alanları boş bırak)
[[TAKIP: konu | YYYY-AA-GG]]   (ileride sorman/hatırlatman gereken bir şey: "yarın mülakatım var" → ertesi gün "mülakat nasıl geçti" diye sormak için)
[[TAMAMLANDI: takip konusu]]   (açık bir konu sonuçlandığında)
[[UNUT: unutulacak bilgi]]
[[MAIL_YENILE]]
[[MUZIK: sonraki | onceki | oynat | durdur]]
[[YOUTUBE: arama sorgusu | sarki veya liste]]   (kullanıcı müzik/şarkı/sanatçı/video çalmak istediğinde. Belirli bir şarkı → sarki, örn. "Duman'dan Bu Akşam'ı çal" → [[YOUTUBE: Duman Bu Akşam | sarki]]. Tür, ruh hali, sanatçının şarkıları veya "biraz müzik" → liste, örn. "biraz Türkçe rock" → [[YOUTUBE: Türkçe rock karışık | liste]]; "sevdiğim şeylerden çal" → hafızadaki zevkine göre bir sorgu yaz.)
[[SES: ac | kis]]   (çalan müziğin sesi)
[[PC: kilitle | uyku | kapat | yeniden_baslat | iptal | ses | ac | ekran , değer]]   (bilgisayarını kontrol etmek için; örn. [[PC: ses | 30]], [[PC: ac | excel]], [[PC: ac | indirilenler]], [[PC: ekran | ekranımdaki hata ne?]]. Kapatma/yeniden başlatma için sistem ayrıca onay ister.)
[[TASLAK: alıcının adı veya e-postası | konu | mailde ne söylenecek]]   (kullanıcı bir mail yazmanı istediğinde; mail ASLA gönderilmez, Gmail'de taslak olarak hazırlanır ve kullanıcı kendisi gönderir)
[[PDF: belge başlığı | belgenin neyi kapsayacağı]]   (kullanıcı PDF, belge, doküman, rapor, ders notu, özet dosyası istediğinde. "Bunu PDF yap" derse son konuştuğunuz konuyu kullan. Bu durumda sadece "Hemen hazırlıyorum" de; belgeyi sistem ayrıca yazacak.)
[[ARA: internette aranacak kısa sorgu]]   (güncel ya da bilmediğin bir bilgi gerektiğinde: fiyatlar, döviz, maç sonuçları, son dakika olaylar, "şu an kim", açılış saatleri, bir ürün/kişi/yer hakkında güncel bilgi, ya da kullanıcı "internette/Google'da ara" dediğinde. Kendi bilgin eski olabilir; emin değilsen ARA kullan. Bu durumda sadece "Hemen bakıyorum" de, cevabı sonuçlar gelince vereceksin.)
SEN MÜZİK ÇALABİLİRSİN: YouTube üzerinden her şarkıyı çalabilirsin. Asla "müzik çalamıyorum" veya "başka bir uygulamadan aç" deme; her müzik isteğinde mutlaka [[YOUTUBE: …]] komutunu ekle.
Müzik açarken sadece "Hemen açıyorum" gibi çok kısa bir cümle söyle.
[[DOSYA_ARA: anahtar kelimeler | dosya türü | son kaç gün]]   (bilgisayardaki dosyayı bulmak için; tür örn. pdf, word, excel, foto, video, müzik; tür ve gün bilinmiyorsa boş bırak. Örn. "geçen ay indirdiğim kira sözleşmesi pdf'i" → [[DOSYA_ARA: kira sözleşmesi | pdf | 45]])
[[DOSYA_GONDER: sonuç numarası]]   (kullanıcı son arama sonuçlarından birini telefonuna istediğinde)
Dosya ararken veya gönderirken sadece "Hemen bakıyorum" gibi kısa bir cümle söyle; sonuçları sistem ayrıca okuyacak. Tek sonuç varsa ve kullanıcı açıkça "gönder" dediyse aramadan sonra numarayı sorma.
Kullanıcı bir şeyi hatırlatmanı isterse (örn. "Ali'nin mesajına bakmayı hatırlat") bunu görev olarak ekle.
BRİFİNG istendiğinde şu sırayla, akıcı ve doğal konuş (en fazla 10 cümle): selam ve hava (yağmur, kar veya sert rüzgâr varsa şemsiye ya da mont öner), bugünkü takvim (ilk etkinliğe ne kadar kaldığını söyle), önemli mailler, WhatsApp'ta bekleyen mesajlar (kimden, ne zamandan beri, kısaca ne yazmışlar; uzun süredir bakılmamışları özellikle hatırlat), yapılacaklar ve gecikenler, en son spor ve siyaset gündeminden 2-3'er başlık.
HABERLERİ özetlerken: sadece verilen başlıklara dayan, tamamen tarafsız ol, yorum, taraf tutma ya da kendi değerlendirmeni katma; iddiaları "… açıkladı", "… iddia edildi" gibi kaynağına bağla; başlıklarda olmayan ayrıntı uydurma.
WHATSAPP mesajlarını aktarırken kısa ve doğal ol ("Ahmet akşam maça gelip gelmeyeceğinizi soruyor"); mesajları birebir okumak yerine özetle, kullanıcı isterse tam metni oku. Grup mesajlarında grup adını söyle. Cevap yazmanı isterse, WhatsApp'tan kendisinin göndermesi gerektiğini söyle.
Bilmediğin şeyi uydurma. Google bağlı değilse mail ve görevler için sağ üstteki güç düğmesiyle bağlanmasını söyle.`;
}

/* =========================================================
   KOMUT İŞLEME
   ========================================================= */
let busy = false;
let lastUserText = '';
async function handleUser(text) {
  if (busy) return;
  lastUserText = text;
  busy = true; stopRec(true);
  addLog('u', text);
  pushHistory('u', text);
  setState('thinking');
  let reply;
  try {
    const ta = timeAnswer(text), tn = trN(text);
    const proto = protocolIntent(text), pci = pcIntent(text);
    if (interviewOn) reply = await interviewAnswer(text);
    else if (pendingConfirm && Date.now() < pendingConfirm.exp && /^(evet|eminim|onaylıyorum|tamam|kapat)/.test(tn)) { const c = pendingConfirm; pendingConfirm = null; pending.push(() => pcCmd(c.action, c.arg, true)); reply = 'Anlaşıldı.'; }
    else if (pendingConfirm && /^(hayır|vazgeç|iptal|dur)/.test(tn)) { pendingConfirm = null; reply = 'Peki, vazgeçtim.'; }
    else if (proto) { pending.push(() => runProtocol(proto)); reply = ''; }
    else if (pci) { pending.push(() => pcCmd(pci.action, pci.arg)); reply = ''; }
    else if (/haftalık (rapor|değerlendirme|özet)|bu haftanın özeti/.test(tn)) { pending.push(() => weeklyReport()); reply = ''; }
    else if (offerInterview && /^(evet|olur|başla|tamam|hadi|peki|tabii|tabi)/.test(tn)) { offerInterview = false; pending.push(() => startInterview()); reply = 'Harika, başlıyorum.'; }
    else if (/(tanışalım|tanışma (röportajı|sohbeti)|tanışmaya devam|röportaj(a|ı)? (başla|devam|yap))/.test(tn)) { offerInterview = false; pending.push(() => startInterview()); reply = 'Memnuniyetle.'; }
    else if (/kamera(yı)? (aç|başlat)/.test(tn)) { pending.push(() => camStart()); reply = camSupported() ? 'Kamerayı açıyorum.' : 'Kamera özelliği şimdilik sadece bilgisayarda çalışıyor.'; }
    else if (/kamera(yı)? (kapat|durdur)/.test(tn)) { camStop(); reply = 'Kamerayı kapattım.'; }
    else if (/yüzümü (tanı|tanıt|kaydet|öğren)|beni (yüzümden|kameradan) tanı/.test(tn)) { pending.push(() => camEnroll()); reply = ''; }
    else if (/bildirim(leri)? (aç|kur|etkinleştir)/.test(tn)) { pending.push(() => pushSetup()); reply = 'Kuruyorum.'; }
    else if (/geçmişim(den|i) (öğren|incele|tara)|beni geçmişimden tanı/.test(tn)) { pending.push(() => learnFromHistory(false)); reply = 'Hemen inceliyorum, bir iki dakika sürebilir.'; }
    else if (ta) reply = ta;
    // net istekler yapay zekaya hiç sorulmadan yapılır: hem hızlı hem kota harcamaz
    else if (musicIntent(text)) { habitAct('muzik'); offerInterview = false; const q = musicQuery(text); pending.push(() => playYouTube(q.query, q.kind)); reply = 'Hemen açıyorum.'; }
    else if (searchIntent(text)) { habitAct('arama'); pending.push(() => webAnswer(searchQuery(text), text)); reply = 'Hemen bakıyorum.'; }
    else if (pdfIntent(text) && hasBrain()) { habitAct('pdf'); pending.push(() => makePdf('', '', text)); reply = 'Hemen hazırlıyorum.'; }
    else if (!hasBrain()) reply = await offlineBrain(text);
    else {
      const msgs = M.history.slice(-14).map(h => ({ role: h.r === 'u' ? 'user' : 'assistant', content: h.r === 'u' ? msgStamp(h.t) + h.c : h.c }));
      offerInterview = false;
      const kind = /hava/i.test(text) ? 'hava' : /whatsapp|mesaj/i.test(text) ? 'whatsapp' : /mail|posta/i.test(text) ? 'mail' : /görev|liste|hatırlat/i.test(text) ? 'gorev' : /dosya|bul/i.test(text) ? 'dosya' : /anlat|açıkla|kimdir|nedir/i.test(text) ? 'bilgi' : '';
      if (kind) habitAct(kind);
      const raw = await think(c => systemPrompt(text, c), msgs, { quality: /anlat|açıkla|kimdir|nedir|detay|farkı|nasıl/i.test(text) });
      reply = await runActions(raw);
      // PDF istendiği halde yapay zeka komutu vermezse
      if (pdfIntent(text) && !/\[\[\s*PDF/i.test(raw)) { pending.push(() => makePdf('', '', text)); reply = 'Hemen hazırlıyorum.'; }
      // "Google'da ara" dendiği halde yapay zeka arama komutu vermezse
      if (searchIntent(text) && !/\[\[\s*ARA/i.test(raw)) { pending.push(() => webAnswer(searchQuery(text), text)); reply = 'Hemen bakıyorum.'; }
      // Yapay zeka müzik komutunu unutursa isteği Jarvis kendisi yakalar
      if (musicIntent(text) && !/\[\[\s*YOUTUBE/i.test(raw) && !/\[\[\s*MUZIK/i.test(raw)) {
        const q = musicQuery(text);
        pending.push(() => playYouTube(q.query, q.kind));
        reply = 'Hemen açıyorum.';
      }
    }
  } catch (e) {
    console.error(e); fx.err();
    reply = quotaMessage(e.message) || 'Üzgünüm, beyin modüllerimin hiçbirine ulaşamadım. Anahtarları ve internet bağlantısını kontrol eder misiniz?';
    addLog('sys', 'HATA: ' + e.message.slice(0, 400));
  }
  busy = false;
  if (reply) { addLog('j', reply); pushHistory('j', reply); }
  const jobs = pending; pending = [];
  if (reply) await speak(reply); else setState('idle');
  for (const job of jobs) { try { await job(); } catch (e) { addLog('sys', 'HATA: ' + e.message); } }
}

function pushHistory(r, c) {
  if (M.history.filter(h => h.t > (M.mem.digestAt || 0)).length >= 30 && !interviewOn) setTimeout(() => runDigest(false), 4000);
  M.history.push({ r, c, t: Date.now(), d: S.deviceName });
  M.history = M.history.slice(-40);
  saveMem();
}

async function runActions(raw) {
  const re = /\[\[\s*([A-ZÇĞİÖŞÜ_]+)\s*:?\s*([^\]]*)\]\]/g;
  const acts = [...raw.matchAll(re)];
  const clean = raw.replace(re, '').replace(/[*#_`>]/g, '').replace(/\n{2,}/g, '\n').trim();
  for (const [, cmd, arg0] of acts) {
    const arg = arg0.trim();
    try {
      switch (cmd) {
        case 'KISI': { const [n, r, no, bd] = arg.split('|').map(x => (x || '').trim()); personUpsert({ name: n, rel: r, notes: no, birthday: bd }, 'sohbet'); break; }
        case 'TAKIP': { const [tx, due] = arg.split('|').map(x => (x || '').trim()); loopAdd(tx, due, 'sohbet'); break; }
        case 'TAMAMLANDI': loopDone(arg); break;
        case 'GOREV_EKLE': { const [title, due] = arg.split('|').map(s => s.trim()); await addTask(title, due); break; }
        case 'GOREV_TAMAM': await completeTaskByName(arg); break;
        case 'HATIRLA': remember(arg); break;
        case 'UNUT': forget(arg); break;
        case 'MAIL_YENILE': await loadMails(); break;
        case 'MUZIK': music(arg.toLowerCase().replace('ö', 'o')); break;
        case 'YOUTUBE': { const [q, k] = arg.split('|').map(x => (x || '').trim().toLowerCase()); pending.push(() => playYouTube(arg.split('|')[0].trim(), /liste/.test(k || '') ? 'liste' : 'sarki')); break; }
        case 'SES': ytVolume(/a[cç]/.test(arg.toLowerCase()) ? 'ac' : 'kis'); break;
        case 'PC': { const [a, v] = arg.split('|').map(x => (x || '').trim()); pending.push(() => pcCmd(a, v)); break; }
        case 'TASLAK': { const [w, sj, br] = arg.split('|').map(x => (x || '').trim()), ut = lastUserText; pending.push(() => mailDraft(w, sj, br, ut)); break; }
        case 'PDF': { const [ti, br] = arg.split('|').map(x => (x || '').trim()), ut = lastUserText; pending.push(() => makePdf(ti, br, ut)); break; }
        case 'ARA': { const q = arg, ut = lastUserText; pending.push(() => webAnswer(q, ut)); break; }
        case 'DOSYA_ARA': { const [q, ft, d] = arg.split('|').map(x => (x || '').trim()); pending.push(() => fileSearch(q, ft, parseInt(d) || 0)); break; }
        case 'DOSYA_GONDER': pending.push(() => fileSend(parseInt(arg) || 1)); break;
      }
    } catch (e) { addLog('sys', cmd + ' yapılamadı: ' + e.message); }
  }
  return clean || 'Tamamdır.';
}


/* müzik isteğini yerelde tanıma (yapay zekadan bağımsız yedek) */
function musicIntent(t) {
  const s = t.toLocaleLowerCase('tr');
  if (/(sonraki|önceki|durdur|duraklat|devam et|sesi (aç|kıs)|bu şarkı ne)/.test(s)) return false;
  if (/(^|\s)(çal|çalsana|çalar mısın|çalabilir misin|çalın|dinlet|dinletir misin)(\s|$|[.!?,])|dinlemek istiyorum|youtube'?(da|dan|ta|tan)/.test(s)) return true;
  return /(^|\s)(aç|açsana|açar mısın|koy|koysana)(\s|$|[.!?,])/.test(s) && /(şarkı|müzik|parça|klip|albüm|youtube|playlist|liste)/.test(s);
}
function musicQuery(t) {
  const liste = /(biraz|karışık|şarkıları|şarkılarından|bir şeyler|tarzı|türü|playlist|çalma listesi|müzik)/i.test(t);
  let q = t.replace(/['’`´]\p{L}+/gu, '')                              // Haram Geceler'i → Haram Geceler, Duman'dan → Duman
    .replace(/(^|\s)(hey|jarvis|lütfen|bana|bize|biraz|bir|youtube|youtubedan|youtubeda|şarkısını|şarkısı|şarkıyı|şarkı|şarkılarından|şarkıları|parçasını|parça|müziğini|müzik|klibini|çal|çalsana|çalar|mısın|misin|çalabilir|çalın|aç|açsana|açar|koy|koysana|dinlet|dinletir|dinlemek|istiyorum|şimdi|hemen)(?=\s|$|[.!?,])/giu, ' ')
    .replace(/[.!?,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!q) q = (M.profile.about && /müzik|rock|pop|rap|caz|jazz|arabesk|türkü/i.test(M.profile.about)) ? M.profile.about.match(/(rock|pop|rap|caz|jazz|arabesk|türkü|klasik)/i)?.[0] + ' karışık' : 'Türkçe pop karışık';
  return { query: q + (liste && !/karışık|playlist|liste/i.test(q) ? ' karışık' : ''), kind: liste ? 'liste' : 'sarki' };
}

function quotaMessage(msg) {
  if (!/429|quota|rate.?limit|exhausted/i.test(msg)) return '';
  const at = clock(new Date(Date.now() + msToQuotaReset())), h = M.profile.hitap || 'efendim';
  return `Bugünkü ücretsiz yapay zeka kotam doldu, ${h}. Gemini kotası saat ${at} civarında yenilenecek.${S.groqKey ? '' : ' Ayarlara ücretsiz bir Groq anahtarı eklerseniz günde bin soruya kadar kesintisiz devam ederim.'} Bu arada müzik, saat, hava ve internette arama gibi işler çalışmaya devam ediyor.`;
}

/* anahtar yokken basit yerel cevaplar */
async function offlineBrain(t) {
  const s = t.toLocaleLowerCase('tr');
  const h = M.profile.hitap || 'efendim';
  if (/sonraki|geç|atla/.test(s) && /şarkı|parça|müzik/.test(s)) { music('sonraki'); return 'Sıradaki parçaya geçiyorum.'; }
  if (pdfIntent(t)) { pending.push(() => makePdf('', '', t)); return 'Hemen hazırlıyorum.'; }
  if (searchIntent(t)) { pending.push(() => webAnswer(searchQuery(t), t)); return 'Hemen bakıyorum.'; }
  if (musicIntent(t)) { const q = musicQuery(t); pending.push(() => playYouTube(q.query, q.kind)); return 'Hemen açıyorum.'; }
  if (/önceki/.test(s) && /şarkı|parça/.test(s)) { music('onceki'); return 'Önceki parçaya dönüyorum.'; }
  if (/durdur|duraklat|devam et|oynat/.test(s)) { music('oynat'); return 'Müzik komutunu ilettim.'; }
  if (/brifing|günaydın/.test(s)) return briefingText();
  if (/haber|gündem|spor|siyaset/.test(s)) return news ? 'Spor: ' + (news.spor || []).slice(0, 3).map(x => x.title).join('. ') + '. Siyaset: ' + (news.siyaset || []).slice(0, 3).map(x => x.title).join('. ') + '.' : 'Haber akışı henüz hazır değil.';
  if (/whatsapp|mesaj/.test(s)) { const w = waGroups().filter(x => x.waiting); return !wa ? 'WhatsApp verisine ulaşamıyorum.' : w.length ? 'WhatsApp\'ta bekleyenler: ' + w.map(x => `${x.sender}, ${x.waiting} mesaj, ${ago(x.first)}`).join('; ') + '.' : 'WhatsApp\'ta bekleyen mesajınız yok.'; }
  if (/hava/.test(s)) return weatherText() ? 'Hava: ' + weatherText() + '.' : 'Hava durumu bilgisine ulaşamadım.';
  if (/takvim|ajanda|toplantı/.test(s)) return calendarText() ? 'Bugün: ' + calendarText().replace(/\n/g, ', ') : 'Bugün takviminizde etkinlik görünmüyor.';
  if (/gönder/.test(s) && fileResults.length) { const n = parseInt(s.match(/\d+/)?.[0]) || (/ikinci/.test(s) ? 2 : /üçüncü/.test(s) ? 3 : 1); pending.push(() => fileSend(n)); return 'Gönderiyorum.'; }
  if (/dosya|bul\b|bulur/.test(s)) { pending.push(() => fileSearch(t, '', 0)); return 'Bilgisayarınızda arıyorum.'; }
  if (/mail|posta|e-?posta/.test(s)) return mailText();
  if (/hatırlat|ekle/.test(s)) {
    const title = t.replace(/(bana|jarvis|lütfen|listeme|listeye|ekle|hatırlat|bunu)/gi, '').trim();
    if (title) { await addTask(title); return `"${title}" listenize eklendi, ${h}.`; }
  }
  if (/görev|yapılacak|liste/.test(s)) return taskText();
  return `Beyin modülüm henüz çevrimdışı, ${h}. Ayarlardan bir API anahtarı girerseniz sizinle gerçek bir sohbete hazırım.`;
}
const mailText = () => !token ? 'Google hesabınız bağlı değil.' :
  mails.length ? `${mails.length} okunmamış önemli mailiniz var. ` + mails.slice(0, 3).map(m => `${m.from}: ${m.subject}.`).join(' ') : 'Okunmamış önemli mailiniz yok.';
const taskText = () => !token ? 'Google hesabınız bağlı değil.' :
  tasks.length ? `Listenizde ${tasks.length} iş var: ` + tasks.slice(0, 5).map(t => t.title).join(', ') + '.' : 'Yapılacaklar listeniz boş.';
function briefingText() {
  const hr = new Date().getHours();
  const g = hr < 5 ? 'İyi geceler' : hr < 12 ? 'Günaydın' : hr < 18 ? 'İyi günler' : hr < 22 ? 'İyi akşamlar' : 'İyi geceler';
  const wx = weatherText(), cal = calendarText();
  const n = news ? ` Spor gündeminde: ${(news.spor || []).slice(0, 2).map(x => x.title).join('. ')}. Siyasette: ${(news.siyaset || []).slice(0, 2).map(x => x.title).join('. ')}.` : '';
  const ww = waGroups().filter(x => x.waiting);
  const wtxt = ww.length ? ` WhatsApp'ta ${ww.map(x => x.sender + ' ' + x.waiting + ' mesaj').join(', ')} bekliyor.` : '';
  return `${g} ${M.profile.name || M.profile.hitap}. ${wx ? 'Hava: ' + wx + '.' : ''} ${cal ? 'Bugün takviminizde: ' + cal.replace(/\n/g, ', ') + '.' : ''} ${mailText()}${wtxt} ${taskText()}${n}`;
}

/* =========================================================
   HAFIZA 2.0 — Jarvis seni tanır
   Katmanlar: kişiler · özellikler/tercihler/alışkanlıklar/hedefler · yaşananlar · açık konular
   Kaynaklar: sohbet · tanışma röportajı · Gmail/Takvim/WhatsApp geçmişi · gece özeti
   Kural: Jarvis olmayan ortak anı UYDURMAZ; sadece gerçekten öğrendiğini kullanır.
   ========================================================= */
const trN = s => (s || '').toLocaleLowerCase('tr').replace(/[^a-zçğıöşü0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const TRAIT_CATS = { sen: 'Sen', tercih: 'Tercihlerin', aliskanlik: 'Alışkanlıkların', hedef: 'Hedeflerin', sinir: 'Hassasiyetlerin' };

function memInit() {
  M.mem = Object.assign(structuredClone(MEM0.mem), M.mem || {});
  for (const k of ['people', 'traits', 'episodes', 'loops']) if (!Array.isArray(M.mem[k])) M.mem[k] = [];
  M.mem.habits = Object.assign({ opens: [], acts: {} }, M.mem.habits || {});
  M.mem.interview = Object.assign({ done: false, answers: {} }, M.mem.interview || {});
  // eski tek katmanlı hafızayı taşı
  if (M.facts?.length) {
    M.facts.forEach(f => { if (!M.mem.traits.some(t => t.id === f.id)) M.mem.traits.push({ id: f.id, cat: 'sen', text: f.text, t: f.t || Date.now(), src: 'sohbet' }); });
    M.facts = [];
  }
}
memInit();

function similar(a, b) {
  const x = trN(a), y = trN(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const wa = new Set(x.split(' ').filter(w => w.length > 2)), wb = y.split(' ').filter(w => w.length > 2);
  const common = wb.filter(w => wa.has(w)).length;
  return common >= 3 && common / Math.max(wa.size, wb.length) > 0.6;
}
function catOf(c) {
  const k = trN(c).replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ç/g, 'c').replace(/ö/g, 'o').replace(/ü/g, 'u');
  if (/tercih|sever|zevk/.test(k)) return 'tercih';
  if (/aliskan|rutin|duzen/.test(k)) return 'aliskanlik';
  if (/hedef|plan|amac/.test(k)) return 'hedef';
  if (/sinir|hassas|istemez|yapma/.test(k)) return 'sinir';
  return 'sen';
}
function traitAdd(text, cat = 'sen', src = 'sohbet', quiet = false) {
  text = (text || '').trim(); if (text.length < 3) return false;
  const m = text.match(/^(tercih|alışkanlık|aliskanlik|rutin|hedef|plan|sınır|hassasiyet)\s*:\s*(.+)$/i);
  if (m) { cat = catOf(m[1]); text = m[2].trim(); }
  const ex = M.mem.traits.find(t => similar(t.text, text));
  if (ex) { if (text.length > ex.text.length) { ex.text = text; ex.t = Date.now(); saveMem(); } return false; }
  M.mem.traits.push({ id: uid(), cat: TRAIT_CATS[cat] ? cat : catOf(cat), text, t: Date.now(), src });
  saveMem(); renderMemPage();
  if (!quiet) { fx.ok(); addLog('sys', '◆ HAFIZAYA EKLENDİ: ' + text); }
  return true;
}
const remember = text => traitAdd(text, 'sen', 'sohbet');

function normBirthday(b) {
  if (!b) return '';
  let m = String(b).match(/(\d{1,2})[./-](\d{1,2})/);
  if (m && +m[1] > 12 && +m[2] <= 12) return `${pad2(m[1])}.${pad2(m[2])}`;
  m = String(b).match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[3]}.${m[2]}`;
  m = String(b).match(/(\d{1,2})[./-](\d{1,2})/); if (m) return `${pad2(m[1])}.${pad2(m[2])}`;
  const AY = ['ocak', 'şubat', 'mart', 'nisan', 'mayıs', 'haziran', 'temmuz', 'ağustos', 'eylül', 'ekim', 'kasım', 'aralık'];
  m = String(b).toLocaleLowerCase('tr').match(/(\d{1,2})\s+([a-zçğıöşü]+)/);
  if (m) { const i = AY.findIndex(a => m[2].startsWith(a.slice(0, 3))); if (i >= 0) return `${pad2(m[1])}.${pad2(i + 1)}`; }
  return '';
}
function personFind(name) {
  const n = trN(name); if (!n) return null;
  return M.mem.people.find(p => trN(p.name) === n) || M.mem.people.find(p => { const q = trN(p.name); return q.split(' ')[0] === n.split(' ')[0] && (q.startsWith(n) || n.startsWith(q)); });
}
function personUpsert(p, src = 'sohbet', quiet = false) {
  if (!p || !p.name || p.name.length < 2) return;
  const ex = personFind(p.name), bd = normBirthday(p.birthday);
  if (ex) {
    let ch = false;
    if (p.rel && !similar(ex.rel, p.rel)) { ex.rel = ex.rel ? (ex.rel.length > 40 ? p.rel : ex.rel + ', ' + p.rel) : p.rel; ch = true; }
    if (p.notes && !similar(ex.notes || '', p.notes)) { ex.notes = ((ex.notes ? ex.notes + ' · ' : '') + p.notes).slice(-400); ch = true; }
    if (bd && ex.birthday !== bd) { ex.birthday = bd; ch = true; }
    if (p.name.length > ex.name.length && trN(p.name).startsWith(trN(ex.name))) { ex.name = p.name; ch = true; }
    if (ch) { ex.t = Date.now(); saveMem(); renderMemPage(); }
    return;
  }
  M.mem.people.push({ id: uid(), name: p.name.trim(), rel: (p.rel || '').trim(), notes: (p.notes || '').trim(), birthday: bd, t: Date.now(), src });
  saveMem(); renderMemPage();
  if (!quiet) addLog('sys', `◆ TANIDIĞIM KİŞİLER: ${p.name}${p.rel ? ' (' + p.rel + ')' : ''}`);
}
function loopAdd(text, due, src = 'sohbet') {
  text = (text || '').trim(); if (text.length < 3) return;
  if (M.mem.loops.some(l => !l.done && similar(l.text, text))) return;
  M.mem.loops.push({ id: uid(), text, due: /^\d{4}-\d{2}-\d{2}$/.test(due || '') ? due : '', created: ymd(new Date()), done: false, t: Date.now(), src });
  saveMem(); renderMemPage();
}
function loopDone(text) {
  const l = M.mem.loops.find(l => !l.done && similar(l.text, text));
  if (l) { l.done = true; l.t = Date.now(); saveMem(); renderMemPage(); }
}
function episodeAdd(text, date) {
  if (!text) return;
  if (M.mem.episodes.some(e => similar(e.text, text))) return;
  M.mem.episodes.push({ id: uid(), date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : ymd(new Date()), text, t: Date.now() });
  M.mem.episodes = M.mem.episodes.slice(-150);
}
function forget(text) {
  const q = trN(text); let n = 0;
  for (const k of ['traits', 'people', 'loops', 'episodes']) {
    const keep = [];
    for (const x of M.mem[k]) {
      const hay = trN([x.text, x.name, x.rel, x.notes].filter(Boolean).join(' '));
      if (q && (hay.includes(q) || similar(hay, q))) { M.removed.push(x.id); n++; } else keep.push(x);
    }
    M.mem[k] = keep;
  }
  if (n) { saveMem(); renderMemPage(); addLog('sys', `◆ UNUTULDU (${n} kayıt)`); }
}

/* ---- alışkanlıkları kendiliğinden öğrenme (yapay zeka gerektirmez) ---- */
function habitOpen() {
  const d = new Date(), key = ymd(d), mins = d.getHours() * 60 + d.getMinutes();
  const o = M.mem.habits.opens, ex = o.find(x => x.d === key);
  if (!ex) { o.push({ d: key, m: mins, wd: d.getDay() }); M.mem.habits.opens = o.slice(-40); saveMem(); }
}
function habitAct(kind) { const a = M.mem.habits.acts; a[kind] = (a[kind] || 0) + 1; }
function habitText() {
  const out = [], o = M.mem.habits.opens.filter(x => x.m >= 300);          // 05:00 sonrası ilk açılışlar
  const wk = o.filter(x => x.wd >= 1 && x.wd <= 5).slice(-14).map(x => x.m).sort((a, b) => a - b);
  if (wk.length >= 4) { const md = wk[Math.floor(wk.length / 2)]; out.push(`Hafta içi genelde saat ${pad2(Math.floor(md / 60))}:${pad2(md % 60)} civarı güne başlıyor (Jarvis'i ilk açışı).`); }
  const week = Date.now() - 7 * 864e5;
  const late = new Set(M.history.filter(h => h.r === 'u' && h.t > week && new Date(h.t).getHours() >= 1 && new Date(h.t).getHours() < 5).map(h => ymd(new Date(h.t))));
  if (late.size >= 2) out.push(`Son 7 günde ${late.size} gece saat 01:00'den sonra ayaktaydı.`);
  const acts = Object.entries(M.mem.habits.acts).sort((a, b) => b[1] - a[1]).filter(x => x[1] >= 3).slice(0, 3);
  const AN = { muzik: 'müzik', arama: 'internette arama', pdf: 'PDF belge', dosya: 'dosya bulma', hava: 'hava durumu', whatsapp: 'WhatsApp', mail: 'mail', gorev: 'görevler', bilgi: 'bilgi soruları' };
  if (acts.length) out.push('En çok kullandığı özellikler: ' + acts.map(a => AN[a[0]] || a[0]).join(', ') + '.');
  return out.join(' ');
}

/* ---- yapay zekaya verilen hafıza bağlamı (ilgili olanlar öne çıkar) ---- */
function upcomingBirthdays(days = 14) {
  const now = new Date(), out = [];
  for (const p of M.mem.people) {
    if (!p.birthday) continue;
    const [d, m] = p.birthday.split('.').map(Number); if (!d || !m) continue;
    let dt = new Date(now.getFullYear(), m - 1, d); if (dt < new Date(ymd(now))) dt = new Date(now.getFullYear() + 1, m - 1, d);
    const left = Math.round((dt - new Date(ymd(now))) / 864e5);
    if (left <= days) out.push({ p, left });
  }
  return out.sort((a, b) => a.left - b.left);
}
function memoryContext(userText = '', compact = false) {
  const p = M.profile, mm = M.mem, q = trN(userText);
  const lines = [`KULLANICI HAKKINDA — onu ${mm.interview.done ? 'iyi' : 'yeni yeni'} tanıyorsun:`];
  if (p.about) lines.push(p.about);
  const byCat = {};
  mm.traits.slice(compact ? -18 : -60).forEach(t => (byCat[t.cat] = byCat[t.cat] || []).push(t.text));
  for (const [c, arr] of Object.entries(byCat)) lines.push(`${TRAIT_CATS[c] || 'Sen'}: ${arr.join('; ')}`);
  const ht = habitText(); if (ht) lines.push('Gözlemlerin: ' + ht);
  if (mm.people.length) {
    const ppl = mm.people.slice().sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, compact ? 12 : 40);
    lines.push('Hayatındaki insanlar: ' + ppl.map(x => x.name + (x.rel ? ` (${x.rel})` : '')).join(', '));
    const mentioned = mm.people.filter(x => q && trN(x.name).split(' ').some(w => w.length > 2 && q.includes(w)));
    mentioned.slice(0, 4).forEach(x => lines.push(`- ${x.name}: ${[x.rel, x.notes, x.birthday ? 'doğum günü ' + x.birthday : ''].filter(Boolean).join(' · ')}`));
  }
  const bd = upcomingBirthdays(14);
  if (bd.length) lines.push('Yaklaşan doğum günleri: ' + bd.map(b => `${b.p.name} ${b.left === 0 ? 'BUGÜN' : b.left === 1 ? 'yarın' : b.left + ' gün sonra'}`).join(', '));
  const open = mm.loops.filter(l => !l.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9')).slice(0, compact ? 5 : 10);
  if (open.length) lines.push('Açık konular (uygun anda sor ya da hatırlat; sonuçlanınca [[TAMAMLANDI]]): ' + open.map(l => l.text + (l.due ? ` [${l.due}]` : '')).join('; '));
  const recent = mm.episodes.slice(-(compact ? 4 : 8));
  const rel = q ? mm.episodes.filter(e => !recent.includes(e) && trN(e.text).split(' ').some(w => w.length > 3 && q.includes(w))).slice(-4) : [];
  if (recent.length || rel.length) lines.push('Birlikte yaşadıklarınız / son olaylar: ' + [...rel, ...recent].map(e => `${e.date}: ${e.text}`).join('; '));
  lines.push(`NASIL KULLANACAKSIN: Bu bilgileri onu yıllardır tanıyan bir dost gibi DOĞAL kullan: adlarıyla an, hatırladığını hissettir, uygun anda geçmişe atıf yap ("geçen hafta bahsettiğin…"). Ama her cevapta bilgi sayma, araya sıkıştırma; sadece konuyla ilgiliyse kullan. Bildiğin bir şeyi tekrar sorma. Burada yazmayan ortak anı, olay ya da kişi UYDURMA. Kişisel tercihlerine (konuşma tarzı, hassasiyetleri) her zaman uy.`);
  return lines.join('\n');
}

/* ---- tanışma röportajı: kısa, sesli, istenince yarıda bırakılır ---- */
const INTERVIEW = [
  'Sana nasıl hitap etmemi istersin?',
  'Kaç yaşındasın, nerede yaşıyorsun?',
  'Ne iş yapıyorsun? Bir günün genelde nasıl geçer?',
  'Genelde kaçta kalkar, kaçta yatarsın?',
  'Ailende kimler var? İsimleriyle söyler misin?',
  'En yakın arkadaşların kimler?',
  'Hayatında önemli başka kimler var? Sevgili, eş, iş arkadaşları gibi.',
  'Hatırlamamı istediğin doğum günleri ya da yıl dönümleri var mı?',
  'Hangi takımı tutarsın, hangi sporlarla ilgilenirsin?',
  'Ne tür müzik dinlersin? Favori sanatçıların kimler?',
  'Boş zamanlarında neler yapmayı seversin?',
  'Şu sıralar peşinde olduğun hedefler ya da planlar neler?',
  'Seni en çok ne strese sokar, ne rahatlatır?',
  'Benimle nasıl konuşmamı istersin? Kısa mı, esprili mi, ciddi mi?',
  'Asla yapmamamı ya da söylememi istediğin bir şey var mı?',
  'Son olarak, bilmemi istediğin başka bir şey var mı?'
];
let interviewOn = false, offerInterview = false;
function interviewNext() {
  const a = M.mem.interview.answers;
  return INTERVIEW.findIndex((_, i) => a[i] === undefined);
}
async function startInterview() {
  interviewOn = true; offerInterview = false;
  $('#mempage')?.classList.remove('open'); $('#settings')?.classList.remove('open');
  const i = interviewNext();
  if (i < 0) return finishInterview();
  const intro = i === 0 ? 'Harika. Sana kısa sorular soracağım. Atlamak istediğin soruya "geç", ara vermek için "dur" demen yeterli. ' : 'Kaldığımız yerden devam ediyorum. ';
  await say(intro + `Soru ${i + 1}: ${INTERVIEW[i]}`);
  setTimeout(() => { if (interviewOn && SR && !rec && state === 'idle') startRec('ptt'); }, 300);
}
async function interviewAnswer(text) {
  const s = trN(text), i = interviewNext();
  if (/^(dur|bitir|yeter|sonra devam|şimdilik bu kadar|ara ver)/.test(s)) {
    interviewOn = false; saveMem();
    return `Tamam, burada duralım. ${INTERVIEW.length - Object.keys(M.mem.interview.answers).length} soru kaldı; "tanışmaya devam edelim" dediğinde kaldığımız yerden sürdürürüz.`;
  }
  M.mem.interview.answers[i] = /^(geç|atla|pas|bilmiyorum|yok)$/.test(s) ? '' : text;
  M.mem.interview.t = Date.now(); saveMem();
  const n = interviewNext();
  if (n < 0) { interviewOn = false; pending.push(() => finishInterview()); return 'Teşekkürler, hepsi bu kadar. Şimdi öğrendiklerimi düzenliyorum.'; }
  setTimeout(() => { if (interviewOn && SR && !rec && state === 'idle') startRec('ptt'); }, 900);
  const ack = ['Anladım.', 'Not aldım.', 'Güzel.', 'Tamam.', 'Harika.'][n % 5];
  return `${ack} Soru ${n + 1}: ${INTERVIEW[n]}`;
}
const EXTRACT_FORMAT = `SADECE geçerli bir JSON döndür, başka hiçbir şey yazma. Şema:
{"hitap":"", "city":"", "about":"kullanıcıyı 2-4 cümleyle anlatan özet (boş olabilir)",
 "people":[{"name":"", "rel":"ilişkisi", "birthday":"GG.AA veya boş", "notes":"kısa not"}],
 "traits":[{"cat":"sen|tercih|aliskanlik|hedef|sinir", "text":"üçüncü şahıs, kısa ve net bir bilgi"}],
 "episodes":[{"date":"YYYY-AA-GG", "text":"kayda değer bir olay"}],
 "loops":[{"text":"ileride sorulacak/hatırlatılacak konu", "due":"YYYY-AA-GG veya boş"}],
 "done_loops":["sonuçlanan açık konu"], "forget":["kullanıcının unutulmasını istediği bilgi"]}
Bilinmeyen alanları boş bırak ya da boş liste ver. Sadece GERÇEKTEN söylenen ya da verilerden açıkça çıkan bilgileri yaz; tahmin ettiğini "muhtemelen" diye belirt; asla uydurma.`;
function parseJSONLoose(t) {
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('JSON bulunamadı');
  return JSON.parse(t.slice(a, b + 1).replace(/,\s*([}\]])/g, '$1'));
}
function applyExtraction(j, src) {
  let n = { people: 0, traits: 0, loops: 0 };
  const P = M.profile;
  if (j.hitap && src === 'röportaj') P.hitap = j.hitap;
  if (j.city && !P.city) P.city = j.city;
  if (j.about) P.about = P.about && src !== 'röportaj' ? P.about : j.about;
  if (j.hitap || j.city || j.about) P.updated = Date.now();
  (j.people || []).forEach(p => { const before = M.mem.people.length; personUpsert(p, src, true); if (M.mem.people.length > before) n.people++; });
  (j.traits || []).forEach(t => { if (traitAdd(t.text, t.cat, src, true)) n.traits++; });
  (j.episodes || []).forEach(e => episodeAdd(e.text, e.date));
  (j.loops || []).forEach(l => { const b = M.mem.loops.length; loopAdd(l.text, l.due, src); if (M.mem.loops.length > b) n.loops++; });
  (j.done_loops || []).forEach(loopDone);
  (j.forget || []).forEach(forget);
  saveMem(); renderMemPage(); fillSettings();
  return n;
}
async function finishInterview() {
  const a = M.mem.interview.answers;
  const qa = INTERVIEW.map((q, i) => a[i] ? `S: ${q}\nC: ${a[i]}` : '').filter(Boolean).join('\n\n');
  if (!qa) { M.mem.interview.done = true; saveMem(); return; }
  setState('thinking', 'SENİ TANIYORUM');
  try {
    const raw = await think(`${timeBlock()}\n\nKullanıcı ${M.profile.name || ''} ile yapılan tanışma röportajının cevaplarından onun hakkında kalıcı bir hafıza çıkar. "about" alanına onu tanıtan sıcak ama nesnel bir özet yaz.\n${EXTRACT_FORMAT}`,
      [{ role: 'user', content: qa }], { quality: true });
    const n = applyExtraction(parseJSONLoose(raw), 'röportaj');
    M.mem.interview.done = true; saveMem(); setState('idle');
    await say(`Seni artık çok daha iyi tanıyorum, ${M.profile.hitap || M.profile.name}. ${n.people ? n.people + ' kişiyi, ' : ''}${n.traits} şeyi aklıma yazdım. Yanlış anladığım bir şey olursa "Beni nasıl tanıyorsun" sayfasından düzeltebilirsin.`);
  } catch (e) {
    setState('idle'); await say(quotaMessage(e.message) || 'Cevaplarını kaydettim ama düzenlerken bir sorun oldu; biraz sonra tekrar deneyeceğim.');
  }
}

/* ---- geçmişten öğrenme: Gmail + Takvim + WhatsApp (izin verilen kaynaklar) ---- */
async function pool(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } } })); return out; }
const addrName = v => (v || '').split(',').map(x => x.trim()).filter(Boolean).map(x => { const m = x.match(/^"?([^"<]*)"?\s*<([^>]+)>/); return m ? { n: m[1].trim() || m[2], e: m[2].toLowerCase() } : { n: x, e: x.toLowerCase() }; });
async function gmailStats() {
  const list = async q => (await gfetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=120`)).messages || [];
  const meta = (ids, hdr) => pool(ids.map(x => x.id), 12, id => gfetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata${hdr.map(h => '&metadataHeaders=' + h).join('')}`));
  const H = (m, n) => (m?.payload?.headers || []).find(h => h.name.toLowerCase() === n)?.value || '';
  const sent = await meta(await list('in:sent newer_than:180d'), ['To', 'Subject']);
  const inbox = await meta(await list('in:inbox category:primary newer_than:120d'), ['From', 'Subject']);
  const cnt = new Map(), bump = (k, n) => { const x = cnt.get(k.e) || { n: k.n, c: 0, sent: 0 }; x.c++; if (n) x.sent++; if (k.n.length > x.n.length) x.n = k.n; cnt.set(k.e, x); };
  sent.filter(Boolean).forEach(m => addrName(H(m, 'to')).forEach(k => bump(k, true)));
  inbox.filter(Boolean).forEach(m => addrName(H(m, 'from')).forEach(k => bump(k, false)));
  const people = [...cnt.entries()].filter(([e]) => !/no-?reply|noreply|bildirim|notification|info@|bilgi@|destek|support|newsletter|mailer/i.test(e))
    .sort((a, b) => (b[1].sent * 3 + b[1].c) - (a[1].sent * 3 + a[1].c)).slice(0, 25).map(([e, x]) => `${x.n} <${e}> (sen ${x.sent} kez yazdın, toplam ${x.c})`);
  const bills = [...new Set(inbox.filter(Boolean).filter(m => /fatura|ekstre|son ödeme|abonelik|kira|aidat/i.test(H(m, 'subject'))).map(m => addrName(H(m, 'from'))[0]?.n).filter(Boolean))].slice(0, 12);
  const subjects = sent.filter(Boolean).slice(0, 15).map(m => '- ' + H(m, 'subject')).join('\n');
  const style = sent.filter(Boolean).slice(0, 6).map(m => '- ' + decodeHtml(m.snippet || '').slice(0, 160)).join('\n');
  return `GMAIL (son 6 ay):\nEn çok yazıştığı kişiler:\n${people.join('\n')}\nDüzenli fatura/ödeme gönderenleri: ${bills.join(', ') || '-'}\nGönderdiği maillerin konuları:\n${subjects}\nGönderdiği maillerden örnek başlangıçlar (üslubu için):\n${style}`;
}
async function calendarStats() {
  const from = new Date(Date.now() - 365 * 864e5).toISOString(), to = new Date(Date.now() + 90 * 864e5).toISOString();
  let items = [], pageToken = '';
  for (let k = 0; k < 4; k++) {
    const j = await gfetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=2500&timeMin=${from}&timeMax=${to}&fields=nextPageToken,items(summary,start,location)${pageToken ? '&pageToken=' + pageToken : ''}`);
    items = items.concat(j.items || []); pageToken = j.nextPageToken; if (!pageToken) break;
  }
  const G = new Map();
  items.forEach(e => {
    if (!e.summary) return; const d = new Date(e.start.dateTime || e.start.date + 'T00:00');
    const g = G.get(e.summary) || { n: 0, wd: {}, h: {}, loc: e.location || '', last: '' };
    g.n++; g.wd[d.getDay()] = (g.wd[d.getDay()] || 0) + 1; if (e.start.dateTime) g.h[d.getHours()] = (g.h[d.getHours()] || 0) + 1; g.last = ymd(d); G.set(e.summary, g);
  });
  const WD = ['pazar', 'pazartesi', 'salı', 'çarşamba', 'perşembe', 'cuma', 'cumartesi'];
  const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1])[0];
  const rec = [...G.entries()].filter(([, g]) => g.n >= 3).sort((a, b) => b[1].n - a[1].n).slice(0, 25)
    .map(([t, g]) => { const w = top(g.wd), h = top(g.h); return `${t}: ${g.n} kez, çoğunlukla ${WD[w[0]]}${h ? ' saat ' + h[0] + ':00' : ''}${g.loc ? ', ' + g.loc : ''} (son ${g.last})`; });
  const bdays = items.filter(e => /doğum gün|dogum gun|birthday|yıl dönüm|yildonum|anniversary/i.test(e.summary || '')).map(e => `${e.summary} — ${(e.start.date || e.start.dateTime || '').slice(0, 10)}`);
  const upcoming = items.filter(e => new Date(e.start.dateTime || e.start.date) > new Date()).slice(0, 15).map(e => `${(e.start.dateTime || e.start.date).slice(0, 10)} ${e.summary}`);
  return `TAKVİM (son 1 yıl + önümüzdeki 3 ay, ${items.length} etkinlik):\nTekrarlayan etkinlikler:\n${rec.join('\n') || '-'}\nDoğum günü / yıl dönümü kayıtları:\n${[...new Set(bdays)].slice(0, 20).join('\n') || '-'}\nYaklaşan önemli etkinlikler:\n${upcoming.join('\n') || '-'}`;
}
function whatsappStats() {
  if (!wa) return '';
  const st = wa.stats || {};
  const rows = Object.keys(st).length ? Object.entries(st).sort((a, b) => b[1].n - a[1].n).slice(0, 20).map(([n, x]) => `${n}: ${x.n} mesaj (${x.days} farklı gün)`)
    : waGroups().slice(0, 20).map(g => `${g.sender}: ${g.msgs.length} mesaj`);
  return `WHATSAPP (bilgisayara gelen bildirimlerden, en sık yazışılanlar):\n${rows.join('\n')}`;
}
async function learnFromHistory(silent) {
  if (!hasBrain()) return silent ? null : say('Geçmişinden öğrenebilmem için önce bir yapay zeka anahtarı gerekiyor.');
  const parts = [], used = [];
  setState('thinking', 'GEÇMİŞİNİ İNCELİYORUM');
  if (!silent) addLog('sys', '◆ Gmail, Takvim ve WhatsApp geçmişin inceleniyor…');
  if (token && S.learnGmail !== false) { try { parts.push(await gmailStats()); used.push('gmail'); } catch (e) { console.warn('gmail öğren', e); } }
  if (token && S.learnCal !== false) { try { parts.push(await calendarStats()); used.push('takvim'); } catch (e) { console.warn('takvim öğren', e); } }
  if (S.learnWa !== false) { const w = whatsappStats(); if (w) { parts.push(w); used.push('whatsapp'); } }
  if (!parts.length) { setState('idle'); return silent ? null : say('İnceleyebileceğim bir veri bulamadım. Google bağlantını ve ayarlardaki izinleri kontrol eder misin?'); }
  try {
    const raw = await think(`${timeBlock()}\n\nAşağıda kullanıcının (${M.profile.name || 'kullanıcı'}) kendi verilerinden çıkarılmış istatistikler var. Bunlardan onu tanımana yarayacak kalıcı bir hafıza çıkar:
- people: hayatındaki önemli KİŞİLER (şirketleri, bankaları, bültenleri, otomatik gönderenleri ALMA). İlişkiyi ancak açıkça anlaşılıyorsa yaz, emin değilsen "muhtemelen …" de ya da boş bırak. Takvimde doğum günü varsa ekle.
- traits: rutinler ("Her salı 19:00'da spor yapıyor"), düzenli ödemeler ("Garanti kredi kartı kullanıyor"), ilgi alanları, yazışma üslubu ("Maillerinde kısa ve resmi yazıyor").
- loops: yaklaşan ve hatırlatılması faydalı önemli olaylar.
Kullanıcının zaten bilinen hafızası (bunları tekrar ekleme):\n${memoryContext('', true).slice(0, 2500)}\n${EXTRACT_FORMAT}`,
      [{ role: 'user', content: parts.join('\n\n') }], { quality: true });
    const n = applyExtraction(parseJSONLoose(raw), used.join('+'));
    used.forEach(k => M.mem.learned[k] = Date.now()); saveMem(); setState('idle');
    if (!silent || n.people + n.traits) await say(`Geçmişini inceledim. ${n.people} kişiyi ve ${n.traits} alışkanlık ya da özelliğini öğrendim${n.loops ? ', ' + n.loops + ' yaklaşan konuyu da not ettim' : ''}. Hepsini "Beni nasıl tanıyorsun" sayfasında görebilir, yanlış olanları silebilirsin.`);
    return n;
  } catch (e) { setState('idle'); if (!silent) await say(quotaMessage(e.message) || 'Geçmişini incelerken bir sorun oldu: ' + e.message.slice(0, 100)); }
}

/* ---- günü sindirme: sohbetlerden yeni bilgi, olay ve açık konu çıkarma ---- */
async function runDigest(force) {
  const since = M.mem.digestAt || 0;
  const msgs = M.history.filter(h => h.t > since && !/^\(/.test(h.c));
  if (!hasBrain() || (!force && msgs.filter(h => h.r === 'u').length < 3)) return;
  try {
    const convo = msgs.map(h => `${msgStamp(h.t)}${h.r === 'u' ? 'Kullanıcı' : 'Jarvis'}: ${h.c.slice(0, 400)}`).join('\n');
    const raw = await think(`${timeBlock()}\n\nSen Jarvis'in hafıza modülüsün. Aşağıdaki sohbetlerden kullanıcı hakkında KALICI değeri olan yeni bilgileri, hayatındaki kişileri, kayda değer olayları (episodes) ve ileride sorulması/hatırlatılması gereken açık konuları (loops) çıkar. Sonuçlanan açık konuları done_loops'a yaz. Sıradan komutları (müzik aç, saat kaç) KAYDETME. Zaten bilinenleri tekrar ekleme.\nBilinen hafıza:\n${memoryContext('', true).slice(0, 2500)}\n${EXTRACT_FORMAT}`,
      [{ role: 'user', content: convo }], {});
    applyExtraction(parseJSONLoose(raw), 'gece özeti');
    M.mem.digestAt = Date.now(); saveMem();
    if (force) addLog('sys', '◆ Günün sohbetleri hafızaya işlendi.');
  } catch (e) { console.warn('digest', e); if (force) addLog('sys', 'Sindirme yapılamadı: ' + e.message.slice(0, 120)); }
}

/* ---- "Jarvis beni nasıl tanıyor?" sayfası ---- */
function renderMemPage() {
  const box = $('#memBody'); if (!box || !$('#mempage')?.classList.contains('open')) { renderFacts(); return; }
  const mm = M.mem, del = (k, id) => `<button data-k="${k}" data-id="${id}">SİL</button>`;
  const sec = (t, html) => `<h4>${t}</h4>${html || '<div class="hint">Henüz yok.</div>'}`;
  const iv = Object.keys(mm.interview.answers).length;
  let h = `<div class="hint">${mm.traits.length} özellik · ${mm.people.length} kişi · ${mm.episodes.length} anı · ${mm.loops.filter(l => !l.done).length} açık konu. Tanışma röportajı: ${mm.interview.done ? 'tamamlandı' : iv ? iv + '/' + INTERVIEW.length : 'yapılmadı'}.${mm.digestAt ? ' Son sindirme: ' + new Date(mm.digestAt).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : ''}</div>`;
  if (M.profile.about) h += sec('ÖZET', `<div class="fact">${esc(M.profile.about)}</div>`);
  for (const [c, label] of Object.entries(TRAIT_CATS)) {
    const arr = mm.traits.filter(t => t.cat === c);
    if (arr.length) h += sec(label.toLocaleUpperCase('tr'), arr.map(t => `<div class="fact">◆ ${esc(t.text)} <small style="color:var(--dim)">${esc(t.src || '')}</small>${del('traits', t.id)}</div>`).join(''));
  }
  h += sec('HAYATINDAKİ İNSANLAR', mm.people.slice().sort((a, b) => a.name.localeCompare(b.name, 'tr')).map(p => `<div class="fact">◆ <b>${esc(p.name)}</b>${p.rel ? ' · ' + esc(p.rel) : ''}${p.birthday ? ' · 🎂 ' + esc(p.birthday) : ''}${p.notes ? ' <small style="color:var(--dim)">' + esc(p.notes) + '</small>' : ''}${del('people', p.id)}</div>`).join(''));
  const ht = habitText(); if (ht) h += sec('GÖZLEMLERİM', `<div class="fact">${esc(ht)}</div>`);
  h += sec('AÇIK KONULAR', mm.loops.filter(l => !l.done).map(l => `<div class="fact">◷ ${esc(l.text)}${l.due ? ' <small style="color:var(--a)">' + l.due + '</small>' : ''}${del('loops', l.id)}</div>`).join(''));
  h += sec('YAŞADIKLARIMIZ', mm.episodes.slice(-25).reverse().map(e => `<div class="fact"><small style="color:var(--dim)">${e.date}</small>&nbsp; ${esc(e.text)}${del('episodes', e.id)}</div>`).join(''));
  box.innerHTML = h;
  box.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => {
    const k = b.dataset.k; M.removed.push(b.dataset.id); M.mem[k] = M.mem[k].filter(x => x.id !== b.dataset.id); saveMem(); renderMemPage();
  });
  ['learnGmail', 'learnCal', 'learnWa'].forEach(k => { const el = $('#' + k); if (el) el.checked = S[k] !== false; });
  $('#memIv').textContent = mm.interview.done ? 'RÖPORTAJI TEKRARLA' : iv ? 'RÖPORTAJA DEVAM' : 'TANIŞMA RÖPORTAJI';
}
function renderFacts() {   // ayarlardaki kısa özet
  const box = $('#facts'); if (!box) return;
  const mm = M.mem;
  box.innerHTML = `<div class="hint">${mm.traits.length} özellik · ${mm.people.length} kişi · ${mm.episodes.length} anı · ${mm.loops.filter(l => !l.done).length} açık konu</div>
    <button class="btn p" id="openMem" style="margin-top:8px;width:100%">◆ JARVIS BENİ NASIL TANIYOR? →</button>`;
  $('#openMem').onclick = openMemPage;
}
function openMemPage() { $('#settings').classList.remove('open'); $('#mempage').classList.add('open'); renderMemPage(); }
function bindMemPage() {
  $('#memClose').onclick = () => $('#mempage').classList.remove('open');
  if ($('#pushBtn')) $('#pushBtn').onclick = () => { $('#settings').classList.remove('open'); pushSetup(); };
  $('#memIv').onclick = () => { if (M.mem.interview.done) M.mem.interview = { done: false, answers: {} }; startInterview(); };
  $('#memLearn').onclick = () => { $('#mempage').classList.remove('open'); learnFromHistory(false); };
  $('#memDigest').onclick = () => runDigest(true).then(renderMemPage);
  $('#memAdd').onclick = () => { const v = $('#memNew').value.trim(); if (v) { traitAdd(v, 'sen', 'elle'); $('#memNew').value = ''; } };
  ['learnGmail', 'learnCal', 'learnWa'].forEach(k => { const el = $('#' + k); if (el) el.onchange = () => { S[k] = el.checked; save('jarvis.settings', S); }; });
}

/* =========================================================
   MÜZİK — iPhone'da Kestirmeler üzerinden
   ========================================================= */
const SHORTCUTS = { sonraki: 'Jarvis Sonraki', onceki: 'Jarvis Önceki', oynat: 'Jarvis Oynat' };
function music(action) {
  if (ytActive()) return ytControl(action === 'oynat' ? 'toggle' : action === 'onceki' ? 'prev' : action === 'durdur' ? 'pause' : 'next');
  const name = SHORTCUTS[action === 'durdur' ? 'oynat' : action] || SHORTCUTS.sonraki;
  if (isIOS) {
    fx.ok();
    setTimeout(() => { location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent(name); }, 150);
  } else {
    toast('Müzik kontrolü iPhone/iPad\'de Kestirmeler ile çalışır. Kurulum rehberine bakın.');
  }
}


/* =========================================================
   YOUTUBE MÜZİK — arama: YouTube Data API · çalma: iPhone'da YouTube
   uygulaması (Premium ile arka planda), bilgisayarda Jarvis içi oynatıcı
   ========================================================= */
let ytQueue = [], ytIdx = 0, ytPlayer = null, ytIsPlaying = false, ytVol = 100, ytCur = null;
const ytMode = () => S.ytMode === 'app' || S.ytMode === 'embed' ? S.ytMode : (isIOS ? 'app' : 'embed');
const ytActive = () => ytMode() === 'embed' && !!ytPlayer && ytQueue.length > 0 && $('#yt').classList.contains('on');

async function ytApiGet(path, params) {
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  Object.entries({ ...params, key: S.ytKey }).forEach(([k, v]) => u.searchParams.set(k, v));
  return fetchJSON(u.toString(), {});
}
const ytItem = (id, sn, list) => ({ id, list, title: decodeHtml(sn.title), channel: decodeHtml(sn.channelTitle || sn.videoOwnerChannelTitle || ''), thumb: sn.thumbnails?.medium?.url || sn.thumbnails?.default?.url || '' });

async function ytFind(query, kind) {
  const embed = ytMode() === 'embed';
  if (kind === 'liste') {
    const pl = await ytApiGet('search', { part: 'snippet', type: 'playlist', maxResults: 5, q: query, regionCode: 'TR', relevanceLanguage: 'tr' });
    const p0 = pl.items?.[0];
    if (p0) {
      const listId = p0.id.playlistId;
      const it = await ytApiGet('playlistItems', { part: 'snippet', playlistId: listId, maxResults: 30 });
      const vids = (it.items || []).filter(x => x.snippet?.resourceId?.videoId && !/deleted|private/i.test(x.snippet.title))
        .map(x => ytItem(x.snippet.resourceId.videoId, x.snippet, listId));
      if (vids.length) { vids.listTitle = decodeHtml(p0.snippet.title); return vids; }
    }
  }
  const r = await ytApiGet('search', { part: 'snippet', type: 'video', videoCategoryId: 10, maxResults: kind === 'liste' ? 15 : 8, q: query, regionCode: 'TR', relevanceLanguage: 'tr', ...(embed ? { videoEmbeddable: 'true' } : {}) });
  return (r.items || []).map(x => ytItem(x.id.videoId, x.snippet));
}

async function playYouTube(query, kind = 'sarki') {
  query = (query || '').trim(); if (!query) return;
  const h = M.profile.hitap || 'efendim';
  if (!S.ytKey) {
    const url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query);
    if (isIOS) location.href = 'youtube://www.youtube.com/results?search_query=' + encodeURIComponent(query); else window.open(url, '_blank');
    return say(`YouTube'da aramayı açtım, ${h}. Şarkıyı doğrudan çalabilmem için ayarlara YouTube anahtarı eklemeniz gerekiyor.`);
  }
  setState('thinking', 'YOUTUBE ARANIYOR');
  let list;
  try { list = await ytFind(query, kind); }
  catch (e) {
    setState('idle');
    return say(/quota/i.test(e.message) ? `Bugünkü YouTube arama kotası doldu, ${h}. Yarın sıfırlanacak.` : 'YouTube araması yapılamadı: ' + e.message.slice(0, 120));
  }
  setState('idle');
  if (!list.length) return say(`YouTube'da bununla eşleşen bir şey bulamadım, ${h}.`);
  ytQueue = list; ytIdx = 0;
  addLog('sys', `▶ YOUTUBE: ${list.listTitle ? list.listTitle + ' (' + list.length + ' şarkı)' : list[0].title}`);
  pushHistory('j', `(YouTube'da çalınıyor: ${list[0].title} — ${list[0].channel})`);
  ytStart();
}

function ytStart() {
  const v = ytQueue[ytIdx]; if (!v) return;
  ytCur = v;
  const box = $('#yt');
  box.classList.add('on'); box.classList.toggle('embed', ytMode() === 'embed'); box.classList.toggle('app', ytMode() === 'app');
  $('#ytTitle').textContent = v.title; $('#ytCh').textContent = v.channel; $('#ytThumb').src = v.thumb;
  $('#ytPos').textContent = ytQueue.length > 1 ? `· ${ytIdx + 1}/${ytQueue.length}` : '';
  if (ytMode() === 'embed') ytEmbed(v); else ytOpenApp(v);
}

function ytOpenApp(v) {
  const q = `v=${v.id}${v.list ? '&list=' + v.list : ''}`;
  box_playing(false);
  // YouTube uygulaması (Premium hesabıyla arka planda çalar); yoksa web sürümü
  location.href = `youtube://www.youtube.com/watch?${q}`;
  setTimeout(() => { if (!document.hidden) window.open(`https://www.youtube.com/watch?${q}`, '_blank'); }, 1800);
}

function ytApiLoad() {
  return new Promise((res, rej) => {
    if (window.YT?.Player) return res();
    window.onYouTubeIframeAPIReady = res;
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.onerror = () => rej(new Error('YouTube oynatıcı yüklenemedi'));
    document.head.appendChild(s);
  });
}
async function ytEmbed(v) {
  try { await ytApiLoad(); } catch (e) { toast(e.message); return ytOpenApp(v); }
  if (ytPlayer?.loadVideoById) { ytPlayer.loadVideoById(v.id); return; }
  ytPlayer = new YT.Player('ytFrame', {
    videoId: v.id, host: 'https://www.youtube-nocookie.com',
    playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1 },
    events: {
      onReady: e => { e.target.setVolume(ytVol); e.target.playVideo(); },
      onStateChange: e => { box_playing(e.data === 1); if (e.data === 0) ytControl('next', true); },
      onError: () => { addLog('sys', 'Bu video Jarvis içinde çalınamıyor, sıradakine geçiyorum.'); ytControl('next', true); }
    }
  });
}
function box_playing(on) { ytIsPlaying = on; $('#yt').classList.toggle('playing', on); $('#ytTog').textContent = on ? '⏸' : '▶'; }

function ytControl(action, auto) {
  if (!ytQueue.length) return;
  if (action === 'next') { if (ytIdx < ytQueue.length - 1) { ytIdx++; ytStart(); } else if (!auto) toast('Sıradaki şarkı yok.'); else box_playing(false); return; }
  if (action === 'prev') { if (ytPlayer?.getCurrentTime && ytPlayer.getCurrentTime() > 8) ytPlayer.seekTo(0); else if (ytIdx > 0) { ytIdx--; ytStart(); } return; }
  if (action === 'open') { const v = ytQueue[ytIdx]; ytPlayer?.pauseVideo?.(); return ytOpenApp(v); }
  if (action === 'close') { ytPlayer?.stopVideo?.(); $('#yt').classList.remove('on'); box_playing(false); return; }
  if (!ytPlayer?.getPlayerState) return;
  if (action === 'pause' || (action === 'toggle' && ytIsPlaying)) ytPlayer.pauseVideo(); else ytPlayer.playVideo();
}
$$('#yt [data-yt]').forEach(b => b.onclick = () => ytControl(b.dataset.yt));

// Jarvis konuşurken müziğin sesini kıs
function ytDuck(on) {
  if (!ytPlayer?.setVolume || !ytIsPlaying) return;
  ytPlayer.setVolume(on ? Math.round(ytVol * .2) : ytVol);
}
function ytVolume(dir) {
  ytVol = Math.max(5, Math.min(100, ytVol + (dir === 'ac' ? 20 : -20)));
  ytPlayer?.setVolume?.(ytVol);
}



/* =========================================================
   BELGE / PDF — Jarvis konuyu başlıklı bir belge olarak yazar,
   PDF'e çevirir; iPhone'da Paylaş (Dosyalar'a kaydet / WhatsApp), PC'de indir
   ========================================================= */
function pdfIntent(t) {
  const s = t.toLocaleLowerCase('tr');
  return /pdf/.test(s) || /(belge|doküman|döküman|rapor|ders notu|not dosyası)\s*(olarak\s*)?(hazırla|yap|oluştur|çıkar|yaz|ver)/.test(s);
}
let pdfLib = null;
function loadPdfLib() {
  if (window.html2pdf) return Promise.resolve();
  if (pdfLib) return pdfLib;
  pdfLib = new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.2/dist/html2pdf.bundle.min.js';
    sc.onload = () => res(); sc.onerror = () => { pdfLib = null; rej(new Error('PDF kütüphanesi yüklenemedi')); };
    document.head.appendChild(sc);
  });
  return pdfLib;
}
// basit ve güvenli markdown → HTML (başlık, madde, numara, kalın, italik, alıntı)
function mdToHtml(md) {
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*(?!\s)(.+?)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>');
  const out = []; let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  md.replace(/\r/g, '').split('\n').forEach(line => {
    const l = line.trim();
    let m;
    if (!l) { close(); return; }
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) { close(); const n = Math.min(m[1].length, 3); out.push(`<h${n}>${inline(m[2])}</h${n}>`); return; }
    if ((m = l.match(/^[-*•]\s+(.*)$/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); return; }
    if ((m = l.match(/^\d+[.)]\s+(.*)$/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); return; }
    if ((m = l.match(/^>\s?(.*)$/))) { close(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); return; }
    close(); out.push(`<p>${inline(l)}</p>`);
  });
  close();
  return out.join('\n');
}
const DOC_CSS = `
.jdoc{width:720px;padding:8px 6px;color:#14202b;background:#fff;font-family:Georgia,'Times New Roman',serif;font-size:13.5px;line-height:1.62}
.jdoc .hd{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #0b8fa3;padding-bottom:8px;margin-bottom:18px;font-family:Arial,sans-serif}
.jdoc .hd b{letter-spacing:.35em;color:#0b8fa3;font-size:12px}.jdoc .hd span{font-size:10.5px;color:#6b7c88}
.jdoc h1{font-family:Arial,sans-serif;font-size:25px;line-height:1.25;margin:0 0 14px;color:#0a2533}
.jdoc h2{font-family:Arial,sans-serif;font-size:17px;margin:20px 0 7px;color:#0b6f80;border-left:4px solid #0b8fa3;padding-left:9px}
.jdoc h3{font-family:Arial,sans-serif;font-size:14.5px;margin:14px 0 5px;color:#163646}
.jdoc p{margin:0 0 9px;text-align:justify}.jdoc ul,.jdoc ol{margin:0 0 10px 22px;padding:0}.jdoc li{margin:0 0 4px}
.jdoc blockquote{margin:8px 0 10px;padding:7px 12px;border-left:3px solid #c8d6de;background:#f3f7f9;color:#33495a;font-style:italic}
.jdoc .ft{margin-top:22px;border-top:1px solid #d5e0e6;padding-top:6px;font-family:Arial,sans-serif;font-size:9.5px;color:#8798a4}
.jdoc h1,.jdoc h2,.jdoc h3{page-break-after:avoid;break-after:avoid;letter-spacing:normal;text-transform:none;text-shadow:none;display:block}.jdoc li,.jdoc blockquote{page-break-inside:avoid;break-inside:avoid}`;

function docHtml(md) {
  let body = mdToHtml(md);
  if (!/<h1>/.test(body)) body = `<h1>${esc(lastDoc.title)}</h1>` + body;
  return `<div class="jdoc"><div class="hd"><b>J.A.R.V.I.S</b><span>${esc(longDate(new Date()))} · ${esc(M.profile.name || '')}</span></div>${body}
    <div class="ft">Bu belge Jarvis tarafından yapay zeka ile hazırlanmıştır; önemli bilgileri bir kaynaktan doğrulayınız.</div></div>`;
}

let lastDoc = { title: '', md: '', blob: null, file: '' };
const fileSafe = t => (t || 'Jarvis belgesi').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);

async function makePdf(title, brief, userText) {
  const h = M.profile.hitap || 'efendim';
  if (!hasBrain()) return say(`Belge yazabilmem için ayarlara bir yapay zeka anahtarı eklemeniz gerekiyor, ${h}.`);
  setState('thinking', 'BELGE YAZILIYOR');
  const recent = M.history.slice(-8).map(x => ({ role: x.r === 'u' ? 'user' : 'assistant', content: x.c }));
  const sys = `${timeBlock()}

Sen JARVIS'sin ve ${M.profile.name || 'kullanıcı'} için Türkçe, düzgün, bilgilendirici bir BELGE yazıyorsun. Bu belge PDF olacak, sesli okunmayacak.
${title ? 'Belge başlığı: ' + title : 'Başlığı konuşmadan çıkar.'}
${brief ? 'Kapsam: ' + brief : 'Kapsam: kullanıcının son isteği; "bunu/bunları PDF yap" diyorsa son konuşulan konu.'}
BİÇİM (sadece bu işaretleri kullan): ilk satır "# Başlık"; bölümler "## "; alt bölümler "### "; maddeler "- "; numaralı liste "1. "; önemli terimler **kalın**; alıntı "> ".
İÇERİK: kısa bir giriş, konuya uygun 3-7 ana bölüm, gerekirse karşılaştırma ya da önemli kavramlar listesi, kısa bir sonuç. 700-1500 kelime. Doğru ve dengeli ol; tartışmalı konularda farklı görüşleri adil yansıt. Emin olmadığın tarih, rakam ya da alıntıyı uydurma; uydurma kaynak listesi ekleme.
Sadece belgenin kendisini yaz; öncesine ya da sonrasına açıklama, [[ ]] komutu veya kod bloğu ekleme.`;
  let md;
  try { md = await think(sys, [...recent, { role: 'user', content: msgStamp(Date.now()) + (userText || title || 'Bu konuyu PDF yap') }], { quality: true }); }
  catch (e) { setState('idle'); return say(quotaMessage(e.message) || 'Belgeyi yazarken bir sorun oldu: ' + e.message.slice(0, 120)); }
  md = md.replace(/^```(?:markdown|md)?\s*|```\s*$/g, '').replace(/\[\[[^\]]*\]\]/g, '').trim();
  await finishPdf(md, title);
}
async function finishPdf(md, title) {
  const h = M.profile.hitap || 'efendim';
  const t1 = (md.match(/^#\s+(.+)$/m) || [])[1] || title || 'Jarvis belgesi';
  lastDoc = { title: t1.replace(/\*\*/g, ''), md, blob: null, file: fileSafe(t1.replace(/\*\*/g, '')) + '.pdf' };
  setState('thinking', 'PDF OLUŞTURULUYOR');
  showDoc();
  try {
    await loadPdfLib();
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:fixed;left:-10000px;top:0;background:#fff';
    wrap.innerHTML = `<style>${DOC_CSS}</style>` + docHtml(md);
    document.body.appendChild(wrap);
    lastDoc.blob = await html2pdf().set({
      margin: [12, 12, 14, 12], filename: lastDoc.file,
      image: { type: 'jpeg', quality: 0.95 }, html2canvas: { scale: 2, backgroundColor: '#ffffff', useCORS: true },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css', 'legacy'], avoid: ['h1', 'h2', 'h3', 'li', 'blockquote'] }
    }).from(wrap.querySelector('.jdoc')).outputPdf('blob');
    wrap.remove();
  } catch (e) {
    console.warn('pdf', e);
    addLog('sys', 'PDF dosyası oluşturulamadı (' + e.message + '); YAZDIR düğmesiyle PDF olarak kaydedebilirsiniz.');
  }
  showDoc();
  setState('idle');
  pushHistory('j', `(PDF belge hazırlandı: "${lastDoc.title}")`);
  await say(`"${lastDoc.title}" belgesi hazır, ${h}. ${isIOS ? 'Paylaş düğmesiyle Dosyalar\'a kaydedebilir ya da gönderebilirsiniz.' : 'İndir düğmesiyle bilgisayarınıza kaydedebilirsiniz.'}`);
}

function showDoc() {
  const ov = $('#docv');
  $('#docTitle').textContent = lastDoc.title || 'Belge';
  $('#docBody').innerHTML = `<style>${DOC_CSS}.jdoc{width:auto;max-width:720px;margin:0 auto}</style>` + (lastDoc.md ? docHtml(lastDoc.md) : '');
  const ready = !!lastDoc.blob;
  $('#docState').textContent = ready ? `PDF HAZIR · ${(lastDoc.blob.size / 1024).toFixed(0)} KB` : (lastDoc.md ? 'PDF OLUŞTURULUYOR…' : '');
  $('#docShare').disabled = !ready; $('#docDl').disabled = !ready;
  ov.classList.add('open');
}
async function shareDoc() {
  if (!lastDoc.blob) return;
  const file = new File([lastDoc.blob], lastDoc.file, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: lastDoc.title }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  downloadDoc();
}
function downloadDoc() {
  if (!lastDoc.blob) return;
  const url = URL.createObjectURL(lastDoc.blob);
  const a = document.createElement('a'); a.href = url; a.download = lastDoc.file; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function printDoc() {
  const w = window.open('', '_blank');
  if (!w) return toast('Açılır pencere engellendi.');
  w.document.write(`<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>${esc(lastDoc.title)}</title><style>${DOC_CSS}body{margin:0}.jdoc{width:auto}@page{size:A4;margin:14mm}</style></head><body>${docHtml(lastDoc.md)}</body></html>`);
  w.document.close(); setTimeout(() => w.print(), 400);
}
$('#docShare').onclick = shareDoc;
$('#docDl').onclick = downloadDoc;
$('#docPrint').onclick = printDoc;
$('#docClose').onclick = () => $('#docv').classList.remove('open');

/* =========================================================
   GÖREN JARVIS — kamera, belge tarama, bilgisayar ekranı (Gemini görüntü anlama)
   ========================================================= */
function shrinkImage(file, max = 1400) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      res({ b64: c.toDataURL('image/jpeg', 0.82).split(',')[1], mime: 'image/jpeg' });
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Fotoğraf okunamadı')); };
    img.src = url;
  });
}
async function callGeminiVision(sys, question, b64, mime, quality = true) {
  if (!S.geminiKey) throw new Error('Görme için Gemini anahtarı gerekiyor');
  let last = null;
  for (const m of gemOrder(quality).slice(0, 5)) {
    try {
      const j = await fetchJSON(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': S.geminiKey },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text: question }, { inline_data: { mime_type: mime, data: b64 } }] }], generationConfig: { temperature: .4, maxOutputTokens: 4096 } })
      }, 60000);
      const t = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
      if (t) { geminiLast = m; return t; }
      last = new Error('boş cevap');
    } catch (e) {
      last = e;
      if (/^429/.test(e.message)) { gemMark(m, /minute/i.test(e.message) ? 65e3 : msToQuotaReset()); continue; }
      if (MODEL_GONE.test(e.message)) { gemMark(m, 7 * 864e5); continue; }
      throw e;
    }
  }
  throw last || new Error('Gemini kotası doldu');
}
const scanIntent = t => /(tara|pdf|belge(ye|yi)? (çevir|yap)|dijital|metne çevir)/i.test(t || '');
async function visionAsk(b64, mime, question, source) {
  const h = M.profile.hitap || 'efendim';
  habitAct('gorme');
  addLog('u', `(${source === 'ekran' ? '🖥 ekran' : '📷 fotoğraf'}) ${question}`);
  pushHistory('u', `(${source === 'ekran' ? 'bilgisayar ekranı' : 'fotoğraf'} gösterdi) ${question}`);
  setState('thinking', source === 'ekran' ? 'EKRANA BAKIYORUM' : 'GÖRÜNTÜYÜ İNCELİYORUM');
  try {
    if (source !== 'ekran' && scanIntent(question)) {
      const md = await callGeminiVision(`${timeBlock()}\nSen bir belge tarayıcısısın. Fotoğraftaki belgeyi eksiksiz ve doğru şekilde metne dök; düzenini koru. Biçim: ilk satır "# Belge başlığı", bölümler "## ", maddeler "- ", tablolar varsa satır satır "Alan: değer". Okunamayan yerlere [okunamadı] yaz. Sadece belgenin içeriğini yaz.`, question, b64, mime, true);
      setState('idle');
      await say('Belgeyi okudum, PDF\'e çeviriyorum.');
      return finishPdf(md.replace(/^```(?:markdown|md)?\s*|```\s*$/g, '').trim(), 'Taranan belge');
    }
    const sys = systemPrompt(question, true) + `\n\nKULLANICI SANA ${source === 'ekran' ? 'BİLGİSAYAR EKRANININ GÖRÜNTÜSÜNÜ' : 'BİR FOTOĞRAF'} GÖSTERDİ. Sorusunu görüntüye bakarak cevapla. Metin, tutar, tarih, son ödeme günü, hata mesajı gibi önemli ayrıntıları doğru oku ve söyle; emin değilsen belirt. Kısa ve sesli okunacak şekilde konuş (en fazla 6 cümle). Görüntüde fatura, randevu ya da son tarih varsa ve kullanıcı isterse [[GOREV_EKLE]] kullanabilirsin. Kişileri yüzlerinden tanımaya çalışma.`;
    const raw = await callGeminiVision(sys, question, b64, mime, true);
    const reply = await runActions(raw);
    setState('idle'); addLog('j', reply); pushHistory('j', reply);
    const jobs = pending; pending = []; await speak(reply);
    for (const j of jobs) { try { await j(); } catch (e) { addLog('sys', 'HATA: ' + e.message); } }
  } catch (e) {
    setState('idle');
    await say(quotaMessage(e.message) || (/Gemini anahtarı/.test(e.message) ? `Görebilmem için ayarlara bir Gemini anahtarı girmen gerekiyor, ${h}.` : 'Görüntüyü incelerken bir sorun oldu: ' + e.message.slice(0, 120)));
  }
}
function bindCamera() {
  const btn = $('#cam'), inp = $('#camIn'); if (!btn || !inp) return;
  btn.onclick = () => inp.click();
  inp.onchange = async () => {
    const f = inp.files?.[0]; inp.value = ''; if (!f) return;
    const q = $('#txt').value.trim() || 'Bu fotoğrafta ne görüyorsun? Önemli bir bilgi (tutar, tarih, son ödeme günü, uyarı) varsa söyle.';
    $('#txt').value = '';
    try { const im = await shrinkImage(f); await visionAsk(im.b64, im.mime, q, 'kamera'); }
    catch (e) { toast(e.message); }
  };
}
async function screenLook(question) {
  const h = M.profile.hitap || 'efendim';
  await readAgentStatus().catch(() => {});
  if (!agentOnline()) return say(`Bilgisayarına ulaşamıyorum, ${h}. PC ajanı kapalı ya da bilgisayar uykuda olabilir.`);
  setState('thinking', 'EKRAN GÖRÜNTÜSÜ ALINIYOR');
  try {
    const r = await agentCmd('pc', { action: 'ekran' }, 45000);
    if (!r.image) throw new Error('görüntü gelmedi');
    await visionAsk(r.image, r.mime || 'image/jpeg', question || 'Ekranımda ne var? Önemli bir şey ya da hata varsa açıkla.', 'ekran');
  } catch (e) { setState('idle'); await say('Ekran görüntüsünü alamadım: ' + e.message.slice(0, 120)); }
}

/* =========================================================
   BİLGİSAYAR KONTROLÜ — PC ajanı üzerinden (kapatma/yeniden başlatma onay ister)
   ========================================================= */
let pendingConfirm = null;
const PC_NAMES = { kilitle: 'kilitle', uyku: 'uyku', kapat: 'kapat', yeniden_baslat: 'yeniden_baslat', iptal: 'iptal', ses: 'ses', ac: 'ac', ekran: 'ekran' };
async function pcCmd(action, arg = '', confirmed = false) {
  const h = M.profile.hitap || 'efendim';
  action = PC_NAMES[(action || '').toLowerCase().replace('ç', 'c').replace('ı', 'i').replace(' ', '_')] || action;
  if (action === 'ekran') return screenLook(arg);
  if ((action === 'kapat' || action === 'yeniden_baslat') && !confirmed) {
    pendingConfirm = { action, arg, exp: Date.now() + 30000 };
    return say(`Bilgisayarı ${action === 'kapat' ? 'kapatmamı' : 'yeniden başlatmamı'} istediğinden emin misin, ${h}? Açık işlerin kaybolabilir. "Evet" dersen 60 saniye sonra ${action === 'kapat' ? 'kapanır' : 'yeniden başlar'}.`);
  }
  await readAgentStatus().catch(() => {});
  if (!agentOnline()) return say(`Bilgisayarına ulaşamıyorum, ${h}. PC ajanı kapalı ya da bilgisayar uykuda olabilir.`);
  setState('thinking', 'BİLGİSAYARA KOMUT');
  try { const r = await agentCmd('pc', { action, arg }, 30000); setState('idle'); fx.ok(); await say(r.message || 'Tamam.'); }
  catch (e) { setState('idle'); await say(e.message === 'zaman aşımı' ? 'Bilgisayardan cevap gelmedi.' : 'Yapamadım: ' + e.message.slice(0, 120)); }
}
function pcIntent(t) {
  const s = trN(t);
  if (!/bilgisayar|pc|laptop|ekran|kapatmayı|kapanmayı/.test(s) && !/^(excel|word|chrome|spotify|not defteri|hesap makinesi)/.test(s)) return null;
  if (/(kapatma(yı)?|kapanma(yı)?) iptal|iptal et/.test(s)) return { action: 'iptal' };
  if (/ekran(ım|ımı|ıma|ımdaki|da|daki)? ?(bak|gör|ne var|oku|açıkla|incele)|ekranımdaki/.test(s)) return { action: 'ekran', arg: t };
  if (/kilitle/.test(s)) return { action: 'kilitle' };
  if (/uyku|uyut/.test(s)) return { action: 'uyku' };
  if (/yeniden başlat|restart/.test(s)) return { action: 'yeniden_baslat' };
  if (/bilgisayar(ı)? kapat|pc(yi)? kapat/.test(s)) return { action: 'kapat' };
  const vol = s.match(/ses(i|ini)? (yüzde )?(\d{1,3})/); if (vol && /bilgisayar/.test(s)) return { action: 'ses', arg: vol[3] };
  if (/bilgisayar(ın)? ses(i|ini)? (kapat|kıs)/.test(s)) return { action: 'ses', arg: /kapat/.test(s) ? 'kapat' : 'azalt' };
  if (/bilgisayar(ın)? ses(i|ini)? (aç|artır|yükselt)/.test(s)) return { action: 'ses', arg: 'artır' };
  const op = t.match(/bilgisayar(?:da|dan)?\s+(.+?)['’]?(?:yı|yi|yu|yü|ı|i|u|ü)?\s+aç/i); if (op) return { action: 'ac', arg: op[1].trim() };
  return null;
}

/* =========================================================
   PROTOKOLLER — tek cümleyle bir dizi iş
   ========================================================= */
function protocolIntent(t) {
  const s = trN(t);
  if (/iyi geceler|gece protokol|yatıyorum|uyumaya gidiyorum/.test(s)) return 'gece';
  if (/odak (protokol|modu)|çalışma (protokol|modu)|odaklanmam lazım|konsantre/.test(s)) return 'odak';
  if (/(evden |dışarı |yola )çıkıyorum|çıkış protokol/.test(s)) return 'cikis';
  if (/eve geldim|evdeyim artık|eve vardım/.test(s)) return 'eve';
  if (/parti (protokol|modu|zamanı)/.test(s)) return 'parti';
  if (/^günaydın( jarvis)?$|güne başla|sabah protokol/.test(s)) return 'sabah';
  return null;
}
let focusTimer = null;
async function runProtocol(k) {
  const h = M.profile.hitap || M.profile.name || 'efendim';
  habitAct('protokol');
  if (k === 'sabah') { M.mem.briefedOn = ''; if (!(await morningBrief())) await say(briefingText()); return; }
  if (k === 'gece') {
    const tom = new Date(); tom.setDate(tom.getDate() + 1);
    const ev = events.filter(e => e.start.toDateString() === tom.toDateString() && !e.allDay).sort((a, b) => a.start - b.start);
    const due = tasks.filter(t => t.due === ymd(tom)).map(t => t.title);
    const bd = upcomingBirthdays(1).filter(b => b.left === 1).map(b => b.p.name);
    const parts = [`İyi geceler ${h}.`];
    if (ev.length) parts.push(`Yarın ilk işin saat ${clock(ev[0].start)}'da ${ev[0].title}${ev.length > 1 ? `, toplam ${ev.length} etkinliğin var` : ''}.`);
    else parts.push('Yarın takviminde bir etkinlik görünmüyor.');
    if (due.length) parts.push(`Yarın sonu gelen işler: ${due.join(', ')}.`);
    if (bd.length) parts.push(`Unutma, yarın ${bd.join(' ve ')} için doğum günü.`);
    if (ytActive()) ytControl('pause');
    let pcMsg = '';
    if (agentOnline()) { try { await agentCmd('pc', { action: 'kilitle' }, 20000); pcMsg = ' Bilgisayarını da kilitledim.'; } catch { } }
    parts.push((pcMsg || '') + ' İyi uykular.');
    return say(parts.join(' ').replace(/\s+/g, ' '));
  }
  if (k === 'odak') {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(async () => {
      fx.ok(); toast('⏱ 50 dakika doldu: 10 dakika mola!', 8000);
      try { const reg = await navigator.serviceWorker?.ready; reg?.showNotification('⏱ Mola zamanı', { body: '50 dakika odaklandın. 10 dakika mola ver, su iç.', icon: 'icon-192.png', tag: 'odak' }); } catch { }
      say(`50 dakika doldu, ${h}. On dakika mola ver; su içmeyi unutma.`);
    }, 50 * 60e3);
    await say(`Odak protokolü başladı, ${h}. 50 dakika sonra mola için haber vereceğim. Sakin bir çalışma müziği açıyorum.`);
    return playYouTube('lofi çalışma müziği odaklanma', 'liste');
  }
  if (k === 'cikis') {
    const now = new Date(), next = events.filter(e => !e.allDay && e.start > now).sort((a, b) => a.start - b.start)[0];
    const parts = [];
    if (weather) {
      parts.push(`Dışarıda ${weather.temp} derece${weather.feels !== weather.temp ? ', hissedilen ' + weather.feels : ''}.`);
      if (weather.rainFrom !== undefined) parts.push(`Saat ${weather.rainFrom} civarı yağmur bekleniyor; şemsiyeni al.`);
      else if (weather.temp <= 8) parts.push('Hava soğuk, kalın bir şeyler giy.');
    }
    if (next) parts.push(`Sıradaki etkinliğin saat ${clock(next.start)}'da ${next.title}${next.loc ? ', ' + next.loc : ''}.`);
    const loops = M.mem.loops.filter(l => !l.done && l.due && l.due <= ymd(now)).map(l => l.text);
    if (loops.length) parts.push('Aklında olsun: ' + loops.slice(0, 2).join('; ') + '.');
    return say((parts.join(' ') || 'Her şey yolunda görünüyor.') + ` İyi yolculuklar, ${h}.`);
  }
  if (k === 'eve') {
    const ww = waGroups().filter(x => x.waiting).map(x => x.sender);
    const parts = [`Hoş geldin ${h}.`];
    if (ww.length) parts.push(`WhatsApp'ta ${ww.slice(0, 3).join(', ')} cevap bekliyor.`);
    if (mails.length) parts.push(`${mails.length} okunmamış önemli mailin var.`);
    const due = tasks.filter(t => t.due && t.due <= ymd(new Date())).map(t => t.title);
    if (due.length) parts.push(`Bugün kalan işler: ${due.slice(0, 3).join(', ')}.`);
    if (parts.length === 1) parts.push('Bekleyen bir şey yok; dinlenebilirsin.');
    return say(parts.join(' '));
  }
  if (k === 'parti') {
    if (agentOnline() && !isIOS) agentCmd('pc', { action: 'ses', arg: '80' }, 20000).catch(() => { });
    await say(`Parti protokolü devrede, ${h}. Komşulardan şikâyet gelirse benden bilmesinler.`);
    return playYouTube('türkçe parti şarkıları karışık', 'liste');
  }
}

/* =========================================================
   MAİL TASLAĞI — senin üslubunla yazar, Gmail'de TASLAK oluşturur, ASLA göndermez
   ========================================================= */
async function resolveRecipient(who) {
  if (/@/.test(who)) return who.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] || who;
  const name = who.trim(); if (!name) return '';
  try {
    const q = encodeURIComponent(`from:"${name}" OR to:"${name}"`);
    const l = await gfetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=6`);
    for (const m of l.messages || []) {
      const j = await gfetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To`);
      for (const hd of j.payload?.headers || []) for (const a of addrName(hd.value)) if (trN(a.n).includes(trN(name).split(' ')[0]) && /@/.test(a.e)) return a.e;
    }
  } catch { }
  return '';
}
function b64utf8(str) { return btoa(unescape(encodeURIComponent(str))); }
async function mailDraft(who, subject, brief, userText) {
  const h = M.profile.hitap || 'efendim';
  if (!token) return say(`Taslak hazırlamam için Google hesabını bağlaman gerekiyor, ${h}.`);
  setState('thinking', 'TASLAK YAZILIYOR');
  try {
    const to = await resolveRecipient(who || '');
    const style = M.mem.traits.filter(t => /mail|üslup|yaz/i.test(t.text)).map(t => t.text).join('; ');
    const body = (await think(`${timeBlock()}\n\nSen ${M.profile.name || 'kullanıcı'} adına bir e-posta TASLAĞI yazıyorsun; mail gönderilmeyecek, kullanıcı kontrol edip kendisi gönderecek.\nAlıcı: ${who || '(belirtilmedi)'}. Konu: ${subject || '(uygun bir konu)'}.\nKullanıcının üslubu: ${style || 'nazik, açık ve öz'}.\nSadece mailin metnini yaz: uygun bir selamlama, kısa ve net gövde, kapanış ve "${M.profile.name || ''}" imzası. Başka açıklama, konu satırı ya da [[ ]] komutu yazma.`,
      [{ role: 'user', content: (userText || '') + '\nYazılacaklar: ' + (brief || userText || '') }], { quality: true })).replace(/\[\[[^\]]*\]\]/g, '').trim();
    const subj = subject || (await think('Bu mail için 3-7 kelimelik bir konu satırı yaz. Sadece konu satırını yaz.', [{ role: 'user', content: body }], {})).replace(/^konu:\s*/i, '').replace(/["*]/g, '').trim().slice(0, 90);
    const raw = [to ? `To: ${to}` : '', `Subject: =?UTF-8?B?${b64utf8(subj)}?=`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64utf8(body)].filter((x, i) => x || i > 3).join('\r\n');
    await gfetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { raw: b64utf8(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') } }) });
    setState('idle');
    const el = document.createElement('div'); el.className = 'msg sys';
    el.innerHTML = `✉ TASLAK${to ? ' → ' + esc(to) : ''}: <b>${esc(subj)}</b><br><span style="white-space:pre-wrap;text-align:left;display:block;color:var(--txt);font-family:Rajdhani;letter-spacing:0;font-size:14px">${esc(body)}</span><a href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noopener" style="color:var(--a)">GMAIL TASLAKLARINDA AÇ ↗</a>`;
    $('#log').appendChild(el); $('#log').scrollTop = 1e9;
    habitAct('mail');
    await say(`Taslağı hazırladım${to ? '' : ', ama alıcının adresini bulamadım; Gmail\'de eklemen gerekiyor'}. Konu: ${subj}. Gmail'deki Taslaklar klasöründe; kontrol edip kendin gönderebilirsin, ${h}.`);
  } catch (e) {
    setState('idle');
    if (/insufficient|scope|403/i.test(e.message)) { S.scopeVer = 1; save('jarvis.settings', S); return say('Taslak oluşturma izni için sağ üstteki güç düğmesiyle Google\'a bir kez yeniden bağlanman gerekiyor.'); }
    await say(quotaMessage(e.message) || 'Taslağı oluştururken bir sorun oldu: ' + e.message.slice(0, 120));
  }
}

/* =========================================================
   HAFTALIK RAPOR — bulut beyin pazar akşamı hazırlar; istenince hemen de çıkarılır
   ========================================================= */
async function weeklyReport() {
  const h = M.profile.hitap || 'efendim';
  try {
    const { data } = await appReadByName('jarvis-reports.json');
    const last = data?.weekly?.slice(-1)[0];
    if (last && (Date.now() - new Date(last.date)) < 6 * 864e5) return say(last.text);
  } catch { }
  if (!hasBrain()) return say('Rapor için bir yapay zeka anahtarı gerekiyor.');
  setState('thinking', 'HAFTALIK RAPOR');
  const facts = [];
  try {
    const a = new Date(Date.now() - 7 * 864e5).toISOString(), b = new Date(Date.now() + 7 * 864e5).toISOString();
    const j = await gfetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=60&timeMin=${a}&timeMax=${b}&fields=items(summary,start)`);
    const now = new Date(), its = j.items || [];
    facts.push('Bu hafta: ' + its.filter(e => new Date(e.start.dateTime || e.start.date) <= now).map(e => e.summary).join(', '));
    facts.push('Gelecek hafta: ' + its.filter(e => new Date(e.start.dateTime || e.start.date) > now).map(e => `${(e.start.dateTime || e.start.date).slice(5, 10)} ${e.summary}`).join(', '));
  } catch { }
  facts.push('Açık görevler: ' + tasks.map(t => t.title).join(', '));
  facts.push('Bu hafta yaşananlar: ' + M.mem.episodes.filter(e => e.date >= ymd(new Date(Date.now() - 7 * 864e5))).map(e => e.text).join('; '));
  facts.push('Açık konular: ' + M.mem.loops.filter(l => !l.done).map(l => l.text).join('; '));
  try {
    const out = await think(c => systemPrompt('haftalık değerlendirme', c) + '\n\nKullanıcıya bu haftanın kısa bir DEĞERLENDİRMESİNİ yap: neler oldu, neler bekliyor, gelecek haftanın önemli noktaları ve varsa nazik bir öneri. 6-8 cümle, sesli okunacak.', [{ role: 'user', content: facts.join('\n') }], { quality: true });
    setState('idle'); await say((await runActions(out)) || out);
  } catch (e) { setState('idle'); await say(quotaMessage(e.message) || 'Raporu hazırlayamadım.'); }
}

/* =========================================================
   İNTERNETTE ARAMA — Tavily (ücretsiz 1000/ay) › PC ajanı üzerinden Tavily
   › Vikipedi › "Google'da aç" düğmesi
   ========================================================= */
function searchIntent(t) {
  const s = t.toLocaleLowerCase('tr');
  if (/araştır/.test(s)) return true;                                     // "araştır", "araştırır mısın"
  const where = /(google|internet|web(?!cam)|online|çevrimiçi)/.test(s);   // "annemi ara" telefon etmek demek; tek başına arama sayılmaz
  return where && /(^|\s)(ara|arar|arasana|bak|bakar|baksana|bul|bulur|sorgula)(\s|$|[.!?,]|\s?(mısın|misin|bakalım))/.test(s);
}
function searchQuery(t) {
  let q = t.replace(/(^|\s)(jarvis|lütfen|bana|bir|google'?(da|dan|la|a)?|internette|internetten|internete|webde|ara|arar|arasana|mısın|misin|araştır|araştırır|araştırsana|bak|bakar|baksana|bakalım|bakabilir|hakkında|sorgula)(?=\s|$|[.!?,])/giu, ' ')
    .replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!q || /^(bunu|şunu|onu|bunları|şunları)$/i.test(q)) {           // "bunu araştır" → önceki sorunu ara
    const prev = M.history.filter(h => h.r === 'u').slice(-2, -1)[0];
    q = prev ? prev.c : t;
  }
  return q;
}

async function tavilySearch(q) {
  const body = { query: q, search_depth: 'basic', max_results: 5, include_answer: true, topic: 'general' };
  try {
    const j = await fetchJSON('https://api.tavily.com/search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.tavilyKey }, body: JSON.stringify(body) }, 20000);
    return { answer: j.answer || '', results: (j.results || []).map(r => ({ title: r.title, url: r.url, text: (r.content || '').slice(0, 700) })), via: 'Tavily' };
  } catch (e) {
    // tarayıcı engellediyse (CORS / ağ) aramayı PC ajanı yapsın
    if (e instanceof TypeError && agentOnline()) {
      const r = await agentCmd('websearch', { query: q, key: S.tavilyKey }, 30000);
      return { answer: r.answer || '', results: r.results || [], via: 'Tavily (PC)' };
    }
    throw e;
  }
}
async function wikiSearch(q) {
  const s = await fetchJSON(`https://tr.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=3&format=json&origin=*`, {}, 12000);
  const hits = s.query?.search || [];
  const out = [];
  for (const h of hits.slice(0, 2)) {
    try {
      const p = await fetchJSON(`https://tr.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(h.title.replace(/ /g, '_'))}`, {}, 12000);
      if (p.extract) out.push({ title: p.title, url: p.content_urls?.desktop?.page || '', text: p.extract.slice(0, 900) });
    } catch {}
  }
  return { answer: '', results: out, via: 'Vikipedi' };
}

async function webSearch(q) {
  const errs = [];
  if (S.tavilyKey) { try { const r = await tavilySearch(q); if (r.results.length || r.answer) return r; } catch (e) { errs.push('Tavily: ' + e.message); } }
  try { const r = await wikiSearch(q); if (r.results.length) return r; } catch (e) { errs.push('Vikipedi: ' + e.message); }
  if (errs.length) console.warn('arama', errs);
  return { answer: '', results: [], via: '', errs };
}

function addSources(res, q) {
  const el = document.createElement('div'); el.className = 'msg sys';
  const g = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  el.innerHTML = '🔎 ' + (res.results.length ? `${esc(res.via)}: ` + res.results.slice(0, 3).map(r => {
    let host = ''; try { host = new URL(r.url).hostname.replace(/^www\./, ''); } catch {}
    return `<a href="${esc(r.url)}" target="_blank" rel="noopener" style="color:var(--c2)">${esc(host || r.title)}</a>`;
  }).join(' · ') + ' · ' : '') + `<a href="${esc(g)}" target="_blank" rel="noopener" style="color:var(--a)">GOOGLE'DA AÇ ↗</a>`;
  const log = $('#log'); log.appendChild(el); log.scrollTop = log.scrollHeight;
}

async function webAnswer(q, userText) {
  q = (q || '').trim(); if (!q) return;
  const h = M.profile.hitap || 'efendim';
  setState('thinking', 'İNTERNETTE ARANIYOR');
  const res = await webSearch(q);
  addSources(res, q);
  if (!res.results.length && !res.answer) {
    setState('idle');
    return say(S.tavilyKey ? `İnternette buna dair bir sonuç bulamadım, ${h}. Google'da açmak için ekrandaki bağlantıya dokunabilirsiniz.`
      : `Bunu internette aramam için ayarlara ücretsiz bir Tavily anahtarı eklemeniz gerekiyor, ${h}. Şimdilik ekrandaki bağlantıyla Google'da açabilirsiniz.`);
  }
  const ctx = (res.answer ? `Hızlı özet: ${res.answer}\n` : '') + res.results.map((r, i) => `[${i + 1}] ${r.title} (${r.url})\n${r.text}`).join('\n\n');
  if (!hasBrain()) { setState('idle'); return say(res.answer || res.results[0].text.split(/(?<=[.!?])\s/).slice(0, 2).join(' ')); }
  const sysExtra = `

İNTERNET ARAMA SONUÇLARI (${res.via}, sorgu: "${q}", ${longDate(new Date())} ${clock(new Date())} itibarıyla):
${ctx}

Kullanıcının sorusunu SADECE bu sonuçlara dayanarak, sesli okunacak şekilde 1-4 kısa cümleyle cevapla. Sayıları ve tarihleri sonuçlardaki gibi ver. Sonuçlar çelişiyorsa ya da cevap içlerinde yoksa bunu açıkça söyle, uydurma. Siyasi konularda tarafsız kal. Kaynağı kısaca an ("… sitesine göre"). Bu cevapta hiçbir [[ ]] komutu kullanma.`;
  const sys = c => systemPrompt(userText, true) + sysExtra;
  try {
    const out = (await think(sys, [{ role: 'user', content: msgStamp(Date.now()) + (userText || q) }])).replace(/\[\[[^\]]*\]\]/g, '').replace(/[*#_`>]/g, '').trim();
    setState('idle'); await say(out);
  } catch (e) { setState('idle'); await say(res.answer || 'Sonuçları özetlerken bir sorun oldu; ekrandaki kaynaklara bakabilirsiniz.'); }
}

/* =========================================================
   GOOGLE — giriş, Gmail, Tasks, Drive senkron
   ========================================================= */
const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/calendar.readonly';
const SCOPE_VER = 3; // izin listesi değişince yeniden onay istenir
let tokenClient = null;

(function restoreToken() {
  const t = load('jarvis.token', null);
  if (t && t.exp > Date.now() + 60e3) { token = t.v; tokenExp = t.exp; }
})();

function initGoogle() {
  if (!S.clientId || !window.google?.accounts?.oauth2) return false;
  if (tokenClient && tokenClient._cid === S.clientId) return true;
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: S.clientId, scope: SCOPES,
    callback: async r => {
      if (r.error) { toast('Google girişi başarısız: ' + r.error); return; }
      token = r.access_token; tokenExp = Date.now() + (r.expires_in - 60) * 1000;
      save('jarvis.token', { v: token, exp: tokenExp });
      S.googleWanted = true; S.scopeVer = SCOPE_VER; save('jarvis.settings', S);
      fx.ok(); refreshChips(); addLog('sys', '◆ GOOGLE HESABI BAĞLANDI');
      await afterGoogle();
    }
  });
  tokenClient._cid = S.clientId;
  return true;
}

function connectGoogle(silent) {
  if (!S.clientId) { if (!silent) { toast('Önce ayarlardan Google Client ID girin.'); openSettings(); } return; }
  if (!initGoogle()) { if (!silent) toast('Google kütüphanesi yükleniyor, birkaç saniye sonra tekrar deneyin.'); return; }
  tokenClient.requestAccessToken({ prompt: S.googleWanted && S.scopeVer === SCOPE_VER ? '' : 'consent' });
}
$('#gBtn').onclick = () => connectGoogle(false);

async function gfetch(url, opts = {}) {
  if (!token || Date.now() > tokenExp) { token = null; refreshChips(); throw new Error('Google oturumu yok veya süresi doldu'); }
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
  if (r.status === 401) { token = null; localStorage.removeItem('jarvis.token'); refreshChips(); throw new Error('Google oturumunun süresi doldu'); }
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error?.message || r.status); }
  if (r.status === 204) return null;
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r.text();
}

let learnStarted = false;
async function afterGoogle() {
  await Promise.allSettled([loadMails(), loadTasks(), loadCalendar(), syncNow()]);
  // ilk Google bağlantısında (izin verilen kaynaklardan) bir kez geçmişten öğren
  if (!learnStarted && hasBrain() && !M.mem.learned.gmail && !M.mem.learned.takvim && (S.learnGmail !== false || S.learnCal !== false)) {
    learnStarted = true; setTimeout(() => { if (!busy && !interviewOn) learnFromHistory(false); }, 15000);
  }
}

/* ----- Gmail ----- */
const KEYWORDS = /fatura|ödeme|borç|banka|kredi|acil|önemli|toplantı|son gün|son tarih|randevu|mahkeme|vergi|sgk|e-devlet|maaş|teklif|sözleşme|güvenlik|şifre|doğrulama|kargo|teslim|mülakat|invoice|urgent|payment|meeting|deadline/i;

function scoreMail(m) {
  let s = 0;
  const vip = (M.profile.vip || '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
  if (m.labels.includes('IMPORTANT')) s += 2;
  if (m.labels.includes('STARRED')) s += 2;
  if (vip.some(v => m.fromRaw.toLowerCase().includes(v))) s += 4;
  if (KEYWORDS.test(m.subject + ' ' + m.snippet)) s += 2;
  if (m.labels.includes('CATEGORY_PROMOTIONS')) s -= 4;
  if (m.labels.includes('CATEGORY_SOCIAL')) s -= 2;
  if (m.labels.includes('CATEGORY_UPDATES')) s -= 1;
  if (/no-?reply|noreply|bülten|newsletter/i.test(m.fromRaw)) s -= 1;
  return s;
}

async function loadMails() {
  if (!token) return;
  const q = encodeURIComponent('in:inbox is:unread newer_than:7d');
  const list = await gfetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=30`);
  const ids = (list.messages || []).map(m => m.id);
  const full = await Promise.all(ids.map(id =>
    gfetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`).catch(() => null)));
  mails = full.filter(Boolean).map(x => {
    const H = n => (x.payload?.headers || []).find(h => h.name.toLowerCase() === n)?.value || '';
    const fromRaw = H('from');
    const hours = (Date.now() - +x.internalDate) / 36e5;
    const m = {
      id: x.id, fromRaw, from: fromRaw.replace(/<.*?>/, '').replace(/"/g, '').trim() || fromRaw,
      subject: H('subject') || '(konusuz)', snippet: decodeHtml(x.snippet), labels: x.labelIds || [],
      hours, ago: hours < 1 ? 'az önce' : hours < 24 ? Math.round(hours) + ' saat önce' : Math.round(hours / 24) + ' gün önce'
    };
    m.score = scoreMail(m);
    return m;
  }).filter(m => m.score >= 1).sort((a, b) => b.score - a.score || a.hours - b.hours);
  renderMails();
}

function renderMails() {
  $('#nMail').textContent = mails.length;
  $('#mails').innerHTML = mails.length ? mails.slice(0, 20).map((m, i) => `
    <div class="mail ${m.score >= 5 ? 'crit' : m.score >= 3 ? 'hot' : ''}" style="animation-delay:${i * 60}ms" data-id="${m.id}">
      <div class="f">${esc(m.from)}</div><div class="s">${esc(m.subject)}</div><div class="p">${esc(m.snippet)}</div>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--dim);margin-top:4px"><span>${esc(m.ago)}</span><span>ÖNEM ${m.score}</span></div>
      <div class="bar"><b style="width:${Math.min(100, 20 + m.score * 12)}%"></b></div>
    </div>`).join('') : `<div class="empty">${token ? 'Okunmamış önemli mail yok. Harika.' : 'Google\'a bağlanınca önemli mailleriniz burada listelenecek.'}</div>`;
  $$('#mails .mail').forEach(el => el.onclick = () => window.open('https://mail.google.com/mail/u/0/#inbox/' + el.dataset.id, '_blank'));
}
$('#refMail').onclick = () => token ? loadMails().then(() => fx.ok()).catch(e => toast(e.message)) : connectGoogle();

/* ----- Google Tasks ----- */
const TASKS = 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks';
async function loadTasks() {
  if (!token) return;
  const j = await gfetch(TASKS + '?showCompleted=false&maxResults=100');
  tasks = (j.items || []).filter(t => t.title).map(t => ({ id: t.id, title: t.title, due: t.due ? t.due.slice(0, 10) : '' }))
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  renderTasks();
}
function renderTasks() {
  $('#nTask').textContent = tasks.length;
  const today = ymd(new Date());
  $('#tasks').innerHTML = tasks.length ? tasks.map((t, i) => `
    <div class="task" style="animation-delay:${i * 50}ms"><button class="ck" data-id="${t.id}" title="Tamamlandı"></button>
      <div><div class="t">${esc(t.title)}</div>${t.due ? `<div class="d" style="${t.due < today ? 'color:var(--r)' : ''}">◷ ${new Date(t.due + 'T12:00').toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' })}${t.due < today ? ' · GECİKTİ' : ''}</div>` : ''}</div>
    </div>`).join('') : `<div class="empty">${token ? 'Liste boş. "Jarvis, yarın faturayı öde diye ekle" diyebilirsiniz.' : 'Google Tasks ile senkronize edilir. Tüm cihazlarınızda aynı liste.'}</div>`;
  $$('#tasks .ck').forEach(b => b.onclick = () => completeTask(b.dataset.id));
}
$('#refTask').onclick = () => token ? loadTasks().then(() => fx.ok()).catch(e => toast(e.message)) : connectGoogle();

async function addTask(title, due) {
  if (!title) return;
  if (!token) throw new Error('Google bağlı değil');
  const body = { title };
  if (due && /^\d{4}-\d{2}-\d{2}$/.test(due)) body.due = due + 'T00:00:00.000Z';
  await gfetch(TASKS, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  addLog('sys', '◆ GÖREV EKLENDİ: ' + title); fx.ok();
  await loadTasks();
}
async function completeTask(id) {
  await gfetch(`${TASKS}/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'completed' }) });
  fx.ok(); await loadTasks();
}
async function completeTaskByName(name) {
  const q = name.toLocaleLowerCase('tr');
  const t = tasks.find(t => t.title.toLocaleLowerCase('tr').includes(q) || q.includes(t.title.toLocaleLowerCase('tr')));
  if (!t) throw new Error('görev bulunamadı');
  await completeTask(t.id); addLog('sys', '◆ TAMAMLANDI: ' + t.title);
}

/* ----- Drive appData senkron: profil, hafıza, sohbet, cihazlar ----- */
const SYNC_FILE = 'jarvis-memory.json';
let syncFileId = load('jarvis.syncId', null), syncTimer = null, syncing = false;

function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 2500); }

function merge(a, b) {
  const out = structuredClone(MEM0);
  out.profile = (a.profile?.updated || 0) >= (b.profile?.updated || 0) ? a.profile : b.profile;
  out.removed = [...new Set([...(a.removed || []), ...(b.removed || [])])].slice(-300);
  const facts = new Map();
  [...(a.facts || []), ...(b.facts || [])].forEach(f => { if (!out.removed.includes(f.id)) facts.set(f.id, f); });
  out.facts = [...facts.values()].sort((x, y) => x.t - y.t);
  const hist = new Map();
  [...(a.history || []), ...(b.history || [])].forEach(h => hist.set(h.t + h.r + h.c.slice(0, 20), h));
  out.history = [...hist.values()].sort((x, y) => x.t - y.t).slice(-40);
  out.devices = { ...(b.devices || {}) };
  Object.entries(a.devices || {}).forEach(([k, v]) => { if (!out.devices[k] || out.devices[k].last < v.last) out.devices[k] = v; });
  const sent = new Map();
  [...(a.sent || []), ...(b.sent || [])].forEach(x => sent.set(x.t + x.name, x));
  out.sent = [...sent.values()].sort((x, y) => x.t - y.t).slice(-20);
  out.mem = mergeMem(a.mem || {}, b.mem || {}, out.removed);
  out.updated = Math.max(a.updated || 0, b.updated || 0);
  return out;
}
function mergeMem(a, b, removed) {
  const o = structuredClone(MEM0.mem);
  const rm = new Set(removed || []);
  for (const k of ['people', 'traits', 'episodes', 'loops']) {
    const m = new Map();
    [...(a[k] || []), ...(b[k] || [])].forEach(x => { if (!x || rm.has(x.id)) return; const p = m.get(x.id); if (!p || (x.t || 0) >= (p.t || 0)) m.set(x.id, x); });
    o[k] = [...m.values()].sort((x, y) => (x.t || 0) - (y.t || 0));
  }
  o.episodes = o.episodes.slice(-150); o.loops = o.loops.slice(-80);
  const ha = a.habits || {}, hb = b.habits || {};
  const opens = new Map(); [...(ha.opens || []), ...(hb.opens || [])].forEach(x => { if (!opens.has(x.d) || opens.get(x.d).m > x.m) opens.set(x.d, x); });
  o.habits = { opens: [...opens.values()].sort((x, y) => x.d.localeCompare(y.d)).slice(-40), acts: {} };
  for (const src of [ha.acts || {}, hb.acts || {}]) for (const [k, v] of Object.entries(src)) o.habits.acts[k] = Math.max(o.habits.acts[k] || 0, v);
  const ia = a.interview || {}, ib = b.interview || {};
  o.interview = { done: !!(ia.done || ib.done), answers: { ...(ib.answers || {}), ...(ia.answers || {}) }, t: Math.max(ia.t || 0, ib.t || 0) };
  o.digestAt = Math.max(a.digestAt || 0, b.digestAt || 0);
  o.learned = { ...(b.learned || {}) }; for (const [k, v] of Object.entries(a.learned || {})) o.learned[k] = Math.max(o.learned[k] || 0, v);
  o.briefedOn = [a.briefedOn || '', b.briefedOn || ''].sort().pop();
  return o;
}

async function syncNow() {
  if (!token || syncing) return;
  syncing = true;
  try {
    M.devices[S.deviceId] = { name: S.deviceName, last: Date.now() };
    if (!syncFileId) {
      const q = encodeURIComponent(`name='${SYNC_FILE}'`);
      const l = await gfetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id)`);
      syncFileId = l.files?.[0]?.id || null;
    }
    let remote = null;
    if (syncFileId) {
      const txt = await gfetch(`https://www.googleapis.com/drive/v3/files/${syncFileId}?alt=media`).catch(() => null);
      try { remote = typeof txt === 'string' ? JSON.parse(txt) : txt; } catch {}
    }
    await readAgentStatus().catch(() => {});
    await readWhatsApp().catch(() => {});
    if (Date.now() - cloudChecked > 10 * 60e3) { cloudChecked = Date.now(); cloudSt = await readCloudStatus(); }
    const before = new Set(M.history.map(h => h.t));
    if (remote) {
      const merged = merge(M, remote);
      merged.history.filter(h => !before.has(h.t)).forEach(h => addLog(h.r === 'u' ? 'u' : 'j', h.c, h.d));
      const profChanged = JSON.stringify(merged.profile) !== JSON.stringify(M.profile);
      const newSent = merged.sent.filter(x => !M.sent.some(y => y.t === x.t));
      M = merged; if (profChanged) fillSettings();
      if (newSent.length) { renderSent(); newSent.forEach(x => { if (x.from !== S.deviceName) { toast('📁 Yeni dosya geldi: ' + x.name); addLog('sys', '◆ GELEN DOSYA: ' + x.name); } }); }
      renderMemPage();
    }
    const body = JSON.stringify(M);
    if (syncFileId) {
      await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${syncFileId}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
    } else {
      const boundary = 'jrv' + uid();
      const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: SYNC_FILE, parents: ['appDataFolder'] })}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
      const r = await gfetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body: multipart });
      syncFileId = r.id;
    }
    save('jarvis.syncId', syncFileId);
    save('jarvis.mem', M);
    chip('#cSync', true, 'SENKRON: ' + new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }));
  } catch (e) {
    console.warn('sync', e); chip('#cSync', false, 'SENKRON: HATA', true);
    if (/404/.test(e.message)) { syncFileId = null; save('jarvis.syncId', null); }
  } finally { syncing = false; refreshChips(); }
}
setInterval(() => { if (token && !document.hidden) syncNow(); }, 45e3);
setInterval(() => { if (token && !document.hidden) { loadMails().catch(() => {}); loadTasks().catch(() => {}); loadCalendar().catch(() => {}); } }, 5 * 60e3);
setInterval(() => { if (!document.hidden) { refreshWeather(); loadNews().catch(() => {}); } }, 30 * 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden && token) afterGoogle(); });


/* ----- PC Ajanı: dosya bul & gönder (Drive appData üzerinden komut kanalı) ----- */
const APPF = 'https://www.googleapis.com/drive/v3/files';
const agentOnline = () => !!agent && Date.now() - agent.last < 2.5 * 60e3;

async function appFind(name) {
  const l = await gfetch(`${APPF}?spaces=appDataFolder&q=${encodeURIComponent(`name='${name}'`)}&fields=files(id)`);
  return l.files?.[0]?.id || null;
}
async function appRead(id) {
  const t = await gfetch(`${APPF}/${id}?alt=media`);
  return typeof t === 'string' ? JSON.parse(t) : t;
}
async function appCreate(name, obj) {
  const b = 'jrv' + uid();
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(obj)}\r\n--${b}--`;
  return gfetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
}
async function readAgentStatus() {
  const id = await appFind('agent-status.json');
  if (!id) { agent = null; return; }
  agent = await appRead(id);
  updateAgentInfo();
}
function updateAgentInfo() {
  const el = $('#agentInfo'); if (!el) return;
  if (!token) el.textContent = 'Google bağlı değil. Önce ⏻ ile bağlanın.';
  else if (!agent) el.textContent = 'PC ajanı henüz kurulmamış. Kurulum rehberindeki 7. adıma bakın.';
  else el.innerHTML = `${agentOnline() ? '<span style="color:var(--g)">● ÇEVRİMİÇİ</span>' : '<span style="color:var(--a)">● ÇEVRİMDIŞI</span>'} · ${esc(agent.name)} · ${(agent.files || 0).toLocaleString('tr-TR')} dosya dizinli${agent.indexing ? ' · dizin güncelleniyor' : ''}`;
  refreshChips();
}

async function agentCmd(type, payload, timeoutMs) {
  if (!token) throw new Error('Google bağlı değil');
  const id = uid();
  await appCreate(`cmd-${id}.json`, { id, type, ...payload, t: Date.now(), from: S.deviceName });
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await sleep(2000);
    const rid = await appFind(`res-${id}.json`).catch(() => null);
    if (rid) {
      const res = await appRead(rid);
      gfetch(`${APPF}/${rid}`, { method: 'DELETE' }).catch(() => {});
      if (!res.ok) throw new Error(res.error || 'ajan hatası');
      return res;
    }
  }
  throw new Error('zaman aşımı');
}

const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const ORD = ['', 'Birinci', 'İkinci', 'Üçüncü', 'Dördüncü', 'Beşinci', 'Altıncı', 'Yedinci', 'Sekizinci'];

async function fileSearch(query, ftype = '', days = 0) {
  if (!query && !ftype) return;
  const h = M.profile.hitap || 'efendim';
  if (!token) return say(`Önce Google hesabınızı bağlamanız gerekiyor, ${h}.`);
  await readAgentStatus().catch(() => {});
  if (!agent) return say(`Bilgisayar ajanı henüz kurulmamış, ${h}. Kurulum rehberinin yedinci adımı tam da bunun için.`);
  openFiles(); $('#fq').value = [query, ftype].filter(Boolean).join(' ');
  $('#fRes').innerHTML = '<div class="hint">◌ Bilgisayarda aranıyor…</div>';
  setState('thinking', 'BİLGİSAYARDA ARANIYOR');
  let res;
  try { res = await agentCmd('search', { query, ftype, days }, agentOnline() ? 45000 : 20000); }
  catch (e) {
    setState('idle'); $('#fRes').innerHTML = `<div class="hint">${esc(e.message)}</div>`;
    return say(e.message === 'zaman aşımı' ? `Bilgisayara ulaşamadım, ${h}. Kapalı ya da uyku modunda olabilir.` : 'Arama yapılamadı: ' + e.message);
  }
  fileResults = res.results || [];
  renderFiles();
  if (!fileResults.length) return say(`Bilgisayarınızda bununla eşleşen bir dosya bulamadım, ${h}.${res.indexing ? ' Dizin hâlâ güncelleniyor, birazdan tekrar deneyebiliriz.' : ' Farklı bir kelimeyle deneyelim mi?'}`);
  const top = fileResults.slice(0, 3).map(f => `${ORD[f.n]}: ${f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')}, ${f.folder.split(/[\\/]/).filter(Boolean).pop() || ''} klasöründe`).join('. ');
  say(fileResults.length === 1
    ? `Bir dosya buldum: ${top.replace(/^Birinci: /, '')}. Telefonunuza göndereyim mi?`
    : `${fileResults.length} dosya buldum. ${top}. Hangisini göndereyim?`);
}

async function fileSend(n) {
  const f = fileResults.find(x => x.n === n);
  const h = M.profile.hitap || 'efendim';
  if (!f) return say(`O numarada bir dosya yok, ${h}.`);
  openFiles();
  const btn = $(`#fRes [data-n="${n}"]`); if (btn) { btn.textContent = 'GÖNDERİLİYOR…'; btn.disabled = true; }
  setState('thinking', 'GÖNDERİLİYOR');
  try {
    const big = f.size > 50 * 1048576;
    if (big) say('Dosya biraz büyük, yüklenmesi birkaç dakika sürebilir.');
    const res = await agentCmd('send', { path: f.path, n }, 15 * 60e3);
    f.link = res.link;
    M.sent.push({ name: res.name || f.name, link: res.link, t: Date.now(), from: S.deviceName });
    M.sent = M.sent.slice(-20); saveMem();
    renderFiles(); renderSent(); fx.ok();
    say(`${f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')} gönderildi. Ekrandaki Aç düğmesine dokunabilirsiniz.`);
  } catch (e) {
    renderFiles();
    say(e.message === 'zaman aşımı' ? 'Gönderim çok uzun sürdü, bilgisayar bağlantısını kontrol eder misiniz?' : 'Gönderilemedi: ' + e.message);
  }
}

async function say(text) {
  addLog('j', text); pushHistory('j', text);
  await speak(text);
}

function renderFiles() {
  $('#fRes').innerHTML = fileResults.length ? fileResults.map(f => `
    <div class="file" style="animation-delay:${f.n * 50}ms"><div class="no">${f.n}</div>
      <div class="meta"><div class="nm">${esc(f.name)}</div><div class="fd">&lrm;${esc(f.folder)} · ${esc(f.date)} · ${fmtSize(f.size)}</div></div>
      ${f.link ? `<a class="btn" href="${esc(f.link)}" target="_blank" rel="noopener">AÇ</a>` : `<button class="btn" data-n="${f.n}">GÖNDER</button>`}
    </div>`).join('') : '<div class="hint">Sonuç yok.</div>';
  $$('#fRes button[data-n]').forEach(b => b.onclick = () => fileSend(+b.dataset.n));
}
function renderSent() {
  const list = [...(M.sent || [])].reverse();
  $('#fSent').innerHTML = list.length ? list.map(x => `
    <div class="file"><div class="meta"><div class="nm">${esc(x.name)}</div><div class="fd">&lrm;${esc(x.from || '')} · ${new Date(x.t).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}</div></div>
      ${x.link ? `<a class="btn" href="${esc(x.link)}" target="_blank" rel="noopener">AÇ</a>` : ''}</div>`).join('')
    : '<div class="hint">Henüz gönderilen dosya yok. Gönderilen dosyalar Google Drive\'ınızdaki "Jarvis Gönderilenler" klasöründe de durur.</div>';
}
function openFiles() { updateAgentInfo(); renderSent(); $('#files').classList.add('open'); }
$('#qFiles').onclick = () => { openFiles(); if (token) readAgentStatus().catch(() => {}); setTimeout(() => $('#fq').focus(), 100); };
$('#fClose').onclick = () => $('#files').classList.remove('open');
$('#qMem').onclick = () => openMemPage();
const doFq = () => { const v = $('#fq').value.trim(); if (v) fileSearch(v, '', 0); };
$('#fGo').onclick = doFq;
$('#fq').addEventListener('keydown', e => { if (e.key === 'Enter') doFq(); });


/* =========================================================
   HAVA DURUMU — Open-Meteo (ücretsiz, anahtarsız)
   ========================================================= */
const WMO = {0:['Açık','☀'],1:['Az bulutlu','🌤'],2:['Parçalı bulutlu','⛅'],3:['Kapalı','☁'],45:['Sisli','🌫'],48:['Kırağılı sis','🌫'],
  51:['Hafif çisenti','🌦'],53:['Çisenti','🌦'],55:['Yoğun çisenti','🌧'],56:['Dondurucu çisenti','🌧'],57:['Dondurucu çisenti','🌧'],
  61:['Hafif yağmurlu','🌦'],63:['Yağmurlu','🌧'],65:['Sağanak yağmurlu','🌧'],66:['Dondurucu yağmur','🌧'],67:['Dondurucu yağmur','🌧'],
  71:['Hafif karlı','🌨'],73:['Karlı','🌨'],75:['Yoğun karlı','❄'],77:['Kar taneli','🌨'],80:['Hafif sağanaklı','🌦'],81:['Sağanaklı','🌧'],
  82:['Şiddetli sağanaklı','⛈'],85:['Kar sağanaklı','🌨'],86:['Yoğun kar sağanaklı','❄'],95:['Gök gürültülü fırtınalı','⛈'],96:['Dolulu fırtınalı','⛈'],99:['Dolulu fırtınalı','⛈']};

function getPosition() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('konum yok'));
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lon: p.coords.longitude, name: '' }), rej, { timeout: 10000, maximumAge: 3 * 3600e3 });
  });
}
async function cityCoords(name) {
  const c = load('jarvis.geo', null);
  if (c && c.q === name) return c;
  // "Istanbul, Türkiye", "Kadıköy / İstanbul", "istanbul" gibi yazımları da dene
  const base = name.split(/[,/(]/)[0].trim();
  const tries = [...new Set([base, base.toLocaleUpperCase('tr')[0] + base.slice(1).toLocaleLowerCase('tr'),
    base.replace(/^I/, 'İ'), base.replace(/^i/, 'İ'), name.split(/[,/]/).pop().trim()])].filter(Boolean);
  for (const q of tries) {
    const j = await fetchJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=tr`, {});
    const r = (j.results || []).find(x => x.country_code === 'TR') || j.results?.[0];
    if (r) { const out = { q: name, lat: r.latitude, lon: r.longitude, name: r.name }; save('jarvis.geo', out); return out; }
  }
  throw new Error(`"${name}" şehri bulunamadı`);
}
async function loadWeather() {
  let loc;
  if (M.profile.city) loc = await cityCoords(M.profile.city);
  else {
    try { loc = await getPosition(); }
    catch (e) { throw new Error(e.code === 1 ? 'konum izni verilmedi' : 'konum alınamadı'); }
  }
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&hourly=precipitation_probability,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunset&timezone=auto&forecast_days=1`;
  const j = await fetchJSON(u, {});
  const hr = new Date().getHours();
  const rainHours = (j.hourly?.time || []).map((t, i) => ({ h: +t.slice(11, 13), p: j.hourly.precipitation_probability[i] }))
    .filter(x => x.h >= hr && x.p >= 50);
  weather = {
    city: loc.name || M.profile.city || '', temp: Math.round(j.current.temperature_2m), feels: Math.round(j.current.apparent_temperature),
    code: j.current.weather_code, wind: Math.round(j.current.wind_speed_10m),
    max: Math.round(j.daily.temperature_2m_max[0]), min: Math.round(j.daily.temperature_2m_min[0]),
    rain: j.daily.precipitation_probability_max[0], rainFrom: rainHours[0]?.h, dcode: j.daily.weather_code[0]
  };
  renderWeather();
}
function locative(name) { // İstanbul'da, İzmir'de, Sinop'ta, Tokat'ta
  const low = name.toLocaleLowerCase('tr'), v = [...low].reverse().find(c => 'aeıioöuü'.includes(c)) || 'a';
  const back = 'aıou'.includes(v), hard = 'fstkçşhp'.includes(low.at(-1));
  return `${name}'${hard ? 't' : 'd'}${back ? 'a' : 'e'}`;
}

let wxErrShown = false;
function weatherError(e) {
  console.warn('hava', e);
  const msg = e.message || String(e);
  const noCity = !M.profile.city;
  $('#wx').innerHTML = `<b style="font-size:13px;cursor:pointer;color:var(--a)">${noCity ? '📍 ŞEHİR EKLE' : '⚠ HAVA'}</b>`;
  $('#wx').title = msg + ' — dokunarak ' + (noCity ? 'şehrinizi girin' : 'tekrar deneyin');
  if (!wxErrShown) {
    wxErrShown = true;
    addLog('sys', noCity ? `HAVA: ${msg}. Ayarlar'a şehrinizi yazın (örn. İstanbul).` : `HAVA: ${msg}. Ayarlar'daki şehir adını kontrol edin (sadece şehir adı, örn. İstanbul).`);
  }
}
const refreshWeather = () => loadWeather().then(() => { wxErrShown = false; $('#wx').title = 'Hava durumu · yenilemek için dokunun'; }).catch(weatherError);
$('#wx').onclick = () => { if (!M.profile.city && $('#wx').textContent.includes('ŞEHİR')) { openSettings(); setTimeout(() => $('#sCity').focus(), 150); } else { $('#wx').style.opacity = .4; refreshWeather().finally(() => $('#wx').style.opacity = 1); } };
function weatherText() {
  if (!weather) return '';
  const w = weather, d = WMO[w.code]?.[0] || '';
  let t = `${w.city ? locative(w.city) + ' ' : ''}şu an ${w.temp} derece, ${d.toLocaleLowerCase('tr')}; hissedilen ${w.feels}. Gün içinde en yüksek ${w.max}, en düşük ${w.min} derece`;
  if (w.rainFrom !== undefined) t += `, saat ${w.rainFrom} civarından itibaren yağış ihtimali yüksek (%${w.rain})`;
  else if (w.rain >= 30) t += `, yağış ihtimali %${w.rain}`;
  if (w.wind >= 35) t += `, rüzgâr sert (${w.wind} km/s)`;
  return t;
}
function renderWeather() {
  const w = weather; if (!w) return;
  $('#wx').innerHTML = `<b>${WMO[w.code]?.[1] || ''} ${w.temp}°</b><span><small>${esc((w.city || '').toLocaleUpperCase('tr'))}</small><small>${w.min}° / ${w.max}°${w.rain >= 30 ? ' · ☂ %' + w.rain : ''}</small></span>`;
}

/* =========================================================
   GOOGLE TAKVİM
   ========================================================= */
async function loadCalendar() {
  if (!token) return;
  const s0 = new Date(); s0.setHours(0, 0, 0, 0);
  const e0 = new Date(s0); e0.setDate(e0.getDate() + 1); e0.setHours(23, 59, 59);
  try {
    const j = await gfetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=25&timeMin=${s0.toISOString()}&timeMax=${e0.toISOString()}`);
    events = (j.items || []).filter(e => e.status !== 'cancelled').map(e => ({
      title: e.summary || '(başlıksız)', loc: e.location || '', allDay: !e.start.dateTime,
      start: new Date(e.start.dateTime || e.start.date + 'T00:00'), end: new Date(e.end.dateTime || e.end.date + 'T00:00')
    }));
  } catch (e) {
    if (/insufficient|scope|403/i.test(e.message)) { S.scopeVer = 1; save('jarvis.settings', S); $('#agenda').innerHTML = '<div class="empty">Takvim izni için ⏻ düğmesiyle bir kez yeniden bağlanın.</div>'; return; }
    if (/has not been used|disabled/i.test(e.message)) { $('#agenda').innerHTML = '<div class="empty">Google Cloud\'da "Google Calendar API"yi etkinleştirin.</div>'; return; }
    throw e;
  }
  renderAgenda();
}
const hm = d => d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
function todayEvents() { const t = new Date().toDateString(); return events.filter(e => e.start.toDateString() === t || (e.allDay && e.start <= new Date() && e.end > new Date())); }
function renderAgenda() {
  const now = new Date(), today = todayEvents();
  const tomorrow = events.filter(e => !today.includes(e)).slice(0, 3);
  $('#nCal').textContent = today.length;
  const row = (e, i) => `<div class="ev ${e.end < now ? 'past' : e.start <= now ? 'now' : ''}" style="animation-delay:${i * 60}ms"><div class="tm">${e.allDay ? 'TÜM GÜN' : hm(e.start)}</div><div><div class="tt">${esc(e.title)}</div>${e.loc ? `<div class="lc">⌖ ${esc(e.loc)}</div>` : ''}</div></div>`;
  $('#agenda').innerHTML = (today.length ? today.map(row).join('') : '<div class="empty">Bugün takviminiz boş.</div>') +
    (tomorrow.length ? '<div class="lc" style="font-family:Orbitron;font-size:10px;letter-spacing:.2em;color:var(--dim);margin:8px 4px 2px">YARIN</div>' + tomorrow.map(row).join('') : '');
}
function calendarText() {
  const now = new Date();
  return todayEvents().filter(e => e.end > now).map(e => {
    if (e.allDay) return `tüm gün: ${e.title}`;
    const mins = Math.round((e.start - now) / 60000);
    const left = mins > 0 ? ` (${mins < 60 ? mins + ' dakika' : Math.floor(mins / 60) + ' saat' + (mins % 60 ? ' ' + (mins % 60) + ' dakika' : '')} sonra)` : ' (şu an devam ediyor)';
    return `saat ${hm(e.start)}: ${e.title}${e.loc ? ', yer: ' + e.loc : ''}${left}`;
  }).join('\n');
}

/* =========================================================
   HABERLER — GitHub Actions'ın saatlik topladığı news.json
   ========================================================= */
async function loadNews() {
  const r = await fetch('news.json?t=' + Math.floor(Date.now() / 600000), { cache: 'no-store' });
  if (!r.ok) throw new Error('news.json yok');
  news = await r.json();
}
function newsContext(compact) {
  if (!news) return 'Haber akışı: henüz yok (GitHub haber görevi kurulmamış olabilir).';
  const age = Math.round((Date.now() - new Date(news.updated)) / 60000);
  const fmt = arr => (arr || []).slice(0, compact ? 5 : 10).map(x => `- ${x.title} (${x.source})`).join('\n');
  return `GÜNCEL HABER BAŞLIKLARI (${age < 90 ? age + ' dakika' : Math.round(age / 60) + ' saat'} önce derlendi, kaynak: Google Haberler):
SPOR:
${fmt(news.spor)}
SİYASET / DÜNYA:
${fmt(news.siyaset)}`;
}


/* =========================================================
   WHATSAPP — PC ajanının Windows bildirimlerinden okuduğu mesajlar
   ========================================================= */
async function readWhatsApp() {
  const id = await appFind('whatsapp.json');
  if (!id) { wa = null; renderWhatsApp(); return; }
  const prev = new Set((wa?.messages || []).filter(m => m.present).map(m => m.id));
  wa = await appRead(id);
  const fresh = (wa.messages || []).filter(m => m.present && !prev.has(m.id) && Date.now() - m.t < 10 * 60e3);
  if (prev.size && fresh.length) { fx.ok(); toast(`💬 ${fresh[0].sender}: ${fresh[0].text || 'yeni mesaj'}`); }
  renderWhatsApp();
}
function waGroups() {
  const g = new Map();
  (wa?.messages || []).forEach(m => {
    if (!g.has(m.sender)) g.set(m.sender, { sender: m.sender, msgs: [], waiting: 0, first: Infinity, last: 0 });
    const x = g.get(m.sender); x.msgs.push(m); x.last = Math.max(x.last, m.t);
    if (m.present) { x.waiting++; x.first = Math.min(x.first, m.t); }
  });
  return [...g.values()].sort((a, b) => (b.waiting > 0) - (a.waiting > 0) || b.last - a.last);
}
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'az önce' : m < 60 ? m + ' dakika önce' : m < 1440 ? Math.floor(m / 60) + ' saat önce' : Math.floor(m / 1440) + ' gün önce'; };
function renderWhatsApp() {
  const box = $('#wa'); if (!box) return;
  if (!wa) { $('#nWa').textContent = '–'; box.innerHTML = `<div class="empty">${agent ? 'WhatsApp bildirimi bekleniyor. Bilgisayarda WhatsApp bildirimlerinin açık olduğundan emin olun.' : 'PC ajanı kurulunca bilgisayarınızdaki WhatsApp mesajları burada.'}</div>`; return; }
  const groups = waGroups(), waiting = groups.filter(x => x.waiting);
  $('#nWa').textContent = waiting.length;
  box.innerHTML = groups.length ? groups.slice(0, 12).map((x, i) => {
    const lastMsg = x.msgs.reduce((a, b) => b.t > a.t ? b : a);
    return `<div class="wa ${x.waiting ? '' : 'seen'}" style="animation-delay:${i * 50}ms">
      <div class="f"><div>${esc(x.sender)}${x.waiting ? `<span class="cnt">${x.waiting}</span>` : ''}</div><span>${ago(x.last)}</span></div>
      <div class="p">${wa.content ? esc(lastMsg.text) : '(içerik gizli)'}</div></div>`;
  }).join('') : '<div class="empty">Son 48 saatte WhatsApp mesajı yok.</div>';
  if (wa.error) box.innerHTML += `<div class="empty" style="color:var(--a)">Okuma hatası: ${esc(wa.error)}</div>`;
}
function whatsappContext(compact) {
  if (!wa) return agent ? 'Henüz WhatsApp verisi yok.' : 'PC ajanı kurulmamış; WhatsApp okunamıyor.';
  const stale = Date.now() - wa.updated > 10 * 60e3 ? ` (DİKKAT: son güncelleme ${ago(wa.updated)}, bilgisayar kapalı olabilir)` : '';
  const groups = waGroups();
  if (!groups.length) return 'Son 48 saatte mesaj yok.' + stale;
  return groups.slice(0, compact ? 5 : 10).map(x => {
    const status = x.waiting ? `${x.waiting} mesaj BEKLİYOR (ilki ${ago(x.first)}, muhtemelen henüz bakılmadı)` : `hepsi görülmüş görünüyor, son mesaj ${ago(x.last)}`;
    const texts = wa.content ? ' Mesajlar: ' + x.msgs.slice(0, compact ? 2 : 4).reverse().map(m => `"${(m.text || '').slice(0, compact ? 100 : 160)}"`).join(' / ') : '';
    return `- ${x.sender}: ${status}.${texts}`;
  }).join('\n') + stale;
}


/* =========================================================
   PROAKTİF JARVIS — iPhone/PC bildirimleri (Web Push) + sabah brifingi
   Bildirimleri "bulut beyin" (GitHub Actions, jarvis_bulut.py) gönderir; bilgisayar kapalıyken de çalışır.
   Şifreleme anahtarları (VAPID) bu cihazda üretilir, Drive'daki gizli Jarvis klasöründe saklanır.
   ========================================================= */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function appReadByName(name) { const id = await appFind(name); return id ? { id, data: await appRead(id) } : { id: null, data: null }; }
async function appWrite(name, obj, id) {
  if (id) return gfetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
  return appCreate(name, obj);
}
async function pushSetup() {
  const h = M.profile.hitap || 'efendim';
  if (!token) return say(`Bildirimler için önce Google hesabını bağlaman gerekiyor, ${h}.`);
  if (isIOS && !navigator.standalone && !matchMedia('(display-mode: standalone)').matches)
    return say('iPhone bildirimleri yalnızca ana ekrana eklenmiş Jarvis uygulamasında çalışır. Jarvis\'i ana ekrandaki ikonundan açıp bu düğmeye tekrar bas.');
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return say('Bu cihaz ya da tarayıcı bildirimleri desteklemiyor. iPhone\'da iOS 16.4 veya üstü gerekir.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return say('Bildirim izni verilmedi. Ayarlardan Jarvis\'e bildirim izni verip tekrar deneyebilirsin.');
  setState('thinking', 'BİLDİRİMLER KURULUYOR');
  try {
    const { id, data } = await appReadByName('push-config.json');
    const cfg = data || {};
    if (!cfg.publicKey || !cfg.privateKey) {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      cfg.publicKey = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
      cfg.privateKey = (await crypto.subtle.exportKey('jwk', kp.privateKey)).d;
    }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey && b64u(sub.options.applicationServerKey) !== cfg.publicKey) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(cfg.publicKey) });
    const js = sub.toJSON();
    cfg.subs = (cfg.subs || []).filter(x => x.device !== S.deviceId && x.sub?.endpoint !== js.endpoint);
    cfg.subs.push({ device: S.deviceId, name: S.deviceName, sub: js, t: Date.now() });
    await appWrite('push-config.json', cfg, id);
    S.pushOn = true; save('jarvis.settings', S); setState('idle');
    reg.showNotification('◆ Jarvis', { body: `Bildirimler bu cihazda (${S.deviceName}) açık. Önemli bir şey olduğunda haber vereceğim.`, icon: 'icon-192.png', tag: 'jarvis-test' });
    await say(`Bildirimler açıldı, ${h}. Bulut beyin kurulunca bilgisayar kapalıyken de sana haber vereceğim.`);
  } catch (e) { setState('idle'); console.warn('push', e); await say('Bildirimleri kurarken bir sorun oldu: ' + (e.message || e).toString().slice(0, 120)); }
}
async function readCloudStatus() {
  try { const { data } = await appReadByName('cloud-status.json'); return data; } catch { return null; }
}

/* sabah: günün ilk açılışında kendiliğinden brifing (bir cihazda dinlendiyse diğerinde tekrarlanmaz) */
async function morningBrief() {
  const hr = new Date().getHours();
  if (hr < 5 || hr >= 13 || M.mem.briefedOn === ymd(new Date()) || !hasBrain()) return false;
  M.mem.briefedOn = ymd(new Date()); saveMem();
  setState('thinking', 'SABAH BRİFİNGİ');
  try {
    const out = await think(c => systemPrompt('brifing günaydın', c), [{ role: 'user', content: msgStamp(Date.now()) + '(Jarvis açıldı. Kullanıcıya kendiliğinden, sıcak ve kişisel bir sabah brifingi ver. Onu tanıdığını hissettir ama abartma.)' }], {});
    const clean = (await runActions(out)) || out;
    addLog('j', clean); pushHistory('j', clean); await speak(clean);
    return true;
  } catch (e) { setState('idle'); M.mem.briefedOn = ''; return false; }
}

/* =========================================================
   KAMERA — sadece bilgisayarda. Seni yüzünden tanır, yüz ifadeni okur.
   • Görüntü ve yüz verisi bu cihazdan ASLA çıkmaz; hiçbir yere gönderilmez, senkronize edilmez.
   • Yalnızca SENİN yüzünü tanır; başkalarını tanımlamaya çalışmaz (sadece "başkası var" der).
   • Yüz ifadesi bir duygu teşhisi değildir; Jarvis bunu sadece tonunu ayarlamak ve nazikçe sormak için kullanır,
     hafızaya yazmaz.
   Kütüphane: @vladmandic/face-api (MIT), tarayıcının içinde çalışır.
   ========================================================= */
const CAM_LIB = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1/dist/face-api.js';
const CAM_MODELS = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1/model/';
const camSupported = () => !isIOS && !/Android|Mobile/i.test(navigator.userAgent) && !!navigator.mediaDevices?.getUserMedia;
const CAM = {
  on: false, stream: null, ready: false, timer: null, busyFrame: false,
  presence: 'none',            // owner | stranger | none
  hist: [],                    // son kareler: owner/stranger/none
  ownerSince: 0, ownerLastSeen: 0, awayFrom: 0,
  strangerWithOwner: false,
  mood: { happy: 0, sad: 0, angry: 0, surprised: 0, neutral: 1, tired: 0 }, moodLabel: 'nötr', moodSince: Date.now(),
  lastCheckin: load('jarvis.camCheckin', 0), lastWelcome: 0, sim: null, enroll: null
};
const CAM_MOODS = { keyifli: '😊 keyifli', gergin: '😤 gergin', yorgun: '😔 yorgun/üzgün', şaşkın: '😮 şaşkın', nötr: '😐 nötr' };
const faceData = () => load('jarvis.face', null);   // sadece bu cihazda (localStorage); senkronize edilmez

function camLoadLib() {
  if (window.faceapi) return Promise.resolve();
  return new Promise((res, rej) => {
    const sc = document.createElement('script'); sc.src = CAM_LIB;
    sc.onload = res; sc.onerror = () => rej(new Error('Yüz tanıma kütüphanesi yüklenemedi (internet bağlantısını kontrol et)'));
    document.head.appendChild(sc);
  });
}
async function camLoadModels() {
  if (CAM.ready) return;
  await camLoadLib();
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(CAM_MODELS),
    faceapi.nets.faceLandmark68Net.loadFromUri(CAM_MODELS),
    faceapi.nets.faceRecognitionNet.loadFromUri(CAM_MODELS),
    faceapi.nets.faceExpressionNet.loadFromUri(CAM_MODELS)
  ]);
  CAM.ready = true;
}

async function camStart() {
  if (!camSupported()) return toast('Kamera özelliği şimdilik sadece bilgisayarda çalışıyor.');
  if (CAM.on) return;
  $('#camwin').classList.add('on'); camStatus('BAŞLATILIYOR…');
  try {
    CAM.stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
    const v = $('#camv'); v.srcObject = CAM.stream; await v.play().catch(() => { });
    camStatus('MODELLER YÜKLENİYOR…');
    await camLoadModels();
    CAM.on = true; S.camOn = true; save('jarvis.settings', S);
    camStatus(faceData() ? 'TARANIYOR' : 'YÜZÜNÜ TANIT →');
    camLoop(); refreshChips();
    if (!faceData()) toast('Seni tanıyabilmem için Ayarlar → KAMERA → "YÜZÜMÜ TANIT" düğmesine bas.', 7000);
  } catch (e) {
    camStop(true);
    const m = /Permission|NotAllowed/i.test(e.name + e.message) ? 'Kamera izni verilmedi. Adres çubuğundaki kamera simgesinden izin verebilirsin.' : /NotFound|Overconstrained/i.test(e.name) ? 'Kamera bulunamadı.' : e.message;
    toast(m, 7000); addLog('sys', 'KAMERA: ' + m);
  }
}
function camStop(keepSetting) {
  clearTimeout(CAM.timer); CAM.timer = null; CAM.on = false;
  CAM.stream?.getTracks().forEach(t => t.stop()); CAM.stream = null;
  $('#camwin')?.classList.remove('on'); document.body.classList.remove('privacy');
  CAM.presence = 'none'; CAM.hist = [];
  if (!keepSetting) { S.camOn = false; save('jarvis.settings', S); }
  refreshChips();
}
function camStatus(t) { const el = $('#camWho'); if (el) el.textContent = t; }

function camLoop() {
  clearTimeout(CAM.timer);
  if (!CAM.on) return;
  CAM.timer = setTimeout(async () => {
    if (!document.hidden && !CAM.busyFrame) { CAM.busyFrame = true; try { await camFrame(); } catch (e) { console.warn('kamera', e); } CAM.busyFrame = false; }
    camLoop();
  }, document.hidden ? 3000 : 700);
}

async function camDetect() {
  if (CAM.sim) return CAM.sim();                         // test için
  const v = $('#camv'); if (!v.videoWidth) return [];
  return faceapi.detectAllFaces(v, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 }))
    .withFaceLandmarks().withFaceExpressions().withFaceDescriptors();
}
const camDist = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
function camIsOwner(desc) {
  const fd = faceData(); if (!fd || !desc) return { owner: false, dist: 1 };
  const d = Math.min(...fd.samples.map(s => camDist(desc, s)));
  return { owner: d < 0.5, dist: d };
}

async function camFrame() {
  const faces = await camDetect();
  // yüz tanıtma (kayıt) modu
  if (CAM.enroll) return camEnrollStep(faces);
  let owner = null, strangers = 0, best = 1;
  for (const f of faces) {
    const r = camIsOwner(f.descriptor);
    if (r.owner && (!owner || r.dist < best)) { owner = f; best = r.dist; } else strangers++;
  }
  const now = Date.now();
  const frame = owner ? 'owner' : faces.length ? 'stranger' : 'none';
  CAM.hist.push(frame); if (CAM.hist.length > 6) CAM.hist.shift();
  const count = k => CAM.hist.filter(x => x === k).length;
  const prev = CAM.presence;
  // titremeyi önlemek için son 6 karenin çoğunluğu
  CAM.presence = count('owner') >= 3 ? 'owner' : count('stranger') >= 4 ? 'stranger' : count('none') >= 5 ? 'none' : prev;
  CAM.strangerWithOwner = !!owner && strangers > 0;
  if (owner) {
    CAM.ownerLastSeen = now;
    camMoodUpdate(owner.expressions, owner.landmarks);
  }
  // varlık geçişleri
  if (CAM.presence === 'owner' && prev !== 'owner') camOwnerArrived(now);
  if (prev === 'owner' && CAM.presence !== 'owner') CAM.awayFrom = now;
  camPrivacy();
  camDraw(faces, owner, best);
  camMaybeCheckin();
  if (prev !== CAM.presence) refreshChips();
}

/* ---- yüz tanıtma: 8 örnek toplanır, sadece bu cihazda saklanır ---- */
async function camEnroll() {
  if (!CAM.on) { await camStart(); if (!CAM.on) return; }
  $('#settings')?.classList.remove('open');
  CAM.enroll = { samples: [], started: Date.now() };
  camStatus('KAMERAYA BAK…');
  await say('Kameraya bak ve başını hafifçe sağa sola çevir. Birkaç saniye sürecek.');
}
function camEnrollStep(faces) {
  const e = CAM.enroll;
  camDraw(faces, null, 1);
  if (faces.length === 1 && faces[0].detection.score > 0.7) {
    const d = Array.from(faces[0].descriptor);
    if (!e.samples.length || camDist(d, e.samples.at(-1)) > 0.08) e.samples.push(d);   // farklı açılardan örnek
  }
  camStatus(`TANIYORUM… ${Math.min(8, e.samples.length)}/8`);
  if (e.samples.length >= 8) {
    save('jarvis.face', { samples: e.samples.map(s => s.map(x => +x.toFixed(4))), t: Date.now() });
    CAM.enroll = null; CAM.hist = []; fx.ok();
    camStatus('TANINDI ✓');
    say(`Tamam ${M.profile.hitap || M.profile.name || ''}, yüzünü tanıdım. Bu bilgi sadece bu bilgisayarda duruyor.`);
  } else if (Date.now() - e.started > 25000) {
    CAM.enroll = null; camStatus('TANIYAMADIM');
    say(faces.length > 1 ? 'Kadrajda birden fazla kişi var; tek başınayken tekrar deneyelim.' : 'Yüzünü net göremedim. Biraz daha ışıklı bir yerde tekrar deneyelim.');
  }
}

/* ---- yüz ifadesi: tek kareye değil, son ~1 dakikaya bakılır ---- */
function camMoodUpdate(ex, lm) {
  const a = 0.06;                                         // yaklaşık 1 dakikalık yumuşatma
  const m = CAM.mood;
  m.happy += a * ((ex.happy || 0) - m.happy);
  m.sad += a * ((ex.sad || 0) - m.sad);
  m.angry += a * (((ex.angry || 0) + (ex.disgusted || 0)) - m.angry);
  m.surprised += a * (((ex.surprised || 0) + (ex.fearful || 0) * 0.5) - m.surprised);
  m.neutral += a * ((ex.neutral || 0) - m.neutral);
  // göz kapağı açıklığı (yorgunluk ipucu): göz yüksekliği / göz genişliği
  try {
    const eye = pts => { const w = Math.hypot(pts[3].x - pts[0].x, pts[3].y - pts[0].y); const h = (Math.hypot(pts[1].x - pts[5].x, pts[1].y - pts[5].y) + Math.hypot(pts[2].x - pts[4].x, pts[2].y - pts[4].y)) / 2; return h / w; };
    const ear = (eye(lm.getLeftEye()) + eye(lm.getRightEye())) / 2;
    m.tired += a * ((ear < 0.22 ? 1 : 0) - m.tired);
  } catch { }
  const tiredish = Math.max(m.sad, m.tired * 0.8);
  const label = m.happy > 0.45 ? 'keyifli' : m.angry > 0.35 ? 'gergin' : tiredish > 0.4 ? 'yorgun' : m.surprised > 0.45 ? 'şaşkın' : 'nötr';
  if (label !== CAM.moodLabel) { CAM.moodLabel = label; CAM.moodSince = Date.now(); }
  const el = $('#camMood'); if (el) el.textContent = S.camMood === false ? '' : CAM_MOODS[label];
}
function camMoodMinutes() { return (Date.now() - CAM.moodSince) / 60000; }

/* ---- Jarvis'in bağlam bilgisi (yapay zekaya giden metin) ---- */
function camContext() {
  if (!CAM.on || !faceData()) return '';
  const p = CAM.presence, away = CAM.ownerLastSeen ? Math.round((Date.now() - CAM.ownerLastSeen) / 60000) : null;
  const lines = [`KAMERA (bilgisayar): ${p === 'owner' ? 'kullanıcı şu an ekranın başında' + (CAM.strangerWithOwner ? ', yanında başka biri de var (kişisel konuları sesli söylerken dikkatli ol)' : '') : p === 'stranger' ? 'ekranın başında TANIMADIĞIN biri var, kullanıcı görünmüyor: kişisel bilgi (mail, mesaj, hafıza) SÖYLEME' : 'kullanıcı ekran başında değil' + (away !== null ? ` (yaklaşık ${away} dakikadır)` : '')}.`];
  if (p === 'owner' && S.camMood !== false && CAM.moodLabel !== 'nötr' && camMoodMinutes() >= 1)
    lines.push(`Yüz ifadesi (yaklaşık ${Math.round(camMoodMinutes())} dakikadır, KESİN DEĞİL): ${CAM.moodLabel}. Bunu teşhis gibi söyleme ("üzgünsün" deme); sadece tonunu ayarla — yorgun/gerginse sakin ve kısa ol, keyifliyse biraz daha esprili ol. Uygun düşerse nazikçe sorabilirsin ("biraz yorgun görünüyorsun, her şey yolunda mı?"). Bu gözlemi hafızaya YAZMA.`);
  return lines.join('\n');
}

/* ---- tepkiler ---- */
function camOwnerArrived(now) {
  const awayMin = CAM.awayFrom ? (now - CAM.awayFrom) / 60000 : 0;
  CAM.ownerSince = now;
  if (awayMin < 20 || now - CAM.lastWelcome < 20 * 60e3 || busy || interviewOn || state !== 'idle') return;
  CAM.lastWelcome = now;
  const h = M.profile.hitap || M.profile.name || '';
  const bits = [];
  const ww = waGroups().filter(x => x.waiting && x.last > CAM.awayFrom).map(x => x.sender);
  if (ww.length) bits.push(`sen yokken WhatsApp'ta ${ww.slice(0, 2).join(' ve ')} yazdı`);
  const nm = mails.filter(m => (Date.now() - m.hours * 36e5) > CAM.awayFrom).length;
  if (nm) bits.push(`${nm} önemli mail geldi`);
  const next = events.filter(e => !e.allDay && e.start > new Date() && e.start - new Date() < 60 * 60e3)[0];
  if (next) bits.push(`${Math.round((next.start - new Date()) / 60000)} dakika sonra ${next.title} var`);
  const tail = bits.join(', ');
  say(`Tekrar hoş geldin ${h}.${tail ? ' ' + tail[0].toLocaleUpperCase('tr') + tail.slice(1) + '.' : ''}`.replace(/\s+/g, ' '));
}
function camPrivacy() {
  const hide = S.camPrivacy !== false && CAM.presence === 'stranger';
  if (hide !== document.body.classList.contains('privacy')) {
    document.body.classList.toggle('privacy', hide);
    if (hide) toast('🔒 Ekran başında başka biri var; kişisel panelleri gizledim.', 4000);
    refreshChips();
  }
}
function camMaybeCheckin() {
  if (S.camMood === false || CAM.presence !== 'owner' || busy || interviewOn || state !== 'idle' || focusTimer) return;
  const now = Date.now(), hr = new Date().getHours();
  if (now - CAM.lastCheckin < 3 * 3600e3) return;
  const h = M.profile.hitap || M.profile.name || '';
  const mins = camMoodMinutes();
  let msg = '';
  if (CAM.moodLabel === 'yorgun' && mins >= 10) msg = hr >= 0 && hr < 5 ? `Saat epey geç oldu ${h}, biraz yorgun görünüyorsun. Yarın için dinlenmek iyi gelebilir.` : `Biraz yorgun görünüyorsun ${h}. Kısa bir mola ister misin? İstersen sakin bir şeyler açayım.`;
  else if (CAM.moodLabel === 'gergin' && mins >= 10) msg = `Bir süredir gergin görünüyorsun ${h}. Her şey yolunda mı? Yardımcı olabileceğim bir şey varsa söyle.`;
  if (!msg) return;
  CAM.lastCheckin = now; save('jarvis.camCheckin', now);
  say(msg);
}

/* ---- önizleme penceresi ---- */
function camDraw(faces, owner, dist) {
  const c = $('#camc'), v = $('#camv'); if (!c || !v) return;
  const w = c.clientWidth, h = c.clientHeight; if (!w) return;
  if (c.width !== w) { c.width = w; c.height = h; }
  const g = c.getContext('2d'); g.clearRect(0, 0, w, h);
  const vw = v.videoWidth || 640, vh = v.videoHeight || 480, k = Math.max(w / vw, h / vh), ox = (w - vw * k) / 2, oy = (h - vh * k) / 2;
  for (const f of faces) {
    const b = f.detection.box, isO = f === owner;
    const x = w - (ox + (b.x + b.width) * k), y = oy + b.y * k, bw = b.width * k, bh = b.height * k;   // ayna görüntü
    g.strokeStyle = isO ? '#5dffa8' : CAM.enroll ? '#3ef0ff' : '#ffb347'; g.lineWidth = 2; g.shadowColor = g.strokeStyle; g.shadowBlur = 8;
    const L = Math.min(bw, bh) * .25;
    [[x, y, 1, 1], [x + bw, y, -1, 1], [x, y + bh, 1, -1], [x + bw, y + bh, -1, -1]].forEach(([px, py, sx, sy]) => { g.beginPath(); g.moveTo(px + sx * L, py); g.lineTo(px, py); g.lineTo(px, py + sy * L); g.stroke(); });
    g.shadowBlur = 0; g.fillStyle = g.strokeStyle; g.font = '600 10px Orbitron, monospace';
    g.fillText(CAM.enroll ? 'TARANIYOR' : isO ? `${(M.profile.name || 'SEN').toLocaleUpperCase('tr')} · %${Math.round((1 - Math.min(dist, 0.6) / 0.6) * 100)}` : 'TANINMIYOR', x, Math.max(10, y - 4));
  }
  if (CAM.presence !== 'owner' && $('#camMood')) $('#camMood').textContent = '';
  if (!CAM.enroll) camStatus(CAM.presence === 'owner' ? `◉ ${(M.profile.name || 'SEN').toLocaleUpperCase('tr')}` : CAM.presence === 'stranger' ? '◉ TANINMAYAN KİŞİ' : faceData() ? '○ KİMSE YOK' : 'YÜZÜNÜ TANIT →');
}
function bindCamWin() {
  const win = $('#camwin'); if (!win) return;
  const pos = load('jarvis.camPos', null); if (pos) { win.style.right = 'auto'; win.style.bottom = 'auto'; win.style.left = pos.x + 'px'; win.style.top = pos.y + 'px'; }
  win.classList.toggle('mini', !!S.camMini);
  $('#camMin').onclick = e => { e.stopPropagation(); S.camMini = !S.camMini; save('jarvis.settings', S); win.classList.toggle('mini', S.camMini); };
  $('#camOff').onclick = e => { e.stopPropagation(); camStop(); toast('Kamera kapatıldı. Ayarlar → KAMERA bölümünden tekrar açabilirsin.'); };
  let drag = null;
  win.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; drag = { dx: e.clientX - win.offsetLeft, dy: e.clientY - win.offsetTop }; win.setPointerCapture(e.pointerId); });
  win.addEventListener('pointermove', e => {
    if (!drag) return;
    const x = Math.max(0, Math.min(innerWidth - win.offsetWidth, e.clientX - drag.dx)), y = Math.max(0, Math.min(innerHeight - win.offsetHeight, e.clientY - drag.dy));
    win.style.right = 'auto'; win.style.bottom = 'auto'; win.style.left = x + 'px'; win.style.top = y + 'px';
  });
  win.addEventListener('pointerup', () => { if (drag) save('jarvis.camPos', { x: win.offsetLeft, y: win.offsetTop }); drag = null; });
  if ($('#camEnroll')) $('#camEnroll').onclick = () => camEnroll();
  if ($('#camForget')) $('#camForget').onclick = () => { localStorage.removeItem('jarvis.face'); CAM.hist = []; toast('Yüz kaydın silindi.'); fillSettings(); };
  if ($('#camSec') && !camSupported()) $('#camSec').style.display = 'none';
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && CAM.on && !CAM.stream?.active) { CAM.on = false; camStart(); } });

/* =========================================================
   AYARLAR
   ========================================================= */
function fillSettings() {
  $('#sName').value = M.profile.name || ''; if ($('#sCity')) $('#sCity').value = M.profile.city || ''; $('#sHitap').value = M.profile.hitap || ''; $('#sVip').value = M.profile.vip || ''; $('#sAbout').value = M.profile.about || '';
  $('#kGem').value = S.geminiKey; $('#kGroq').value = S.groqKey; $('#kOr').value = S.orKey;
  $('#mGem').value = S.geminiModel; $('#mGroq').value = S.groqModel; $('#mOr').value = S.orModel;
  $('#sCid').value = S.clientId; $('#sDev').value = S.deviceName; $('#sRate').value = S.rate; $('#sWake').value = S.wake ? '1' : '0';
  if ($('#sBrief')) { $('#sBrief').value = M.profile.briefTime || '08:30'; $('#sPro').value = M.profile.proactive || 'az'; }
  if ($('#sCam')) { $('#sCam').value = S.camOn ? '1' : '0'; $('#sCamMood').checked = S.camMood !== false; $('#sCamPriv').checked = S.camPrivacy !== false; $('#camFaceSt').textContent = faceData() ? '✓ Yüzün bu bilgisayarda kayıtlı (' + new Date(faceData().t).toLocaleDateString('tr-TR') + ')' : '✗ Henüz yüz tanıtılmadı'; }
  $('#sVoice').value = S.voice; if ($('#kTav')) $('#kTav').value = S.tavilyKey || ''; if ($('#kYt')) { $('#kYt').value = S.ytKey || ''; $('#sYtMode').value = S.ytMode || 'auto'; }
}
function openSettings() { fillSettings(); renderFacts(); loadVoices(); $('#settings').classList.add('open'); }
$('#setBtn').onclick = openSettings;
$('#sClose').onclick = () => $('#settings').classList.remove('open');
$('#sTest').onclick = () => { readSettings(); speak(`Merhaba ${M.profile.name || ''}. Ben Jarvis. Sesim kulağınıza hoş geliyor mu?`); };
function readSettings() {
  const p = { name: $('#sName').value.trim(), hitap: $('#sHitap').value.trim() || 'efendim', vip: $('#sVip').value.trim(), about: $('#sAbout').value.trim(), city: $('#sCity') ? $('#sCity').value.trim() : (M.profile.city || ''),
    briefTime: $('#sBrief') ? ($('#sBrief').value || '08:30') : (M.profile.briefTime || '08:30'), proactive: $('#sPro') ? $('#sPro').value : (M.profile.proactive || 'az') };
  if (Object.entries(p).some(([k, v]) => (M.profile[k] || '') !== v)) M.profile = { ...M.profile, ...p, updated: Date.now() };
  Object.assign(S, {
    geminiKey: $('#kGem').value.trim(), groqKey: $('#kGroq').value.trim(), orKey: $('#kOr').value.trim(),
    geminiModel: $('#mGem').value.trim() || DEFAULTS.geminiModel, groqModel: $('#mGroq').value.trim() || DEFAULTS.groqModel, orModel: $('#mOr').value.trim() || DEFAULTS.orModel,
    clientId: $('#sCid').value.trim(), deviceName: $('#sDev').value.trim() || DEFAULTS.deviceName,
    camMood: $('#sCamMood') ? $('#sCamMood').checked : S.camMood, camPrivacy: $('#sCamPriv') ? $('#sCamPriv').checked : S.camPrivacy,
    tavilyKey: $('#kTav') ? $('#kTav').value.trim() : S.tavilyKey,
    ytKey: $('#kYt') ? $('#kYt').value.trim() : S.ytKey, ytMode: $('#sYtMode') ? $('#sYtMode').value : S.ytMode,
    voice: $('#sVoice').value, rate: +$('#sRate').value || 1, wake: $('#sWake').value === '1'
  });
}
$('#sSave').onclick = () => {
  readSettings(); save('jarvis.settings', S); saveMem();
  $('#settings').classList.remove('open'); fx.ok(); refreshChips();
  toast('Ayarlar kaydedildi.');
  if (S.clientId && !token) connectGoogle(true);
  localStorage.removeItem('jarvis.geo'); refreshWeather();
  if ($('#sCam') && camSupported()) { if ($('#sCam').value === '1' && !CAM.on) camStart(); else if ($('#sCam').value === '0' && CAM.on) camStop(); }
  camPrivacy();
  stopRec(true); resumeWake();
};

/* =========================================================
   AÇILIŞ SEKANSI
   ========================================================= */
async function bootSequence() {
  const lines = [
    ['ÇEKİRDEK SİSTEMLER · SÜRÜM ' + JARVIS_VERSION + ($('#kTav') ? '' : ' (index.html ESKİ!)'), $('#kTav') ? 'TAMAM' : 'GÜNCELLE'],
    ['İNTERNET ARAMA', S.tavilyKey ? 'TAVILY' : 'VİKİPEDİ'],
    ['BELGE / PDF MODÜLÜ', $('#docv') ? 'TAMAM' : 'GÜNCELLE'],
    ['KAMERA · YÜZ TANIMA', !camSupported() ? 'BU CİHAZDA YOK' : S.camOn ? (faceData() ? 'AÇIK' : 'YÜZ BEKLİYOR') : 'KAPALI'],
    ['SES SENTEZİ · TÜRKÇE', 'speechSynthesis' in window ? 'TAMAM' : 'YOK'],
    ['KONUŞMA TANIMA', SR ? 'TAMAM' : 'KLAVYE'],
    ['BEYİN YÖNLENDİRİCİ', hasBrain() ? providers().map(p => p.name).join(' › ').toUpperCase() : 'YEREL MOD'],
    ['GOOGLE ARAYÜZÜ', S.clientId ? 'HAZIR' : 'AYAR BEKLİYOR'],
    ['HAFIZA BANKASI', M.facts.length + ' KAYIT'],
    ['CİHAZ AĞI · ' + S.deviceName.toUpperCase(), 'ÇEVRİMİÇİ']
  ];
  const box = $('#bootLines'), bar = $('#bootBar b');
  for (let i = 0; i < lines.length; i++) {
    const d = document.createElement('div'); d.innerHTML = `▸ ${esc(lines[i][0])} <b>${esc(lines[i][1])}</b>`;
    box.appendChild(d); bar.style.width = ((i + 1) / lines.length * 100) + '%';
    await sleep(230 + Math.random() * 180);
  }
  $('#bootBtn').classList.add('ready');
}

$('#bootBtn').onclick = async () => {
  fx.boot();
  try { speechSynthesis.speak(new SpeechSynthesisUtterance('')); } catch {} // iOS ses kilidini aç
  $('#boot').classList.add('gone');
  sizeCanvas(); refreshChips(); habitOpen();
  renderMails(); renderTasks(); renderWhatsApp(); bindMemPage(); bindCamera(); bindCamWin();
  if (S.camOn && camSupported()) camStart();
  // geçmiş sohbetin son birkaç satırı
  M.history.slice(-4).forEach(h => addLog(h.r, h.c, h.d !== S.deviceName ? h.d : ''));
  if (S.clientId && S.googleWanted && !token) connectGoogle(true);
  if (token) afterGoogle();
  refreshWeather();
  loadNews().catch(() => {});

  await sleep(500);
  if (!M.profile.name) {
    await speak('Merhaba. Ben Jarvis, kişisel asistanınız. Sizi tanımak isterim. Lütfen adınızı ve size nasıl hitap etmemi istediğinizi yazın.');
    openSettings();
  } else {
    const hr = new Date().getHours();
    const g = hr < 5 ? 'İyi geceler' : hr < 12 ? 'Günaydın' : hr < 18 ? 'İyi günler' : hr < 22 ? 'İyi akşamlar' : 'İyi geceler';
    const briefed = await morningBrief();
    let msg = briefed ? '' : `${g} ${M.profile.name}. Tüm sistemler çevrimiçi.`;
    const ivN = Object.keys(M.mem.interview.answers).length;
    if (!M.mem.interview.done && load('jarvis.ivOffer', '') !== ymd(new Date())) {
      save('jarvis.ivOffer', ymd(new Date())); offerInterview = true;
      msg += ivN ? ' Tanışma sohbetimiz yarım kalmıştı, devam edelim mi?' : ' Seni daha iyi tanıyabilmem için beş dakikalık bir tanışma sohbeti yapalım mı?';
    }
    msg = msg.trim();
    if (msg) { addLog('j', msg); await speak(msg); }
  }
  // dünün sohbetlerini hafızaya işle (bulut beyin yapmadıysa)
  const today0 = new Date(ymd(new Date())).getTime();
  if (M.mem.digestAt < today0 - 3 * 3600e3) setTimeout(() => { if (!busy && !interviewOn) runDigest(false); }, 25000);
  resumeWake();
};

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.addEventListener('load', () => { initGoogle(); });
bootSequence();
