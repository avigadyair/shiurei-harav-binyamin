"""בודק את האפליקציה באמולטור ושומר תוצאות ב-results.json ובצילומי מסך."""
import json, re, subprocess, sys, time, urllib.request

OUT, MODE = sys.argv[1], sys.argv[2]
PKG = 'com.avigad.shiurimbinyamin'
R = {'mode': MODE, 'steps': []}

def sh(cmd):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True).stdout

def shot(name):
    subprocess.run(f'adb exec-out screencap -p > "{OUT}/{name}.png"', shell=True)

def step(name, ok, **info):
    R['steps'].append(dict(name=name, ok=bool(ok), **info))
    print(('OK  ' if ok else 'FAIL'), name, info, flush=True)

_n = [0]
def keep(name, text):
    _n[0] += 1
    open(f'{OUT}/dump-{_n[0]:02d}-{name}.txt', 'w').write(text)

def session_state():
    d = sh('adb shell dumpsys media_session')
    keep('media_session', d)
    i = d.find('package=' + PKG)
    if i < 0:
        i = d.find(PKG)
    if i < 0:
        return None
    m = re.search(r'state=PlaybackState \{state=([A-Z_]*)\(?(\d+)', d[i:])
    if not m:
        return None
    return int(m.group(2))  # 3 = מושמע, 2 = מושהה

def audio_started():
    uid = re.search(r'(?:userId|appId)=(\d+)', sh(f'adb shell dumpsys package {PKG}'))
    d = sh('adb shell dumpsys audio')
    keep('audio', d)
    return bool(uid) and bool(re.search(rf'u/pid:{uid.group(1)}/\d+\s+state:started', d))

def alive():
    return sh(f'adb shell pidof {PKG}').strip() != ''

# --- כלי DevTools (רק בבניית debug) ---
ws = None
def js(expr):
    global _id
    _id += 1
    ws.send(json.dumps({'id': _id, 'method': 'Runtime.evaluate', 'params': {'expression': expr, 'returnByValue': True, 'awaitPromise': True}}))
    while True:
        m = json.loads(ws.recv())
        if m.get('id') == _id:
            return m.get('result', {}).get('result', {}).get('value')
_id = 0

def connect():
    global ws
    import websocket
    for i in range(30):
        unix = sh('adb shell cat /proc/net/unix')
        m = re.search(r'webview_devtools_remote_(\d+)', unix)
        if i % 5 == 0:
            print('devtools socket', m.group(0) if m else None, len(unix), flush=True)
        if m:
            sh(f'adb forward tcp:9222 localabstract:webview_devtools_remote_{m.group(1)}')
            try:
                pages = json.load(urllib.request.urlopen('http://127.0.0.1:9222/json'))
                p = [x for x in pages if 'shiurei-harav-binyamin' in x.get('url', '')]
                if i % 5 == 0:
                    print('devtools pages', [(x.get('type'), x.get('url')) for x in pages], flush=True)
                if p:
                    ws = websocket.create_connection(p[0]['webSocketDebuggerUrl'], timeout=30, suppress_origin=True)
                    return True
            except Exception as e:
                print('devtools error', repr(e), flush=True)
        time.sleep(2)
    return False

def wait_js(expr, secs):
    t = time.time()
    while time.time() - t < secs:
        try:
            v = js(expr)
            if v:
                return v
        except Exception:
            pass
        time.sleep(2)
    return None

def tap_play_ui():
    """בלי DevTools: מוצאים את כפתור 'השמעה' בעץ הנגישות ולוחצים עליו."""
    w, h = map(int, re.search(r'(\d+)x(\d+)', sh('adb shell wm size')).groups())
    for _ in range(25):
        sh('adb shell uiautomator dump /sdcard/ui.xml')
        x = sh('adb shell cat /sdcard/ui.xml')
        for m in re.finditer(r'(?:text|content-desc)="השמעה"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', x):
            a, b, c, d = map(int, m.groups())
            if b > h * 0.15 and d < h * 0.8:  # רק כפתור שנראה במסך
                sh(f'adb shell input tap {(a + c) // 2} {(b + d) // 2}')
                keep('ui', x)
                return True
        sh(f'adb shell input swipe {w // 2} {int(h * 0.75)} {w // 2} {int(h * 0.3)} 300')
        time.sleep(2)
    keep('ui', x)
    return False

try:
    time.sleep(8)
    step('האפליקציה רצה אחרי פתיחה', alive())
    if MODE == 'debug':
        step('חיבור לדף באפליקציה', connect())
        n = wait_js("document.querySelectorAll('#list .item').length", 90)
        step('רשימת השיעורים נטענה', n, items=n)
        shot('1-list')
        js("document.getElementById('q').value='פרשת';document.getElementById('q').dispatchEvent(new Event('input',{bubbles:true}));1")
        time.sleep(2)
        hits = js("document.querySelectorAll('#list .item').length")
        step('חיפוש "פרשת" מחזיר תוצאות', hits, hits=hits)
        shot('2-search')
        js("document.getElementById('q').value='';document.getElementById('q').dispatchEvent(new Event('input',{bubbles:true}));"
           "var t=document.querySelector('[data-t=audio]');t&&t.click();1")
        time.sleep(2)
        title = js("var b=document.querySelector('#list .item [data-p]');b&&b.click();b?b.closest('.item').innerText.slice(0,80):''")
        step('לחיצה על השמעה', title, title=title)
        t1 = wait_js("var a=document.getElementById('au');a.currentTime>3&&!a.paused?a.currentTime:0", 60)
        err = js("var a=document.getElementById('au');a.error?a.error.code+' '+a.error.message:''")
        step('השיעור מתנגן', t1, currentTime=t1, error=err)
    else:
        step('לחיצה על השמעה (דרך עץ הנגישות)', tap_play_ui())
        time.sleep(20)
    shot('3-playing')
    time.sleep(3)
    st = session_state()
    step('התראה ומסך נעילה מראים שמתנגן', st == 3, state=st)
    n = sh('adb shell dumpsys notification --noredact')
    step('יש התראת השמעה', PKG in n and 'playback' in n)
    step('האודיו פעיל', audio_started())
    sh('adb shell cmd statusbar expand-notifications')
    time.sleep(2)
    shot('4-notification')
    sh('adb shell cmd statusbar collapse')

    # ברקע: מסך הבית ואז כיבוי מסך
    sh('adb shell input keyevent KEYCODE_HOME')
    time.sleep(5)
    sh('adb shell input keyevent KEYCODE_SLEEP')
    t_bg = js("document.getElementById('au').currentTime") if ws else None
    time.sleep(40)
    t_bg2 = js("document.getElementById('au').currentTime") if ws else None
    st = session_state()
    ok = st == 3 and audio_started() and alive()
    if ws:
        ok = ok and t_bg2 - t_bg > 30
    step('ממשיך להתנגן ברקע עם מסך כבוי (40 שניות)', ok, state=st, before=t_bg, after=t_bg2)
    sh('adb shell input keyevent KEYCODE_WAKEUP')
    sh('adb shell wm dismiss-keyguard')

    # כפתורי אוזניות / מסך נעילה
    sh('adb shell cmd media_session dispatch pause')
    time.sleep(3)
    st = session_state()
    paused = js("document.getElementById('au').paused") if ws else None
    step('כפתור השהיה (אוזניות) עוצר', st == 2 and paused is not False, state=st, paused=paused)
    sh('adb shell cmd media_session dispatch play')
    time.sleep(5)
    st = session_state()
    step('כפתור השמעה (אוזניות) ממשיך', st == 3, state=st)
    if ws:
        a = js("document.getElementById('au').currentTime")
        sh('adb shell cmd media_session dispatch next')
        time.sleep(2)
        b = js("document.getElementById('au').currentTime")
        step('קדימה 30 שניות', b - a >= 28, before=a, after=b)
    sh(f'adb shell am start -n {PKG}/.MainActivity')
    time.sleep(3)
    shot('5-back-in-app')
    step('האפליקציה לא קרסה', alive() and 'FATAL EXCEPTION' not in sh('adb logcat -d -b crash'))
except Exception as e:
    step('שגיאה בבדיקה', False, error=repr(e))
finally:
    R['ok'] = all(s['ok'] for s in R['steps'])
    json.dump(R, open(f'{OUT}/results.json', 'w'), ensure_ascii=False, indent=1)
    print('ALL OK' if R['ok'] else 'SOME FAILED')
