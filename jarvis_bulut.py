#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
J.A.R.V.I.S — Bulut Beyin
GitHub Actions bu dosyayı 15 dakikada bir çalıştırır. Bilgisayar kapalıyken bile:
  • sabah brifingini telefona bildirim olarak gönderir,
  • toplantılardan önce hatırlatır,
  • acil/önemli mailleri haber verir,
  • (dengeli/sık modda) yağmur ve bekleyen WhatsApp mesajları için uyarır,
  • gece günün sohbetlerini hafızaya işler,
  • pazar akşamı haftalık rapor hazırlar.

Gizlilik: Bu depo herkese açık olabilir, bu yüzden program kişisel hiçbir bilgiyi
GitHub kayıtlarına (log) YAZMAZ; sadece sayılar yazar. Anahtarlar GitHub "Secrets"
içinde durur. Bildirimler uçtan uca şifreli Web Push ile gönderilir.

Gerekli GitHub Secrets:
  G_CLIENT_ID, G_CLIENT_SECRET, G_REFRESH_TOKEN   (PC ajanında: py jarvis_ajan.py --bulut)
  GROQ_KEY ve/veya GEMINI_KEY                      (isteğe bağlı; yoksa şablon metinler kullanılır)
"""
import json, os, re, sys, time, urllib.error, urllib.parse, urllib.request, uuid
from datetime import datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
    TZ = ZoneInfo(os.environ.get('JARVIS_TZ', 'Europe/Istanbul'))
except Exception:  # pragma: no cover
    TZ = timezone(timedelta(hours=3))

ENV = os.environ
NOW = datetime.now(TZ)
if ENV.get('JARVIS_NOW'):                       # test için
    NOW = datetime.fromisoformat(ENV['JARVIS_NOW']).astimezone(TZ)
TODAY = NOW.strftime('%Y-%m-%d')
NOW_TS = NOW.timestamp()
LOG = []


def log(*a):  # sadece sayısal/genel bilgi yazılır
    LOG.append(' '.join(str(x) for x in a))
    print(*a, flush=True)


# ------------------------------------------------------------------ HTTP
def http(method, url, data=None, headers=None, timeout=40):
    if isinstance(data, (dict, list)):
        data = json.dumps(data, ensure_ascii=False).encode('utf-8')
        headers = {**(headers or {}), 'Content-Type': 'application/json'}
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            b = r.read()
            try:
                return r.status, json.loads(b) if b else None
            except Exception:
                return r.status, b.decode('utf-8', 'ignore')
    except urllib.error.HTTPError as e:
        b = e.read()
        try:
            return e.code, json.loads(b)
        except Exception:
            return e.code, b.decode('utf-8', 'ignore')


# ------------------------------------------------------------------ Google
class Google:
    def __init__(self):
        st, j = http('POST', 'https://oauth2.googleapis.com/token', urllib.parse.urlencode({
            'client_id': ENV['G_CLIENT_ID'], 'client_secret': ENV['G_CLIENT_SECRET'],
            'refresh_token': ENV['G_REFRESH_TOKEN'], 'grant_type': 'refresh_token'}).encode(),
            {'Content-Type': 'application/x-www-form-urlencoded'})
        if st != 200:
            raise SystemExit(f'Google oturumu yenilenemedi (HTTP {st}). Refresh token süresi dolmuş olabilir: '
                             'PC ajanında "py jarvis_ajan.py --bulut" çalıştırıp G_REFRESH_TOKEN secret\'ını güncelleyin.')
        self.tok = j['access_token']
        self.ids = {}

    def get(self, url):
        st, j = http('GET', url, headers={'Authorization': 'Bearer ' + self.tok})
        if st != 200:
            raise RuntimeError(f'HTTP {st}')
        return j

    # Drive appDataFolder: Jarvis'in gizli klasörü
    def app_id(self, name):
        if name not in self.ids:
            q = urllib.parse.quote(f"name='{name}'")
            j = self.get(f'https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q={q}&fields=files(id)')
            self.ids[name] = (j.get('files') or [{}])[0].get('id')
        return self.ids[name]

    def app_read(self, name, default=None):
        fid = self.app_id(name)
        if not fid:
            return default
        st, j = http('GET', f'https://www.googleapis.com/drive/v3/files/{fid}?alt=media', headers={'Authorization': 'Bearer ' + self.tok})
        if st != 200:
            return default
        if isinstance(j, str):
            try:
                j = json.loads(j)
            except Exception:
                return default
        return j

    def app_write(self, name, obj):
        fid = self.app_id(name)
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        if fid:
            st, _ = http('PATCH', f'https://www.googleapis.com/upload/drive/v3/files/{fid}?uploadType=media', body,
                         {'Authorization': 'Bearer ' + self.tok, 'Content-Type': 'application/json'})
            if st == 200:
                return
        b = 'jrv' + uuid.uuid4().hex
        meta = json.dumps({'name': name, 'parents': ['appDataFolder']})
        mp = (f'--{b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n'
              f'--{b}\r\nContent-Type: application/json\r\n\r\n').encode() + body + f'\r\n--{b}--'.encode()
        st, j = http('POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', mp,
                     {'Authorization': 'Bearer ' + self.tok, 'Content-Type': 'multipart/related; boundary=' + b})
        if st in (200, 201):
            self.ids[name] = j['id']


# ------------------------------------------------------------------ yapay zeka (kısa metinler için)
def llm(system, user, max_tokens=700):
    if ENV.get('GROQ_KEY'):
        st, j = http('POST', 'https://api.groq.com/openai/v1/chat/completions', {
            'model': ENV.get('GROQ_MODEL', 'openai/gpt-oss-120b'), 'temperature': 0.7, 'max_tokens': max_tokens + 600,
            'reasoning_effort': 'low', 'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': user}]},
            {'Authorization': 'Bearer ' + ENV['GROQ_KEY']})
        if st == 200:
            t = (j.get('choices') or [{}])[0].get('message', {}).get('content', '').strip()
            if t:
                return t
        log('groq', st)
    if ENV.get('GEMINI_KEY'):
        for m in ENV.get('GEMINI_MODELS', 'gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.8-flash').split(','):
            st, j = http('POST', f'https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent', {
                'systemInstruction': {'parts': [{'text': system}]}, 'contents': [{'role': 'user', 'parts': [{'text': user}]}],
                'generationConfig': {'temperature': 0.7, 'maxOutputTokens': max_tokens + 1500}}, {'x-goog-api-key': ENV['GEMINI_KEY']})
            if st == 200:
                t = ''.join(p.get('text', '') for p in (j.get('candidates') or [{}])[0].get('content', {}).get('parts', [])).strip()
                if t:
                    return t
            log('gemini', m, st)
    return ''


def strip_md(t):
    return re.sub(r'\[\[[^\]]*\]\]', '', re.sub(r'[*#_`>]', '', t or '')).strip()


# ------------------------------------------------------------------ bildirim (Web Push)
class Push:
    def __init__(self, g):
        self.g = g
        self.cfg = g.app_read('push-config.json', {}) or {}
        self.changed = False
        self.sent = 0
        try:
            self.email = g.get('https://gmail.googleapis.com/gmail/v1/users/me/profile').get('emailAddress', '')
        except Exception:
            self.email = ''

    def ok(self):
        return bool(self.cfg.get('privateKey') and self.cfg.get('subs'))

    def send(self, title, body, tag=None):
        if ENV.get('JARVIS_DRYRUN'):
            print('[BİLDİRİM]', title, '|', body)
            self.sent += 1
            return
        if not self.ok():
            return
        from pywebpush import webpush, WebPushException
        payload = json.dumps({'title': title, 'body': body[:480], 'tag': tag, 'url': './'}, ensure_ascii=False)
        keep = []
        for s in self.cfg['subs']:
            try:
                webpush(subscription_info=s['sub'], data=payload, vapid_private_key=self.cfg['privateKey'],
                        vapid_claims={'sub': 'mailto:' + (self.email or 'jarvis@localhost')}, ttl=6 * 3600)
                keep.append(s)
                self.sent += 1
            except WebPushException as e:
                code = getattr(e.response, 'status_code', 0)
                log('push hata', code)
                if code not in (404, 410):
                    keep.append(s)
                else:
                    self.changed = True
            except Exception as e:  # pragma: no cover
                log('push hata', type(e).__name__)
                keep.append(s)
        self.cfg['subs'] = keep

    def save(self):
        if self.changed:
            self.g.app_write('push-config.json', self.cfg)


# ------------------------------------------------------------------ veriler
def tr_lower(s):
    return (s or '').replace('I', 'ı').replace('İ', 'i').lower()


def similar(a, b):
    x, y = re.sub(r'\W+', ' ', tr_lower(a)).strip(), re.sub(r'\W+', ' ', tr_lower(b)).strip()
    return bool(x and y and (x == y or x in y or y in x))


def calendar_events(g, start, end):
    q = urllib.parse.urlencode({'singleEvents': 'true', 'orderBy': 'startTime', 'maxResults': 30,
                                'timeMin': start.isoformat(), 'timeMax': end.isoformat()})
    out = []
    for e in g.get('https://www.googleapis.com/calendar/v3/calendars/primary/events?' + q).get('items', []):
        if e.get('status') == 'cancelled':
            continue
        s = e.get('start', {})
        if 'dateTime' in s:
            st = datetime.fromisoformat(s['dateTime'].replace('Z', '+00:00')).astimezone(TZ)
            out.append({'id': e.get('id'), 'title': e.get('summary') or '(başlıksız)', 'loc': e.get('location') or '', 'start': st, 'allday': False})
        else:
            out.append({'id': e.get('id'), 'title': e.get('summary') or '(başlıksız)', 'loc': '', 'start': None, 'allday': True})
    return out


def unread_mails(g, q, n=15):
    lst = g.get('https://gmail.googleapis.com/gmail/v1/users/me/messages?' + urllib.parse.urlencode({'q': q, 'maxResults': n})).get('messages', [])
    out = []
    for m in lst:
        try:
            j = g.get(f"https://gmail.googleapis.com/gmail/v1/users/me/messages/{m['id']}?format=metadata&metadataHeaders=From&metadataHeaders=Subject")
        except Exception:
            continue
        H = {h['name'].lower(): h['value'] for h in j.get('payload', {}).get('headers', [])}
        frm = H.get('from', '')
        name = re.sub(r'<.*?>', '', frm).replace('"', '').strip() or frm
        out.append({'id': m['id'], 'from': name, 'fromRaw': frm.lower(), 'subject': H.get('subject', '(konusuz)'), 'labels': j.get('labelIds', [])})
    return out


def weather(city):
    try:
        st, j = http('GET', 'https://geocoding-api.open-meteo.com/v1/search?' + urllib.parse.urlencode({'name': city.split(',')[0].strip(), 'count': 1, 'language': 'tr'}))
        r = (j or {}).get('results', [None])[0] if st == 200 else None
        if not r:
            return None
        st, w = http('GET', 'https://api.open-meteo.com/v1/forecast?' + urllib.parse.urlencode({
            'latitude': r['latitude'], 'longitude': r['longitude'], 'timezone': 'auto', 'forecast_days': 1,
            'current': 'temperature_2m,weather_code', 'hourly': 'precipitation_probability',
            'daily': 'temperature_2m_max,temperature_2m_min,precipitation_probability_max'}))
        if st != 200:
            return None
        hours = [(int(t[11:13]), p) for t, p in zip(w['hourly']['time'], w['hourly']['precipitation_probability'])]
        return {'city': r['name'], 'temp': round(w['current']['temperature_2m']), 'code': w['current']['weather_code'],
                'max': round(w['daily']['temperature_2m_max'][0]), 'min': round(w['daily']['temperature_2m_min'][0]),
                'rain': w['daily']['precipitation_probability_max'][0], 'hours': hours}
    except Exception:
        return None


WMO = {0: 'açık', 1: 'az bulutlu', 2: 'parçalı bulutlu', 3: 'kapalı', 45: 'sisli', 48: 'sisli', 51: 'çisentili', 53: 'çisentili', 55: 'çisentili',
       61: 'hafif yağmurlu', 63: 'yağmurlu', 65: 'sağanak yağışlı', 71: 'hafif karlı', 73: 'karlı', 75: 'yoğun karlı', 80: 'sağanaklı',
       81: 'sağanaklı', 82: 'şiddetli sağanaklı', 95: 'fırtınalı', 96: 'dolulu fırtınalı', 99: 'dolulu fırtınalı'}


def birthdays(mem, days=1):
    out = []
    for p in mem.get('people', []):
        b = p.get('birthday') or ''
        m = re.match(r'(\d{2})\.(\d{2})', b)
        if not m:
            continue
        for k in range(days + 1):
            d = NOW + timedelta(days=k)
            if d.day == int(m.group(1)) and d.month == int(m.group(2)):
                out.append((p['name'], k))
    return out


def persona(mem, profile):
    traits = '; '.join(t['text'] for t in mem.get('traits', [])[-25:])
    people = ', '.join(f"{p['name']} ({p.get('rel', '')})" for p in mem.get('people', [])[:25])
    return (f"Sen JARVIS'sin: {profile.get('name') or 'kullanıcının'} kişisel asistanı. Ona \"{profile.get('hitap') or 'efendim'}\" diye hitap et. "
            "Sakin, zeki, kibar, ince esprili; onu yıllardır tanıyan sadık bir dost gibisin ama asla ortak anı uydurmazsın. Türkçe yaz.\n"
            f"Hakkında: {profile.get('about') or ''}\nBildiklerin: {traits}\nHayatındaki insanlar: {people}\n"
            f"Şu an: {NOW.strftime('%d.%m.%Y %H:%M')}, {['Pazartesi','Salı','Çarşamba','Perşembe','Cuma','Cumartesi','Pazar'][NOW.weekday()]}.")


# ------------------------------------------------------------------ görevler
def morning_brief(g, push, state, mem, profile):
    bt = profile.get('briefTime') or '08:30'
    try:
        bh, bm = [int(x) for x in bt.split(':')]
    except Exception:
        bh, bm = 8, 30
    if state.get('brief') == TODAY or NOW.hour >= 13 or (NOW.hour, NOW.minute) < (bh, bm) or NOW.hour < 5:
        return
    facts = []
    w = weather(profile.get('city') or 'İstanbul')
    if w:
        rain_h = [h for h, p in w['hours'] if h >= NOW.hour and p >= 60]
        facts.append(f"Hava ({w['city']}): şu an {w['temp']}°, {WMO.get(w['code'], '')}; en yüksek {w['max']}°, en düşük {w['min']}°"
                     + (f"; saat {rain_h[0]} civarı yağmur bekleniyor (%{w['rain']})" if rain_h else ''))
    try:
        ev = calendar_events(g, NOW.replace(hour=0, minute=0, second=0), NOW.replace(hour=23, minute=59, second=59))
        if ev:
            facts.append('Bugünkü takvim: ' + '; '.join(('tüm gün' if e['allday'] else e['start'].strftime('%H:%M')) + ' ' + e['title'] + (f" ({e['loc']})" if e['loc'] else '') for e in ev[:6]))
        else:
            facts.append('Bugün takvim boş.')
    except Exception as e:
        log('takvim', type(e).__name__)
    try:
        ms = unread_mails(g, 'is:unread in:inbox is:important newer_than:2d', 10)
        if ms:
            facts.append(f'{len(ms)} okunmamış önemli mail; ilkleri: ' + '; '.join(f"{m['from']}: {m['subject']}" for m in ms[:3]))
    except Exception as e:
        log('gmail', type(e).__name__)
    try:
        tl = g.get('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=50').get('items', [])
        due = [t['title'] for t in tl if t.get('due', '')[:10] and t['due'][:10] <= TODAY and t.get('title')]
        if due:
            facts.append('Bugün/gecikmiş görevler: ' + ', '.join(due[:5]))
    except Exception as e:
        log('görev', type(e).__name__)
    for name, k in birthdays(mem, 1):
        facts.append(f"{name} için doğum günü {'BUGÜN' if k == 0 else 'yarın'}")
    loops = [l for l in mem.get('loops', []) if not l.get('done') and l.get('due') and l['due'] <= TODAY]
    if loops:
        facts.append('Bugün sorulacak/hatırlatılacak: ' + '; '.join(l['text'] for l in loops[:4]))
    wa = g.app_read('whatsapp.json', None)
    if wa and NOW_TS * 1000 - wa.get('updated', 0) < 12 * 3600e3:
        waiting = sorted({m['sender'] for m in wa.get('messages', []) if m.get('present')})
        if waiting:
            facts.append('WhatsApp\'ta bekleyenler: ' + ', '.join(waiting[:5]))
    name = profile.get('hitap') or profile.get('name') or ''
    text = ''
    if ENV.get('GROQ_KEY') or ENV.get('GEMINI_KEY'):
        text = strip_md(llm(persona(mem, profile) + '\nBir telefon BİLDİRİMİ için kısa, sıcak, kişisel bir sabah brifingi yaz: en fazla 4 kısa cümle, 350 karakteri geçmesin. Sadece verilen bilgileri kullan; en önemlisini öne al. Liste, emoji, başlık kullanma.',
                                '\n'.join(facts) or 'Bugün için özel bir şey yok.', 400))
    if not text:
        text = ' '.join(facts)[:450] or 'Bugün için özel bir şey görünmüyor. İyi bir gün dilerim.'
    push.send(f'☀️ Günaydın {name}'.strip(), text, 'brifing')
    state['brief'] = TODAY
    log('brifing gönderildi', len(facts), 'bilgi')


def event_reminders(g, push, state):
    try:
        ev = calendar_events(g, NOW, NOW + timedelta(minutes=35))
    except Exception as e:
        log('takvim', type(e).__name__)
        return
    rem = state.setdefault('ev', {})
    for e in ev:
        if e['allday'] or not e['start']:
            continue
        mins = int((e['start'] - NOW).total_seconds() // 60)
        key = f"{e['id']}@{e['start'].isoformat()}"
        if 0 < mins <= 25 and key not in rem:
            push.send(f'⏰ {mins} dakika sonra', e['title'] + (f" · {e['loc']}" if e['loc'] else ''), 'ev-' + (e['id'] or '')[:20])
            rem[key] = time.time()
            log('etkinlik hatırlatması')


URGENT = re.compile(r'acil|urgent|son gün|bugün son|son ödeme günü|güvenlik uyarısı|şüpheli|yeni giriş|şifre sıfırla|hesabınız|mahkeme|icra|tebligat', re.I)
IMPORTANT = re.compile(r'fatura|ödeme|banka|toplantı|son tarih|randevu|vergi|sgk|maaş|teklif|sözleşme|mülakat|kargo', re.I)


def mail_alerts(g, push, state, mem, profile, level):
    try:
        ms = unread_mails(g, 'is:unread in:inbox newer_than:1d -category:promotions -category:social', 15)
    except Exception as e:
        log('gmail', type(e).__name__)
        return
    seen = state.setdefault('mail', {})
    vip = [v.strip().lower() for v in (profile.get('vip') or '').split(',') if v.strip()]
    people = [tr_lower(p['name']) for p in mem.get('people', []) if len(p.get('name', '')) > 2]
    hits = []
    for m in ms:
        if m['id'] in seen:
            continue
        seen[m['id']] = time.time()
        is_vip = any(v in m['fromRaw'] for v in vip) or any(p in tr_lower(m['from']) for p in people)
        urgent = bool(URGENT.search(m['subject']))
        imp = 'IMPORTANT' in m['labels'] and bool(IMPORTANT.search(m['subject']))
        if is_vip or urgent or (level in ('dengeli', 'sik') and imp) or (level == 'sik' and 'IMPORTANT' in m['labels']):
            hits.append(m)
    if not hits:
        return
    if len(hits) == 1:
        push.send(f"📧 {hits[0]['from']}", hits[0]['subject'], 'mail-' + hits[0]['id'])
    else:
        push.send(f'📧 {len(hits)} önemli mail', '; '.join(f"{m['from']}: {m['subject']}" for m in hits[:3]), 'mail')
    log('mail uyarısı', len(hits))


def rain_alert(push, state, profile):
    if state.get('rain') == TODAY or not (8 <= NOW.hour < 20):
        return
    w = weather(profile.get('city') or 'İstanbul')
    if not w:
        return
    soon = [(h, p) for h, p in w['hours'] if NOW.hour < h <= NOW.hour + 2 and p >= 70]
    if soon:
        push.send('☂ Yağmur geliyor', f"{w['city']}'da saat {soon[0][0]} civarı yağmur bekleniyor (%{soon[0][1]}). Dışarı çıkacaksan şemsiyeni al.", 'yagmur')
        state['rain'] = TODAY
        log('yağmur uyarısı')


def whatsapp_alerts(g, push, state, mem, level):
    wa = g.app_read('whatsapp.json', None)
    if not wa or NOW_TS * 1000 - wa.get('updated', 0) > 30 * 60e3:
        return
    known = [tr_lower(p['name']).split(' ')[0] for p in mem.get('people', []) if p.get('name')]
    done = state.setdefault('wa', {})
    groups = {}
    for m in wa.get('messages', []):
        if m.get('present'):
            groups.setdefault(m['sender'], []).append(m)
    for sender, ms in groups.items():
        first = min(m['t'] for m in ms) / 1000
        wait_h = (NOW_TS - first) / 3600
        key = f'{sender}@{TODAY}'
        important = any(k and k in tr_lower(sender) for k in known)
        if key in done or wait_h < (2 if level == 'sik' else 3) or (level != 'sik' and not important):
            continue
        push.send(f'💬 {sender} bekliyor', f'{len(ms)} mesajına {int(wait_h)} saattir bakmadın.' + (f" Son mesaj: {ms[-1].get('text', '')[:120]}" if ms[-1].get('text') else ''), 'wa-' + sender[:20])
        done[key] = time.time()
        log('whatsapp uyarısı')


EXTRACT = ('SADECE geçerli bir JSON döndür. Şema: {"traits":[{"cat":"sen|tercih|aliskanlik|hedef|sinir","text":""}],'
           '"people":[{"name":"","rel":"","birthday":"GG.AA veya boş","notes":""}],"episodes":[{"date":"YYYY-AA-GG","text":""}],'
           '"loops":[{"text":"","due":"YYYY-AA-GG veya boş"}],"done_loops":[""]}. Sadece gerçekten söyleneni yaz, uydurma.')


def parse_json(t):
    a, b = t.find('{'), t.rfind('}')
    if a < 0 or b <= a:
        raise ValueError('json yok')
    return json.loads(re.sub(r',\s*([}\]])', r'\1', t[a:b + 1]))


def nightly_digest(g, state):
    if not (2 <= NOW.hour < 5) or state.get('digest_day') == TODAY or not (ENV.get('GROQ_KEY') or ENV.get('GEMINI_KEY')):
        return
    state['digest_day'] = TODAY
    M = g.app_read('jarvis-memory.json', None)
    if not M:
        return
    mem = M.setdefault('mem', {})
    since = mem.get('digestAt', 0)
    msgs = [h for h in M.get('history', []) if h.get('t', 0) > since and not str(h.get('c', '')).startswith('(')]
    if sum(1 for h in msgs if h.get('r') == 'u') < 3:
        return
    convo = '\n'.join(f"[{datetime.fromtimestamp(h['t'] / 1000, TZ).strftime('%d.%m %H:%M')}] {'Kullanıcı' if h['r'] == 'u' else 'Jarvis'}: {str(h['c'])[:400]}" for h in msgs)
    known = '; '.join(t['text'] for t in mem.get('traits', [])[-40:])
    raw = llm(f"Sen Jarvis'in hafıza modülüsün. Bugün {TODAY}. Sohbetlerden kullanıcı hakkında KALICI değeri olan yeni bilgileri, kişileri, kayda değer olayları ve ileride sorulacak konuları çıkar. Sıradan komutları kaydetme; bilinenleri tekrar ekleme.\nBilinenler: {known}\n{EXTRACT}", convo, 1200)
    try:
        j = parse_json(raw)
    except Exception:
        log('sindirme: geçersiz cevap')
        return
    # en güncel hafızayı yeniden oku ve üzerine ekle (uygulama arada yazmış olabilir)
    M = g.app_read('jarvis-memory.json', M)
    mem = M.setdefault('mem', {})
    for k in ('traits', 'people', 'episodes', 'loops'):
        mem.setdefault(k, [])
    t = int(time.time() * 1000)
    n = 0
    for x in j.get('traits', []):
        if x.get('text') and not any(similar(x['text'], y['text']) for y in mem['traits']):
            mem['traits'].append({'id': uuid.uuid4().hex[:12], 'cat': x.get('cat') or 'sen', 'text': x['text'], 't': t, 'src': 'gece özeti'})
            n += 1
    for p in j.get('people', []):
        if p.get('name') and not any(similar(p['name'], y['name']) for y in mem['people']):
            mem['people'].append({'id': uuid.uuid4().hex[:12], 'name': p['name'], 'rel': p.get('rel', ''), 'notes': p.get('notes', ''), 'birthday': p.get('birthday', ''), 't': t, 'src': 'gece özeti'})
            n += 1
    for e in j.get('episodes', []):
        if e.get('text') and not any(similar(e['text'], y['text']) for y in mem['episodes']):
            mem['episodes'].append({'id': uuid.uuid4().hex[:12], 'date': e.get('date') or TODAY, 'text': e['text'], 't': t})
            n += 1
    for l in j.get('loops', []):
        if l.get('text') and not any(similar(l['text'], y['text']) and not y.get('done') for y in mem['loops']):
            mem['loops'].append({'id': uuid.uuid4().hex[:12], 'text': l['text'], 'due': l.get('due') or '', 'created': TODAY, 'done': False, 't': t, 'src': 'gece özeti'})
            n += 1
    for d in j.get('done_loops', []):
        for y in mem['loops']:
            if not y.get('done') and d and similar(d, y['text']):
                y['done'] = True
                y['t'] = t
    mem['digestAt'] = t
    M['updated'] = t
    g.app_write('jarvis-memory.json', M)
    log('gece sindirmesi', n, 'yeni kayıt')


def weekly_report(g, push, state, mem, profile):
    # Pazar 19:30-22:00 arası, haftada bir
    if NOW.weekday() != 6 or not ((NOW.hour, NOW.minute) >= (19, 30) and NOW.hour < 22) or state.get('week') == TODAY:
        return
    state['week'] = TODAY
    facts = []
    try:
        ev = calendar_events(g, NOW - timedelta(days=7), NOW)
        facts.append(f'Bu hafta {len(ev)} etkinlik: ' + ', '.join(e['title'] for e in ev[:12]))
        nxt = calendar_events(g, NOW, NOW + timedelta(days=7))
        GUN = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz']
        facts.append('Gelecek hafta: ' + '; '.join((('tüm gün ' if e['allday'] else f"{GUN[e['start'].weekday()]} {e['start'].strftime('%H:%M')} ") + e['title']) for e in nxt[:10]))
    except Exception as e:
        log('takvim', type(e).__name__)
    try:
        tl = g.get('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=true&showHidden=true&maxResults=100&updatedMin=' +
                   urllib.parse.quote((NOW - timedelta(days=7)).astimezone(timezone.utc).isoformat())).get('items', [])
        done = [t['title'] for t in tl if t.get('status') == 'completed' and t.get('title')]
        open_ = [t['title'] for t in tl if t.get('status') != 'completed' and t.get('title')]
        facts.append(f"Tamamlanan görevler ({len(done)}): {', '.join(done[:10])}")
        if open_:
            facts.append(f"Bekleyen görevler: {', '.join(open_[:10])}")
    except Exception as e:
        log('görev', type(e).__name__)
    ep = [e for e in mem.get('episodes', []) if e.get('date', '') >= (NOW - timedelta(days=7)).strftime('%Y-%m-%d')]
    if ep:
        facts.append('Bu hafta yaşananlar: ' + '; '.join(e['text'] for e in ep[-10:]))
    loops = [l['text'] for l in mem.get('loops', []) if not l.get('done')]
    if loops:
        facts.append('Açık konular: ' + '; '.join(loops[:8]))
    for name, k in birthdays(mem, 7):
        facts.append(f'{name} doğum günü {k} gün sonra')
    if not (ENV.get('GROQ_KEY') or ENV.get('GEMINI_KEY')):
        text = ' '.join(facts)
    else:
        text = strip_md(llm(persona(mem, profile) + '\nKullanıcıya pazar akşamı kısa bir HAFTALIK DEĞERLENDİRME yaz: bu hafta neler yapıldı, neler bekliyor, gelecek haftanın önemli noktaları, varsa nazik bir öneri. 5-7 cümle, samimi ama abartısız. Sadece verilen bilgileri kullan.', '\n'.join(facts), 600))
    if text:
        push.send('🗓 Haftalık değerlendirme', text[:470], 'hafta')
        reports = g.app_read('jarvis-reports.json', {}) or {}
        reports.setdefault('weekly', []).append({'date': TODAY, 'text': text})
        reports['weekly'] = reports['weekly'][-12:]
        g.app_write('jarvis-reports.json', reports)
        log('haftalık rapor')


# ------------------------------------------------------------------ ana akış
def main():
    if not all(ENV.get(k) for k in ('G_CLIENT_ID', 'G_CLIENT_SECRET', 'G_REFRESH_TOKEN')):
        print('Bulut beyin henüz kurulmamış (GitHub Secrets eksik). Atlanıyor.')
        return
    g = Google()
    M = g.app_read('jarvis-memory.json', {}) or {}
    profile, mem = M.get('profile', {}), M.get('mem', {})
    level = profile.get('proactive') or 'az'
    state = g.app_read('cloud-state.json', {}) or {}
    push = Push(g)
    quiet = NOW.hour >= 23 or NOW.hour < 8
    log(f'çalıştı: {NOW.strftime("%H:%M")} seviye={level} sessiz={quiet} cihaz={len(push.cfg.get("subs", []))}')
    steps = [lambda: morning_brief(g, push, state, mem, profile)]
    if not quiet:
        steps += [lambda: event_reminders(g, push, state), lambda: mail_alerts(g, push, state, mem, profile, level),
                  lambda: weekly_report(g, push, state, mem, profile)]
        if level in ('dengeli', 'sik'):
            steps += [lambda: rain_alert(push, state, profile), lambda: whatsapp_alerts(g, push, state, mem, level)]
    steps.append(lambda: nightly_digest(g, state))
    for st in steps:
        try:
            st()
        except Exception as e:
            log('adım hatası', type(e).__name__)
    # eski kayıtları temizle
    cut = time.time() - 3 * 86400
    for k in ('ev', 'mail', 'wa'):
        state[k] = {a: b for a, b in state.get(k, {}).items() if b > cut}
    state['last'] = time.time()
    g.app_write('cloud-state.json', state)
    g.app_write('cloud-status.json', {'last': int(time.time() * 1000), 'devices': len(push.cfg.get('subs', [])), 'sent': push.sent,
                                      'llm': bool(ENV.get('GROQ_KEY') or ENV.get('GEMINI_KEY'))})
    push.save()
    log('bitti, gönderilen bildirim:', push.sent)


if __name__ == '__main__':
    main()
