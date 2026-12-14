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
 * { code, folderId, fileName, mime, data (base64) }
 */
function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const uploader = checkCode_(req.code);
    if (!uploader) return json_({ ok: false, error: 'קוד העלאה שגוי' });

    if (req.action === 'checkCode') return json_({ ok: true, name: uploader });

    const folderId = req.folderId || ROOT_ID;
    let folder = DriveApp.getFolderById(folderId);
    if (!isInsideRoot_(folder)) return json_({ ok: false, error: 'תיקייה לא חוקית' });
    if (req.newFolder) {
      const name = String(req.newFolder).slice(0, 100);
      const ex = folder.getFoldersByName(name);
      folder = ex.hasNext() ? ex.next() : folder.createFolder(name);
    }

    const bytes = Utilities.base64Decode(req.data);
    const blob = Utilities.newBlob(bytes, req.mime || 'application/octet-stream', req.fileName);
    const file = folder.createFile(blob);
    file.setDescription('הועלה דרך האפליקציה ע"י ' + uploader);
    addToIndex_(file, folder);
    return json_({ ok: true, id: file.getId() });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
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
