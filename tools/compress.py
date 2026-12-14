"""
כיווץ שיעורים שהועלו לתיקיית הדרייב, במקום (אותו מזהה קובץ, אותו קישור).
שמע: MP3 מונו 48kbps (מתאים לדיבור, בלי הבדל נשמע). וידאו: H.264 עד 720p.
רץ ב-GitHub Actions. את רשימת הקבצים ואת ההחלפה בדרייב עושה שרת ה-Apps Script של האתר
(בחשבון בעל התיקייה), שמזהה את הריצה לפי טוקן OIDC חתום של GitHub – בלי סיסמה משותפת. הקבצים עצמם ציבוריים בקישור, אז ההורדה ישירה.
"""
import base64, json, os, subprocess, sys, tempfile, time
import requests

API = 'https://script.google.com/macros/s/AKfycby5jNZaxEV3nthZrsF0QgEL8E-rc07TWh7jJg0hDpIPQUI1DqQvn2aQNQ9IQFOb2nP-/exec'
SITE = 'https://avigadyair.github.io/shiurei-harav-binyamin/'
KEY = 'AIzaSyBociU9iYwEuHmN_sekafxJUyejwU106nA'
def oidc_token():
    r = requests.get(os.environ['ACTIONS_ID_TOKEN_REQUEST_URL'] + '&audience=shiurei-harav-binyamin',
                     headers={'Authorization': 'bearer ' + os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']}, timeout=30)
    return r.json()['value']
DRY = (os.environ.get('DRY_RUN') or '').lower() == 'true'
MAX_UPLOAD = 34 * 1024 * 1024        # הסקריפט מקבל עד ~50MB אחרי base64
DEADLINE = time.time() + 5 * 3600

def call(body):
    body = dict(body, token=oidc_token())   # טוקן חדש לכל קריאה (תוקף קצר)
    for attempt in range(3):
        try:
            r = requests.post(API, data=json.dumps(body).encode(), headers={'Content-Type': 'text/plain;charset=utf-8'}, timeout=300)
            j = r.json()
            if not j.get('ok'): raise RuntimeError(j.get('error'))
            return j
        except Exception as e:
            if attempt == 2: raise
            print('  ניסיון חוזר:', e); time.sleep(10)

def download(fid, path):
    urls = [(f'https://www.googleapis.com/drive/v3/files/{fid}?alt=media&key={KEY}', {'Referer': SITE}),
            (f'https://drive.usercontent.google.com/download?id={fid}&export=download&confirm=t', {})]
    for u, h in urls:
        with requests.get(u, headers=h, stream=True, timeout=600) as r:
            if r.status_code == 200 and 'text/html' not in r.headers.get('Content-Type', ''):
                with open(path, 'wb') as fh:
                    for ch in r.iter_content(8 * 1024 * 1024): fh.write(ch)
                return
            print('  הורדה נכשלה:', r.status_code, u.split('?')[0])
    raise RuntimeError('לא ניתן להוריד')

def probe(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
                       capture_output=True, text=True)
    return json.loads(r.stdout or '{}')

def mark(f):
    if not DRY: call({'action': 'mark', 'id': f['id']})

def handle(f):
    size = f['size']
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, 'in')
        download(f['id'], src)
        size = os.path.getsize(src)
        info = probe(src)
        streams = info.get('streams', [])
        has_video = any(s.get('codec_type') == 'video' and s.get('disposition', {}).get('attached_pic') != 1 for s in streams)
        a = next((s for s in streams if s.get('codec_type') == 'audio'), None)
        if not a:
            print('  אין שמע – מדלג'); mark(f); return
        br = int(info.get('format', {}).get('bit_rate') or 0)
        name = f['name']
        if has_video:
            out = os.path.join(d, 'out.mp4'); mime = 'video/mp4'
            cmd = ['ffmpeg', '-y', '-v', 'error', '-i', src, '-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-crf', '28',
                   '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-movflags', '+faststart', out]
            newname = os.path.splitext(name)[0] + '.mp4'
        else:
            ch = int(a.get('channels') or 1)
            if a.get('codec_name') == 'mp3' and ch == 1 and br and br <= 72000:
                print(f'  כבר קטן ({br//1000}kbps)'); mark(f); return
            out = os.path.join(d, 'out.mp3'); mime = 'audio/mpeg'
            cmd = ['ffmpeg', '-y', '-v', 'error', '-i', src, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'libmp3lame',
                   '-b:a', '48k', '-map_metadata', '0', out]
            newname = os.path.splitext(name)[0] + '.mp3'
        subprocess.run(cmd, check=True)
        new = os.path.getsize(out)
        print(f'  {size/1e6:.1f}MB → {new/1e6:.1f}MB')
        if new > size * 0.85:
            print('  החיסכון קטן – משאיר את המקור'); mark(f); return
        if new > MAX_UPLOAD:
            print('  גדול מדי להחלפה דרך הסקריפט – משאיר את המקור'); mark(f); return
        if DRY: return
        with open(out, 'rb') as fh: data = base64.b64encode(fh.read()).decode()
        call({'action': 'replace', 'id': f['id'], 'name': newname, 'mime': mime, 'origBytes': size, 'data': data})

def main():
    files = call({'action': 'pending'})['files']
    print(f'{len(files)} קבצים לכיווץ{" – בדיקה בלבד" if DRY else ""}')
    if not files: return
    for i, f in enumerate(files, 1):
        if time.time() > DEADLINE:
            print('נגמר הזמן לריצה הזו, ממשיכים בריצה הבאה'); break
        print(f'[{i}/{len(files)}] {f["name"]}')
        try:
            handle(f)
        except Exception as e:
            print('  שגיאה:', e)
    print('סיום')

if __name__ == '__main__':
    main()
