/**
 * שיעורי הרב דוד בנימין – שרת האפליקציה (Google Apps Script)
 * רץ בחשבון בעל התיקייה. בונה אינדקס של כל הקבצים בתיקייה ומקבל העלאות.
 */

const ROOT_ID = '15-yA_57o30sC0Iw86B37_dvSyC9Io1te';
const INDEX_FILE_NAME = 'shiurim-binyamin-index.json';

/* ---------- בניית האינדקס ---------- */

function buildIndex() {
  const lock = LockService.getScriptLock();
  lock.waitLock(60000);
  try { return buildIndexLocked_(); } finally { lock.releaseLock(); }
}

function buildIndexLocked_() {
  const root = DriveApp.getFolderById(ROOT_ID);
  const files = [];
  const folders = [];
  walk_(root, [], files, folders);
  const index = {
    updated: new Date().toISOString(),
    count: files.length,
    folders: folders,
    files: files
  };
  saveIndex_(JSON.stringify(index));
  return index.count;
}

function walk_(folder, path, files, folders) {
  const fit = folder.getFiles();
  while (fit.hasNext()) {
    const f = fit.next();
    if (f.isTrashed()) continue; // קבצים בפח לא מופיעים באתר
    files.push(fileEntry_(f, path, folder.getId()));
  }
  const dit = folder.getFolders();
  while (dit.hasNext()) {
    const d = dit.next();
    if (d.isTrashed()) continue;
    const p = path.concat([d.getName()]);
    folders.push({ id: d.getId(), path: p });
    walk_(d, p, files, folders);
  }
}

function fileEntry_(f, path, folderId) {
    const mime = f.getMimeType();
    return {
      id: f.getId(),
      name: f.getName(),
      mime: mime,
      type: mime.indexOf('audio') === 0 ? 'audio'
          : mime.indexOf('video') === 0 ? 'video'
          : mime === 'application/pdf' ? 'pdf' : 'other',
      size: f.getSize(),
      path: path,
      folderId: folderId,
      created: f.getDateCreated().toISOString(),
      modified: f.getLastUpdated().toISOString()
    };
}

// אחרי העלאה: מוסיפים את הקובץ לאינדקס הקיים, בלי לסרוק את כל התיקייה מחדש.
function addToIndex_(file, folder) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    let index;
    try { index = JSON.parse(readIndex_()); } catch (e) { return buildIndexLocked_(); }
    const path = folderPath_(folder);
    if (path === null) return buildIndexLocked_();
    if (folder.getId() !== ROOT_ID && !index.folders.some(function (x) { return x.id === folder.getId(); })) {
      index.folders.push({ id: folder.getId(), path: path });
    }
    index.files = index.files.filter(function (x) { return x.id !== file.getId(); });
    index.files.push(fileEntry_(file, path, folder.getId()));
    index.count = index.files.length;
    index.updated = new Date().toISOString();
    saveIndex_(JSON.stringify(index));
  } finally { lock.releaseLock(); }
}

// הנתיב של תיקייה מתחת לתיקייה הראשית, או null אם היא מחוץ לה
function folderPath_(folder) {
  const names = [];
  let f = folder;
  for (let i = 0; i < 20; i++) {
    if (f.getId() === ROOT_ID) return names.reverse();
    names.push(f.getName());
    const parents = f.getParents();
    if (!parents.hasNext()) return null;
    f = parents.next();
  }
  return null;
}

function saveIndex_(json) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('INDEX_FILE_ID');
  if (id) {
    try { DriveApp.getFileById(id).setContent(json); return; } catch (e) {}
  }
  const file = DriveApp.createFile(INDEX_FILE_NAME, json, 'application/json');
  props.setProperty('INDEX_FILE_ID', file.getId());
}

function readIndex_() {
  const cache = CacheService.getScriptCache();
  const id = PropertiesService.getScriptProperties().getProperty('INDEX_FILE_ID');
  if (!id) { buildIndexLocked_(); return readIndex_(); }
  return DriveApp.getFileById(id).getBlob().getDataAsString();
}

/* ---------- API ---------- */

function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || 'index';
  if (action === 'index') return json_(readIndex_(), true);
  if (action === 'ping') return json_({ ok: true });
  return json_({ ok: false, error: 'unknown action' });
}

/**
 * העלאה: גוף הבקשה JSON (Content-Type: text/plain כדי להימנע מ-CORS preflight)
 * { code, folderId, newFolder, title, fileName, mime, data (base64) }  – קובץ קטן, עובר דרך הסקריפט
 * { action:'session', code, folderId, newFolder, title, fileName, mime, size } – קובץ גדול: מחזיר כתובת העלאה ישירה לדרייב
 * { action:'finish', code, id } – אחרי העלאה ישירה: רושם את הקובץ באתר
 * { action:'pending'|'replace'|'mark', token, ... } – לשירות הכיווץ (GitHub Actions, מזוהה בטוקן OIDC של GitHub)
 */
function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    if (req.action === 'pending' || req.action === 'replace' || req.action === 'mark') return json_(compressApi_(req));
    if (req.action === 'signingKey') return json_(signingKeyApi_(req));

    const uploader = checkCode_(req.code);
    if (!uploader) return json_({ ok: false, error: 'קוד העלאה שגוי' });

    if (req.action === 'checkCode') return json_({ ok: true, name: uploader });
    if (req.action === 'finish') return json_(finishUpload_(req, uploader));

    const folder = targetFolder_(req);
    if (!folder) return json_({ ok: false, error: 'תיקייה לא חוקית' });
    const name = fileName_(req);

    if (req.action === 'session') {
      // יוצרים בדרייב "סשן העלאה", והדפדפן שולח את הקובץ ישירות אליו (בלי מגבלת הגודל של הסקריפט)
      const r = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
        method: 'post',
        contentType: 'application/json; charset=UTF-8',
        headers: {
          Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
          'X-Upload-Content-Type': req.mime || 'application/octet-stream',
          'X-Upload-Content-Length': String(req.size || ''),
          Origin: SITE_ORIGIN
        },
        payload: JSON.stringify({ name: name, parents: [folder.getId()], mimeType: req.mime || undefined,
                                  description: 'הועלה דרך האפליקציה ע"י ' + uploader }),
        muteHttpExceptions: true
      });
      const loc = r.getHeaders()['Location'] || r.getHeaders()['location'];
      if (r.getResponseCode() !== 200 || !loc) return json_({ ok: false, error: 'לא ניתן לפתוח העלאה (' + r.getResponseCode() + ')' });
      return json_({ ok: true, url: loc });
    }

    const bytes = Utilities.base64Decode(req.data);
    const blob = Utilities.newBlob(bytes, req.mime || 'application/octet-stream', name);
    const file = folder.createFile(blob);
    file.setDescription('הועלה דרך האפליקציה ע"י ' + uploader);
    addToIndex_(file, folder);
    return json_({ ok: true, id: file.getId() });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

const SITE_ORIGIN = 'https://avigadyair.github.io';

function targetFolder_(req) {
  let folder = DriveApp.getFolderById(req.folderId || ROOT_ID);
  if (!isInsideRoot_(folder)) return null;
  if (req.newFolder) {
    const nf = String(req.newFolder).replace(/[\\/]/g, '-').trim().slice(0, 100);
    if (nf) {
      const ex = folder.getFoldersByName(nf);
      folder = ex.hasNext() ? ex.next() : folder.createFolder(nf);
    }
  }
  return folder;
}

// שם הקובץ בדרייב: שם השיעור שהוקלד + הסיומת המקורית, או שם הקובץ המקורי
function fileName_(req) {
  const orig = String(req.fileName || 'שיעור').slice(0, 200);
  const title = String(req.title || '').replace(/[\\/]/g, '-').trim().slice(0, 180);
  if (!title) return orig;
  const m = orig.match(/\.[A-Za-z0-9]{2,5}$/);
  return title + (m ? m[0].toLowerCase() : '');
}

function finishUpload_(req, uploader) {
  const file = DriveApp.getFileById(String(req.id));
  const parents = file.getParents();
  if (!parents.hasNext()) return { ok: false, error: 'קובץ לא נמצא' };
  const folder = parents.next();
  if (!isInsideRoot_(folder)) return { ok: false, error: 'תיקייה לא חוקית' };
  if (!file.getDescription()) file.setDescription('הועלה דרך האפליקציה ע"י ' + uploader);
  addToIndex_(file, folder);
  return { ok: true, id: file.getId() };
}

/* ---------- כיווץ: שירות שרץ ב-GitHub Actions מקבל רשימה, מכווץ, ומחזיר ---------- */

// כיווץ רק לקבצים שנוצרו מהתאריך הזה (השיעורים הישנים נשארים כמו שהם)
const COMPRESS_SINCE = '2026-12-14T00:00:00Z';

function compressApi_(req) {
  if (!verifyGithubOidc_(req.token, 'compress.yml')) return { ok: false, error: 'unauthorized' };
  const index = JSON.parse(readIndex_());
  const byId = {};
  index.files.forEach(function (f) { byId[f.id] = f; });

  if (req.action === 'pending') {
    const out = [];
    index.files.forEach(function (f) {
      if ((f.type !== 'audio' && f.type !== 'video') || f.created < COMPRESS_SINCE) return;
      const meta = Drive.Files.get(f.id, { fields: 'id,name,mimeType,size,modifiedTime,appProperties,trashed' });
      if (meta.trashed || (meta.appProperties && meta.appProperties.shrunk === '1')) return;
      out.push({ id: meta.id, name: meta.name, mimeType: meta.mimeType, size: Number(meta.size || 0), modifiedTime: meta.modifiedTime });
    });
    return { ok: true, files: out };
  }

  const f = byId[req.id];
  if (!f) return { ok: false, error: 'not in site' };
  const meta = Drive.Files.get(f.id, { fields: 'id,name,modifiedTime,appProperties,parents' });
  const props = { shrunk: '1' };
  if (req.action === 'mark') {
    Drive.Files.update({ appProperties: props, modifiedTime: meta.modifiedTime }, f.id);
    return { ok: true };
  }
  // replace: מחליפים את תוכן הקובץ במקום (אותו מזהה, אותו קישור)
  props.origBytes = String(req.origBytes || '');
  const blob = Utilities.newBlob(Utilities.base64Decode(req.data), req.mime, req.name);
  Drive.Files.update({ name: req.name, mimeType: req.mime, appProperties: props, modifiedTime: meta.modifiedTime }, f.id, blob);
  const file = DriveApp.getFileById(f.id);
  addToIndex_(file, DriveApp.getFolderById(f.folderId));
  return { ok: true };
}

function checkCode_(code) {
  if (!code || typeof code !== 'string') return null;
  // הגבלת ניסיונות: אחרי 30 קודים שגויים ב-10 דקות, נחסם לעשר דקות
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('code-fails') || 0);
  if (fails >= 30) return null;
  const raw = PropertiesService.getScriptProperties().getProperty('UPLOAD_CODES') || '{}';
  const codes = JSON.parse(raw); // { "קוד": "שם המעלה" }
  // רק מפתחות שהוגדרו באמת (לא "constructor" וכדומה)
  const name = Object.prototype.hasOwnProperty.call(codes, code) && typeof codes[code] === 'string' ? codes[code] : null;
  if (!name) cache.put('code-fails', String(fails + 1), 600);
  return name;
}

function isInsideRoot_(folder) {
  let f = folder;
  for (let i = 0; i < 20; i++) {
    if (f.getId() === ROOT_ID) return true;
    const parents = f.getParents();
    if (!parents.hasNext()) return false;
    f = parents.next();
  }
  return false;
}

function json_(obj, isString) {
  return ContentService
    .createTextOutput(isString ? obj : JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ---------- הגדרה חד-פעמית ---------- */

/** להריץ פעם אחת: בונה אינדקס ומגדיר עדכון אוטומטי כל שעה */
function setup() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('buildIndex').timeBased().everyHours(1).create();
  return buildIndex();
}

/* ---------- זיהוי שירות הכיווץ: טוקן OIDC חתום של GitHub Actions (בלי סיסמה משותפת) ---------- */

const OIDC_ISS = 'https://token.actions.githubusercontent.com';
const OIDC_AUD = 'shiurei-harav-binyamin';
const OIDC_REPO = 'avigadyair/shiurei-harav-binyamin';

function b64uBytes_(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Utilities.base64Decode(s);
}
function bytesToBig_(b) {
  let h = '';
  for (let i = 0; i < b.length; i++) h += ((b[i] + 256) % 256).toString(16).padStart(2, '0');
  return BigInt('0x' + (h || '0'));
}
// בלי ליטרלים של BigInt (1n), שהעורך של Apps Script לא מכיר
function modPow_(base, exp, mod) {
  const ZERO = BigInt(0), ONE = BigInt(1);
  let r = ONE; base %= mod;
  while (exp > ZERO) { if ((exp & ONE) === ONE) r = r * base % mod; exp >>= ONE; base = base * base % mod; }
  return r;
}
function githubJwks_() {
  const cache = CacheService.getScriptCache();
  const c = cache.get('gh-jwks');
  if (c) return JSON.parse(c);
  const j = JSON.parse(UrlFetchApp.fetch(OIDC_ISS + '/.well-known/jwks').getContentText());
  cache.put('gh-jwks', JSON.stringify(j), 3600);
  return j;
}
function verifyGithubOidc_(jwt, workflowFile) {
  try {
    const parts = String(jwt || '').split('.');
    if (parts.length !== 3) return false;
    const head = JSON.parse(Utilities.newBlob(b64uBytes_(parts[0])).getDataAsString());
    const claims = JSON.parse(Utilities.newBlob(b64uBytes_(parts[1])).getDataAsString());
    if (head.alg !== 'RS256') return false;
    const key = githubJwks_().keys.filter(function (k) { return k.kid === head.kid; })[0];
    if (!key) return false;
    // RSA PKCS#1 v1.5 + SHA-256
    const n = bytesToBig_(b64uBytes_(key.n)), e = bytesToBig_(b64uBytes_(key.e));
    const m = modPow_(bytesToBig_(b64uBytes_(parts[2])), e, n);
    const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, parts[0] + '.' + parts[1], Utilities.Charset.US_ASCII);
    const k = (n.toString(16).length + 1) >> 1;
    let dHex = '';
    for (let i = 0; i < digest.length; i++) dHex += ((digest[i] + 256) % 256).toString(16).padStart(2, '0');
    const T = '3031300d060960864801650304020105000420' + dHex;
    const em = '0001' + 'ff'.repeat(k - 3 - T.length / 2) + '00' + T;
    if (m.toString(16).padStart(k * 2, '0') !== em) return false;
    const now = Date.now() / 1000;
    return claims.iss === OIDC_ISS && claims.aud === OIDC_AUD && claims.repository === OIDC_REPO &&
      claims.workflow_ref === OIDC_REPO + '/.github/workflows/' + workflowFile + '@refs/heads/main' && claims.exp > now && claims.nbf <= now + 60;
  } catch (err) {
    return false;
  }
}

/* ---------- מפתח החתימה של אפליקציית האנדרואיד ----------
 * נוצר פעם אחת בבנייה הראשונה ב-GitHub Actions ונשמר כאן (בהגדרות הסקריפט, בחשבון בעל התיקייה),
 * עם עותק גיבוי פרטי בדרייב. רק ריצה מאומתת של android.yml במאגר יכולה לקבל אותו. */
function signingKeyApi_(req) {
  if (!verifyGithubOidc_(req.token, 'android.yml')) return { ok: false, error: 'unauthorized' };
  const props = PropertiesService.getScriptProperties();
  const ks = props.getProperty('ANDROID_KS'), pw = props.getProperty('ANDROID_KS_PW');
  if (ks && pw) return { ok: true, ks: ks, pw: pw };
  if (!req.ks || !req.pw) return { ok: true, missing: true };
  props.setProperties({ ANDROID_KS: String(req.ks), ANDROID_KS_PW: String(req.pw) });
  DriveApp.createFile('גיבוי מפתח חתימה - אפליקציית שיעורי הרב דוד בנימין.txt',
    'מפתח החתימה של אפליקציית האנדרואיד (לא לשתף!). בלעדיו אי אפשר לעדכן את האפליקציה בלי להסיר אותה.\n' +
    'alias: shiurim\npassword: ' + req.pw + '\nkeystore (PKCS12, base64):\n' + req.ks, 'text/plain');
  return { ok: true, stored: true };
}
