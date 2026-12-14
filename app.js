const APP_VERSION = 'v6.2.0-beta.1';
const APP_VERSION_NUMBER = '6.2.0-beta.1';
const SCHEMA_VERSION = 8;
const DB_NAME = 'word_recall_pwa_db';
const DB_VERSION = 7;
const STORE_APP = 'app';
const STORE_CURRENT = 'currentState';
const STORE_SNAPSHOTS = 'snapshots';
const STORE_META = 'metadata';
const APP_STATE_KEY = 'state';
const CURRENT_STATE_KEY = 'current';
const META_KEY = 'meta';
const LS_STATE_KEY = 'word_recall_pwa_state_v5_7';
const LS_META_KEY = 'word_recall_pwa_meta_v5_7';
const APP_INITIALIZED_KEY = 'word_recall_app_initialized';
const LEGACY_LS_STATE_KEYS = ['word_recall_pwa_state_v5_6_1', 'word_recall_pwa_state_v5_6', 'word_recall_pwa_state_v5_5_beta'];
const LS_TODAY_DRAFT_KEY = 'word_recall_pwa_today_draft_v5_7';
const LS_CALENDAR_DRAFT_KEY = 'word_recall_pwa_calendar_draft_v5_7';
const LS_REVIEW_SESSIONS_KEY = 'word_recall_pwa_review_sessions_v6_0_beta_4_2';
const LEGACY_TODAY_DRAFT_KEYS = ['word_recall_pwa_today_draft_v5_6_1', 'word_recall_pwa_today_draft_v5_6', 'word_recall_pwa_today_draft_v5_5_beta'];
const LEGACY_CALENDAR_DRAFT_KEYS = ['word_recall_pwa_calendar_draft_v5_6_1', 'word_recall_pwa_calendar_draft_v5_6', 'word_recall_pwa_calendar_draft_v5_5_beta'];
const MAX_SNAPSHOTS = 10;
const MAX_LOCAL_FALLBACK_SNAPSHOTS = 3;
const LS_SNAPSHOTS_KEY = 'word_recall_pwa_snapshots_v5_7';
const DEFAULT_INTERVALS = [0, 1, 3, 7, 14, 21, 30, 60, 90, 180];
const RECOVERY_DAYS = { Easy: 30, Good: 14, Hard: 3, Again: 1 };
const AUDIO_CACHE_NAME = 'word-recall-pronunciation-v2';
const LEGACY_AUDIO_CACHE_NAMES = ['word-recall-pronunciation-v1'];
const PRONUNCIATION_SETTINGS_VERSION = 1;
const PRONUNCIATION_IDLE_REWARM_MS = 45000;
const PRONUNCIATION_WARMUP_MS = 260;
const DICTIONARY_API_BASE = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
const TATOEBA_SENTENCE_API = 'https://api.tatoeba.org/v1/sentences';
const STATIC_PRONUNCIATION_ROOT = './audio';

const defaultState = {
  settings: {
    dailyQuota: 5,
    intervals: DEFAULT_INTERVALS,
    backlogDailyLimit: 8,
    longTermDailyLimit: 10,
    weakDailyLimit: 10,
    pronunciationLocale: 'en-US',
    autoPronounce: true,
    cachePronunciationOnAdd: true,
    pronunciationSettingsVersion: PRONUNCIATION_SETTINGS_VERSION,
  },
  words: [],
  wrongBook: [],
  logs: [],
};

let db = null;
let dbOpenError = null;
let state = structuredClone(defaultState);
let editingWordId = null;
let calendarCursor = new Date();
let selectedDate = todayStr();
let reviewContext = { type: 'today', sourceDate: null };
let reviewSession = null;
let wrongBookSession = null;
let settingsMessage = '';
let dataMessage = '';
let exportPreviewText = '';
let exportDownloadUrl = '';
let pendingImportState = null;
let pendingImportPreview = null;
let librarySearch = '';
let showWrongList = false;
let activeSwipeCard = null;
let lastAutoSpokenKey = '';
let activePronunciationAudio = null;
let pronunciationAudioUnlocked = false;
let pronunciationUnlockPromise = null;
let lastPronunciationActivityAt = 0;
let activePronunciationObjectUrl = '';
let pronunciationRequestSerial = 0;
let autoPlaybackBlockedToastShown = false;
let autoSpeakScheduleSerial = 0;
let reviewAudioEnabled = false;
let normalReviewMode = 'due'; // due | backlog | longterm | weak
const dictionaryEntryPromises = new Map();
const exampleLookupSessions = new Map();
const localStaticAudioMisses = new Map();
let saveQueue = Promise.resolve();
let currentRevision = 0;
let lastKnownMeta = null;
let storageHealth = { indexedDB: 'unknown', localStorage: 'unknown', warning: '' };
let snapshotSummaries = [];
let reviewSubmitting = false;
let appLocked = false;
let fatalDataDetails = null;
let logDisplayLimit = 200;

function showToast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 1800);
}

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB 不可用'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let expired = false;
    const timer = setTimeout(() => { expired = true; reject(new Error('IndexedDB 打开超时')); }, 5000);
    req.onupgradeneeded = event => {
      const database = event.target.result;
      if (!database.objectStoreNames.contains(STORE_APP)) database.createObjectStore(STORE_APP);
      if (!database.objectStoreNames.contains(STORE_CURRENT)) database.createObjectStore(STORE_CURRENT);
      if (!database.objectStoreNames.contains(STORE_SNAPSHOTS)) database.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'id' });
      if (!database.objectStoreNames.contains(STORE_META)) database.createObjectStore(STORE_META);
    };
    req.onsuccess = () => { clearTimeout(timer); if (expired) { req.result.close(); return; } req.result.onversionchange = () => req.result.close(); resolve(req.result); };
    req.onerror = () => { clearTimeout(timer); reject(req.error || new Error('IndexedDB 打开失败')); };
    req.onblocked = () => { clearTimeout(timer); expired = true; reject(new Error('IndexedDB 升级被其他页面阻塞')); };
  });
}

function dbGetFrom(storeName, key) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(new Error('IndexedDB 未打开'));
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || tx.error || new Error('IndexedDB 读取失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 读取事务中止'));
  });
}

function dbGetAllFrom(storeName) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(new Error('IndexedDB 未打开'));
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error || tx.error || new Error('IndexedDB 批量读取失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 批量读取事务中止'));
  });
}

function dbPutTo(storeName, value, key = undefined) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(new Error('IndexedDB 未打开'));
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (key === undefined) store.put(value); else store.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 写入失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 写入事务中止'));
  });
}

function dbDeleteFrom(storeName, key) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(new Error('IndexedDB 未打开'));
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 删除失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 删除事务中止'));
  });
}

function dbWriteCurrentAndMeta(envelope, meta) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(new Error('IndexedDB 未打开'));
    const tx = db.transaction([STORE_CURRENT, STORE_META], 'readwrite');
    tx.objectStore(STORE_CURRENT).put(envelope, CURRENT_STATE_KEY);
    tx.objectStore(STORE_META).put(meta, META_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 双写失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 双写事务中止'));
  });
}

function safeParse(raw) {
  if (raw == null) return { status: 'missing', raw: null };
  try {
    return { status: 'ok', value: JSON.parse(raw), raw };
  } catch (error) {
    return { status: 'corrupt', error, raw };
  }
}

function readLocalJSON(key) {
  try {
    return safeParse(localStorage.getItem(key));
  } catch (error) {
    return { status: 'read_error', error, raw: null };
  }
}

function localGetJSON(key, fallback = null) {
  const result = readLocalJSON(key);
  return result.status === 'ok' ? result.value : fallback;
}

function localSetJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function localRemove(key) {
  localStorage.removeItem(key);
}

function cloneValue(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function getInitializedFlag() {
  try {
    return localStorage.getItem(APP_INITIALIZED_KEY) === 'true';
  } catch {
    return false;
  }
}

function setInitializedFlag() {
  try {
    localStorage.setItem(APP_INITIALIZED_KEY, 'true');
  } catch {
    // IndexedDB metadata still records initialization when localStorage is unavailable.
  }
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (`00000000${(hash >>> 0).toString(16)}`).slice(-8);
}

function checksumState(prepared) {
  return fnv1a(JSON.stringify(prepared));
}

function validateRawStateShape(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '数据根节点不是对象' };
  if (!Array.isArray(raw.words)) return { ok: false, error: '缺少 words 数组' };
  if (raw.wrongBook != null && !Array.isArray(raw.wrongBook)) return { ok: false, error: 'wrongBook 不是数组' };
  if (raw.logs != null && !Array.isArray(raw.logs)) return { ok: false, error: 'logs 不是数组' };
  if (raw.settings != null && (typeof raw.settings !== 'object' || Array.isArray(raw.settings))) return { ok: false, error: 'settings 不是对象' };
  return { ok: true };
}

function normalizeStoredCandidate(value, source, fallbackMeta = null) {
  try {
    const envelope = value && value.state && typeof value.state === 'object' ? value : null;
    const rawState = envelope ? envelope.state : value;
    const shape = validateRawStateShape(rawState);
    if (!shape.ok) return { ok: false, source, error: shape.error };
    const rawChecksum = fnv1a(JSON.stringify(rawState));
    const prepared = sanitizeImportedState(rawState);
    const checksum = checksumState(prepared);
    const metadata = { ...(fallbackMeta || {}), ...(envelope?.metadata || {}) };
    if (metadata.checksum && metadata.checksum !== checksum && metadata.checksum !== rawChecksum) {
      return { ok: false, source, error: '校验值不一致', metadata };

    }
    return {
      ok: true,
      source,
      rawState,state: prepared,
      metadata: {
        revision: Math.max(0, Number(metadata.revision || 0)),
        savedAt: String(metadata.savedAt || ''),
        lastKnownWordCount: Number(metadata.lastKnownWordCount ?? prepared.words.length),
        lastKnownLogCount: Number(metadata.lastKnownLogCount ?? prepared.logs.length),
        checksum,
        schemaVersion: Number(metadata.schemaVersion || 0),
        appVersion: String(metadata.appVersion || ''),
        lastDailySnapshotDate: String(metadata.lastDailySnapshotDate || ''),
      },
    };
  } catch (error) {
    return { ok: false, source, error: error?.message || String(error) };
  }
}

function makeMetadata(prepared, revision, options = {}) {
  return {
    initialized: true,
    revision,
    savedAt: options.savedAt || new Date().toISOString(),
    lastKnownWordCount: prepared.words.length,
    lastKnownLogCount: prepared.logs.length,
    checksum: checksumState(prepared),
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION_NUMBER,
    migratedFrom: options.migratedFrom || lastKnownMeta?.migratedFrom || '',
    migrationTime: options.migrationTime || lastKnownMeta?.migrationTime || '',
    lastDailySnapshotDate: options.lastDailySnapshotDate ?? lastKnownMeta?.lastDailySnapshotDate ?? '',
  };
}

function makeEnvelope(prepared, metadata) {
  return { state: cloneValue(prepared), metadata: cloneValue(metadata) };
}

function compareCandidates(a, b) {
  const rev = Number(b.metadata?.revision || 0) - Number(a.metadata?.revision || 0);
  if (rev) return rev;
  const time = String(b.metadata?.savedAt || '').localeCompare(String(a.metadata?.savedAt || ''));
  if (time) return time;
  const sourcePriority = source => source.includes('indexeddb-current') ? 3 : source.includes('local-current') ? 2 : 1;
  return sourcePriority(b.source) - sourcePriority(a.source);
}

function assertStateNotSuspicious(prepared, options = {}) {
  if (options.allowLargeDecrease || !lastKnownMeta) return;
  const previousWords = Math.max(0, Number(lastKnownMeta.lastKnownWordCount || 0));
  const currentWords = prepared.words.length;
  const previousLogs = Math.max(0, Number(lastKnownMeta.lastKnownLogCount || 0));
  const currentLogs = prepared.logs.length;
  if (previousWords > 0 && currentWords === 0) {
    throw new Error(`异常空库保护：上次已知有 ${previousWords} 个词，本次准备保存 0 个词`);
  }
  if (previousWords >= 50 && previousWords - currentWords >= 20 && currentWords < previousWords * 0.5) {
    throw new Error(`异常缩减保护：词数从 ${previousWords} 降至 ${currentWords}`);
  }
  if (previousLogs >= 200 && previousLogs - currentLogs >= 100 && currentLogs < previousLogs * 0.5) {
    throw new Error(`异常缩减保护：记录数从 ${previousLogs} 降至 ${currentLogs}`);
  }
}

async function persistPreparedState(prepared, options = {}) {
  assertStateNotSuspicious(prepared, options);
  const revision = options.revision != null ? Number(options.revision) : currentRevision + 1;
  const metadata = makeMetadata(prepared, revision, options);
  const envelope = makeEnvelope(prepared, metadata);
  const results = { indexedDB: false, localStorage: false, errors: [] };

  if (db) {
    try {
      await dbWriteCurrentAndMeta(envelope, metadata);
      results.indexedDB = true;
      storageHealth.indexedDB = 'ok';
    } catch (error) {
      results.errors.push(`IndexedDB：${error?.message || error}`);
      storageHealth.indexedDB = 'error';
    }
  } else {
    results.errors.push(`IndexedDB：${dbOpenError?.message || '不可用'}`);
    storageHealth.indexedDB = 'error';
  }

  try {
    localSetJSON(LS_STATE_KEY, envelope);
    localSetJSON(LS_META_KEY, metadata);
    results.localStorage = true;
    storageHealth.localStorage = 'ok';
  } catch (error) {
    results.errors.push(`localStorage：${error?.message || error}`);
    storageHealth.localStorage = 'error';
  }

  if (!results.indexedDB) {
    try {
      db?.close();
      db = await openDB();
      await dbWriteCurrentAndMeta(envelope, metadata);
      results.indexedDB = true;
      storageHealth.indexedDB = 'ok';
    } catch (error) {
      results.errors.push('IndexedDB 重连失败：' + (error?.message || error));
    }
  }
  if (!results.indexedDB && !results.localStorage) {
    appLocked = true;
    throw new Error(`所有本地存储均保存失败。${results.errors.join('；')}`);
  }

  state = prepared;
  currentRevision = revision;
  lastKnownMeta = metadata;
  setInitializedFlag();
  storageHealth.warning = results.indexedDB && results.localStorage ? '' : `当前只有一份存储写入成功：${results.errors.join('；')}`;
  return results;
}

function readLocalSnapshotList() {
  const result = readLocalJSON(LS_SNAPSHOTS_KEY);
  return result.status === 'ok' && Array.isArray(result.value) ? result.value : [];
}

function writeLocalSnapshotList(items) {
  localSetJSON(LS_SNAPSHOTS_KEY, items.slice(0, MAX_LOCAL_FALLBACK_SNAPSHOTS));
}

async function trimSnapshots() {
  if (db) {
    try {
      const items = (await dbGetAllFrom(STORE_SNAPSHOTS)).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      await Promise.all(items.slice(MAX_SNAPSHOTS).map(item => dbDeleteFrom(STORE_SNAPSHOTS, item.id)));
    } catch {
      // Snapshot trimming is best effort and never changes current state.
    }
  }
}

async function createSnapshot(reason, sourceState = state) {
  const prepared = sanitizeImportedState(cloneValue(sourceState));
  const createdAt = new Date().toISOString();
  const snapshot = {
    id: `snapshot_${createdAt}_${uuid()}`,
    reason: String(reason || 'manual'),
    createdAt,
    wordCount: prepared.words.length,
    logCount: prepared.logs.length,
    checksum: checksumState(prepared),
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION_NUMBER,
    state: cloneValue(prepared),
  };
  let stored = false;
  if (db) {
    try {
      await dbPutTo(STORE_SNAPSHOTS, snapshot);
      stored = true;
      await trimSnapshots();
    } catch {
      // Fall through to local snapshot mirror.
    }
  }
  try {
    const localItems = readLocalSnapshotList().filter(item => item.id !== snapshot.id);
    const candidates = [snapshot, ...localItems].slice(0, MAX_LOCAL_FALLBACK_SNAPSHOTS);
    while (candidates.length > 1 && JSON.stringify(candidates).length > 400000) candidates.pop();
    if (JSON.stringify(candidates).length <= 400000) writeLocalSnapshotList(candidates);
    else if (!stored) throw new Error('快照过大，未写入 localStorage');
    stored = true;
  } catch {
    // At least the IDB copy may still exist.
  }
  await loadSnapshotSummaries();
  return stored ? snapshot : null;
}

async function getAllSnapshots() {
  const merged = new Map();
  if (db) {
    try {
      (await dbGetAllFrom(STORE_SNAPSHOTS)).forEach(item => merged.set(item.id, item));
    } catch {
      // Use local snapshots if IndexedDB is unavailable.
    }
  }
  try {
    readLocalSnapshotList().forEach(item => merged.set(item.id, item));
  } catch {
    // No local fallback.
  }
  return [...merged.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function loadSnapshotSummaries() {
  const items = await getAllSnapshots();
  snapshotSummaries = items.map(item => ({
    id: item.id,
    reason: item.reason,
    createdAt: item.createdAt,
    wordCount: item.wordCount,
    logCount: item.logCount,
  }));
  return snapshotSummaries;
}

async function getSnapshotById(id) {
  if (db) {
    try {
      const item = await dbGetFrom(STORE_SNAPSHOTS, id);
      if (item) return item;
    } catch {
      // Try local fallback.
    }
  }
  return readLocalSnapshotList().find(item => item.id === id) || null;
}

function downloadJSONFile(payload, filename) {
  const text = JSON.stringify(payload);
  const blob = new Blob(['\ufeff' + text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function restoreSnapshot(id) {
  const snapshot = await getSnapshotById(id);
  if (!snapshot) throw new Error('未找到该快照');
  const shape = validateRawStateShape(snapshot.state);
  if (!shape.ok) throw new Error(`快照无效：${shape.error}`);
  const prepared = sanitizeImportedState(snapshot.state);
  if (prepared.words.length === 0 && !confirm('警告：这是0词快照，恢复将清空当前词库。仍要继续吗？')) throw new Error('已取消空快照恢复');
  if (snapshot.checksum && snapshot.checksum !== checksumState(prepared) && snapshot.checksum !== fnv1a(JSON.stringify(snapshot.state))) throw new Error('快照校验失败');
  if(snapshot.state.schema!==8)prepared.originalKey=await protectOriginal(snapshot.state);if(!await createSnapshot('restore-before',state))throw Error('快照写入失败，未恢复');
  await saveState(prepared, { allowLargeDecrease: true, skipDailySnapshot: true });
  resetNormalReviewSession();
  resetWrongBookSession();
  reviewContext = { type: 'today', sourceDate: null };
  renderAll();
}

function setFatalDataError(message, details = {}) {
  appLocked = true;
  fatalDataDetails = { message, ...details, occurredAt: new Date().toISOString() };
}

function renderFatalDataError() {
  const overlay = document.getElementById('fatalDataOverlay');
  if (!overlay) return;
  overlay.classList.remove('hidden');
  document.getElementById('fatalDataMessage').textContent = fatalDataDetails?.message || '检测到数据异常。';
  const snapshotBox = document.getElementById('fatalSnapshotList');
  snapshotBox.innerHTML = snapshotSummaries.length
    ? snapshotSummaries.map(item => `<button class="btn snapshot-restore-btn" data-id="${escapeHtml(item.id)}">恢复 ${escapeHtml(new Date(item.createdAt).toLocaleString('zh-CN'))} · ${item.wordCount} 词</button>`).join('')
    : '<div class="small muted">未找到可用自动快照。</div>';
}

function bindFatalRecoveryEvents() {
  document.getElementById('fatalExportDiagnosticBtn')?.addEventListener('click', () => {
    downloadJSONFile({
      appVersion: APP_VERSION_NUMBER,
      schemaVersion: SCHEMA_VERSION,
      fatal: fatalDataDetails,
      storageHealth,
      lastKnownMeta,
      snapshots: snapshotSummaries,
      recoveryState: state,
    }, `word_recall_diagnostic_${todayStr()}.json`);
  });
  document.getElementById('fatalImportInput')?.addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());checkFile(parsed);
      const raw = parsed?.state && parsed?.metadata ? parsed.state : parsed;
      const shape = validateRawStateShape(raw);
      if (!shape.ok) throw new Error(shape.error);
      const prepared = sanitizeImportedState(raw);
      if(raw.schema!==8)prepared.originalKey=await protectOriginal(raw);await createSnapshot('fatal-import-before', state);
      await persistPreparedState(prepared, { allowLargeDecrease: true, migratedFrom: 'fatal-backup-import', migrationTime: new Date().toISOString() });
      location.reload();
    } catch (error) {
      document.getElementById('fatalRecoveryStatus').textContent = `恢复失败：${error?.message || error}`;
    } finally {
      event.target.value = '';
    }
  });
  document.getElementById('fatalSnapshotList')?.addEventListener('click', async event => {
    const button = event.target.closest('.snapshot-restore-btn');
    if (!button) return;
    try {
      await restoreSnapshot(button.dataset.id);
      location.reload();
    } catch (error) {
      document.getElementById('fatalRecoveryStatus').textContent = `快照恢复失败：${error?.message || error}`;
    }
  });
}

function getDraftKey(kind) {
  return kind === 'calendar' ? LS_CALENDAR_DRAFT_KEY : LS_TODAY_DRAFT_KEY;
}

function getDraft(kind) {
  const empty = { word: '', meaning: '', example: '', exampleMeaning: '', tags: '' };
  const current = localGetJSON(getDraftKey(kind), null);
  if (current) return { ...empty, ...current };
  const legacyKeys = kind === 'calendar' ? LEGACY_CALENDAR_DRAFT_KEYS : LEGACY_TODAY_DRAFT_KEYS;
  for (const key of legacyKeys) {
    const legacy = localGetJSON(key, null);
    if (legacy) return { ...empty, ...legacy };
  }
  return empty;
}

function saveDraft(kind, draft) {
  localSetJSON(getDraftKey(kind), {
    word: String(draft?.word || ''),
    meaning: String(draft?.meaning || ''),
    example: String(draft?.example || ''),
    exampleMeaning: String(draft?.exampleMeaning || ''),
    tags: String(draft?.tags || ''),
  });
}

function clearDraft(kind) {
  localRemove(getDraftKey(kind));
}

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = 'auto';
  const maxHeight = 180;
  const next = Math.min(el.scrollHeight, maxHeight);
  el.style.height = `${Math.max(next, 72)}px`;
  el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
}


function applyDraftToInputs(kind) {
  const draft = getDraft(kind);
  if (kind === 'calendar') {
    const wordEl = document.getElementById('calendarWordInput');
    const meaningEl = document.getElementById('calendarMeaningInput');
    const exampleEl = document.getElementById('calendarExampleInput');
    const exampleMeaningEl = document.getElementById('calendarExampleMeaningInput');
    const tagEl = document.getElementById('calendarTagInput');
    if (wordEl) wordEl.value = draft.word || '';
    if (meaningEl) { meaningEl.value = draft.meaning || ''; autoResizeTextarea(meaningEl); }
    if (exampleEl) exampleEl.value = draft.example || '';
    if (exampleMeaningEl) exampleMeaningEl.value = draft.exampleMeaning || '';
    if (tagEl) tagEl.value = draft.tags || '';
    return;
  }
  const wordEl = document.getElementById('wordInput');
  const meaningEl = document.getElementById('meaningInput');
  const exampleEl = document.getElementById('exampleInput');
  const exampleMeaningEl = document.getElementById('exampleMeaningInput');
  const tagEl = document.getElementById('tagInput');
  if (wordEl) wordEl.value = draft.word || '';
  if (meaningEl) { meaningEl.value = draft.meaning || ''; autoResizeTextarea(meaningEl); }
  if (exampleEl) exampleEl.value = draft.example || '';
  if (exampleMeaningEl) exampleMeaningEl.value = draft.exampleMeaning || '';
  if (tagEl) tagEl.value = draft.tags || '';
}

function captureDraftFromInputs(kind) {
  if (kind === 'calendar') {
    saveDraft('calendar', {
      word: document.getElementById('calendarWordInput')?.value || '',
      meaning: document.getElementById('calendarMeaningInput')?.value || '',
      example: document.getElementById('calendarExampleInput')?.value || '',
      exampleMeaning: document.getElementById('calendarExampleMeaningInput')?.value || '',
      tags: document.getElementById('calendarTagInput')?.value || '',
    });
    return;
  }
  saveDraft('today', {
    word: document.getElementById('wordInput')?.value || '',
    meaning: document.getElementById('meaningInput')?.value || '',
    example: document.getElementById('exampleInput')?.value || '',
    exampleMeaning: document.getElementById('exampleMeaningInput')?.value || '',
    tags: document.getElementById('tagInput')?.value || '',
  });
}

function formatDate(date) {
  if(!Number.isFinite(date.getTime())||date.getFullYear()<1000||date.getFullYear()>9999)throw Error('无效日期')
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function todayStr() {
  return formatDate(new Date());
}

function addDays(dateStr, days) {
  if(!validDay(dateStr)||!Number.isSafeInteger(days))throw Error('日期或间隔无效')
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return formatDate(d);
}

function getDaysInMonth(dateObj) {
  return new Date(dateObj.getFullYear(), dateObj.getMonth() + 1, 0).getDate();
}


function chunk(arr, size) {
  if (!Array.isArray(arr) || arr.length === 0) return [];
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function ratingRank(rating) {
  return { Easy: 0, Good: 1, Hard: 2, Again: 3 }[rating] ?? 99;
}

function worseRating(a, b) {
  if (!a) return b;
  if (!b) return a;
  return ratingRank(a) >= ratingRank(b) ? a : b;
}

function capRatingForHint(r,h,phase=2){return h?worseRating(r,phase===1?'Good':'Hard'):r}

function splitMeanings(text) {
  return String(text || '').split(/[；;\n]+/).map(item => item.trim()).filter(Boolean);
}

function makeMeaningHint(meaning) {
  const parts = splitMeanings(meaning);
  if (!parts.length) return '这个词有中文目标义项，但当前无法生成轻提示。';
  const cues = parts.map(part => `${part.slice(0, 1)}${part.length > 1 ? '…' : ''}`);
  return `共 ${parts.length} 个目标义项：${cues.join('；')}`;
}

function makeEnglishHint(word) {
  const raw = String(word || '').trim();
  const letters = [...raw].filter(ch => /[A-Za-z]/.test(ch)).length;
  let firstShown = false;
  const masked = [...raw].map(ch => {
    if (/[A-Za-z]/.test(ch)) {
      if (!firstShown) {
        firstShown = true;
        return ch;
      }
      return '＿';
    }
    return ch;
  }).join('');
  return `${masked}${letters ? `（${letters} 个字母）` : ''}`;
}

function normalizePronunciationWord(text) {
  return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function staticPronunciationFileName(text) {
  const normalized = normalizePronunciationWord(text);
  if (!normalized) return '';
  return normalized
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9'-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function getStaticPronunciationCandidates(word, locale = state.settings.pronunciationLocale || 'en-US') {
  const fileName = staticPronunciationFileName(word);
  if (!fileName) return [];
  const safeLocale = ['en-US', 'en-GB'].includes(locale) ? locale : 'en-US';
  return [
    `${STATIC_PRONUNCIATION_ROOT}/${safeLocale}/${encodeURIComponent(fileName)}.mp3`,
    `${STATIC_PRONUNCIATION_ROOT}/${encodeURIComponent(fileName)}.mp3`,
  ];
}

async function fetchLocalStaticPronunciationBlob(word, locale = state.settings.pronunciationLocale || 'en-US') {
  const value = normalizePronunciationWord(word);
  if (!value) return null;
  const missKey = `${locale}:${value}`;
  if (Date.now() - (localStaticAudioMisses.get(missKey) || 0) < 30000) return null;

  const candidates = getStaticPronunciationCandidates(value, locale);
  for (const audioUrl of candidates) {
    try {
      const response = await fetch(audioUrl, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'default',
      });
      if (!response.ok || response.type === 'opaque') continue;
      const blob = await response.blob();
      if (!blob?.size) continue;

      // Copy successful bundled/same-origin audio into the pronunciation cache so
      // later playback remains fast even if Safari evicts the normal HTTP cache.
      if ('caches' in window) {
        try {
          const cache = await caches.open(AUDIO_CACHE_NAME);
          await cache.put(
            pronunciationCacheRequest(value, locale),
            new Response(blob.slice(0, blob.size, blob.type || 'audio/mpeg'), {
              headers: { 'Content-Type': blob.type || 'audio/mpeg' },
            }),
          );
        } catch {
          // Static audio playback must not depend on Cache Storage availability.
        }
      }
      return { source: 'static', blob, locale, audioUrl, word: value };
    } catch {
      // Missing or temporarily unavailable bundled audio falls through to cache/API/TTS.
    }
  }

  localStaticAudioMisses.set(missKey, Date.now());
  return null;
}

function getSharedPronunciationAudio() {
  if (!activePronunciationAudio) {
    const audio = new Audio();
    audio.preload = 'auto';
    audio.playsInline = true;
    audio.setAttribute('playsinline', '');
    audio.setAttribute('webkit-playsinline', '');
    const markActivity = () => { lastPronunciationActivityAt = Date.now(); };
    audio.addEventListener('playing', markActivity);
    audio.addEventListener('timeupdate', markActivity);
    audio.addEventListener('ended', markActivity);
    activePronunciationAudio = audio;
  }
  return activePronunciationAudio;
}

function pronunciationOutputNeedsWarmup() {
  if (!pronunciationAudioUnlocked || !lastPronunciationActivityAt) return true;
  return Date.now() - lastPronunciationActivityAt >= PRONUNCIATION_IDLE_REWARM_MS;
}

function unlockPronunciationAudio({ force = false } = {}) {
  if (!force && !pronunciationOutputNeedsWarmup()) return Promise.resolve(true);
  if (pronunciationUnlockPromise) return pronunciationUnlockPromise;
  const audio = getSharedPronunciationAudio();
  const silentWav = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
  try {
    audio.pause();
    audio.loop = true;
    audio.src = silentWav;
    // Use an UNMUTED silent-content WAV so a successful play follows the same
    // permission path as real pronunciation audio on iPhone/Safari. Keep it
    // running briefly: play() resolving alone unlocks permission but may not
    // fully wake an idle speaker/Bluetooth output path before the first phoneme.
    audio.muted = false;
    pronunciationUnlockPromise = audio.play().then(() => new Promise(resolve => {
      setTimeout(resolve, PRONUNCIATION_WARMUP_MS);
    })).then(() => {
      audio.pause();
      audio.loop = false;
      audio.currentTime = 0;
      audio.muted = false;
      pronunciationAudioUnlocked = true;
      lastPronunciationActivityAt = Date.now();
      return true;
    }).catch(() => {
      audio.loop = false;
      return false;
    }).finally(() => {
      pronunciationUnlockPromise = null;
    });
    return pronunciationUnlockPromise;
  } catch {
    pronunciationUnlockPromise = null;
    return Promise.resolve(false);
  }
}

async function unlockAndSpeakWord(text, options = {}) {
  // Manual pronunciation always starts by unlocking the SAME media element
  // synchronously from the click handler. Once that promise settles, the same
  // element can be reused after async dictionary/cache work on iPhone/Safari.
  const unlocked = await unlockPronunciationAudio();
  return speakWord(text, { ...options, userGestureUnlocked: unlocked });
}

function stopPronunciationPlayback({ invalidate = false } = {}) {
  if (invalidate) {
    pronunciationRequestSerial += 1;
    autoSpeakScheduleSerial += 1;
    lastAutoSpokenKey = '';
  }
  try {
    window.speechSynthesis?.cancel?.();
  } catch {
    // Ignore browser speech cancellation errors.
  }
  if (activePronunciationAudio) {
    try {
      activePronunciationAudio.pause();
      activePronunciationAudio.currentTime = 0;
    } catch {
      // Best effort only.
    }
  }
  if (activePronunciationObjectUrl) {
    try { URL.revokeObjectURL(activePronunciationObjectUrl); } catch { /* ignore */ }
    activePronunciationObjectUrl = '';
  }
}

function pronunciationCacheRequest(word, locale) {
  const normalized = normalizePronunciationWord(word);
  const safeLocale = ['en-US', 'en-GB'].includes(locale) ? locale : 'en-US';
  return new Request(new URL(`./__pronunciation_cache__/${safeLocale}/${encodeURIComponent(normalized)}`, location.href).href);
}

function detectAudioLocale(url) {
  const value = String(url || '').toLowerCase();
  if (/(?:^|[-_/])(us|usa)(?:[-_.?/]|$)/.test(value) || value.includes('en-us')) return 'en-US';
  if (/(?:^|[-_/])(uk|gb)(?:[-_.?/]|$)/.test(value) || value.includes('en-gb')) return 'en-GB';
  if (/(?:^|[-_/])au(?:[-_.?/]|$)/.test(value) || value.includes('en-au')) return 'en-AU';
  return '';
}

function normalizeAudioUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (raw.startsWith('//')) return `https:${raw}`;
  try {
    const parsed = new URL(raw, 'https://api.dictionaryapi.dev/');
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    if (parsed.protocol !== 'https:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

async function fetchDictionaryEntries(word) {
  const value = normalizePronunciationWord(word);
  if (!value) throw new Error('empty-word');
  if (dictionaryEntryPromises.has(value)) return dictionaryEntryPromises.get(value);
  const task = (async () => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const response = await fetch(`${DICTIONARY_API_BASE}${encodeURIComponent(value)}`, {
        method: 'GET',
        signal: controller?.signal,
        cache: 'no-store',
        credentials: 'omit',
      });
      if (!response.ok) throw new Error(`dictionary-${response.status}`);
      const entries = await response.json();
      return Array.isArray(entries) ? entries : [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();
  dictionaryEntryPromises.set(value, task);
  try {
    const result = await task;
    setTimeout(() => {
      if (dictionaryEntryPromises.get(value) === task) dictionaryEntryPromises.delete(value);
    }, 60000);
    return result;
  } catch (error) {
    dictionaryEntryPromises.delete(value);
    throw error;
  }
}

function selectDictionaryPronunciations(entries, preferredLocale) {
  const candidates = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    for (const item of Array.isArray(entry.phonetics) ? entry.phonetics : []) {
      const audioUrl = normalizeAudioUrl(item?.audio);
      if (!audioUrl) continue;
      candidates.push({
        audioUrl,
        locale: detectAudioLocale(audioUrl),
        phonetic: String(item?.text || entry?.phonetic || ''),
      });
    }
  }
  if (!candidates.length) return [];
  const alternateLocale = preferredLocale === 'en-GB' ? 'en-US' : 'en-GB';
  const score = item => item.locale === preferredLocale ? 0 : item.locale === alternateLocale ? 1 : !item.locale ? 2 : 3;
  return candidates
    .map((item, index) => ({ ...item, _index: index }))
    .sort((a, b) => score(a) - score(b) || a._index - b._index)
    .map(({ _index, ...item }) => item);
}

async function getCachedPronunciationBlob(word, locale) {
  if (!('caches' in window)) return null;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const response = await cache.match(pronunciationCacheRequest(word, locale));
    if (!response) return null;
    const blob = await response.blob();
    return blob?.size ? blob : null;
  } catch {
    return null;
  }
}

async function deleteCachedPronunciation(word, locale) {
  if (!('caches' in window)) return false;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    return await cache.delete(pronunciationCacheRequest(word, locale));
  } catch {
    return false;
  }
}

async function fetchAndCachePronunciationBlob(word, locale, audioUrl) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
  try {
    const response = await fetch(audioUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!response.ok || response.type === 'opaque') throw new Error(`audio-${response.status || response.type}`);
    const cacheCopy = response.clone();
    const blob = await response.blob();
    if (!blob?.size) throw new Error('empty-audio');
    if ('caches' in window) {
      try {
        const cache = await caches.open(AUDIO_CACHE_NAME);
        await cache.put(pronunciationCacheRequest(word, locale), cacheCopy);
      } catch {
        // Cache write failure must never block playback.
      }
    }
    return blob;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function prepareDictionaryPronunciation(word, locale = state.settings.pronunciationLocale || 'en-US', options = {}) {
  const value = normalizePronunciationWord(word);
  if (!value) throw new Error('empty-word');
  if (!options.skipCache) {
    const cachedBlob = await getCachedPronunciationBlob(value, locale);
    if (cachedBlob) return { source: 'cache', blob: cachedBlob, locale, word: value };
  }
  const entries = await fetchDictionaryEntries(value);
  const candidates = selectDictionaryPronunciations(entries, locale);
  if (!candidates.length) throw new Error('no-dictionary-audio');

  // Try every dictionary audio candidate for a cacheable CORS response.
  for (const selected of candidates) {
    try {
      const blob = await fetchAndCachePronunciationBlob(value, locale, selected.audioUrl);
      if (blob) return { source: 'dictionary-cache', blob, locale: selected.locale || locale, phonetic: selected.phonetic, audioUrl: selected.audioUrl, candidates, word: value };
    } catch {
      // Keep going: another pronunciation host may still work.
    }
  }

  // CORS may forbid fetch() while direct <audio> playback still works.
  return { source: 'dictionary-direct', audioUrl: candidates[0].audioUrl, locale: candidates[0].locale || locale, phonetic: candidates[0].phonetic, candidates, word: value };
}

async function playHtmlAudio({ blob = null, audioUrl = '', requestId, auto = false }) {
  if (requestId !== pronunciationRequestSerial) return { played: false, stale: true };
  const audio = getSharedPronunciationAudio();
  try {
    // Browsers and Bluetooth devices can suspend their output path while the
    // page remains visible. Re-warm only after a real idle interval so normal
    // consecutive review playback has no added delay.
    if (pronunciationOutputNeedsWarmup()) {
      await unlockPronunciationAudio();
      if (requestId !== pronunciationRequestSerial) return { played: false, stale: true };
    }
    audio.pause();
    audio.loop = false;
    audio.currentTime = 0;
    audio.muted = false;
    if (activePronunciationObjectUrl) {
      try { URL.revokeObjectURL(activePronunciationObjectUrl); } catch { /* ignore */ }
      activePronunciationObjectUrl = '';
    }
    if (blob) {
      activePronunciationObjectUrl = URL.createObjectURL(blob);
      audio.src = activePronunciationObjectUrl;
    } else {
      audio.src = audioUrl;
    }
    await audio.play();
    pronunciationAudioUnlocked = true;
    lastPronunciationActivityAt = Date.now();
    return { played: true, blocked: false };
  } catch (error) {
    const blocked = error?.name === 'NotAllowedError';
    if (auto && blocked && !autoPlaybackBlockedToastShown) {
      autoPlaybackBlockedToastShown = true;
      showToast('请先点一次任意喇叭，之后复习可自动发音');
    }
    return { played: false, blocked, error };
  }
}

function speakWithSystemVoiceOnce(text, { auto = false } = {}) {
  const value = String(text || '').trim();
  return new Promise(resolve => {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      if (!auto) showToast('当前浏览器不支持系统发音');
      resolve(false);
      return;
    }
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.resume?.();
      const utterance = new SpeechSynthesisUtterance(value);
      utterance.lang = state.settings.pronunciationLocale || 'en-US';
      utterance.rate = 0.88;
      const voices = window.speechSynthesis.getVoices?.() || [];
      const exact = voices.find(voice => voice.lang === utterance.lang);
      const languageMatch = voices.find(voice => voice.lang?.toLowerCase().startsWith(utterance.lang.slice(0, 2).toLowerCase()));
      if (exact || languageMatch) utterance.voice = exact || languageMatch;
      let settled = false;
      const finish = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      utterance.onstart = () => finish(true);
      utterance.onerror = () => finish(false);
      const timer = setTimeout(() => finish(false), 2200);
      setTimeout(() => {
        try {
          window.speechSynthesis.resume?.();
          window.speechSynthesis.speak(utterance);
        } catch {
          finish(false);
        }
      }, 60);
    } catch {
      resolve(false);
    }
  });
}

async function speakWithSystemVoice(text, { auto = false } = {}) {
  if (await speakWithSystemVoiceOnce(text, { auto })) return true;
  // iOS Safari can silently drop the first utterance after page/tab transitions.
  await new Promise(resolve => setTimeout(resolve, 180));
  try {
    window.speechSynthesis?.cancel?.();
    window.speechSynthesis?.resume?.();
  } catch {
    // best effort
  }
  return speakWithSystemVoiceOnce(text, { auto });
}

async function playPreparedPronunciation(prepared, requestId, auto) {
  if (!prepared) return { played: false };
  if (prepared.blob) return playHtmlAudio({ ...prepared, requestId, auto });
  const candidates = Array.isArray(prepared.candidates) && prepared.candidates.length
    ? prepared.candidates
    : prepared.audioUrl ? [{ audioUrl: prepared.audioUrl }] : [];
  let lastResult = { played: false };
  for (const candidate of candidates) {
    if (requestId !== pronunciationRequestSerial) return { played: false, stale: true };
    lastResult = await playHtmlAudio({ audioUrl: candidate.audioUrl, requestId, auto });
    if (lastResult.played || lastResult.blocked || lastResult.stale) return lastResult;
  }
  return lastResult;
}

async function speakWord(text, options = {}) {
  const value = String(text || '').trim();
  const auto = Boolean(options.auto);
  if (!value) {
    if (!auto) showToast('请先填写英文单词');
    return false;
  }

  const requestId = ++pronunciationRequestSerial;
  stopPronunciationPlayback();
  const locale = state.settings.pronunciationLocale || 'en-US';
  let dictionaryFailure = '';
  let htmlAudioBlocked = false;

  try {
    // v6.0 Beta 4.7: prefer same-origin static audio shipped under /audio.
    // If absent, continue with browser pronunciation cache -> Dictionary API -> TTS.
    const staticPrepared = await fetchLocalStaticPronunciationBlob(value, locale);
    if (requestId !== pronunciationRequestSerial) return false;
    if (staticPrepared) {
      const staticPlayback = await playPreparedPronunciation(staticPrepared, requestId, auto);
      if (staticPlayback.played) return true;
      if (staticPlayback.stale) return false;
      htmlAudioBlocked = htmlAudioBlocked || Boolean(staticPlayback.blocked);
      // Even if a bundled file exists but cannot be decoded/played, keep falling
      // through so a cache/API/TTS source can still rescue pronunciation.
    }

    let prepared = await prepareDictionaryPronunciation(value, locale);
    if (requestId !== pronunciationRequestSerial) return false;

    let playback = await playPreparedPronunciation(prepared, requestId, auto);
    if (playback.played) return true;
    if (playback.stale) return false;
    htmlAudioBlocked = htmlAudioBlocked || Boolean(playback.blocked);

    // A cached blob that fails for a codec/data reason should be replaced.
    // A NotAllowedError is a browser permission/autoplay issue, NOT a bad cache,
    // so keep the cache and continue to system speech fallback instead.
    if (prepared.source === 'cache' && !playback.blocked) {
      await deleteCachedPronunciation(value, locale);
      if (requestId !== pronunciationRequestSerial) return false;
      prepared = await prepareDictionaryPronunciation(value, locale, { skipCache: true });
      if (requestId !== pronunciationRequestSerial) return false;
      playback = await playPreparedPronunciation(prepared, requestId, auto);
      if (playback.played) return true;
      if (playback.stale) return false;
      htmlAudioBlocked = htmlAudioBlocked || Boolean(playback.blocked);
    }
  } catch (error) {
    dictionaryFailure = String(error?.message || error || 'dictionary-failed');
    // Dictionary/network failure falls through to system speech.
  }

  if (requestId !== pronunciationRequestSerial) return false;

  // IMPORTANT: even when HTMLAudioElement.play() was blocked by Safari,
  // do NOT return here. Always give SpeechSynthesis a chance to rescue audio.
  // If dictionary lookup failed before HTML audio was attempted, this also
  // wakes an idle output route before the first system-speech phoneme.
  if (pronunciationOutputNeedsWarmup()) {
    await unlockPronunciationAudio();
    if (requestId !== pronunciationRequestSerial) return false;
  }
  const usedSystem = await speakWithSystemVoice(value, { auto });
  if (usedSystem) lastPronunciationActivityAt = Date.now();
  if (!auto) {
    if (usedSystem) {
      showToast(htmlAudioBlocked
        ? '词典音频被浏览器拦截，已使用系统备用发音'
        : '未取得词典音频，已使用系统备用发音');
    } else {
      const reason = htmlAudioBlocked ? '浏览器拦截音频播放' : (dictionaryFailure ? '词典音频获取失败' : '音频播放失败');
      showToast(`发音失败：${reason}；请检查媒体音量或稍后重试`);
    }
  }
  return usedSystem;
}

async function prefetchPronunciation(word, { notify = false } = {}) {
  try {
    const locale = state.settings.pronunciationLocale || 'en-US';
    const staticPrepared = await fetchLocalStaticPronunciationBlob(word, locale);
    if (staticPrepared) {
      if (notify) showToast('已找到程序内置发音，并已缓存到本机');
      return true;
    }
    const prepared = await prepareDictionaryPronunciation(word, locale);
    if (notify) {
      showToast(prepared.source === 'cache' ? '该词发音已在本机缓存' : prepared.blob ? '词典发音已缓存' : '已找到词典发音，使用时在线播放');
    }
    return true;
  } catch {
    if (notify) showToast('暂未找到词典发音，使用时将尝试系统发音');
    return false;
  }
}

function maybeAutoSpeak(word, key) {
  const reviewActive = document.getElementById('review')?.classList.contains('active');
  const wrongActive = document.getElementById('wrongbook')?.classList.contains('active');
  if ((!reviewActive && !wrongActive) || !state.settings.autoPronounce || !word || lastAutoSpokenKey === key) return;
  if (reviewActive && !reviewAudioEnabled) return;
  lastAutoSpokenKey = key;
  const scheduleId = ++autoSpeakScheduleSerial;
  setTimeout(() => {
    if (scheduleId !== autoSpeakScheduleSerial || lastAutoSpokenKey !== key) return;
    const stillReviewActive = document.getElementById('review')?.classList.contains('active');
    const stillWrongActive = document.getElementById('wrongbook')?.classList.contains('active');
    if (!stillReviewActive && !stillWrongActive) return;
    speakWord(word, { auto: true });
  }, 80);
}

function firstMeaningGloss(meaning) {
  return splitMeanings(meaning)[0] || String(meaning || '').trim();
}

function capitalize(text) {
  const value = String(text || '');
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function generateFallbackExample(word, partOfSpeech = '', meaning = '') {
  const w = String(word || '').trim();
  const pos = String(partOfSpeech || '').toLowerCase();
  const gloss = firstMeaningGloss(meaning);
  if (pos.includes('verb')) return { example: `We need to ${w} this carefully.`, translation: gloss ? `我们需要认真地${gloss}。` : '' };
  if (pos.includes('adjective')) return { example: `The result was ${w}.`, translation: gloss ? `结果是${gloss}的。` : '' };
  if (pos.includes('adverb')) return { example: `She spoke ${w}.`, translation: gloss ? `她${gloss}地说。` : '' };
  if (pos.includes('interjection')) return { example: `${capitalize(w)}!`, translation: gloss ? `${gloss}！` : '' };
  return { example: `This ${w} is important.`, translation: gloss ? `这个${gloss}很重要。` : '' };
}

async function fetchDictionaryData(word) {
  const entries = await fetchDictionaryEntries(word);
  const examples = [];
  const seenExamples = new Set();
  let partOfSpeech = '';
  let phonetic = '';
  for (const entry of entries) {
    phonetic = phonetic || String(entry.phonetic || '') || String((entry.phonetics || []).find(item => item.text)?.text || '');
    for (const meaning of entry.meanings || []) {
      partOfSpeech = partOfSpeech || String(meaning.partOfSpeech || '');
      for (const definition of meaning.definitions || []) {
        if (definition.example) {
          const example = String(definition.example).trim();
          const key = example.toLowerCase();
          if (example && !seenExamples.has(key)) {
            seenExamples.add(key);
            examples.push(example);
          }
        }
      }
    }
  }
  return { example: examples[0] || '', examples, partOfSpeech, phonetic };
}

function containsExactExampleTarget(sentence, word) {
  const normalizedSentence = ` ${String(sentence || '').toLowerCase().replace(/[^a-z0-9']+/g, ' ').trim()} `;
  const normalizedTarget = String(word || '').toLowerCase().replace(/[^a-z0-9']+/g, ' ').trim();
  return Boolean(normalizedTarget && normalizedSentence.includes(` ${normalizedTarget} `));
}

function findChineseTranslation(item) {
  return String((Array.isArray(item?.translations) ? item.translations : [])
    .find(translation => ['cmn', 'zho'].includes(String(translation?.lang || '').toLowerCase()) && translation?.text)?.text || '').trim();
}

async function fetchTatoebaExamples(word) {
  const value = normalizePronunciationWord(word);
  if (!value) throw new Error('empty-word');
  const params = new URLSearchParams({
    lang: 'eng',
    q: value,
    word_count: '3-16',
    is_unapproved: 'no',
    is_orphan: 'no',
    sort: 'relevance',
    limit: '12',
  });
  params.set('showtrans:lang', 'cmn');
  params.set('showtrans:is_direct', 'yes');
  params.set('showtrans:is_unapproved', 'no');

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
  try {
    const response = await fetch(`${TATOEBA_SENTENCE_API}?${params.toString()}`, {
      method: 'GET',
      signal: controller?.signal,
      cache: 'no-store',
      credentials: 'omit',
    });
    if (!response.ok) throw new Error(`tatoeba-${response.status}`);
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.data)) throw new Error('tatoeba-invalid-response');

    const seen = new Set();
    return payload.data
      .map(item => ({
        example: String(item?.text || '').trim(),
        translation: findChineseTranslation(item),
        source: 'tatoeba',
        sourceId: Number(item?.id || 0),
      }))
      .filter(candidate => {
        const key = candidate.example.toLowerCase();
        const wordCount = candidate.example.split(/\s+/).filter(Boolean).length;
        if (!candidate.example || seen.has(key)) return false;
        if (wordCount < 3 || wordCount > 16 || candidate.example.length > 160) return false;
        if (!containsExactExampleTarget(candidate.example, value)) return false;
        seen.add(key);
        return true;
      });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function describeLookupError(error, sourceLabel) {
  const message = String(error?.message || error || '');
  if (error?.name === 'AbortError') return `${sourceLabel}查询超时`;
  const status = message.match(/^(?:dictionary|tatoeba)-(\d{3})$/)?.[1];
  if (status) return `${sourceLabel}返回 HTTP ${status}`;
  if (message === 'tatoeba-invalid-response') return `${sourceLabel}返回格式异常`;
  return `${sourceLabel}连接失败`;
}

function setExampleSwitchVisible(buttonId, visible) {
  const button = document.getElementById(buttonId);
  if (button) button.classList.toggle('hidden', !visible);
}

function captureExampleDraft(wordInputId) {
  if (wordInputId === 'wordInput') captureDraftFromInputs('today');
  if (wordInputId === 'calendarWordInput') captureDraftFromInputs('calendar');
}

function applyExampleCandidate(candidate, { wordInputId, exampleEl, translationEl }) {
  exampleEl.value = candidate.example;
  if (translationEl) {
    const currentTranslation = translationEl.value.trim();
    const previousAutoTranslation = String(translationEl.dataset.autoExampleTranslation || '').trim();
    const mayReplaceTranslation = !currentTranslation || (previousAutoTranslation && currentTranslation === previousAutoTranslation);
    if (mayReplaceTranslation) {
      translationEl.value = candidate.translation || '';
      if (candidate.translation) translationEl.dataset.autoExampleTranslation = candidate.translation;
      else delete translationEl.dataset.autoExampleTranslation;
    }
  }
  captureExampleDraft(wordInputId);
}

function setCandidateStatus(statusEl, candidate, prefix = '已写入') {
  if (!statusEl) return;
  statusEl.textContent = candidate.source === 'tatoeba'
    ? `${prefix}备用例句（Tatoeba），请确认是否符合目标释义。`
    : `${prefix}词典例句；中文请自行确认。`;
}

function uniqueExampleCandidates(existing, incoming) {
  const seen = new Set(existing.map(candidate => candidate.example.toLowerCase()));
  return [...existing, ...incoming.filter(candidate => {
    const key = candidate.example.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  })];
}

async function autoFillExample({ wordInputId, meaningInputId, exampleInputId, exampleMeaningInputId, statusId, switchButtonId }) {
  const wordEl = document.getElementById(wordInputId);
  const meaningEl = document.getElementById(meaningInputId);
  const exampleEl = document.getElementById(exampleInputId);
  const translationEl = document.getElementById(exampleMeaningInputId);
  const statusEl = document.getElementById(statusId);
  const word = wordEl?.value.trim() || '';
  if (!word) return showToast('请先填写英文单词');
  if (exampleEl?.value.trim() && !confirm('当前已有例句，确定覆盖吗？')) return;
  const sessionKey = `${exampleInputId}:${normalizePronunciationWord(word)}`;
  exampleLookupSessions.delete(sessionKey);
  setExampleSwitchVisible(switchButtonId, false);
  if (statusEl) statusEl.textContent = '正在查询词典例句…';
  let dictionaryData = null;
  let dictionaryError = null;
  try {
    dictionaryData = await fetchDictionaryData(word);
    if (dictionaryData.examples.length) {
      const candidates = dictionaryData.examples.map(example => ({ example, translation: '', source: 'dictionary', sourceId: 0 }));
      exampleLookupSessions.set(sessionKey, { candidates, index: 0, tatoebaLoaded: false });
      applyExampleCandidate(candidates[0], { wordInputId, exampleEl, translationEl });
      setCandidateStatus(statusEl, candidates[0]);
      setExampleSwitchVisible(switchButtonId, true);
      return;
    }
    if (statusEl) statusEl.textContent = '词典未返回例句，正在查询备用例句库…';
  } catch (error) {
    dictionaryError = error;
    if (statusEl) statusEl.textContent = `${describeLookupError(error, '词典')}，正在查询备用例句库…`;
  }

  let tatoebaError = null;
  try {
    const candidates = await fetchTatoebaExamples(word);
    if (candidates.length) {
      exampleLookupSessions.set(sessionKey, { candidates, index: 0, tatoebaLoaded: true });
      applyExampleCandidate(candidates[0], { wordInputId, exampleEl, translationEl });
      setCandidateStatus(statusEl, candidates[0]);
      setExampleSwitchVisible(switchButtonId, candidates.length > 1);
      return;
    }
  } catch (error) {
    tatoebaError = error;
  }

  const fallback = generateFallbackExample(word, dictionaryData?.partOfSpeech || '', meaningEl?.value || '');
  applyExampleCandidate({ ...fallback, source: 'local' }, { wordInputId, exampleEl, translationEl });
  if (statusEl) {
    if (dictionaryError && tatoebaError) {
      statusEl.textContent = `${describeLookupError(dictionaryError, '词典')}，${describeLookupError(tatoebaError, '备用例句库')}；已写入本地简单例句。`;
    } else if (dictionaryError) {
      statusEl.textContent = `${describeLookupError(dictionaryError, '词典')}，备用例句库无匹配结果；已写入本地简单例句。`;
    } else if (tatoebaError) {
      statusEl.textContent = `词典无例句，${describeLookupError(tatoebaError, '备用例句库')}；已写入本地简单例句。`;
    } else {
      statusEl.textContent = '在线来源均未找到例句，已写入本地简单例句。';
    }
  }
}

async function showNextOnlineExample({ wordInputId, exampleInputId, exampleMeaningInputId, statusId, switchButtonId }) {
  const word = document.getElementById(wordInputId)?.value.trim() || '';
  const exampleEl = document.getElementById(exampleInputId);
  const translationEl = document.getElementById(exampleMeaningInputId);
  const statusEl = document.getElementById(statusId);
  if (!word || !exampleEl) return showToast('请先填写英文单词');

  const sessionKey = `${exampleInputId}:${normalizePronunciationWord(word)}`;
  const session = exampleLookupSessions.get(sessionKey);
  if (!session?.candidates?.length) {
    setExampleSwitchVisible(switchButtonId, false);
    return showToast('请先点击“自动补充例句”');
  }

  if (session.index + 1 < session.candidates.length) {
    session.index += 1;
    const candidate = session.candidates[session.index];
    applyExampleCandidate(candidate, { wordInputId, exampleEl, translationEl });
    setCandidateStatus(statusEl, candidate, '已切换为');
    return;
  }

  if (!session.tatoebaLoaded) {
    if (statusEl) statusEl.textContent = '正在查询更多备用例句…';
    try {
      const beforeCount = session.candidates.length;
      const extraCandidates = await fetchTatoebaExamples(word);
      session.candidates = uniqueExampleCandidates(session.candidates, extraCandidates);
      session.tatoebaLoaded = true;
      if (session.candidates.length > beforeCount) {
        session.index = beforeCount;
        const candidate = session.candidates[session.index];
        applyExampleCandidate(candidate, { wordInputId, exampleEl, translationEl });
        setCandidateStatus(statusEl, candidate, '已切换为');
        return;
      }
    } catch (error) {
      if (statusEl) statusEl.textContent = `${describeLookupError(error, '备用例句库')}，暂时无法取得更多例句。`;
      return;
    }
  }

  if (session.candidates.length > 1) {
    session.index = 0;
    const candidate = session.candidates[0];
    applyExampleCandidate(candidate, { wordInputId, exampleEl, translationEl });
    setCandidateStatus(statusEl, candidate, '已循环回');
  } else if (statusEl) {
    statusEl.textContent = '暂时没有其他合适的在线例句。';
    setExampleSwitchVisible(switchButtonId, false);
  }
}

function getWrongEntry(wordId) {
  return state.wrongBook.find(item => item.wordId === wordId && item.active !== false) || null;
}

function ensureWrongEntry(wordId, source = 'recent') {
  let entry = getWrongEntry(wordId);
  if (!entry) {
    entry = {
      wordId,
      errorCount: Math.max(0, Number(state.words.find(word => word.id === wordId)?.totalErrorCount || 0)),
      weakCount: 0,
      active: true,
      source,
      nextReviewDate: todayStr(),
      lastReviewDate: '',
      lastResult: '',
      recoveryStage: 0,
      masteryStreak: 0,
      lastErrorDate: '',
      lastWeakDate: '',
      firstScheduledAt: todayStr(),
    };
    state.wrongBook.push(entry);
  }
  entry.active = true;
  if (source === 'recent') entry.source = 'recent';
  return entry;
}

function normalizeEnglish(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[.,!?;:()\[\]{}'"“”‘’\-_/\\]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function canonicalWord(text) {
  return String(text || '').trim().toLowerCase();
}

function findDuplicateWord(wordText, excludeId = null) {
  const key = canonicalWord(wordText);
  if (!key) return null;
  return state.words.find(word => canonicalWord(word.word) === key && word.id !== excludeId) || null;
}

function getEnglishCheckResult(input, answer) {
  const normalizedInput = normalizeEnglish(input);
  const normalizedAnswer = normalizeEnglish(answer);
  if (!normalizedInput) return { checked: false, isCorrect: false, text: '尚未输入英文' };
  if (normalizedInput === normalizedAnswer) return { checked: true, isCorrect: true, text: '程序判断：拼写正确' };
  return { checked: true, isCorrect: false, text: `程序判断：不匹配（应为 ${answer}）` };
}


function normalizeIntervalsFromText(text) {
  const vals = String(text || '').split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n <= 36500 && n >= 0);
  return [...new Set(vals)].sort((a, b) => a - b);
}

function remapStageIndex(oldIntervals, newIntervals, oldStageIndex) {
  if (!newIntervals.length) return 0;
  const safeOldIndex = Math.max(0, Math.min(oldStageIndex || 0, oldIntervals.length - 1));
  const oldValue = oldIntervals[safeOldIndex] ?? newIntervals[0];
  const exactIndex = newIntervals.indexOf(oldValue);
  if (exactIndex >= 0) return exactIndex;
  let bestIndex = 0;
  let bestDiff = Infinity;
  newIntervals.forEach((value, index) => {
    const diff = Math.abs(value - oldValue);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIndex = index;
    }
  });
  return bestIndex;
}

function looksLikeMojibake(text) {
  const s = String(text || '');
  if (!s) return false;
  return /�/.test(s) || /(?:Ã.|Â.|å.|ä.|ç.|æ.|é.|è.|ö.|ü)/.test(s);
}

function ensureLongIntervals(values) {
  const cleaned = [...new Set((values || []).map(Number).filter(n => Number.isInteger(n) && n <= 36500 && n >= 0))].sort((a, b) => a - b);
  if (!cleaned.includes(0)) cleaned.unshift(0);
  if ((cleaned.at(-1) ?? 0) <= 30) {
    [60, 90, 180].forEach(day => {
      if (!cleaned.includes(day)) cleaned.push(day);
    });
  }
  return [...new Set(cleaned)].sort((a, b) => a - b);
}

function normalizeSettings(rawSettings = {}) {
  const intervals = ensureLongIntervals(Array.isArray(rawSettings.intervals) && rawSettings.intervals.length ? rawSettings.intervals : DEFAULT_INTERVALS);
  const dailyQuota = [5, 10].includes(Number(rawSettings.dailyQuota)) ? Number(rawSettings.dailyQuota) : 5;
  const backlogDailyLimit=bounded(rawSettings.backlogDailyLimit,5);
  const parsedNormalBacklogLimit = Number(rawSettings.longTermDailyLimit);
  const longTermDailyLimit = Number.isFinite(parsedNormalBacklogLimit) ? Math.min(999, Math.max(0, Math.floor(parsedNormalBacklogLimit))) : 10;
  const parsedWeakLimit = Number(rawSettings.weakDailyLimit);
  const weakDailyLimit = Number.isFinite(parsedWeakLimit) ? Math.min(999, Math.max(0, Math.floor(parsedWeakLimit))) : 10;
  const pronunciationLocale = ['en-US', 'en-GB'].includes(rawSettings.pronunciationLocale) ? rawSettings.pronunciationLocale : 'en-US';
  const pronunciationSettingsVersion = Math.max(0, Number(rawSettings.pronunciationSettingsVersion || 0));
  const autoPronounce = pronunciationSettingsVersion >= PRONUNCIATION_SETTINGS_VERSION
    ? Boolean(rawSettings.autoPronounce)
    : true;
  const cachePronunciationOnAdd = Object.prototype.hasOwnProperty.call(rawSettings, 'cachePronunciationOnAdd')
    ? Boolean(rawSettings.cachePronunciationOnAdd)
    : true;
  return {
    ...preferences(rawSettings),dailyQuota,
    intervals,
    batchSize: dailyQuota,
    backlogDailyLimit,
    longTermDailyLimit,
    weakDailyLimit,
    pronunciationLocale,
    autoPronounce,
    cachePronunciationOnAdd,
    pronunciationSettingsVersion: PRONUNCIATION_SETTINGS_VERSION,
  };
}

function sanitizeImportedState(parsed) {
  const raw = parsed || {};
  const settings = normalizeSettings(raw.settings || {});
  const words = Array.isArray(raw.words) ? raw.words.map(word => normalizeWord(word)) : [];
  const ids = new Set(words.map(word => word.id));
  const seen = new Map();
  if (Array.isArray(raw.wrongBook)) {
    raw.wrongBook.forEach(item => {
      if (!item || !ids.has(String(item.wordId))) return;
      const wordId = String(item.wordId);
      const existing = seen.get(wordId);
      const normalized = {
        ...item,wordId,
        // Historical Again dates do not enroll legacy words in the new recovery plan.
        againRecovery: item.againRecovery === true,
        recoverySuccessDate: String(item.recoverySuccessDate || ''),
        sameDayRetestAt: Number(item.sameDayRetestAt || 0),
        errorCount: item.errorCount != null || item.totalErrorCount != null ? Math.max(0, Number(item.errorCount ?? item.totalErrorCount ?? 0)) : 1,
        weakCount: Math.max(0, Number(item.weakCount || 0)),
        active: item.active !== false,
        source: String(item.source || ''),
        nextReviewDate: item.nextReviewDate ? String(item.nextReviewDate) : '',
        lastReviewDate: item.lastReviewDate ? String(item.lastReviewDate) : '',
        lastResult: item.lastResult ? String(item.lastResult) : '',
        recoveryStage: Math.max(0, Number(item.recoveryStage || 0)),
        masteryStreak: Math.max(0, Number(item.masteryStreak || 0)),
        lastErrorDate: item.lastErrorDate ? String(item.lastErrorDate) : '',
        lastWeakDate: item.lastWeakDate ? String(item.lastWeakDate) : '',
        firstScheduledAt: item.firstScheduledAt ? String(item.firstScheduledAt) : '',
      };
      if (!existing || normalized.errorCount > existing.errorCount) seen.set(wordId, normalized);
    });
  }
  const wrongBook = [...seen.values()];
  return migrate(raw,settings,words,wrongBook,Array.isArray(raw.logs)?raw.logs:[]);
}

function getBatchSize() {
  return Number(state.settings?.dailyQuota) || 10;
}

function normalizeWord(word = {}) {
  const normalized = {
    ...word,id: String(word.id || uuid()),
    word: String(word.word || ''),
    meaning: String(word.meaning || ''),
    example: String(word.example || ''),
    exampleMeaning: String(word.exampleMeaning || word.exampleTranslation || ''),
    phonetic: String(word.phonetic || ''),
    tags: Array.isArray(word.tags) ? word.tags.map(String) : [],
    createdAt: String(word.createdAt || todayStr()),
    stageIndex: Math.max(0, Number(word.stageIndex || word.scheduleStage || 0)),
    scheduleStage: Math.max(0, Number(word.scheduleStage ?? word.stageIndex ?? 0)),
    nextReviewDate: word.nextReviewDate ? String(word.nextReviewDate) : '',
    reviewedOnDates: Array.isArray(word.reviewedOnDates) ? word.reviewedOnDates.map(String) : [],
    lastReviewDate: word.lastReviewDate ? String(word.lastReviewDate) : null,
    lastFinalRating: word.lastFinalRating ? String(word.lastFinalRating) : null,
    totalErrorCount: Math.max(0, Number(word.totalErrorCount || 0)),
    weakCount: Math.max(0, Number(word.weakCount || 0)),
    hintUseCount: Math.max(0, Number(word.hintUseCount || 0)),
    scheduleMigratedAt: word.scheduleMigratedAt ? String(word.scheduleMigratedAt) : '',
    catchupPending: Boolean(word.catchupPending),
  };
  return normalized;
}

function getYearOptions() {
  const years = new Set([new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1]);
  state.words.forEach(word => {
    if (word.createdAt) years.add(Number(word.createdAt.slice(0, 4)));
  });
  return [...years].filter(Number.isFinite).sort((a, b) => a - b);
}

function getWrongBookMap() {
  return new Map((state.wrongBook || []).filter(item => item.active !== false).map(item => [item.wordId, item.errorCount]));
}

function getWrongBookIds() {
  return new Set((state.wrongBook || []).filter(item => item.active !== false).map(item => item.wordId));
}

function isRecoveryDue(e){return ready(e,todayStr(),Date.now())}

function getWrongBookItems(options = {}) {
  const dueOnly = Boolean(options.dueOnly);
  const wordMap = new Map(state.words.map(word => [word.id, word]));
  return (state.wrongBook || [])
    .filter(item => item.active !== false)
    .filter(item => !dueOnly || isRecoveryDue(item))
    .map(item => {
      const word = wordMap.get(item.wordId);
      return word ? { ...word, ...item, id: word.id, errorCount: item.errorCount } : null;
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (dueOnly && Boolean(a.againRecovery) !== Boolean(b.againRecovery)) return a.againRecovery ? -1 : 1;
      const sourceDiff = (a.source === 'recent' ? 0 : 1) - (b.source === 'recent' ? 0 : 1);
      if (dueOnly && sourceDiff !== 0) return sourceDiff;
      const dateDiff = String(a.nextReviewDate || '').localeCompare(String(b.nextReviewDate || ''));
      if (dateDiff !== 0) return dateDiff;
      if (sourceDiff !== 0) return sourceDiff;
      const countDiff = (Number(b.errorCount) || 0) - (Number(a.errorCount) || 0);
      if (countDiff !== 0) return countDiff;
      const createdDiff = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      if (createdDiff !== 0) return createdDiff;
      return String(a.word || '').localeCompare(String(b.word || ''));
    });
}

function dateDiffDays(fromDate, toDate) {
  if(!validDay(fromDate)||!validDay(toDate))throw Error('无法计算日期差')
  const from = new Date(`${fromDate}T00:00:00`);
  const to = new Date(`${toDate}T00:00:00`);
  return Math.round((to - from) / 86400000);
}

function getCoreIntervals() {
  return state.settings.intervals.filter(day => day <= 30);
}

function getLongTermIntervals() {
  return state.settings.intervals.filter(day => day > 30);
}

function getCoreDueInfo(w,d=todayStr()){const [k,date,interval]=normalTask(w,d);return k==='due'&&date<=d?{interval,stageIndex:state.settings.intervals.indexOf(interval)}:null}
function getNormalQueueGroups(d=todayStr()){const coreDue=[],longTermDue=[];for(const w of state.words){const [k,date]=normalTask(w,d);if(date<=d)(k==='due'?coreDue:longTermDue).push(w)}return {coreDue,longTermDue}}

function getTodayDueWords(targetDate = todayStr()) {
  return getNormalQueueGroups(targetDate).coreDue;
}


function getLogDateStr(log) {
  const raw = String(log?.ts || '');
  const m = raw.match(/(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? '' : formatDate(parsed);
}

function getTodayCompletedTaskKeys(k,d){return finished(k,d)}

function getSavedTodayTaskSession(mode) {
  const key = `today:${mode}`;
  if (reviewSession && reviewSession.contextKey === key && !reviewSession.completed) return reviewSession;
  const saved = readReviewSessions()[key];
  return saved && !saved.completed ? saved : null;
}

function getTodayTaskProgress(k,n){const completed=finished(k).size,total=completed+n;return {completed,total,done:total>0&&!n}}

function formatTaskProgressMeta(progress) {
  if (!progress.total) return '今日无任务';
  return `今日 ${progress.completed}/${progress.total}${progress.done ? ' · 已完成' : ''}`;
}

function getTodayLongTermWords(){return plan().longterm}

function getBatchSummary(targetDate = todayStr()) {
  const dueWords = getTodayDueWords(targetDate);
  const sessionIsCurrent = reviewSession
    && reviewSession.contextKey === 'today:due'
    && !reviewSession.completed;
  return getCoreIntervals().map(interval => {
    const sourceDate = addDays(targetDate, -interval);
    const words = dueWords.filter(word => {
      const info = getCoreDueInfo(word, targetDate);
      return info && info.interval === interval;
    });
    let phase1Done = 0;
    let phase2Done = 0;
    if (sessionIsCurrent) {
      words.forEach(word => {
        const result = reviewSession.roundRatings?.[word.id] || {};
        if (result.phase1) phase1Done += 1;
        if (result.phase2) phase2Done += 1;
      });
    }
    return {
      interval,
      sourceDate,
      count: words.length,
      phase1Done,
      phase2Done,
      phase1Remaining: Math.max(0, words.length - phase1Done),
      phase2Remaining: Math.max(0, words.length - phase2Done),
    };
  });
}

function getPlannedCoreReviewCount(targetDate) {
  return getCoreIntervals().reduce((total, interval) => {
    const sourceDate = addDays(targetDate, -interval);
    return total + state.words.filter(word => word.createdAt === sourceDate).length;
  }, 0);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function loadState() {
  const diagnostics = { local: {}, indexedDB: {}, legacy: [] };
  const candidates = [];
  let idbMeta = null;

  const localMetaResult = readLocalJSON(LS_META_KEY);
  diagnostics.local.metaStatus = localMetaResult.status;
  const localMeta = localMetaResult.status === 'ok' ? localMetaResult.value : null;

  const currentLocalResult = readLocalJSON(LS_STATE_KEY);
  diagnostics.local.currentStatus = currentLocalResult.status;
  if (currentLocalResult.status === 'ok') {
    const candidate = normalizeStoredCandidate(currentLocalResult.value, 'local-current', localMeta);
    diagnostics.local.currentValidation = candidate.ok ? 'ok' : candidate.error;
    if (candidate.ok) candidates.push(candidate);
  } else if (currentLocalResult.status === 'corrupt') {
    diagnostics.local.corruptRawLength = currentLocalResult.raw?.length || 0;
  }

  if (db) {
    try {
      idbMeta = await dbGetFrom(STORE_META, META_KEY) || null;
      diagnostics.indexedDB.metaStatus = idbMeta ? 'ok' : 'missing';
    } catch (error) {
      diagnostics.indexedDB.metaStatus = 'read_error';
      diagnostics.indexedDB.metaError = error?.message || String(error);
    }
    try {
      const idbCurrent = await dbGetFrom(STORE_CURRENT, CURRENT_STATE_KEY);
      diagnostics.indexedDB.currentStatus = idbCurrent ? 'ok' : 'missing';
      if (idbCurrent) {
        const candidate = normalizeStoredCandidate(idbCurrent, 'indexeddb-current', idbMeta);
        diagnostics.indexedDB.currentValidation = candidate.ok ? 'ok' : candidate.error;
        if (candidate.ok) candidates.push(candidate);
      }
    } catch (error) {
      diagnostics.indexedDB.currentStatus = 'read_error';
      diagnostics.indexedDB.currentError = error?.message || String(error);
    }
  } else {
    diagnostics.indexedDB.openStatus = 'error';
    diagnostics.indexedDB.openError = dbOpenError?.message || 'IndexedDB 不可用';
  }

  for (const legacyKey of LEGACY_LS_STATE_KEYS) {
    const result = readLocalJSON(legacyKey);
    diagnostics.legacy.push({ key: legacyKey, status: result.status });
    if (result.status === 'ok') {
      const candidate = normalizeStoredCandidate(result.value, `legacy-local:${legacyKey}`);
      if (candidate.ok) candidates.push(candidate);
    }
  }

  if (db) {
    try {
      const legacyIdb = await dbGetFrom(STORE_APP, APP_STATE_KEY);
      diagnostics.indexedDB.legacyStatus = legacyIdb ? 'ok' : 'missing';
      if (legacyIdb) {
        const candidate = normalizeStoredCandidate(legacyIdb, 'legacy-indexeddb');
        if (candidate.ok) candidates.push(candidate);
      }
    } catch (error) {
      diagnostics.indexedDB.legacyStatus = 'read_error';
      diagnostics.indexedDB.legacyError = error?.message || String(error);
    }
  }

  const initializedBefore = getInitializedFlag() || Boolean(localMeta?.initialized) || Boolean(idbMeta?.initialized);
  const currentHasError = ['corrupt', 'read_error'].includes(currentLocalResult.status)
    || diagnostics.indexedDB.currentStatus === 'read_error'
    || diagnostics.local.currentValidation && diagnostics.local.currentValidation !== 'ok'
    || diagnostics.indexedDB.currentValidation && diagnostics.indexedDB.currentValidation !== 'ok';

  if (!candidates.length) {
    if (!initializedBefore && !currentHasError) {
      const fresh = sanitizeImportedState(cloneValue(defaultState));
      await persistPreparedState(fresh, { allowLargeDecrease: true, revision: 1, skipDailySnapshot: true });
      await createSnapshot('first-use', fresh);
      return true;
    }
    setFatalDataError('没有找到可验证的词库状态。程序已停止初始化，未写入空数据库。', { diagnostics });
    await loadSnapshotSummaries();
    return false;
  }

  candidates.sort(compareCandidates);
  const selected=candidates[0];if([idbMeta,localMeta].some(m=>m?.schemaVersion>SCHEMA_VERSION)){setFatalDataError('数据版本较新，已停止写入');return false}
  const knownMetas = [localMeta, idbMeta, ...candidates.map(item => item.metadata)].filter(Boolean).sort((a, b) => Number(b.revision || 0) - Number(a.revision || 0));
  const strongestMeta = knownMetas[0] || selected.metadata;
  const selectedWordCount = selected.state.words.length;
  const knownWordCount = Math.max(0, Number(strongestMeta.lastKnownWordCount || 0));
  const selectedLogCount = selected.state.logs.length;
  const knownLogCount = Math.max(0, Number(strongestMeta.lastKnownLogCount || 0));
  const suspiciousEmpty = knownWordCount > 0 && selectedWordCount === 0;
  const suspiciousShrink = knownWordCount >= 50 && knownWordCount - selectedWordCount >= 20 && selectedWordCount < knownWordCount * 0.5;
  const suspiciousLogShrink = knownLogCount >= 200 && knownLogCount - selectedLogCount >= 100 && selectedLogCount < knownLogCount * 0.5;
  if (suspiciousEmpty || suspiciousShrink || suspiciousLogShrink) {
    setFatalDataError(`检测到异常数据缩减：上次已知 ${knownWordCount} 个词、${knownLogCount} 条记录；当前候选只有 ${selectedWordCount} 个词、${selectedLogCount} 条记录。未覆盖任何存储。`, { diagnostics, selectedSource: selected.source });
    await loadSnapshotSummaries();
    return false;
  }

  state = selected.state;
  currentRevision = Number(selected.metadata.revision || 0);
  lastKnownMeta = { ...selected.metadata, ...strongestMeta };
  setInitializedFlag();

  const isMigration=selected.rawState.schema!==8,isVersionUpgrade=selected.metadata.appVersion!==APP_VERSION_NUMBER;
  if(isMigration||isVersionUpgrade){
    try{state.originalKey=await protectOriginal(selected.rawState)}catch(e){setFatalDataError('升级前备份失败：'+e.message);return false}

    const migrationSource = isVersionUpgrade ? `${selected.source}:${selected.metadata.appVersion}->${APP_VERSION_NUMBER}` : selected.source;
    await createSnapshot(`migration-before:${migrationSource}`, state);
    await persistPreparedState(state, {
      allowLargeDecrease: true,
      migratedFrom: migrationSource,
      migrationTime: new Date().toISOString(),
    });
  } else {
    storageHealth.localStorage = currentLocalResult.status === 'ok' ? 'ok' : 'error';
    storageHealth.indexedDB = diagnostics.indexedDB.currentStatus === 'ok' ? 'ok' : 'error';
    storageHealth.warning = storageHealth.localStorage === 'ok' && storageHealth.indexedDB === 'ok'
      ? ''
      : '当前仅从一份有效存储加载。下次成功保存会尝试修复镜像。';
  }
  await loadSnapshotSummaries();
  return true;
}

async function saveState(nextState = state, options = {}) {
  const immutableInput = cloneValue(nextState);
  const task = async () => {
    const prepared = sanitizeImportedState(immutableInput);
    if (!options.skipDailySnapshot && lastKnownMeta?.lastDailySnapshotDate !== todayStr()) {
      await createSnapshot('daily-first-save', state);
      options = { ...options, lastDailySnapshotDate: todayStr() };
    }
    if(options.snapshotReason && !await createSnapshot(options.snapshotReason,state))throw Error('操作前快照失败，已停止');
    return persistPreparedState(prepared, options);
  };
  saveQueue = saveQueue.catch(() => undefined).then(task);
  return saveQueue;
}


function setReviewControlsDisabled(disabled) {
  const selectors = [
    '#hintBtn', '#showAnswerBtn', '#giveUpBtn', '#skipBtn', '#reviewSpeakBtn',
    '#ratingWrap button', '#wrongbookReviewBox button', '#wrongbookReviewBox input',
  ];
  document.querySelectorAll(selectors.join(',')).forEach(element => {
    element.disabled = Boolean(disabled);
  });
}

async function runReviewSubmission(kind, operation) {
  if (reviewSubmitting || appLocked) return;
  const running=kind==='normal'?reviewSession:wrongBookSession;if(!running||running.sessionDate!==todayStr()){reviewSession=wrongBookSession=null;renderAll();showToast('已跨日，任务顺延，请重新进入');return}
  reviewSubmitting = true;
  let committed=false;const beforeState = cloneValue(state);
  const beforeNormal = reviewSession ? cloneValue(reviewSession) : null;
  const beforeWrong = wrongBookSession ? cloneValue(wrongBookSession) : null;
  setReviewControlsDisabled(true);
  showToast('处理中…');
  try {
    await operation();
    const key=kind==="normal"?running.contextKey:"wrong";const current=kind==="normal"?reviewSession:wrongBookSession;retainSessions(key,current);if(current&&!current.completed&&!current.roundCompleted)state.sessions[key]=cloneValue(current);if(kind!=="normal")reviewSession=null;

    await saveState();committed=true;
    reviewSubmitting = false;
    persistNormalReviewSession();
    reviewSubmitting = true;
    if (kind === 'normal') {
      resetWrongBookSession();
      renderReview();
    } else {
      renderWrongBook();
    }
    renderDashboard();
  } catch (error) {
    if(committed){showToast('评分已保存，界面更新失败，请刷新');return}state = beforeState;
    reviewSession = beforeNormal;
    wrongBookSession = beforeWrong;
    reviewSubmitting = false;
    persistNormalReviewSession();
    reviewSubmitting = true;
    showToast(`保存失败：${error?.message || error}`);
    if (appLocked) {
      setFatalDataError('评分保存失败，且两份本地存储均不可用。程序已锁定，避免继续产生未保存操作。', { error: error?.message || String(error) });
      await loadSnapshotSummaries();
      renderFatalDataError();
    } else if (kind === 'normal') {
      renderReview();
    } else {
      renderWrongBook();
    }
  } finally {
    reviewSubmitting = false;
    setReviewControlsDisabled(false);
  }
}


function readReviewSessions(){return state.sessions||{}}
function writeReviewSessions(s){state.sessions=s||{}}

function persistNormalReviewSession() {
  if (reviewSubmitting || !reviewSession || !reviewSession.contextKey||reviewSession.sessionDate!==todayStr()) return;
  const sessions = readReviewSessions();
  if (reviewSession.completed) delete sessions[reviewSession.contextKey];
  else sessions[reviewSession.contextKey] = cloneValue(reviewSession);
  writeReviewSessions(sessions);
}

function restoreNormalReviewSession(contextKey = getReviewContextKey()) {
  const sessions = readReviewSessions();
  const saved = sessions[contextKey];
  if (!saved || saved.completed || saved.contextKey !== contextKey || saved.sessionDate !== todayStr()) return null;
  const validIds = new Set(state.words.map(word => word.id));
  const queueIds = Array.isArray(saved.queueIds) ? saved.queueIds.filter(id => validIds.has(id)) : [];
  const currentPoolIds = Array.isArray(saved.currentPoolIds) ? saved.currentPoolIds.filter(id => validIds.has(id)) : [];
  if (!queueIds.length || !currentPoolIds.length) {
    delete sessions[contextKey];
    writeReviewSessions(sessions);
    return null;
  }
  return { ...saved, queueIds, currentPoolIds, orderedIds: Array.isArray(saved.orderedIds) ? saved.orderedIds.filter(id => validIds.has(id)) : queueIds.slice() };
}

function clearStoredNormalReviewSession(contextKey = null) {
  if (reviewSubmitting) return;
  if (!contextKey) {
    try { localStorage.removeItem(LS_REVIEW_SESSIONS_KEY); } catch {}
    return;
  }
  const sessions = readReviewSessions();
  delete sessions[contextKey];
  writeReviewSessions(sessions);
}

function activateNormalReviewTask(mode, context = { type: 'today', sourceDate: null }) {
  persistNormalReviewSession();
  reviewContext = context;
  normalReviewMode = mode;
  reviewSession = restoreNormalReviewSession(getReviewContextKey());
  lastAutoSpokenKey = '';
}

function resetNormalReviewSession(options = {}) {
  const { clearAllStored = true } = options;
  reviewSession = null;
  if (clearAllStored) clearStoredNormalReviewSession();
}

function resetWrongBookSession() {
  wrongBookSession = null;
}

function getTodayBacklogWords(){return plan().backlog}
function getTodayWeakWords(){return plan().weak}

function getReviewModeLabel(mode = normalReviewMode) {
  return ({ due: '今日到期', backlog: '历史积压', longterm: '长期巩固', weak: '薄弱词恢复' })[mode] || '复习';
}

function buildNormalQueue() {
  if (reviewContext.type === 'batch' && reviewContext.sourceDate) {
    return state.words.filter(word => word.createdAt === reviewContext.sourceDate).sort((a, b) => a.word.localeCompare(b.word));
  }
  if (normalReviewMode === 'backlog') return getTodayBacklogWords();
  if (normalReviewMode === 'longterm') return getTodayLongTermWords(todayStr());
  if (normalReviewMode === 'weak') return getTodayWeakWords();
  return getTodayDueWords(todayStr());
}

function getReviewContextKey() {
  return reviewContext.type === 'batch' && reviewContext.sourceDate ? `batch:${reviewContext.sourceDate}` : `today:${normalReviewMode}`;
}

function buildStableNormalOrder(queue) {
  if (reviewContext.type === 'today' && normalReviewMode === 'due') {
    const targetDate = todayStr();
    const ordered = [];
    [...getCoreIntervals()].sort((a, b) => b - a).forEach(interval => {
      const stageIds = queue
        .filter(word => getCoreDueInfo(word, targetDate)?.interval === interval)
        .map(word => word.id);
      ordered.push(...shuffleArray(stageIds));
    });
    return ordered;
  }
  return queue.map(w=>w.id);
}

function startNormalReviewSession() {
  const queue = buildNormalQueue();
  const orderedIds = buildStableNormalOrder(queue);
  reviewSession = {
    type: 'normal',
    sessionDate: todayStr(),
    contextKey: getReviewContextKey(),
    queueIds: queue.map(w => w.id),
    orderedIds,
    batchSize: getBatchSize(),
    batchIndex: 0,
    phase: 1,
    wordIndex: 0,
    showAnswer: false,
    inputValue: '',
    selectedRating: '',
    completed: false,
    roundRatings: {},
    autoAgainReady: false,
    currentPoolIds: orderedIds.slice(),
    remedialRound: 0,
    usedHint: false,
    forcedAgain: false,
  };
  persistNormalReviewSession();
}

function startWrongBookSession(queueOverride = null, remedialRound = 0) {
  const queue=queueOverride||allowedWrong();
  wrongBookSession = {
    type: 'wrongbook',
    sessionDate: todayStr(),
    queueIds: queue.map(w => w.id),
    batchSize: getBatchSize(),
    phase: 1,
    batchIndex: 0,
    wordIndex: 0,
    showAnswer: false,
    inputValue: '',
    selectedRating: '',
    completed: false,
    roundCompleted: false,
    batchOrders: {},
    roundRatings: {},
    autoAgainReady: false,
    usedHint: false,
    forcedAgain: false,
    remedialIds: [],
    remedialRound,
  };
}

function ensureNormalReviewSession() {
  if (reviewSession && reviewSession.sessionDate !== todayStr()) reviewSession = null;
  const contextKey = getReviewContextKey();
  if (!reviewSession || reviewSession.contextKey !== contextKey) {
    reviewSession = restoreNormalReviewSession(contextKey);
  }
  if (!reviewSession || reviewSession.contextKey !== contextKey || reviewSession.batchSize !== getBatchSize()) {
    startNormalReviewSession();
    return;
  }
  if ((reviewSession.completed||!reviewSession.queueIds.length) && reviewContext.type === 'today' && buildNormalQueue().length > 0) {
    startNormalReviewSession();
  }
}

function ensureWrongBookSession(){wrongBookSession??=state.sessions?.wrong;if(!wrongBookSession||wrongBookSession.sessionDate!==todayStr()||wrongBookSession.roundCompleted||!wrongBookSession.queueIds.length)startWrongBookSession()}

function getSessionBatch(session) {
  if (session.type === 'wrongbook') {
    const queue = session.queueIds.map(id => {
      const word = state.words.find(w => w.id === id);
      const entry = state.wrongBook.find(item => item.wordId === id);
      return word ? { ...word, ...(entry || {}), id: word.id, errorCount: entry?.errorCount ?? word.totalErrorCount ?? 1 } : null;
    }).filter(Boolean);
    const batches = chunk(queue, session.batchSize);
    const baseBatch = batches[session.batchIndex] || [];
    const orderKey = `${session.remedialRound || 0}_${session.batchIndex}`;
    session.batchOrders = session.batchOrders || {};
    if (!session.batchOrders[orderKey]) {
      session.batchOrders[orderKey] = shuffleArray(baseBatch.map(word => word.id));
    }
    const batch = session.batchOrders[orderKey].map(id => baseBatch.find(word => word.id === id)).filter(Boolean);
    return { queue, batches, batch, item: batch[session.wordIndex] || null };
  }

  const queue = session.queueIds.map(id => state.words.find(word => word.id === id)).filter(Boolean);
  const poolIds = Array.isArray(session.currentPoolIds) ? session.currentPoolIds : (session.orderedIds || session.queueIds);
  const poolWords = poolIds.map(id => state.words.find(word => word.id === id)).filter(Boolean);
  const batches = chunk(poolWords, session.batchSize);
  const batch = batches[session.batchIndex] || [];
  return { queue, batches, batch, item: batch[session.wordIndex] || null, baseBatches: batches };
}

function renderDashboard() {
  reportLink();
  const today = todayStr();
  const groups = getNormalQueueGroups(today);
  const dueWords = groups.coreDue;
  const longTermAll = groups.longTermDue;
  const longTermReleased = getTodayLongTermWords(today);
  const dueRecovery = getWrongBookItems({ dueOnly: true });
  const activeWrong = getWrongBookItems();
  const backlogAll = activeWrong.filter(item => item.source !== 'recent');
  const weakAll = activeWrong.filter(item => item.source === 'recent');
  const backlogReleased = getTodayBacklogWords();
  const weakReleased = getTodayWeakWords();
  const recentDue = dueRecovery.filter(item => item.source === 'recent').length;
  const legacyDue = dueRecovery.filter(item => item.source !== 'recent').length;
  const newCount = state.words.filter(word => word.createdAt === today).length;
  const batchSummary = getBatchSummary(today);

  const dueProgress = getTodayTaskProgress('due', dueWords.length);
  const backlogProgress = getTodayTaskProgress('backlog', backlogReleased.length, state.settings.backlogDailyLimit);
  const longTermProgress = getTodayTaskProgress('longterm', longTermReleased.length, state.settings.longTermDailyLimit);
  const weakCompleted = getTodayCompletedTaskKeys('weak').size;
  const pendingRetests = activeWrong.filter(item => item.sameDayRetestAt > Date.now());
  const weakProgress = { completed: weakCompleted, total: weakCompleted + weakReleased.length, done: weakReleased.length === 0 && pendingRetests.length === 0 };
  const coreIntervalsText = getCoreIntervals().join('/') || '未设置';
  const longTermIntervalsText = getLongTermIntervals().join('/') || '未设置';

  document.getElementById('todayDueCount').textContent = dueProgress.total || dueWords.length;
  document.getElementById('todayBacklogCount').textContent = backlogAll.length;
  document.getElementById('todayLongTermCount').textContent = longTermAll.length;
  document.getElementById('todayWeakCount').textContent = weakAll.length;
  document.getElementById('dueTaskMeta').textContent = formatTaskProgressMeta(dueProgress);
  document.getElementById('backlogTaskMeta').textContent = formatTaskProgressMeta(backlogProgress);
  document.getElementById('longTermTaskMeta').textContent = formatTaskProgressMeta(longTermProgress);
  document.getElementById('weakTaskMeta').textContent = formatTaskProgressMeta(weakProgress);
  document.getElementById('todayNewQuota').textContent = state.settings.dailyQuota;
  document.getElementById('totalWordCount').textContent = state.words.length;
  document.getElementById('todayPlan').innerHTML = `
    <p>① 今日到期（${coreIntervalsText} 天）：<strong>${dueProgress.completed}/${dueProgress.total}</strong>${dueProgress.done ? '，已完成。' : '。'}</p>
    <p>② 历史积压：当前待处理 <strong>${legacyDue}</strong> 个；今日 <strong>${backlogProgress.completed}/${backlogProgress.total}</strong>${backlogProgress.done ? '，已完成。' : '。'}</p>
    <p>③ 长期巩固（${longTermIntervalsText} 天）：当前待处理 <strong>${longTermAll.length}</strong> 个；今日 <strong>${longTermProgress.completed}/${longTermProgress.total}</strong>${longTermProgress.done ? '，已完成。' : '。'}</p>
    <p>④ 当日 Again：先完成补救，10分钟后返回薄弱词恢复做独立复测。待复测 ${pendingRetests.length} 个。次日起连续${state.settings.chain}天各完成一次；漏日重计，Hard 退一级，Again 重启。</p>
    <p>⑤ 薄弱词恢复（Again到期不受额度限制）：当前待处理 <strong>${recentDue}</strong> 个；今日 <strong>${weakProgress.completed}/${weakProgress.total}</strong>${weakProgress.done ? '，已完成。' : '。'}</p>
    <p>今天已录入新词 <strong>${newCount}</strong> / ${state.settings.dailyQuota}。${newCount < state.settings.dailyQuota ? `还可新增 <strong>${state.settings.dailyQuota - newCount}</strong> 个。` : '<span style="color:#059669">今日新词目标已达到。</span>'}</p>
  `;
  const descendingCore = [...getCoreIntervals()].sort((a, b) => b - a).join('→') || '未设置';
  document.getElementById('usageNotes').innerHTML = `
    <p>1. 今日到期按 ${descendingCore} 天批次排列，批次内随机；全部先完成英文→中文，再按相同顺序完成中文→英文。</p>
    <p>2. 首页四个任务共用同一复习界面；完成一个任务后返回今日页，再自行选择下一项。</p>
    <p>3. 历史积压、长期巩固和普通薄弱词按每日上限释放；Again恢复词额外全部释放；今日进度按完成两轮的单词计数。</p>
    <p>4. Again 会在当前任务两轮结束后进入当日循环；Hard / Again 同时记录到后续薄弱词恢复；Again连续${state.settings.chain}天成功后${state.settings.verifyDays}天再验证。</p>
    <p>5. 轻提示后本题中文提示最高 Good，英文提示最高 Hard；“不会，显示答案”自动判 Again。</p>
  `;
  const duePhase1Done = batchSummary.reduce((sum, item) => sum + item.phase1Done, 0);
  const duePhase2Done = batchSummary.reduce((sum, item) => sum + item.phase2Done, 0);
  document.getElementById('batchSummary').innerHTML = batchSummary.length
    ? `<p><strong>整体进度：</strong>英→中 ${duePhase1Done}/${dueWords.length}；中→英 ${duePhase2Done}/${dueWords.length}</p>`
      + batchSummary.map(item => `
        <p>${item.interval} 天节点（含顺延）：共 <strong>${item.count}</strong> 个；
        英→中剩余 <strong>${item.phase1Remaining}</strong>；中→英剩余 <strong>${item.phase2Remaining}</strong></p>
      `).join('')
    : '<p class="muted">今天没有 0–30 天阶段真正到期的单词。</p>';
  document.getElementById('appVersionLine').textContent = `Version: ${APP_VERSION}`;
  const openTask = mode => {if(['weak','backlog'].includes(mode)&&state.sessions.wrong?.sessionDate===todayStr()){switchTab('wrongbook');return}
    activateNormalReviewTask(mode, { type: 'today', sourceDate: null });
    switchTab('review');
  };
  document.getElementById('openDueTaskBtn').onclick = () => openTask('due');
  document.getElementById('openBacklogTaskBtn').onclick = () => openTask('backlog');
  document.getElementById('openLongTermTaskBtn').onclick = () => openTask('longterm');
  document.getElementById('openWeakTaskBtn').onclick = () => openTask('weak');
}


// Display-only preference, intentionally separate from the learning database.
let coverMode = (() => { try { return localStorage.getItem('word_recall_cover_mode_v1') === 'true'; } catch { return false; } })();
function coverMeaning(text) {
  const chars = Array.from(String(text || '').trim());
  return chars.slice(0, 2).join('') + (chars.length > 2 ? '…（已遮盖）' : '');
}
function displayPrompt(item, phase) {
  return coverMode ? (phase === 1 ? '听音回忆' : coverMeaning(item.meaning)) : (phase === 1 ? item.word : item.meaning);
}
function displayAnswerWord(item, phase) { return coverMode && phase === 1 ? '（英文已遮盖）' : item.word; }
function displayAnswerMeaning(item, phase) { return coverMode && phase === 2 ? coverMeaning(item.meaning) : item.meaning; }
function renderCoverControl(containerId, rerender) {
  const host=document.getElementById(containerId);
  if (!host) return;
  let control=host.querySelector('[data-cover-control]');
  if (!control) {
    control=document.createElement('div');
    control.dataset.coverControl='true';
    control.className='card';
    control.innerHTML='<label style="display:flex;align-items:center;gap:10px"><input type="checkbox" style="width:auto" aria-label="遮盖模式">遮盖模式</label><p class="small muted">英→中：仅听发音，核对后只看释义。中→英：释义仅露前两个字。关闭可查看完整内容。</p>';
    host.prepend(control);
  }
  const checkbox=control.querySelector('input');
  checkbox.checked=coverMode;
  checkbox.disabled=reviewSubmitting;
  checkbox.onchange=()=>{
    if (reviewSubmitting) {checkbox.checked=coverMode;return;}
    coverMode=checkbox.checked;
    try {localStorage.setItem('word_recall_cover_mode_v1',String(coverMode));}
    catch {showToast('遮盖已切换，但浏览器未能保存开关；刷新后可能重置');}
    rerender();
  };
}

function renderReview() {
  renderCoverControl('review', renderReview);
  ensureNormalReviewSession();
  persistNormalReviewSession();
  const title = document.getElementById('reviewSectionTitle');
  const banner = document.getElementById('reviewBanner');
  const summary = document.getElementById('reviewSummary');
  const done = document.getElementById('reviewDone');
  const box = document.getElementById('reviewBox');
  const audioStartBox = document.getElementById('reviewAudioStartBox');

  if (reviewContext.type === 'batch' && reviewContext.sourceDate) {
    title.textContent = `${reviewContext.sourceDate} 批次复习`;
    banner.textContent = `当前来自日历：${reviewContext.sourceDate} 批次。`;
    banner.classList.remove('hidden');
  } else {
    title.textContent = `${getReviewModeLabel()}复习`;
    banner.classList.add('hidden');
    banner.textContent = '';
  }

  const session = reviewSession;
  const { queue, batches, batch, item } = getSessionBatch(session);
  if (session.completed) {
    box.classList.add('hidden');
    summary.classList.add('hidden');
    audioStartBox.classList.add('hidden');
    done.innerHTML = `${getReviewModeLabel()}两轮已完成。<div class="button-row wrap" style="margin-top:12px;"><button class="btn primary" id="returnDashboardBtn">返回今日页</button></div>`;
    done.classList.remove('hidden');
    document.getElementById('returnDashboardBtn').onclick = () => { clearStoredNormalReviewSession(session.contextKey); reviewSession = null; switchTab('dashboard'); };
    return;
  }

  done.classList.add('hidden');
  if (queue.length === 0 || !item) {
    box.classList.add('hidden');
    audioStartBox.classList.add('hidden');
    summary.classList.remove('hidden');
    summary.innerHTML = `当前没有需要处理的${getReviewModeLabel()}词。<div class="button-row wrap" style="margin-top:12px;"><button class="btn" id="emptyReturnDashboardBtn">返回今日页</button></div>`;
    document.getElementById('emptyReturnDashboardBtn').onclick = () => switchTab('dashboard');
    return;
  }

  box.classList.remove('hidden');
  summary.classList.remove('hidden');
  const overallIndex = Math.min(session.batchIndex * session.batchSize + session.wordIndex + 1, session.currentPoolIds.length);
  summary.textContent = `${getReviewModeLabel()} · ${session.remedialRound ? `当日 Again 补救第 ${session.remedialRound} 轮 · ` : ''}第 ${session.phase} 轮 ${session.phase === 1 ? '英→中' : '中→英'} · 总进度 ${overallIndex}/${session.currentPoolIds.length} · 小批次 ${Math.min(session.batchIndex + 1, batches.length)}/${batches.length} · 批内 ${Math.min(session.wordIndex + 1, batch.length)}/${batch.length}`;
  const needsAudioStart = ['today', 'batch'].includes(reviewContext.type) && state.settings.autoPronounce && !reviewAudioEnabled;
  audioStartBox.classList.toggle('hidden', !needsAudioStart);
  if (needsAudioStart) {
    box.classList.add('hidden');
    audioStartBox.innerHTML = '<button class="btn primary" id="enableReviewAudioBtn">开始复习并启用发音</button><div class="small muted" style="margin-top:8px;">iPhone 只需点击一次，之后英文→中文会自动发音。</div>';
    document.getElementById('enableReviewAudioBtn').onclick = async () => {
      if (reviewAudioEnabled) return;
      const button = document.getElementById('enableReviewAudioBtn');
      if (button) button.disabled = true;
      const unlocked = await unlockPronunciationAudio();
      reviewAudioEnabled = Boolean(unlocked);
      autoPlaybackBlockedToastShown = false;
      lastAutoSpokenKey = '';
      if (!unlocked) {
        if (button) button.disabled = false;
        showToast('发音未成功启用，请再次点击；也可在设置中关闭自动发音后继续复习');
        return;
      }
      // Render only after the real media unlock has succeeded. renderReview()
      // may schedule auto pronunciation, so this ordering prevents races.
      renderReview();
    };
    return;
  }
  box.classList.remove('hidden');

  const modeText = document.getElementById('reviewModeText');
  const prompt = document.getElementById('reviewPrompt');
  const meta = document.getElementById('reviewMeta');
  const inputWrap = document.getElementById('reviewInputWrap');
  const input = document.getElementById('reviewInputEnglish');
  const answerBox = document.getElementById('answerBox');
  const ratingWrap = document.getElementById('ratingWrap');
  const answerWord = document.getElementById('answerWord');
  const answerMeaning = document.getElementById('answerMeaning');
  const answerExample = document.getElementById('answerExample');
  const answerExampleMeaning = document.getElementById('answerExampleMeaning');
  const answerExampleMeaningRow = document.getElementById('answerExampleMeaningRow');
  const echoRow = document.getElementById('reviewInputEchoRow');
  const attemptResult = document.getElementById('attemptResult');
  const autoJudge = document.getElementById('reviewAutoJudge');
  const hintBox = document.getElementById('reviewHintBox');
  const speakBtn = document.getElementById('reviewSpeakBtn');
  const preActions = document.getElementById('reviewPreAnswerActions');

  modeText.textContent = session.phase === 1 ? '第一轮：英文 → 中文，先主动回忆目标义项' : '第二轮：中文 → 英文，输入英文拼写';
  prompt.textContent = displayPrompt(item, session.phase);
  const dueInfo = reviewContext.type === 'today' && normalReviewMode === 'due' ? getCoreDueInfo(item, todayStr()) : null;
  const sourceLabel = dueInfo ? `${dueInfo.interval} 天阶段｜${item.createdAt} 新增批次｜今日到期` : ((normalReviewMode === 'longterm') ? `长期巩固｜${item.nextReviewDate || '到期日未设置'}` : `${getReviewModeLabel()}｜${item.nextReviewDate || item.createdAt || '日期未知'}`);
  meta.textContent = coverMode ? sourceLabel : `${sourceLabel} ｜ 标签：${(item.tags || []).join(' / ') || '无'}`;
  inputWrap.classList.toggle('hidden', session.phase !== 2);
  if (session.phase === 2) input.value = session.inputValue;

  speakBtn.classList.toggle('hidden', session.phase !== 1 && !session.showAnswer);
  speakBtn.onclick = async () => { await unlockAndSpeakWord(item.word, { auto: false }); };
  if (session.phase === 1) {
    maybeAutoSpeak(item.word, `normal:${item.id}:${session.batchIndex}:${session.remedialRound}:${session.phase}:${session.wordIndex}`);
  } else if (!session.showAnswer) {
    stopPronunciationPlayback();
  }

  if (session.usedHint) {
    hintBox.textContent = session.phase === 1 ? makeMeaningHint(item.meaning) : makeEnglishHint(item.word);
    hintBox.classList.remove('hidden');
  } else {
    hintBox.textContent = '';
    hintBox.classList.add('hidden');
  }

  answerBox.classList.toggle('hidden', !session.showAnswer);
  ratingWrap.classList.toggle('hidden', !session.showAnswer);
  preActions.classList.toggle('hidden', session.showAnswer);
  answerWord.textContent = displayAnswerWord(item, session.phase);
  answerMeaning.textContent = displayAnswerMeaning(item, session.phase);
  answerExample.textContent = coverMode ? '（遮盖模式隐藏例句）' : (item.example || '—');
  answerExampleMeaning.textContent = coverMode ? '' : (item.exampleMeaning || '');
  answerExampleMeaningRow.classList.toggle('hidden', coverMode || !item.exampleMeaning);
  echoRow.classList.toggle('hidden', session.phase !== 2);
  attemptResult.textContent = session.inputValue || '未输入';
  autoJudge.textContent = '';
  autoJudge.className = 'judge-text';

  let check = null;
  if (session.phase === 2) {
    check = getEnglishCheckResult(session.inputValue, item.word);
    if (session.showAnswer) {
      autoJudge.textContent = check.text;
      autoJudge.classList.add(check.checked ? (check.isCorrect ? 'judge-ok' : 'judge-bad') : 'judge-bad');
      session.autoAgainReady = !check.isCorrect;
    }
  }

  document.getElementById('hintBtn').onclick = () => {
    if (reviewSubmitting) return;
    session.usedHint = true;
    persistNormalReviewSession();
    renderReview();
  };
  document.getElementById('showAnswerBtn').onclick = () => {
    if (reviewSubmitting) return;
    session.showAnswer = true;
    session.inputValue = document.getElementById('reviewInputEnglish').value.trim();
    session.autoAgainReady = session.phase === 2 && !getEnglishCheckResult(session.inputValue, item.word).isCorrect;
    persistNormalReviewSession();
    renderReview();
  };
  document.getElementById('giveUpBtn').onclick = () => {
    if (reviewSubmitting) return;
    session.forcedAgain = true;
    session.showAnswer = true;
    session.inputValue = document.getElementById('reviewInputEnglish').value.trim();
    session.autoAgainReady = true;
    persistNormalReviewSession();
    renderReview();
  };

  const apply = rating => runReviewSubmission('normal', async () => {
    const finalRating = capRatingForHint(rating, session.usedHint,session.phase);
    await finishNormalReviewStep(finalRating, finalRating === 'Again');
  });

  if (!session.showAnswer) return;

  if (session.forcedAgain || session.autoAgainReady) {
    ratingWrap.innerHTML = `
      <div class="small" style="color:#be123c">${session.forcedAgain ? '已选择“不会”，本题判为 Again。' : '拼写不匹配，本题自动判为 Again。'}</div>
      <div class="button-row wrap"><button class="btn again" data-action="again">已判 Again，下一题</button></div>
    `;
    ratingWrap.querySelector('[data-action="again"]').onclick = () => apply('Again');
    return;
  }

  if (session.usedHint) {
    ratingWrap.innerHTML = `
      <div class="small muted">本题使用了轻提示，中文提示最高 Good，英文提示最高 Hard。</div>
      <div class="button-row wrap">
        <button class="btn hard" data-action="hard">Hard</button>
        <button class="btn again" data-action="again">Again</button>
      </div>
    `;
    if(session.usedHint&&session.phase===1)hintGood(ratingWrap,apply);
    ratingWrap.querySelector('[data-action="hard"]').onclick = () => apply('Hard');
    ratingWrap.querySelector('[data-action="again"]').onclick = () => apply('Again');
    return;
  }

  ratingWrap.innerHTML = `
    <div class="small muted">Easy：完整迅速；Good：主要义项掌握；Hard：回忆困难或遗漏重要义项；Again：核心义项失败。</div>
    <div class="button-row wrap">
      <button class="btn easy" data-action="easy">Easy</button>
      <button class="btn good" data-action="good">Good</button>
      <button class="btn hard" data-action="hard">Hard</button>
      <button class="btn again" data-action="again">Again</button>
    </div>
  `;
  ratingWrap.querySelector('[data-action="easy"]').onclick = () => apply('Easy');
  ratingWrap.querySelector('[data-action="good"]').onclick = () => apply('Good');
  if(session.usedHint&&session.phase===1)hintGood(ratingWrap,apply);
    ratingWrap.querySelector('[data-action="hard"]').onclick = () => apply('Hard');
  ratingWrap.querySelector('[data-action="again"]').onclick = () => apply('Again');
}

async function finishNormalReviewStep(rating, addToWrongBook) {
  const session = reviewSession;
  const { batches, batch, item } = getSessionBatch(session);
  if (!item || !rating) return;
  const key = item.id;
  const prev = session.roundRatings[key] || {};
  if (session.phase === 1) {
    prev.phase1 = rating;
    prev.hint1 = Boolean(session.usedHint);
    prev.forced1 = Boolean(session.forcedAgain);
  } else {
    prev.phase2 = rating;
    prev.hint2 = Boolean(session.usedHint);
    prev.forced2 = Boolean(session.forcedAgain);
  }
  session.roundRatings[key] = prev;

  state.logs.unshift({
    id: uuid(), ts: new Date().toLocaleString('zh-CN'), wordId: item.id, word: item.word,
    source: reviewContext.type === 'batch' ? '日历批次复习' : getReviewModeLabel(),
    pass: session.phase === 1 ? '英→中' : '中→英', rating,
    addedToWrongBook: addToWrongBook, inputValue: session.inputValue,
    usedHint: Boolean(session.usedHint), forcedAgain: Boolean(session.forcedAgain),
  });
  scorePair(session,item,prev,false);

  const isLastWordInBatch = session.wordIndex >= batch.length - 1;
  const isLastBatch = session.batchIndex >= batches.length - 1;
  session.showAnswer = false;
  session.autoAgainReady = false;
  session.inputValue = '';
  session.usedHint = false;
  session.forcedAgain = false;

  if (!isLastWordInBatch) {
    session.wordIndex += 1;
    persistNormalReviewSession();
    return;
  }
  if (!isLastBatch) {
    session.batchIndex += 1;
    session.wordIndex = 0;
    persistNormalReviewSession();
    return;
  }

  // 整个队列的英→中全部结束后，才统一开始中→英。
  if (session.phase === 1) {
    session.phase = 2;
    session.batchIndex = 0;
    session.wordIndex = 0;
    persistNormalReviewSession();
    return;
  }

  const failedIds=session.currentPoolIds.filter(id=>getWrongEntry(id)?.step==='instant');

  session.roundRatings = {};
  session.batchIndex = 0;
  session.wordIndex = 0;
  if (failedIds.length) {
    session.currentPoolIds = session.currentPoolIds.filter(id => failedIds.includes(id));
    session.remedialRound = (session.remedialRound || 0) + 1;
    session.phase = 1;
    persistNormalReviewSession();
    return;
  }
  session.completed = true;
  clearStoredNormalReviewSession(session.contextKey);
}

function renderWrongBook() {
  renderCoverControl('wrongbook', renderWrongBook);
  const allItems = getWrongBookItems();
  const dueItems = getWrongBookItems({ dueOnly: true });
  renderWrongBookList(allItems);
  ensureWrongBookSession();
  const done = document.getElementById('wrongbookDone');
  const roundDone = document.getElementById('wrongbookRoundDone');
  const box = document.getElementById('wrongbookReviewBox');
  const session = wrongBookSession;

  if (allItems.length === 0) {
    done.textContent = '当前没有活跃薄弱词。历史错误记录仍保留在词条统计中。';
    done.classList.remove('hidden');
    roundDone.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  done.classList.add('hidden');
  if (session.roundCompleted) {
    roundDone.classList.remove('hidden');
    const nextDates = allItems.map(item => item.nextReviewDate).filter(Boolean).sort();
    roundDone.innerHTML = `今天的薄弱词复习已完成。当前仍有 <strong>${allItems.length}</strong> 个活跃词。${nextDates.length ? `下一批日期：${escapeHtml(nextDates[0])}` : ''}`;
    box.innerHTML = '';
    return;
  }

  roundDone.classList.add('hidden');
  const { queue, batches, batch, item } = getSessionBatch(session);
  if (queue.length === 0 || !item) {
    box.innerHTML = `<div class="muted">今天没有到期的薄弱词。当前活跃词 ${allItems.length} 个，已按计划分散到后续日期。</div>`;
    return;
  }

  const check = session.phase === 2 ? getEnglishCheckResult(session.inputValue, item.word) : null;
  if (session.phase === 2 && session.showAnswer) session.autoAgainReady = !check.isCorrect;
  const hintText = session.usedHint ? (session.phase === 1 ? makeMeaningHint(item.meaning) : makeEnglishHint(item.word)) : '';
  const sourceText = item.source === 'recent' ? '近期薄弱词' : '历史积压词';
  box.innerHTML = `
    <div class="summary-pill">${session.remedialRound ? `当天补强第 ${session.remedialRound} 轮 · ` : ''}小批次 ${Math.min(session.batchIndex + 1, batches.length)}/${batches.length} · 第 ${session.phase} 轮 · ${Math.min(session.wordIndex + 1, batch.length)}/${batch.length}</div>
    <p class="muted">${session.phase === 1 ? '第一轮：英文 → 中文' : '第二轮：中文 → 英文'} <span class="source-badge">${sourceText}</span></p>
    <div class="prompt-row">
      <div class="prompt">${escapeHtml(displayPrompt(item, session.phase))}</div>
      ${session.phase === 1 ? '<button class="icon-btn" id="wrongbookSpeakBtn" type="button" aria-label="播放发音">🔊</button>' : ''}
    </div>
    ${hintText ? `<div class="hint-box">${escapeHtml(hintText)}</div>` : ''}
    ${session.phase === 2 ? `<label for="wrongbookInputEnglish">输入你回忆出的英文</label><input id="wrongbookInputEnglish" value="${escapeHtml(session.inputValue)}" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" enterkeyhint="done" data-gramm="false" />` : ''}
    ${!session.showAnswer ? `
      <div class="button-row wrap">
        <button class="btn" id="wrongbookHintBtn">轻提示</button>
        <button class="btn primary" id="wrongbookShowAnswerBtn">核对答案</button>
        <button class="btn again" id="wrongbookGiveUpBtn">不会，显示答案</button>
      </div>
    ` : `
      <div class="answer-box">
        <div class="word-title-row"><p style="margin:0;"><strong>答案：</strong>${escapeHtml(displayAnswerWord(item, session.phase))}</p><button class="icon-btn" id="wrongbookAnswerSpeakBtn" type="button" aria-label="播放发音">🔊</button></div>
        <p><strong>释义：</strong>${escapeHtml(displayAnswerMeaning(item, session.phase))}</p>
        <p><strong>例句：</strong>${escapeHtml(coverMode ? '（遮盖模式隐藏例句）' : (item.example || '—'))}</p>
        ${!coverMode && item.exampleMeaning ? `<p><strong>例句中文：</strong>${escapeHtml(item.exampleMeaning)}</p>` : ''}
        <p><strong>累计错误次数：</strong>${Number(item.errorCount || 0)}</p>
        <p><strong>恢复状态：</strong>${escapeHtml(stageText(item))}</p>
        ${session.phase === 2 ? `<p><strong>你的拼写：</strong>${escapeHtml(session.inputValue || '未输入')}</p><p class="judge-text ${check?.checked ? (check.isCorrect ? 'judge-ok' : 'judge-bad') : 'judge-bad'}">${escapeHtml(check?.text || '')}</p>` : ''}
      </div>
      <div id="wrongbookActions"></div>
    `}
  `;

  if (session.showAnswer) {
    const answerSpeakBtn = document.getElementById('wrongbookAnswerSpeakBtn');
    if (answerSpeakBtn) answerSpeakBtn.onclick = async () => { await unlockAndSpeakWord(item.word, { auto: false }); };
  }

  if (session.phase === 1) {
    document.getElementById('wrongbookSpeakBtn').onclick = async () => { await unlockAndSpeakWord(item.word, { auto: false }); };
    maybeAutoSpeak(item.word, `wrong:${item.id}:${session.remedialRound}:${session.batchIndex}:${session.phase}:${session.wordIndex}`);
  } else {
    if (!session.showAnswer) stopPronunciationPlayback();
    document.getElementById('wrongbookInputEnglish').oninput = e => {
      session.inputValue = e.target.value;
      if (session.showAnswer) renderWrongBook();
    };
  }

  if (!session.showAnswer) {
    document.getElementById('wrongbookHintBtn').onclick = () => {
      if (reviewSubmitting) return;
      session.usedHint = true;
      renderWrongBook();
    };
    document.getElementById('wrongbookShowAnswerBtn').onclick = () => {
      if (reviewSubmitting) return;
      session.showAnswer = true;
      session.autoAgainReady = session.phase === 2 && !getEnglishCheckResult(session.inputValue, item.word).isCorrect;
      renderWrongBook();
    };
    document.getElementById('wrongbookGiveUpBtn').onclick = () => {
      if (reviewSubmitting) return;
      session.forcedAgain = true;
      session.showAnswer = true;
      session.autoAgainReady = true;
      renderWrongBook();
    };
    return;
  }

  const actions = document.getElementById('wrongbookActions');
  const submit = rating => runReviewSubmission('wrongbook', async () => {
    await finishWrongBookReviewStep(capRatingForHint(rating, session.usedHint,session.phase));
  });

  if (session.forcedAgain || session.autoAgainReady) {
    actions.innerHTML = `<div class="small" style="color:#be123c">${session.forcedAgain ? '已选择“不会”，本题判为 Again。' : '拼写不匹配，本题自动判为 Again。'}</div><div class="button-row wrap"><button class="btn again" data-action="again">已判 Again，下一题</button></div>`;
    actions.querySelector('[data-action="again"]').onclick = () => submit('Again');
  } else if (session.usedHint) {
    actions.innerHTML = `<div class="small muted">使用轻提示后中文提示最高 Good，英文提示最高 Hard。</div><div class="button-row wrap"><button class="btn hard" data-action="hard">Hard</button><button class="btn again" data-action="again">Again</button></div>`;
    if(session.usedHint&&session.phase===1)hintGood(actions,submit);
    actions.querySelector('[data-action="hard"]').onclick = () => submit('Hard');
    actions.querySelector('[data-action="again"]').onclick = () => submit('Again');
  } else {
    actions.innerHTML = `<div class="small muted">两个方向完成后统一安排下次复习；按当前恢复阶段安排复核。</div><div class="button-row wrap"><button class="btn easy" data-action="easy">Easy</button><button class="btn good" data-action="good">Good</button><button class="btn hard" data-action="hard">Hard</button><button class="btn again" data-action="again">Again</button></div>`;
    actions.querySelector('[data-action="easy"]').onclick = () => submit('Easy');
    actions.querySelector('[data-action="good"]').onclick = () => submit('Good');
    if(session.usedHint&&session.phase===1)hintGood(actions,submit);
    actions.querySelector('[data-action="hard"]').onclick = () => submit('Hard');
    actions.querySelector('[data-action="again"]').onclick = () => submit('Again');
  }
}

async function finishWrongBookReviewStep(rating) {
  const session = wrongBookSession;
  const { batches, batch, item } = getSessionBatch(session);
  if (!item || !rating) return;
  const result = session.roundRatings[item.id] || {};
  if (session.phase === 1) {
    result.phase1 = rating;
    result.hint1 = Boolean(session.usedHint);
    result.forced1 = Boolean(session.forcedAgain);
  }
  if (session.phase === 2) {
    result.phase2 = rating;
    result.hint2 = Boolean(session.usedHint);
    result.forced2 = Boolean(session.forcedAgain);
  }
  session.roundRatings[item.id] = result;

  state.logs.unshift({
    id: uuid(),
    ts: new Date().toLocaleString('zh-CN'),
    word: item.word,
    source: session.remedialRound ? '错词本当天补强' : '错词本复习',
    pass: session.phase === 1 ? '英→中' : '中→英',
    rating,
    addedToWrongBook: false,
    inputValue: session.inputValue,
    usedHint: Boolean(session.usedHint),
    forcedAgain: Boolean(session.forcedAgain),
  });
  scorePair(session,item,result,true);

  const isLastWordInBatch = session.wordIndex >= batch.length - 1;
  const isLastBatch = session.batchIndex >= batches.length - 1;
  session.showAnswer = false;
  session.autoAgainReady = false;
  session.inputValue = '';
  session.usedHint = false;
  session.forcedAgain = false;

  if (session.phase === 1) {
    if (!isLastWordInBatch) session.wordIndex += 1;
    else {
      session.phase = 2;
      session.wordIndex = 0;
    }
    return;
  }

  if(getWrongEntry(item.id)?.step==='instant')session.remedialIds.push(item.id);

  delete session.roundRatings[item.id];

  if (!isLastWordInBatch) {
    session.wordIndex += 1;
  } else if (!isLastBatch) {
    session.batchIndex += 1;
    session.phase = 1;
    session.wordIndex = 0;
  } else {
    const remedialIds = [...new Set(session.remedialIds)];
    if (remedialIds.length && session.remedialRound < 2) {
      const remedialQueue = remedialIds.map(id => {
        const word = state.words.find(w => w.id === id);
        const entry = state.wrongBook.find(row => row.wordId === id);
        return word ? { ...word, ...(entry || {}), id: word.id } : null;
      }).filter(Boolean);
      startWrongBookSession(remedialQueue, session.remedialRound + 1);
    } else {
      session.roundCompleted = true;
    }
  }
}

function renderCalendar() {
  const year = calendarCursor.getFullYear();
  const month = calendarCursor.getMonth();
  document.getElementById('calendarTitle').textContent = `${year} 年 ${month + 1} 月`;
  document.getElementById('selectedDateLabel').textContent = selectedDate;
  document.getElementById('selectedDateTitle').textContent = `${selectedDate} 录入的单词`;

  const yearSelect = document.getElementById('calendarYearSelect');
  const monthSelect = document.getElementById('calendarMonthSelect');
  yearSelect.innerHTML = getYearOptions().map(y => `<option value="${y}">${y} 年</option>`).join('');
  yearSelect.value = String(year);
  monthSelect.innerHTML = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1} 月</option>`).join('');
  monthSelect.value = String(month + 1);

  const daysInMonth = getDaysInMonth(calendarCursor);
  const activeRecoveryIds = getWrongBookIds();
  const grid = document.getElementById('calendarGrid');
  grid.innerHTML = ['一', '二', '三', '四', '五', '六', '日'].map(label => `<div class="weekday">周${label}</div>`).join('');

  const first = new Date(year, month, 1);
  const startWeekday = (first.getDay() + 6) % 7;
  for (let i = 0; i < startWeekday; i++) {
    grid.insertAdjacentHTML('beforeend', '<div class="day" style="background:#f9fafb"></div>');
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const ds = formatDate(new Date(year, month, day));
    const created = state.words.filter(word => word.createdAt === ds).length;
    const due = getPlannedCoreReviewCount(ds);
    grid.insertAdjacentHTML('beforeend', `
      <button class="day ${selectedDate === ds ? 'selected' : ''}" data-date="${ds}">
        <div class="date">${day}</div>
        <div class="small">新词: ${created}</div>
        <div class="small">复习: ${due}</div>
      </button>
    `);
  }

  grid.querySelectorAll('.day[data-date]').forEach(btn => {
    btn.onclick = () => {
      selectedDate = btn.dataset.date;
      renderCalendar();
      renderSelectedDateWords();
    };
  });

  renderSelectedDateWords();
}

function renderSelectedDateWords() {
  const container = document.getElementById('selectedDateWords');
  const words = state.words.filter(word => word.createdAt === selectedDate).sort((a, b) => a.word.localeCompare(b.word));
  if (words.length === 0) {
    container.innerHTML = '<div class="list-item muted">这一天当前没有录入单词，但你现在可以直接补录到这一天。</div>';
    return;
  }
  container.innerHTML = words.map(word => renderWordCardHtml(word, '', { swipeable: true })).join('');
  attachWordCardEvents(container);
}

function renderWordCardHtml(word, extraHtml = '', options = {}) {
  const entry = getWrongEntry(word.id);
  const wrongCount = Number(entry?.errorCount ?? word.errorCount ?? word.totalErrorCount ?? 0);
  const editable = options.editable !== false;
  const deletable = options.deletable !== false;
  const swipeable = Boolean(options.swipeable && (editable || deletable));
  const stage = Math.min(Number(word.scheduleStage || word.stageIndex || 0), state.settings.intervals.length - 1);
  const interval = state.settings.intervals[stage] ?? state.settings.intervals.at(-1) ?? 0;
  const recoveryHtml = entry ? ` · <span class="recovery-meta">${escapeHtml(stageText(entry))} 下次：${escapeHtml(entry.nextReviewDate || '待安排')}</span>` : '';
  const bodyHtml = `
      <div class="word-head">
        <div>
          <div class="word-title-row"><strong>${escapeHtml(word.word)}</strong><button class="icon-btn" data-action="speak" type="button" aria-label="播放发音">🔊</button></div>
          <div>${escapeHtml(word.meaning)}</div>
        </div>
        <div class="small muted">阶段 ${stage}（${interval} 天）</div>
      </div>
      <div style="margin-top:8px;">${escapeHtml(word.example || '—')}</div>
      ${word.exampleMeaning ? `<div class="small muted" style="margin-top:4px;">${escapeHtml(word.exampleMeaning)}</div>` : ''}
      <div class="pills">${(word.tags || []).map(tag => `<span class="pill">${escapeHtml(tag)}</span>`).join('')}</div>
      <div class="small muted" style="margin-top:8px;">录入：${escapeHtml(word.createdAt || '')} · 正常下次：${escapeHtml(word.unscheduled?"待分批补习":normalTask(word)[1])}${wrongCount ? ` · 累计错误：${wrongCount}` : ''}${recoveryHtml}${extraHtml}</div>
      ${(!swipeable && (editable || deletable)) ? `<div class="word-actions">${editable ? '<button class="btn" data-action="edit">编辑</button>' : ''}${deletable ? '<button class="btn danger-outline" data-action="delete">删除</button>' : ''}</div>` : ''}
    `;

  if (swipeable) {
    return `
      <div class="swipe-card" data-word-id="${word.id}">
        <div class="swipe-actions">
          ${editable ? '<button class="swipe-btn swipe-edit" data-action="edit">编辑</button>' : ''}
          ${deletable ? '<button class="swipe-btn swipe-delete" data-action="delete">删除</button>' : ''}
        </div>
        <div class="list-item swipe-content">${bodyHtml}</div>
      </div>
    `;
  }

  return `<div class="list-item" data-word-id="${word.id}">${bodyHtml}</div>`;
}

function attachSwipeWordCards(container) {
  const cards = container.querySelectorAll('.swipe-card');
  cards.forEach((card) => {
    const content = card.querySelector('.swipe-content');
    if (!content) return;
    let startX = 0;
    let startY = 0;
    let dragging = false;

    const closeOther = () => {
      if (activeSwipeCard && activeSwipeCard !== card) activeSwipeCard.classList.remove('swiped');
    };

    content.addEventListener('touchstart', (e) => {
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      dragging = true;
      closeOther();
    }, { passive: true });

    content.addEventListener('touchend', (e) => {
      if (!dragging) return;
      dragging = false;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (Math.abs(dy) > Math.abs(dx)) return;
      if (dx < -36) {
        card.classList.add('swiped');
        activeSwipeCard = card;
      } else if (dx > 24) {
        card.classList.remove('swiped');
        if (activeSwipeCard === card) activeSwipeCard = null;
      }
    }, { passive: true });

    content.addEventListener('click', (e) => {
      if (card.classList.contains('swiped')) {
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove('swiped');
        if (activeSwipeCard === card) activeSwipeCard = null;
      }
    });
  });
}

function attachWordCardEvents(container) {
  container.querySelectorAll('[data-word-id]').forEach(card => {
    const id = card.dataset.wordId;
    const word = state.words.find(w => w.id === id);
    if (!word) return;
    const editBtn = card.querySelector('[data-action="edit"]');
    const deleteBtn = card.querySelector('[data-action="delete"]');
    const speakBtn = card.querySelector('[data-action="speak"]');
    if (speakBtn) speakBtn.onclick = async (e) => { e.stopPropagation(); await unlockAndSpeakWord(word.word, { auto: false }); };
    if (editBtn) editBtn.onclick = (e) => { e.stopPropagation(); activeSwipeCard = null; openEditModal(word.id); };
    if (deleteBtn) deleteBtn.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm('确定删除这个单词吗？')) return;
      state.words = state.words.filter(w => w.id !== id);
      state.wrongBook = state.wrongBook.filter(item => item.wordId !== id);
      await saveState();
      resetNormalReviewSession();
      resetWrongBookSession();
      renderAll();
    };
  });
  attachSwipeWordCards(container);
}

function renderLibrary() {
  const container = document.getElementById('libraryList');
  const countEl = document.getElementById('librarySearchCount');
  const inputEl = document.getElementById('librarySearchInput');
  if (inputEl) inputEl.value = librarySearch;
  const q = librarySearch.trim().toLowerCase();
  let words = [...state.words].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.word.localeCompare(b.word));
  if (q) {
    words = words.filter(word => [word.word, word.meaning, word.example, word.exampleMeaning, ...(word.tags || [])].some(value => String(value || '').toLowerCase().includes(q)));
    countEl.textContent = `当前匹配词条：${words.length}`;
    countEl.classList.remove('hidden');
  } else {
    countEl.textContent = '';
    countEl.classList.add('hidden');
  }
  container.innerHTML = words.length ? words.map(word => renderWordCardHtml(word, '', { swipeable: true })).join('') : '<div class="muted">未找到匹配词条。</div>';
  attachWordCardEvents(container);
}

function renderWrongBookList(items = getWrongBookItems()) {
  const card = document.getElementById('wrongbookListCard');
  const container = document.getElementById('wrongbookList');
  const toggleBtn = document.getElementById('wrongbookListToggleBtn');
  if (!items.length) {
    if (card) card.classList.add('hidden');
    return;
  }
  if (card) card.classList.remove('hidden');
  toggleBtn.textContent = showWrongList ? '收起错词列表' : '展开错词列表';
  if (!showWrongList) {
    container.innerHTML = '<div class="muted">错词列表已隐藏。你可以先完成上方错词复习，再按需要展开查看。</div>';
    return;
  }
  container.innerHTML = items.map(word => renderWordCardHtml(word, '', { editable: false, deletable: false })).join('');
  attachWordCardEvents(container);
}


function renderLog() {
  const container = document.getElementById('logList');
  const visible = state.logs.slice(0, logDisplayLimit);
  const cards = visible.map(log => `
    <div class="list-item">
      <div class="word-head"><strong>${escapeHtml(log.word)}</strong><div>${escapeHtml(log.rating || '')}</div></div>
      <div class="small muted">${escapeHtml(log.ts || '')}</div>
      <div class="small">来源：${escapeHtml(log.source || '')} ｜ 回忆方向：${escapeHtml(log.pass || '')}</div>
      <div class="small">加入错词本：${log.addedToWrongBook ? '是' : '否'}${log.usedHint ? ' ｜ 使用提示：是' : ''}${log.forcedAgain ? ' ｜ 主动放弃：是' : ''}</div>
      ${log.inputValue ? `<div class="small">输入：${escapeHtml(log.inputValue)}</div>` : ''}
    </div>`).join('');
  container.innerHTML = state.logs.length
    ? `${cards}${state.logs.length > visible.length ? `<button class="btn" id="loadMoreLogsBtn">加载更多（已显示 ${visible.length} / ${state.logs.length}）</button>` : `<div class="small muted">共 ${state.logs.length} 条记录。</div>`}`
    : '<div class="muted">暂无记录。</div>';
  document.getElementById('loadMoreLogsBtn')?.addEventListener('click', () => {
    logDisplayLimit += 200;
    renderLog();
  });
}

function renderSettings() {
  document.getElementById('dailyQuotaSelect').value = String(state.settings.dailyQuota);
  document.getElementById('intervalInput').value = state.settings.intervals.join(',');
  renderPrefs();
  document.getElementById('backlogDailyLimitSelect').value = String(state.settings.backlogDailyLimit);
  document.getElementById('longTermDailyLimitSelect').value = String(state.settings.longTermDailyLimit);
  document.getElementById('weakDailyLimitSelect').value = String(state.settings.weakDailyLimit ?? 10);
  document.getElementById('pronunciationLocaleSelect').value = state.settings.pronunciationLocale || 'en-US';
  document.getElementById('autoPronounceCheckbox').checked = Boolean(state.settings.autoPronounce);
  document.getElementById('cachePronunciationOnAddCheckbox').checked = state.settings.cachePronunciationOnAdd !== false;

  const settingsMsgEl = document.getElementById('settingsMsg');
  if (settingsMessage) {
    settingsMsgEl.textContent = settingsMessage;
    settingsMsgEl.classList.remove('hidden');
  } else {
    settingsMsgEl.classList.add('hidden');
    settingsMsgEl.textContent = '';
  }

  const dataMsgEl = document.getElementById('dataMsg');
  if (dataMessage) {
    dataMsgEl.textContent = dataMessage;
    dataMsgEl.classList.remove('hidden');
  } else {
    dataMsgEl.classList.add('hidden');
    dataMsgEl.textContent = '';
  }

  const againBtn = document.getElementById('downloadAgainBtn');
  if (exportDownloadUrl) {
    againBtn.href = exportDownloadUrl;
    againBtn.download = `word_recall_backup_${todayStr()}.json`;
    againBtn.classList.remove('hidden');
  } else {
    againBtn.classList.add('hidden');
    againBtn.removeAttribute('href');
  }

  const importBox = document.getElementById('importPreviewBox');
  if (pendingImportPreview) {
    importBox.classList.remove('hidden');
    importBox.innerHTML = `
      <div class="card" style="margin-top:12px;border-color:#f59e0b;background:#fffbeb;">
        <div class="section-subtitle" style="color:#92400e;">导入前预检结果</div>
        <div class="small" style="color:#78350f;line-height:1.8;">
          <div>文件名：${escapeHtml(pendingImportPreview.fileName)}</div>
          <div>单词数：${pendingImportPreview.wordCount}</div>
          <div>错词本数：${pendingImportPreview.wrongBookCount}</div>
          <div>记录数：${pendingImportPreview.logCount}</div>
          <div>设置存在：${pendingImportPreview.hasSettings ? '是' : '否'}</div>
          <div>复习间隔：${escapeHtml(pendingImportPreview.intervals)}</div>
          <div>每日新学词数：${escapeHtml(String(pendingImportPreview.dailyQuota))}</div>
          <div>疑似乱码词条数：${pendingImportPreview.suspiciousCount}</div>
        </div>
        <div class="answer-box" style="margin-top:12px;">
          <div class="section-subtitle">词条抽样预览</div>
          <div class="small" style="margin-top:8px;line-height:1.8;">${pendingImportPreview.sampleWords.length ? pendingImportPreview.sampleWords.map(item => `<div><strong>${escapeHtml(item.word || '（空）')}</strong> — ${escapeHtml(item.meaning || '（空）')}</div>`).join('') : '<div>没有检测到词条样本。</div>'}</div>
        </div>
        <div class="button-row wrap">
          <button class="btn primary" id="confirmImportBtn">确认导入并覆盖</button>
          <button class="btn" id="cancelImportBtn">取消导入</button>
        </div>
      </div>`;
    document.getElementById('confirmImportBtn').onclick = async () => {
      if (!pendingImportState) return;
      const importedState = sanitizeImportedState(pendingImportState);if(pendingImportState.schema!==8){try{importedState.originalKey=await protectOriginal(pendingImportState)}catch(e){showToast(e.message);return}}
      try{await saveState(importedState,{allowLargeDecrease:true,snapshotReason:'import-before'})}catch(e){showToast(e.message);return}
      pendingImportState = null;
      pendingImportPreview = null;
      exportPreviewText = '';
      resetNormalReviewSession();
      resetWrongBookSession();
      calendarCursor = new Date();
      selectedDate = todayStr();
      reviewContext = { type: 'today', sourceDate: null };
      dataMessage = 'JSON 已导入，当前本地数据已覆盖。';
      renderAll();
      showToast('导入成功');
    };
    document.getElementById('cancelImportBtn').onclick = () => {
      pendingImportState = null;
      pendingImportPreview = null;
      dataMessage = '已取消导入，当前本地数据未被覆盖。';
      renderSettings();
    };
  } else {
    importBox.classList.add('hidden');
    importBox.innerHTML = '';
  }

  const exportBox = document.getElementById('exportPreviewBox');
  if (exportPreviewText) {
    exportBox.classList.remove('hidden');
    exportBox.innerHTML = `<div class="card" style="margin-top:12px;"><div class="section-subtitle">导出 JSON 内容预览</div><pre style="max-height:320px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:12px;line-height:1.6;">${escapeHtml(exportPreviewText)}</pre></div>`;
  } else {
    exportBox.classList.add('hidden');
    exportBox.innerHTML = '';
  }

  const storageStatus = document.getElementById('storageStatus');
  if (storageStatus) {
    storageStatus.innerHTML = `<div>IndexedDB：<strong>${escapeHtml(storageHealth.indexedDB)}</strong></div><div>localStorage 镜像：<strong>${escapeHtml(storageHealth.localStorage)}</strong></div><div>当前修订号：${currentRevision}</div><div>最近成功保存：${escapeHtml(lastKnownMeta?.savedAt || '—')}</div>${storageHealth.warning ? `<div style="color:#b45309">${escapeHtml(storageHealth.warning)}</div>` : ''}`;
  }
  const snapshotList = document.getElementById('snapshotList');
  if (snapshotList) {
    snapshotList.innerHTML = snapshotSummaries.length ? snapshotSummaries.map(item => `<div class="list-item"><div><strong>${escapeHtml(new Date(item.createdAt).toLocaleString('zh-CN'))}</strong></div><div class="small muted">${escapeHtml(item.reason || '')} ｜ ${item.wordCount} 词 ｜ ${item.logCount} 条记录</div><div class="button-row wrap compact-row"><button class="btn small-btn restore-snapshot-btn" data-id="${escapeHtml(item.id)}">恢复</button><button class="btn small-btn export-snapshot-btn" data-id="${escapeHtml(item.id)}">导出</button></div></div>`).join('') : '<div class="small muted">暂时没有自动快照。</div>';
  }
}

function switchTab(tabId) {
  if (document.getElementById('review')?.classList.contains('active') && tabId !== 'review') persistNormalReviewSession();
  if (!['review', 'wrongbook'].includes(tabId)) stopPronunciationPlayback({ invalidate: true });
  document.querySelectorAll('.view').forEach(el => el.classList.remove('active'));
  document.getElementById(tabId).classList.add('active');
  document.querySelectorAll('.bottom-nav button').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabId));
  if(tabId==='dashboard')renderDashboard();if(tabId==='review'){
    renderReview();
  }
  if (tabId === 'calendarTab') renderCalendar();
  if (tabId === 'library') renderLibrary();
  if(tabId==='wrongbook'){if(!state.sessions.wrong)wrongBookSession=null;renderWrongBook()}
  if (tabId === 'log') renderLog();
  if (tabId === 'settings') renderSettings();
}

function renderAll() {
  renderDashboard();
  renderReview();
  renderCalendar();
  renderLibrary();
  renderWrongBook();
  renderLog();
  renderSettings();
}

function openEditModal(wordId) {
  editingWordId = wordId;
  const word = state.words.find(w => w.id === wordId);
  if (!word) return;
  document.getElementById('editWordInput').value = word.word || '';
  document.getElementById('editMeaningInput').value = word.meaning || '';
  autoResizeTextarea(document.getElementById('editMeaningInput'));
  document.getElementById('editExampleInput').value = word.example || '';
  document.getElementById('editExampleMeaningInput').value = word.exampleMeaning || '';
  delete document.getElementById('editExampleMeaningInput').dataset.autoExampleTranslation;
  document.getElementById('editExampleLookupStatus').textContent = '';
  setExampleSwitchVisible('nextEditExampleBtn', false);
  document.getElementById('editTagInput').value = (word.tags || []).join(', ');
  document.getElementById('editCreatedAtInput').value = word.createdAt || todayStr();
  document.getElementById('editModal').classList.remove('hidden');
}

function closeEditModal() {
  editingWordId = null;
  document.getElementById('editModal').classList.add('hidden');
}

async function saveEditModal() {
  if (reviewSubmitting || appLocked) {
    showToast('请等待评分保存完成，或先处理数据保护提示');
    return;
  }
  const word = state.words.find(w => w.id === editingWordId);
  if (!word) return;
  const nextWord = document.getElementById('editWordInput').value.trim();
  const duplicate = findDuplicateWord(nextWord, word.id);
  if (duplicate) {
    showToast(`该单词已在词库中，未保存重复词条（${duplicate.word}）`);
    return;
  }
  const nextState = structuredClone(state);
  const target = nextState.words.find(w => w.id === editingWordId);
  if (!target) return;
  target.word = nextWord;
  target.meaning = document.getElementById('editMeaningInput').value.trim();
  target.example = document.getElementById('editExampleInput').value.trim();
  target.exampleMeaning = document.getElementById('editExampleMeaningInput').value.trim();
  target.tags = document.getElementById('editTagInput').value.split(',').map(s => s.trim()).filter(Boolean);
  target.createdAt = document.getElementById('editCreatedAtInput').value || todayStr();
  try {
    await saveState(nextState);
  } catch (error) {
    console.error(error);
    showToast('保存失败，请重试');
    return;
  }
  closeEditModal();
  // Content edits keep stable word IDs: preserve queues, partial directional
  // ratings, input, and remedial progress. The next review render reads fresh
  // text from state.words. Do not render hidden review views here: rendering
  // can start a new session or re-evaluate an unfinished spelling answer.
  persistNormalReviewSession();
  renderDashboard();
  renderLibrary();
  renderCalendar();
  renderLog();
  renderSettings();
  showToast('已保存修改');
  if (state.settings.cachePronunciationOnAdd !== false && nextWord) {
    setTimeout(() => prefetchPronunciation(nextWord), 0);
  }
}


async function addWord(entry) {
  const duplicate = findDuplicateWord(entry.word);
  if (duplicate) return { ok: false, duplicate };
  const nextState = structuredClone(state);
  nextState.words.push(normalizeWord({ id: uuid(), ...entry }));
  try {
    await saveState(nextState);
  } catch (error) {
    console.error(error);
    return { ok: false, saveFailed: true };
  }
  resetNormalReviewSession();
  resetWrongBookSession();
  renderAll();
  if (state.settings.cachePronunciationOnAdd !== false && entry.word) {
    setTimeout(() => prefetchPronunciation(entry.word), 0);
  }
  return { ok: true };
}

async function handleAddTodayWord() {
  const word = document.getElementById('wordInput').value.trim();
  const meaning = document.getElementById('meaningInput').value.trim();
  const example = document.getElementById('exampleInput').value.trim();
  const exampleMeaning = document.getElementById('exampleMeaningInput').value.trim();
  const tags = document.getElementById('tagInput').value.split(',').map(s => s.trim()).filter(Boolean);
  if (!word || !meaning) return showToast('请填写单词和释义');
  const result = await addWord({ word, meaning, example, exampleMeaning, tags, createdAt: todayStr(), stageIndex: 0, scheduleStage: 0, nextReviewDate: todayStr() });
  if (!result?.ok) return showToast(result.saveFailed ? '保存失败，请重试，草稿已保留' : `该单词已在词库中，未重复录入（${result.duplicate.word}）`);
  document.getElementById('wordInput').value = '';
  document.getElementById('meaningInput').value = '';
  autoResizeTextarea(document.getElementById('meaningInput'));
  document.getElementById('exampleInput').value = '';
  document.getElementById('exampleMeaningInput').value = '';
  delete document.getElementById('exampleMeaningInput').dataset.autoExampleTranslation;
  document.getElementById('exampleLookupStatus').textContent = '';
  setExampleSwitchVisible('nextExampleBtn', false);
  document.getElementById('tagInput').value = '';
  clearDraft('today');
  showToast('已添加到今天');
}

async function handleAddWordToSelectedDate() {
  const word = document.getElementById('calendarWordInput').value.trim();
  const meaning = document.getElementById('calendarMeaningInput').value.trim();
  const example = document.getElementById('calendarExampleInput').value.trim();
  const exampleMeaning = document.getElementById('calendarExampleMeaningInput').value.trim();
  const tags = document.getElementById('calendarTagInput').value.split(',').map(s => s.trim()).filter(Boolean);
  if (!word || !meaning) return showToast('请填写单词和释义');
  const result = await addWord({ word, meaning, example, exampleMeaning, tags, createdAt: selectedDate, stageIndex: 0, scheduleStage: 0, nextReviewDate: selectedDate <= todayStr() ? todayStr() : selectedDate });
  if (!result?.ok) return showToast(result.saveFailed ? '保存失败，请重试，草稿已保留' : `该单词已在词库中，未重复录入（${result.duplicate.word}）`);
  document.getElementById('calendarWordInput').value = '';
  document.getElementById('calendarMeaningInput').value = '';
  autoResizeTextarea(document.getElementById('calendarMeaningInput'));
  document.getElementById('calendarExampleInput').value = '';
  document.getElementById('calendarExampleMeaningInput').value = '';
  delete document.getElementById('calendarExampleMeaningInput').dataset.autoExampleTranslation;
  document.getElementById('calendarExampleLookupStatus').textContent = '';
  setExampleSwitchVisible('nextCalendarExampleBtn', false);
  document.getElementById('calendarTagInput').value = '';
  clearDraft('calendar');
  showToast(`已添加到 ${selectedDate}`);
}

function buildExportPayload() {
  const prepared = sanitizeImportedState(cloneValue(state));
  return {
    ...prepared,
    exportMetadata: {
      appVersion: APP_VERSION_NUMBER,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      revision: currentRevision,
      wordCount: prepared.words.length,
      logCount: prepared.logs.length,
      checksum: checksumState(prepared),
    },
  };
}

function bindEvents() {
  document.querySelectorAll('.bottom-nav button').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tab === 'review' && !document.getElementById('review')?.classList.contains('active')) {
        activateNormalReviewTask('due', { type: 'today', sourceDate: null });
      }
      switchTab(btn.dataset.tab);
    });
  });

  document.getElementById('addWordBtn').addEventListener('click', handleAddTodayWord);
  ['wordInput', 'meaningInput', 'exampleInput', 'exampleMeaningInput', 'tagInput'].forEach(id => {
    document.getElementById(id).addEventListener('input', () => captureDraftFromInputs('today'));
  });
  const meaningInputEl = document.getElementById('meaningInput');
  if (meaningInputEl) {
    meaningInputEl.addEventListener('input', () => autoResizeTextarea(meaningInputEl));
    autoResizeTextarea(meaningInputEl);
  }
  document.getElementById('speakAddWordBtn').addEventListener('click', async () => { await unlockAndSpeakWord(document.getElementById('wordInput').value, { auto: false }); });
  document.getElementById('generateExampleBtn').addEventListener('click', () => autoFillExample({
    wordInputId: 'wordInput',
    meaningInputId: 'meaningInput',
    exampleInputId: 'exampleInput',
    exampleMeaningInputId: 'exampleMeaningInput',
    statusId: 'exampleLookupStatus',
    switchButtonId: 'nextExampleBtn',
  }));
  document.getElementById('nextExampleBtn').addEventListener('click', () => showNextOnlineExample({
    wordInputId: 'wordInput',
    exampleInputId: 'exampleInput',
    exampleMeaningInputId: 'exampleMeaningInput',
    statusId: 'exampleLookupStatus',
    switchButtonId: 'nextExampleBtn',
  }));

  document.getElementById('addBatchDemoBtn').addEventListener('click', async () => {
    await createSnapshot('batch-add-before', state);
    const demo = [
      ['negotiate', '谈判；协商', 'We need to negotiate a better price.', '我们需要协商一个更好的价格。', ['工作', '口语']],
      ['commute', '通勤', 'My commute takes about forty minutes.', '我通勤大约需要四十分钟。', ['口语']],
      ['itinerary', '行程安排', 'I shared the itinerary with the team.', '我把行程安排分享给了团队。', ['旅行', '工作']],
      ['hesitate', '犹豫', 'Don’t hesitate to ask questions.', '有问题不要犹豫，尽管提问。', ['口语']],
      ['accurate', '准确的', 'Your pronunciation is quite accurate.', '你的发音很准确。', ['口语']],
    ];
    let added = 0;
    let skipped = 0;
    for (const [word, meaning, example, exampleMeaning, tags] of demo) {
      if (findDuplicateWord(word)) {
        skipped += 1;
        continue;
      }
      state.words.push(normalizeWord({ id: uuid(), word, meaning, example, exampleMeaning, tags, createdAt: todayStr(), stageIndex: 0, scheduleStage: 0, nextReviewDate: todayStr() }));
      added += 1;
    }
    await saveState();
    resetNormalReviewSession();
    resetWrongBookSession();
    renderAll();
    showToast(skipped ? `已导入 ${added} 个示例，跳过 ${skipped} 个重复单词` : `已导入 ${added} 个示例`);
  });

  document.getElementById('addWordToSelectedDateBtn').addEventListener('click', handleAddWordToSelectedDate);
  ['calendarWordInput', 'calendarMeaningInput', 'calendarExampleInput', 'calendarExampleMeaningInput', 'calendarTagInput'].forEach(id => {
    document.getElementById(id).addEventListener('input', () => captureDraftFromInputs('calendar'));
  });
  const calendarMeaningInputEl = document.getElementById('calendarMeaningInput');
  if (calendarMeaningInputEl) {
    calendarMeaningInputEl.addEventListener('input', () => autoResizeTextarea(calendarMeaningInputEl));
    autoResizeTextarea(calendarMeaningInputEl);
  }
  document.getElementById('speakCalendarWordBtn').addEventListener('click', async () => { await unlockAndSpeakWord(document.getElementById('calendarWordInput').value, { auto: false }); });
  document.getElementById('generateCalendarExampleBtn').addEventListener('click', () => autoFillExample({
    wordInputId: 'calendarWordInput',
    meaningInputId: 'calendarMeaningInput',
    exampleInputId: 'calendarExampleInput',
    exampleMeaningInputId: 'calendarExampleMeaningInput',
    statusId: 'calendarExampleLookupStatus',
    switchButtonId: 'nextCalendarExampleBtn',
  }));
  document.getElementById('nextCalendarExampleBtn').addEventListener('click', () => showNextOnlineExample({
    wordInputId: 'calendarWordInput',
    exampleInputId: 'calendarExampleInput',
    exampleMeaningInputId: 'calendarExampleMeaningInput',
    statusId: 'calendarExampleLookupStatus',
    switchButtonId: 'nextCalendarExampleBtn',
  }));

  const editMeaningInputEl = document.getElementById('editMeaningInput');
  if (editMeaningInputEl) editMeaningInputEl.addEventListener('input', () => autoResizeTextarea(editMeaningInputEl));
  document.getElementById('speakEditWordBtn').addEventListener('click', async () => { await unlockAndSpeakWord(document.getElementById('editWordInput').value, { auto: false }); });
  document.getElementById('generateEditExampleBtn').addEventListener('click', () => autoFillExample({
    wordInputId: 'editWordInput',
    meaningInputId: 'editMeaningInput',
    exampleInputId: 'editExampleInput',
    exampleMeaningInputId: 'editExampleMeaningInput',
    statusId: 'editExampleLookupStatus',
    switchButtonId: 'nextEditExampleBtn',
  }));
  document.getElementById('nextEditExampleBtn').addEventListener('click', () => showNextOnlineExample({
    wordInputId: 'editWordInput',
    exampleInputId: 'editExampleInput',
    exampleMeaningInputId: 'editExampleMeaningInput',
    statusId: 'editExampleLookupStatus',
    switchButtonId: 'nextEditExampleBtn',
  }));

  ['exampleMeaningInput', 'calendarExampleMeaningInput', 'editExampleMeaningInput'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', event => {
      delete event.currentTarget.dataset.autoExampleTranslation;
    });
  });

  document.getElementById('librarySearchInput').addEventListener('input', e => {
    librarySearch = e.target.value || '';
    renderLibrary();
  });
  document.getElementById('librarySearchClearBtn').addEventListener('click', () => {
    librarySearch = '';
    document.getElementById('librarySearchInput').value = '';
    renderLibrary();
  });

  document.getElementById('wrongbookListToggleBtn').addEventListener('click', () => {
    showWrongList = !showWrongList;
    renderWrongBookList();
  });

  document.getElementById('reviewSelectedBatchBtn').addEventListener('click', () => {
    activateNormalReviewTask('due', { type: 'batch', sourceDate: selectedDate });
    switchTab('review');
  });

  document.getElementById('skipBtn').addEventListener('click', () => {
    ensureNormalReviewSession();
    runReviewSubmission('normal', async () => {
      await finishNormalReviewStep('Again', true);
      showToast('跳过已按 Again 处理');
    });
  });
  document.getElementById('reviewInputEnglish').addEventListener('input', e => {
    ensureNormalReviewSession();
    reviewSession.inputValue = e.target.value;
    persistNormalReviewSession();
    if (reviewSession.showAnswer) renderReview();
  });

  document.getElementById('calendarYearSelect').addEventListener('change', e => {
    calendarCursor = new Date(Number(e.target.value), calendarCursor.getMonth(), 1);
    renderCalendar();
  });
  document.getElementById('calendarMonthSelect').addEventListener('change', e => {
    calendarCursor = new Date(calendarCursor.getFullYear(), Number(e.target.value) - 1, 1);
    renderCalendar();
  });
  document.getElementById('prevMonthBtn').addEventListener('click', () => {
    calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() - 1, 1);
    renderCalendar();
  });
  document.getElementById('nextMonthBtn').addEventListener('click', () => {
    calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + 1, 1);
    renderCalendar();
  });

  document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
    const dailyQuota = Number(document.getElementById('dailyQuotaSelect').value);
    const nextIntervals = ensureLongIntervals(normalizeIntervalsFromText(document.getElementById('intervalInput').value));
    if (!nextIntervals.length) {
      settingsMessage = '复习间隔不能为空。';
      renderSettings();
      return showToast('复习间隔不能为空');
    }
    if(!confirm('确认保存复习设置？已排日期将保留，新参数用于后续安排。'))return;const oldIntervals = state.settings.intervals;
    state.settings.dailyQuota = dailyQuota;
    state.settings.batchSize = dailyQuota;
    state.settings.intervals = nextIntervals;
    state.settings.backlogDailyLimit = Number(document.getElementById('backlogDailyLimitSelect').value) || 0;
    state.settings.longTermDailyLimit = Math.min(999, Math.max(0, Number(document.getElementById('longTermDailyLimitSelect').value) || 0));
    state.settings.weakDailyLimit = Math.min(999, Math.max(0, Number(document.getElementById('weakDailyLimitSelect').value) || 0));
    state.settings.pronunciationLocale = document.getElementById('pronunciationLocaleSelect').value || 'en-US';
    state.settings.autoPronounce = document.getElementById('autoPronounceCheckbox').checked;
    state.settings.cachePronunciationOnAdd = document.getElementById('cachePronunciationOnAddCheckbox').checked;
    state.settings.pronunciationSettingsVersion = PRONUNCIATION_SETTINGS_VERSION;
    state.words = state.words.map(word => {
      const nextStage = remapStageIndex(oldIntervals, nextIntervals, word.scheduleStage || word.stageIndex || 0);
      return { ...word, scheduleStage: nextStage, stageIndex: nextStage };
    });
    for(const k of Object.keys(knobs))state.settings[k]=bounded(document.getElementById('pref-'+k).value,state.settings[k],1,9999);state.sessions={};

    settingsMessage = `已保存：正常间隔 ${nextIntervals.join(', ')} 天；历史积压每天 ${state.settings.backlogDailyLimit} 个；长期巩固每天最多 ${state.settings.longTermDailyLimit} 个；薄弱词每天最多 ${state.settings.weakDailyLimit} 个。`;
    await saveState();
    resetNormalReviewSession();
    resetWrongBookSession();
    lastAutoSpokenKey = '';
    renderAll();
    showToast('设置已保存');
  });

  document.getElementById('exportBtn').addEventListener('click', () => {
    exportPreviewText = '';
    downloadJSONFile(buildExportPayload(), 'word_recall_backup_' + todayStr() + '.json');
    dataMessage = '已生成完整 JSON 下载；再次下载请重新点击导出。';
    renderSettings();
  });
  document.getElementById('showExportBtn').addEventListener('click', () => {
    exportPreviewText = JSON.stringify(buildExportPayload(), null, 2).slice(0, 12000);
    dataMessage = '仅预览前12000字符，不可用于恢复。请下载或复制完整备份。';
    renderSettings();
  });
  document.getElementById('copyExportBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(buildExportPayload()));
      dataMessage = '已复制完整备份。';
    } catch { dataMessage = '复制失败，请下载完整 JSON 备份。'; }
    exportPreviewText = '';
    renderSettings();
  });

  document.getElementById('importInput').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());checkFile(parsed);
      const rawImported = parsed?.state && parsed?.metadata ? parsed.state : parsed;
      const shape = validateRawStateShape(rawImported);
      if (!shape.ok) throw new Error(shape.error);
      const normalized = sanitizeImportedState(rawImported);
      const words = normalized.words || [];
      const suspiciousCount = words.reduce((acc, word) => {
        const fields = [word.word, word.meaning, word.example, word.exampleMeaning, ...(Array.isArray(word.tags) ? word.tags : [])];
        return acc + (fields.some(value => looksLikeMojibake(value)) ? 1 : 0);
      }, 0);
      pendingImportState = rawImported;
      pendingImportPreview = {
        fileName: file.name,
        wordCount: words.length,
        wrongBookCount: (normalized.wrongBook || []).filter(item => item.active !== false).length,
        logCount: (normalized.logs || []).length,
        hasSettings: Boolean(normalized.settings),
        intervals: Array.isArray(normalized.settings?.intervals) ? normalized.settings.intervals.join(', ') : '无',
        dailyQuota: normalized.settings?.dailyQuota ?? '无',
        suspiciousCount,
        sampleWords: words.slice(0, 5).map(word => ({ word: word.word || '', meaning: word.meaning || '' })),
      };
      dataMessage = '已读取 JSON，请先查看导入前预检结果。';
      renderSettings();
    } catch {
      pendingImportState = null;
      pendingImportPreview = null;
      dataMessage = '导入失败，请检查 JSON 文件。';
      renderSettings();
      showToast('导入失败');
    } finally {
      event.target.value = '';
    }
  });

  document.getElementById('createSnapshotBtn')?.addEventListener('click', async () => {
    await createSnapshot('manual', state);
    renderSettings();
    showToast('已创建快照');
  });
  document.getElementById('snapshotList')?.addEventListener('click', async event => {
    const restoreBtn = event.target.closest('.restore-snapshot-btn');
    const exportBtn = event.target.closest('.export-snapshot-btn');
    const id = restoreBtn?.dataset.id || exportBtn?.dataset.id;
    if (!id) return;
    const snapshot = await getSnapshotById(id);
    if (!snapshot) return showToast('未找到快照');
    if (restoreBtn) {
      if (!confirm(`确定恢复该快照吗？快照包含 ${snapshot.wordCount} 个词。恢复前会再保存当前状态。`)) return;
      try {
        await restoreSnapshot(id);
        renderSettings();
        showToast('快照恢复成功');
      } catch (error) {
        showToast(`恢复失败：${error?.message || error}`);
      }
    } else {
      downloadJSONFile({ ...snapshot.state, snapshotMetadata: { id: snapshot.id, reason: snapshot.reason, createdAt: snapshot.createdAt, checksum: snapshot.checksum } }, `word_recall_snapshot_${snapshot.createdAt.slice(0, 10)}.json`);
    }
  });

  document.getElementById('clearAllBtn').addEventListener('click', async () => {
    if (!confirm('确定清空所有本地数据吗？')) return;
    const emptyState = structuredClone(defaultState);
    await saveState(emptyState, { allowLargeDecrease: true, snapshotReason: 'clear-all-before' });
    clearDraft('today');
    clearDraft('calendar');
    resetNormalReviewSession();
    resetWrongBookSession();
    reviewContext = { type: 'today', sourceDate: null };
    selectedDate = todayStr();
    calendarCursor = new Date();
    renderAll();
    showToast('已清空');
  });

  document.getElementById('saveEditBtn').addEventListener('click', saveEditModal);
  document.getElementById('cancelEditBtn').addEventListener('click', closeEditModal);
  document.getElementById('editBackdrop').addEventListener('click', closeEditModal);
}

window.addEventListener('pagehide', () => {
  persistNormalReviewSession();
  stopPronunciationPlayback({ invalidate: true });
  reviewAudioEnabled = false;
  pronunciationAudioUnlocked = false;
  pronunciationUnlockPromise = null;
  lastPronunciationActivityAt = 0;
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    stopPronunciationPlayback({ invalidate: true });
    reviewAudioEnabled = false;
    pronunciationAudioUnlocked = false;
    pronunciationUnlockPromise = null;
    lastPronunciationActivityAt = 0;
  }
});
window.addEventListener('beforeunload', () => persistNormalReviewSession());

async function cleanupLegacyPronunciationCaches() {
  if (!('caches' in window)) return;
  try {
    await Promise.all(LEGACY_AUDIO_CACHE_NAMES.map(name => name === AUDIO_CACHE_NAME ? Promise.resolve(false) : caches.delete(name)));
  } catch {
    // Old audio caches are non-critical.
  }
}

async function registerSW() {
  if ('serviceWorker' in navigator) {
    try {
      const reg=await navigator.serviceWorker.register('./sw.js?v='+APP_VERSION_NUMBER,{updateViaCache:'none'});reg.update().catch(()=>{});navigator.serviceWorker.addEventListener('controllerchange',()=>showToast('缓存版本已更新，完成当前任务后重新打开'))
    } catch {
      // ignore
    }
  }
}

// Schema 8. Dates are local calendar dates; retest deadlines are absolute milliseconds.
const knobs={goal:[65,'全局目标（词）'],ops:[160,'操作预警（次）'],minutes:[45,'有效分钟目标'],hardDays:[3,'Hard 首复天数'],hintDays:[1,'提示 Hard 天数'],verifyDays:[7,'恢复末次间隔（天）'],legacyDays:[7,'历史复核（天）'],chain:[3,'Again 连续天数']}
function bounded(x,f,min=0,max=999){return Number.isInteger(+x)&&+x>=min&&+x<=max?+x:f}
function checkFile(parsed){
  const {exportMetadata,...data}=parsed
  const sum=exportMetadata?.checksum||parsed.metadata?.checksum
  if(sum&&checksumState(exportMetadata?data:parsed.state)!==sum)throw Error('文件校验失败，请改用完整原始备份')
}
function preferences(s){return Object.fromEntries(Object.entries(knobs).map(([k,[v]])=>[k,bounded(s[k],v,1,9999)]))}
function validDay(x){return typeof x==='string'&&/^[1-9]\d{3}-\d\d-\d\d$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x}
function migrate(raw,settings,words,wrongBook,logs){
  if(raw.schema>8||raw.exportMetadata?.schemaVersion>8)throw Error('需要更高版本')
  if(new Set(words.map(w=>w.id)).size!==words.length||wrongBook.length!==(raw.wrongBook||[]).length)throw Error('重复 ID 或错词关联缺失，已停止转换')
  const today=todayStr(),I=settings.intervals,active=new Set(wrongBook.filter(e=>e.active).map(e=>e.wordId))
  const repair={words:words.length,logs:logs.length,records:wrongBook.length,badDates:0,missing:0,stages:0,queued:0,badRecovery:0}
  for(const w of words){
    if(!validDay(w.createdAt))throw Error('录入日期无法推断：'+w.word)
    if(!w.reviewedOnDates.every(validDay))w.reviewedOnDates=w.reviewedOnDates.filter(validDay)
    const old=dateDiffDays(w.createdAt,today)>30
    w.scheduleStage=bounded(w.scheduleStage,0,0,I.length-1)
    const gap=old&&I[w.scheduleStage]<=30
    if(gap&&!active.has(w.id))repair.missing++
    const invalid=!validDay(w.nextReviewDate)
    if(invalid&&w.nextReviewDate)repair.badDates++
    if(old&&!raw.schema&&!gap)w.coreFinished=true
    if(invalid||(!raw.schema&&gap)){
      if(!old&&!w.catchupPending&&!w.nextReviewDate)w.nextReviewDate=w.createdAt
      else {
        w.catchupPending=true
        if(invalid){w.unscheduled=true;w.nextReviewDate=today}
      }
    }
    if(w.catchupPending)repair.queued++
  }
  const byId=new Map(words.map(w=>[w.id,w]))
  for(const e of wrongBook){
    if(!validDay(e.nextReviewDate)){e.nextReviewDate=today;repair.badRecovery++}
    if(e.source!=='recent'||!e.active)continue
    byId.get(e.wordId).wasWeak=true
    if(!e.step){
      repair.stages++
      e.step=e.againRecovery?(e.sameDayRetestAt>0?'wait':e.lastErrorDate===today&&!e.sameDayRetestAt?'instant':'chain'):'hard'
      e.credit=Math.min(e.againRecovery?settings.chain-1:1,e.masteryStreak)
      if(e.step==='instant')e.nextReviewDate=today
    }
  }
  return {settings,words,wrongBook,logs,schema:8,originalKey:raw.originalKey||'',repair:raw.repair||repair,days:raw.days||{},sessions:raw.sessions||{}}
}
async function protectOriginal(raw){
  if(!db)throw Error('迁移需要 IndexedDB，未写入')
  const key='before-schema8-'+checksumState(raw)
  const existing=await dbGetFrom(STORE_META,key)
  if(existing){
    if(JSON.stringify(existing)!==JSON.stringify(raw))throw Error('备份键冲突')
    return key
  }
  await dbPutTo(STORE_META,raw,key)
  if(JSON.stringify(await dbGetFrom(STORE_META,key))!==JSON.stringify(raw))throw Error('原始备份回读不一致')
  return key
}
function normalTask(w,d=todayStr()){
  const I=state.settings.intervals
  if(w.catchupPending)return ['catchup',w.nextReviewDate]
  if(!w.coreFinished){
    const last=Math.max(-1,...w.reviewedOnDates.filter(validDay).map(x=>dateDiffDays(w.createdAt,x)))
    const nodes=I.filter(n=>n<=30&&n>last)
    if(nodes.length){
      const age=dateDiffDays(w.createdAt,d),node=nodes.filter(n=>n<=age).at(-1)??nodes[0]
      return ['due',addDays(w.createdAt,nodes[0]),node]
    }
  }
  return ['longterm',w.nextReviewDate]
}
function advance(w,t,r,d){
  const I=state.settings.intervals,first=I.findIndex(n=>n>30),end=I.length-1
  w.reviewedOnDates=[...new Set([...w.reviewedOnDates,d])]
  w.catchupPending=false;w.unscheduled=false
  let index=t[0]==='due'?I.indexOf(t[2]):Math.max(first-1,w.scheduleStage)
  let next=Math.min(end,index+((r==='Easy'&&index>=first)?2:1))
  w.stageIndex=w.scheduleStage=next
  w.coreFinished=next>=first
  w.nextReviewDate=w.coreFinished?addDays(d,next===index?I[end]:I[next]-I[index]):addDays(w.createdAt,I[next])
}
function lane(e){return !e?.active?'':e.source==='verify'?'verify':e.source!=='recent'?'backlog':e.againRecovery?'again':'weak'}
function ready(e,d,now){return e.step==='wait'?e.sameDayRetestAt<=now:e.nextReviewDate<=d}
function group(k){return ({again:'weak',verify:'backlog',catchup:'longterm'})[k]||k}
const lanes=['due','weak','again','backlog','verify','longterm','catchup']
function inventory(d,now){
  const rows=Object.fromEntries(lanes.map(k=>[k,{total:0,due:0,late:0,future:0}]))
  const add=(k,date,ok)=>{const a=rows[k];a.total++;if(!ok)a.future++;else if(date<d)a.late++;else a.due++}
  for(const w of state.words){const [k,date]=normalTask(w,d);add(k,date,date<=d)}
  for(const e of state.wrongBook)if(lane(e))add(lane(e),e.nextReviewDate,ready(e,d,now))
  return rows
}
function dayData(d=todayStr()){
  return state.days[d]??={events:[],seconds:0,before:inventory(d,Date.now()),size:state.words.length}
}
function trend(d){
  let days=Object.keys(state.days).filter(x=>x<d&&x>=addDays(d,-7)).sort().map(x=>state.days[x])
  const events=days.flatMap(x=>x.events),net=events.reduce((n,e)=>n+e.delta,0)
  return {days,net,events}
}
function plan(d=todayStr(),now=Date.now()){
  const s=state.settings,day=state.days[d]||{events:[],seconds:0},hist=trend(d)
  const list={weak:[],backlog:[],longterm:[],due:[]},taken=new Set(),done=new Set(day.events.map(x=>x.id))
  const limits={weak:s.weakDailyLimit,backlog:s.backlogDailyLimit,longterm:s.longTermDailyLimit}
  for(const x of day.events)if(x.slot in limits)limits[x.slot]--
  const map=new Map(state.words.map(w=>[w.id,w]))
  function take(k,w){if(!taken.has(w.id)){taken.add(w.id);done.add(w.id);list[k].push(w);return true}}
  const pool={weak:[],backlog:[],longterm:[]}
  for(const e of state.wrongBook){
    const k=lane(e)
    if(!k||!ready(e,d,now))continue
    const bonus=Math.min(6,e.errorCount+e.weakCount)+Math.min(5,e.failures||0)+(e.credit?9:0)+(e.lastResult==='Again'?3:0)+(k==='verify'?7:0)
    pool[group(k)].push({w:map.get(e.wordId),p:dateDiffDays(e.nextReviewDate,d)+bonus,k,e})
  }
  for(const w of state.words){
    const [k,date]=normalTask(w,d)
    if(date>d)continue
    if(k==='due')take('due',w)
    else pool.longterm.push({w,k,p:dateDiffDays(date,d)+Math.min(30,dateDiffDays(validDay(w.lastReviewDate)?w.lastReviewDate:w.createdAt,d)/10)+(w.lastFinalRating==='Again'?4:0)})
  }
  for(const a of Object.values(pool))a.sort((a,b)=>b.p-a.p)
  for(const v of pool.weak.filter(x=>x.k==='again').sort((a,b)=>Number(['wait','instant'].includes(b.e.step))-Number(['wait','instant'].includes(a.e.step))))take('weak',v.w)
  const reserve=Math.max(0,s.dailyQuota-state.words.filter(w=>w.createdAt===d).length)
  let seats=Math.max(0,s.goal-done.size-reserve)
  const pressure=hist.net>0||hist.days.some(x=>x.seconds>s.minutes*60||x.events.length*2>s.ops)
  if(pressure)seats=Math.min(seats,Math.max(3,Math.floor(s.ops/2)-day.events.length-taken.size-reserve-6))
  if(day.seconds>=s.minutes*60||day.events.length*2>=s.ops)seats=0
  const used=new Set(day.events.map(e=>e.slot))
  // Rotate a protected seat across the two subqueues sharing each cap.
  for(const [key,sub] of [['longterm','catchup'],['backlog','verify']]){
    const q=pool[key],turn=(Math.floor(Date.parse(d)/86400000)+day.events.filter(x=>x.slot===key).length)%2
    const i=q.findIndex(v=>(v.k===sub)===!!turn&&!taken.has(v.w.id))
    if(i>0)q.unshift(...q.splice(i,1))
  }
  function fill(k,n){
    const q=pool[k]
    while(seats&&limits[k]>0&&q.length&&n>0){
      const v=q.shift()
      if(v.k==='again'||!take(k,v.w))continue
      limits[k]--;seats--;n--
    }
  }
  const order=['weak','backlog','longterm']
  const start=Math.floor(Date.parse(d)/86400000)%3
  for(let i=0;i<3;i++){let k=order[(i+start)%3];if(!used.has(k))fill(k,1)}
  fill('weak',999)
  while(seats>0){let before=seats;fill('backlog',1);fill('longterm',1);if(seats===before)break}
  return list
}

function settle(w,r,hint,uid,mode,d=todayStr(),now=Date.now()){
  const day=dayData(d),s=state.settings,id=w.id
  if(day.events.some(x=>x.uid===uid))return
  let e=getWrongEntry(id)
  const from=lane(e),before=e?.step||'',t=normalTask(w,d),bad=['Hard','Again'].includes(r)
  const special=from==='again'&&['instant','wait'].includes(before)
  const due=from&&ready(e,d,now),base=t[1]<=d&&!special
  const tasks=[...(base?[t[0]]:[]),...(due?[from]:[])]
  const ev={uid,id,r,from,before,tasks,mode,slot:mode,delta:0,flags:[],at:now}
  if(from==='again'&&mode==='weak'||special)ev.slot=''
  if(mode==='wrong')ev.slot=from==='again'?'':group(from)
  if(!tasks.length&&mode!=='batch')return
  if(base)advance(w,t,r,d)
  w.lastFinalRating=r;w.lastReviewDate=d
  const flag=x=>ev.flags.push(x)
  function schedule(step,n,credit=0){
    Object.assign(e,{step,credit,againRecovery:!['hard','verify'].includes(step),masteryStreak:credit,recoveryStage:credit,nextReviewDate:addDays(d,n),sameDayRetestAt:step==='wait'?now+600000:0})
  }
  function exit(){
    if(from==='weak'||from==='again'){ev.delta=-1;flag('退出');if(from==='again')flag('专项解除')}
    else flag('历史退出')
    state.wrongBook=state.wrongBook.filter(x=>x.wordId!==id)
    e=null
  }
  if(due&&e.nextReviewDate<d)flag('顺延')
  if(due&&from==='verify')flag(bad?'复核失败':'复核成功')
  if(bad){
    if(!['weak','again'].includes(from)){
      ev.delta=1;flag(w.wasWeak?'重入':'首次观测进入');w.wasWeak=true
      if(from)flag('历史转入')
    }
    e=ensureWrongEntry(id,'recent')
    e.failures=(e.failures||0)+1
    if(r==='Again'){
      if(e.lastErrorDate!==d){e.lastErrorDate=d;e.errorCount++;w.totalErrorCount++}
      if(from==='weak')flag('Hard转Again')
      flag('重置');schedule('instant',0)
    }else{
      if(e.lastWeakDate!==d){e.lastWeakDate=d;e.weakCount++;w.weakCount++}
      if(e.credit)flag('退级')
      if(from==='again'){
        if(special)schedule(before,0)
        else schedule('chain',1,Math.max(0,e.credit-1))
      }else schedule('hard',hint?s.hintDays:s.hardDays)
    }
    e.recoverySuccessDate=''
  }else if(due){
    flag('推进')
    if(from==='backlog'){
      if(r==='Easy')exit()
      else {e.source='verify';schedule('verify',s.legacyDays)}
    }else if(from==='verify')exit()
    else if(from==='weak'){
      if(e.credit>=1)exit()
      else schedule('hard',s.verifyDays,1)
    }else if(before==='instant')schedule('wait',0)
    else if(before==='wait')schedule('chain',1)
    else if(before==='final')exit()
    else {
      let n=e.credit||0
      if(n&&e.nextReviewDate<d){flag('中断重置');n=0}
      if(++n>=s.chain)schedule('final',s.verifyDays,n)
      else schedule('chain',1,n)
    }
    if(e)e.recoverySuccessDate=d
  }
  if(e&&(bad||due)){e.lastReviewDate=d;e.lastResult=r}
  ev.to=lane(e);ev.after=e?.step||'';ev.next=normalTask(w,d)[0]
  day.events.push(ev)
  return ev
}
function scorePair(session,item,result,wrong){
  const w=state.words.find(x=>x.id===item.id),log=state.logs[0]
  log.wordId=item.id;log.date=todayStr()
  if(log.usedHint)w.hintUseCount++
  if(session.phase===1){result.firstLog=log.id;return}
  if(!result.phase1)throw Error('缺少第一方向，请重新开始')
  log.pair=result.firstLog
  log.spelling=!session.forcedAgain&&log.rating==='Again'&&!!log.inputValue
  const mode=wrong?'wrong':reviewContext.type==='batch'?'batch':normalReviewMode
  const ev=settle(w,worseRating(result.phase1,result.phase2),result.hint1||result.hint2,result.firstLog||log.id,mode)
  log.addedToWrongBook=ev?.delta===1
  if(ev){ev.a=result.phase1;ev.b=result.phase2;ev.spelling=log.spelling;ev.giveUp=!!(result.forced1||result.forced2)}
  dayData().after=inventory(todayStr(),Date.now())
}
function stageText(e){
  const label={hard:'Hard',instant:'即时补救',wait:'十分钟复测',chain:'连续恢复',final:'最终复核',verify:'历史复核'}
  return (label[e.step]||'历史积压')+(e.step==='chain'?' '+e.credit+'/'+state.settings.chain:e.step==='hard'?' '+e.credit+'/2':'')
}
function retainSessions(key,session){
  const ids=new Set(session?.queueIds||[])
  for(const [k,saved] of Object.entries(state.sessions)){
    if(k===key||saved.sessionDate!==todayStr()||saved.queueIds.some(id=>ids.has(id)))delete state.sessions[k]
  }
}
function allowedWrong(){
  const p=plan(),busy=new Set()
  for(const key of ['today:weak','today:backlog']){
    const session=state.sessions[key]
    if(session?.sessionDate===todayStr()&&Object.keys(session.roundRatings||{}).length)
      session.queueIds.forEach(id=>busy.add(id))
  }
  return [...p.weak,...p.backlog].filter(w=>!busy.has(w.id))
}
function finished(k,d=todayStr()){
  return new Set((state.days[d]?.events||[]).filter(x=>x.tasks.some(y=>group(y)===k)).map(x=>x.id))
}

const titles={due:'正常',weak:'普通薄弱',again:'Again',verify:'历史复核',backlog:'历史积压',catchup:'历史补习',longterm:'长期巩固'}
function hintGood(box,fn){
 const b=document.createElement('button');b.className='btn good';b.textContent='Good';b.onclick=()=>fn('Good')
 box.querySelector('.button-row').prepend(b)
}
function renderPrefs(){
 const box=document.getElementById('prefs')
 box.innerHTML=Object.entries(knobs).map(([k,[v,label]])=>'<label>'+label+'<input id="pref-'+k+'" type="number" min="1" max="9999" value="'+bounded(state.settings[k],v,1,9999)+'"></label>').join('')+'<p class="small">目标为软预算，不截断新词、正常到期或 Again。恢复参数只影响后续排期。限额 0 仅暂停单独释放。</p>'
}
let touched=0
function tick(now=Date.now()){
 const active=document.visibilityState==='visible'&&document.querySelector('#review.active,#wrongbook.active,#add.active')
 const elapsed=now-touched
 if(active&&touched&&elapsed>0&&elapsed<=60000&&formatDate(new Date(touched))===todayStr())dayData().seconds+=elapsed/1000
 touched=active?now:0
}
for(const name of ['pointerdown','keydown','input'])document.addEventListener(name,()=>tick(),true)
document.addEventListener('visibilitychange',()=>{touched=0;if(!document.hidden&&!appLocked&&!reviewSubmitting&&state.days)renderDashboard()})
function percent(n,d){return d?(100*n/d).toFixed(1)+'%':'—'}
function uniq(a){return new Set(a.map(x=>x.id)).size}
function ratingLine(a){
 const without=a.filter(x=>x.usedHint===false)
 return ['Easy','Good','Hard','Again','提示'].map(r=>{
  let n=a.filter(x=>r==='提示'?x.usedHint:x.rating===r).length
  return r+' '+n+' ('+percent(n,a.length)+')'
 }).join(' · ')+'；无提示成功 '+percent(without.filter(x=>['Good','Easy'].includes(x.rating)).length,without.length)+' / '+without.length+' 次无提示；拼错 '+(a.some(x=>x.date)?a.filter(x=>x.spelling).length:'—')
}
function suggest(d){
 const {days,net,events}=trend(d),s=state.settings
 if(days.length<7||events.length<70)return '需最近 7 个完整自然日均有观测且合计 ≥70 轮，暂不建议改参数。'
 const avg=events.length*2/7,over=avg>s.ops||days.reduce((a,x)=>a+x.seconds,0)>420*s.minutes
 const k=over?(s.backlogDailyLimit>1?'backlogDailyLimit':'weakDailyLimit'):net>0?'weakDailyLimit':s.longTermDailyLimit===0?'longTermDailyLimit':'backlogDailyLimit'
 const v=s[k],n=over?Math.max(1,v-2):Math.min(999,v+2)
 const why='近七日净变化 '+net+'，日均完整轮对应 '+avg.toFixed(1)+' 次操作；'
 if(over&&v<=1)return why+'负担偏高，先保留最低名额并观察。'
 return why+({weakDailyLimit:'普通薄弱',backlogDailyLimit:'历史积压',longTermDailyLimit:'长期巩固'})[k]+'名额 '+v+' → '+n+'；'+(over?'负担超目标':net>0?'薄弱增长，优先恢复':'有余量，试消化积压')+'，名额变化约 '+2*(n-v)+' 次基础操作/日，受总目标与重测影响。请到设置手动确认。'
}
function reportLink(){
 const box=document.getElementById('dailyReport'),d=todayStr(),j=dayData(d),p=plan(),s=state.settings
 j.after=inventory(d,Date.now());j.size=state.words.length
 const pending=Object.values(p).flat().length
 const missed=state.wrongBook.filter(e=>e.step==='chain'&&e.credit&&e.nextReviewDate<d).length
 const ops=state.logs.filter(x=>x.date===d||!x.date&&getLogDateStr(x)===d).length
 box.innerHTML='<strong>学习报告 · '+d+'</strong><p>完成双向 '+uniq(j.events)+' 词 · '+j.events.length+' 轮，待做 '+pending+' 词<br>操作 '+ops+'/'+s.ops+' · 有效约 '+Math.round(j.seconds/60)+'/'+s.minutes+' 分钟</p>'+(missed?'<p>连续恢复中断 '+missed+' 词，任务保留，成功后从第 1 天重计。</p>':'')+(ops>=s.ops||j.seconds>=60*s.minutes||uniq(j.events)+pending>s.goal?'<p>已达预警或预计超过目标；必要任务保留。</p>':'')+'<p class="small">'+suggest(d)+'</p><details><summary>任务、评分与趋势</summary><div class="small"></div></details>'
 const details=box.querySelector('details')
 const key=p.weak.some(w=>['instant','wait'].includes(getWrongEntry(w.id)?.step))?'weak':['due','weak','backlog','longterm'].find(k=>p[k].length)
 if(key){
   const go=document.createElement('button')
   go.className='btn primary';go.textContent='继续 · '+getReviewModeLabel(key)
   go.onclick=()=>document.getElementById(({due:'openDueTaskBtn',weak:'openWeakTaskBtn',longterm:'openLongTermTaskBtn',backlog:'openBacklogTaskBtn'})[key]).click()
   box.prepend(go)
 }
 details.ontoggle=()=>{if(details.open)draw(details.querySelector('div'),d,p,7)}
}
function draw(box,d,p,n){
 const j=dayData(d),es=j.events,h=state.repair,logs=new Map(),start=addDays(d,1-n)
 for(const l of state.logs){const x=l.date||getLogDateStr(l);if(x>=start&&x<=d){if(!logs.has(x))logs.set(x,[]);logs.get(x).push(l)}}
 const out=[],line=x=>out.push('<p>'+escapeHtml(String(x))+'</p>')
 line('今日新增（按录入日期） '+state.words.filter(x=>x.createdAt===d).length+'；即时 '+es.filter(x=>x.before==='instant').length+'，间隔重测 '+es.filter(x=>x.before==='wait').length+'；合并节省 '+es.filter(x=>x.tasks.length>1).length+' 轮。未做任务顺延，限额 0 暂停单独释放。')
 for(const k of lanes){
  const a=j.after[k],done=es.filter(x=>x.tasks.includes(k)),left=Object.values(p).flat().filter(w=>{const e=getWrongEntry(w.id),t=normalTask(w,d);return lane(e)===k&&isRecoveryDue(e)||t[0]===k&&t[1]<=d}).length
  const enter=es.filter(x=>x.to===k&&x.from!==k||x.next===k&&x.tasks.some(t=>['due','longterm','catchup'].includes(t)&&t!==k)).length
  const transfer=done.filter(x=>['due','longterm','catchup'].includes(k)?x.next!==k:x.to&&x.to!==k).length
  line(titles[k]+' '+j.before[k].total+' → '+a.total+'；今日到期/逾期/未来 '+[a.due,a.late,a.future].join('/')+'；计划/完成/余 '+[done.length+left,done.length,left].join('/')+'；转入 '+enter+'，转出 '+transfer+'，成功离队 '+done.filter(x=>x.from===k&&!x.to).length)
 }
 const flags=es.flatMap(x=>x.flags)
 line([...new Set(flags)].map(f=>f+' '+flags.filter(x=>x===f).length).join(' · ')||'今日暂无恢复事件')
 const levels={}
 for(const e of state.wrongBook.filter(e=>e.source==='recent')){let k=e.step+':'+e.credit;levels[k]=(levels[k]||0)+1}
 line('恢复分布（阶段:成功数） '+Object.entries(levels).map(([k,v])=>k+' ×'+v).join('，'))
 const tomorrow=addDays(d,1)
 line('明日新到期（不含顺延和未来录入）：正常 '+state.words.filter(w=>normalTask(w,tomorrow)[1]===tomorrow&&normalTask(w,tomorrow)[0]==='due').length+'，恢复与历史 '+state.wrongBook.filter(e=>e.active&&e.nextReviewDate===tomorrow).length)
 const events=Object.entries(state.days).filter(([x])=>x>=start&&x<=d).flatMap(([,a])=>a.events)
 const recovery=events.filter(x=>x.tasks.some(t=>['weak','again'].includes(t))),bad=x=>['Hard','Again'].includes(x)
 const failures=recovery.filter(x=>bad(x.r))
 line(n+' 日新机制：恢复 '+recovery.length+' 轮，成功 '+percent(recovery.length-failures.length,recovery.length)+'，失败 '+percent(failures.length,recovery.length)+'；重入 '+uniq(events.filter(x=>x.flags.includes('重入')))+' 词。')
 line('双向均困难 '+events.filter(x=>bad(x.a)&&bad(x.b)).length+' 轮；拼错/主动放弃造成进入 '+[events.filter(x=>x.spelling&&x.delta===1).length,events.filter(x=>x.giveUp&&x.delta===1).length].join('/')+'（可重合）')
 out.push('<div>'+[1,7,30,90,180].map(i=>'<button class="btn small-btn" data-span="'+i+'">'+i+'日</button>').join(' ')+'</div>')
 line('按入口和方向，分母为该组操作数。旧日志仅按词面估计去重，历史耗时、流转及拼错不可回推；— 为缺失。')
 const groups=new Map()
 for(const a of logs.values())for(const l of a){let k=(l.source||'未知')+' '+(l.pass||'未知');if(!groups.has(k))groups.set(k,[]);groups.get(k).push(l)}
 for(const [k,a] of groups)line(k+' / '+a.length+'：'+ratingLine(a))
 for(let x=d;x>=start;x=addDays(x,-1)){
  const a=state.days[x],l=logs.get(x)||[],b=a?.after
  if(!a&&!l.length)continue
  let desc=x+' · '+new Set(l.map(t=>t.wordId||t.word)).size+' 词 / '+l.length+' 次；'
  if(b){
   const weak=b.weak.total+b.again.total,ins=a.events.filter(t=>t.delta===1),ex=a.events.filter(t=>t.delta===-1)
   desc+='词库 '+a.size+' 薄弱 '+weak+' ('+percent(weak,a.size)+')；入/出事件 '+ins.length+'/'+ex.length+'，去重入/出 '+uniq(ins)+'/'+uniq(ex)+'，净 '+(ins.length-ex.length)+'；历史 '+b.backlog.total+' 长期逾期 '+b.longterm.late+'；恢复失败/重置 '+a.events.filter(t=>t.from&&bad(t.r)).length+'/'+a.events.filter(t=>t.flags.some(f=>f.includes('重置'))).length+'；'+Math.round(a.seconds/60)+' 分钟'
  }else desc+='队列、耗时 —'
  if(b)desc+='；新增 '+state.words.filter(w=>w.createdAt===x).length+'，双向 '+a.events.length+' 轮，合并 '+a.events.filter(e=>e.tasks.length>1).length+'，即时/间隔 '+a.events.filter(e=>e.before==='instant').length+'/'+a.events.filter(e=>e.before==='wait').length
  line(desc);line(ratingLine(l))
 }
 line('迁移时：词/错词/日志 '+[h.words,h.records,h.logs].join('/')+'；异常日期 '+h.badDates+'，遗漏 '+h.missing+'，阶段映射 '+h.stages+'，补习池 '+h.queued+'；当前无日期计划 '+state.words.filter(w=>!validDay(normalTask(w,d)[1])).length)
 box.innerHTML=out.join('')
 box.querySelectorAll('[data-span]').forEach(b=>b.onclick=()=>draw(box,d,p,+b.dataset.span))
 if(/^before-schema8-[a-f0-9]+$/.test(state.originalKey)){
 const b=document.createElement('button');b.className='btn';b.textContent='下载升级前原始数据';b.onclick=async()=>{const raw=await dbGetFrom(STORE_META,state.originalKey);if(raw)downloadJSONFile(raw,'before-schema8.json');else showToast('请使用原设备备份')};box.append(b)}
}

(async function init() {
  try {
    db = await openDB();
    dbOpenError = null;
  } catch (error) {
    db = null;
    dbOpenError = error;
  }
  await cleanupLegacyPronunciationCaches();
  const loaded = await loadState().catch(e=>{setFatalDataError('初始化停止：'+e.message);return false});
  selectedDate = todayStr();
  calendarCursor = new Date();
  if (!loaded) {
    renderFatalDataError();
    bindFatalRecoveryEvents();
    registerSW();
    return;
  }
  bindFatalRecoveryEvents();
  bindEvents();
  applyDraftToInputs('today');
  applyDraftToInputs('calendar');
  renderAll();
  switchTab('dashboard');
  registerSW();
})();
