// ============================================================================
// miliconfig v3.1 - لایه دیتابیس Cloudflare D1 با Auto-Migration،
// محدودیت سقف ۳ کاربر، سیستم رمز عبور مدیر و Fallback هوشمند
// ============================================================================

import {
  BRAND_NAME,
  CONFIG_DEFAULTS,
  DEFAULT_ADMIN_UUID,
  MAX_SUB_NODE_COUNT,
  MAX_USERS_LIMIT,
  VERSION,
  getEnvConfigSnapshot,
  normalizeEffectiveConfig
} from '../config/defaults.ts';
import { buildRandomUserAddressMix, buildUserDefaultConfig, USER_PRESETS } from '../config/presets.ts';
import { ensureSubscriptionPortVariety } from '../config/defaults.ts';
import { generateShortId, generateUuidV4, getRandomBytesSafe, isValidUuid, sha256Hex, timingSafeEqualStr } from '../core/utils.ts';

// حافظه کش داخلی هر Isolate جهت کارکرد بدون وقفه و حداکثر سرعت
const memoryStore = {
  initialized: false,
  d1SchemaReady: false,
  bootTime: Date.now(),
  globalConfig: {},
  users: new Map(),
  auditLogs: [],
  trafficHourly: new Map(),
  pendingUserFlush: new Map(),
  lastSyncAt: 0,
  lastUsersSyncAt: 0,
  d1Error: null,
  lastD1WriteAt: 0,
  lastD1WriteError: null,
  adminPasswordHash: '',
  adminPath: '',
  camouflageSite: ''
};
let schemaInitPromise = null;

// ۰ یعنی «خودکار»؛ هر عدد مثبت دیگری دقیقاً همان تعداد نود را می‌سازد
// (بدون کف و بدون سقف کاربردی). فقط محافظ CPU ورکر اعمال می‌شود.
function normalizeNodeLimit(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(parsed, MAX_SUB_NODE_COUNT);
}

export function detectD1Binding(env: MiliRecord = {}): MiliRecord | null {
  if (!env || typeof env !== 'object') return null;
  const priorityNames = ['DB', 'D1', 'db', 'd1', 'MILICONFIG_DB', 'miliconfig_db', 'DATABASE', 'database'];
  for (const name of priorityNames) {
    const candidate = env[name];
    if (candidate && typeof candidate === 'object' && typeof candidate.prepare === 'function') {
      return { db: candidate, bindingName: name };
    }
  }
  for (const [key, val] of Object.entries(env) as [string, any][]) {
    if (val && typeof val === 'object' && typeof val.prepare === 'function') {
      return { db: val, bindingName: key };
    }
  }
  return null;
}

export function detectKvBinding(env) {
  if (!env || typeof env !== 'object') return null;
  const priorityNames = ['C', 'c', 'KV', 'kv', 'MILICONFIG_KV'];
  for (const name of priorityNames) {
    const candidate = env[name];
    if (
      candidate &&
      typeof candidate === 'object' &&
      typeof candidate.get === 'function' &&
      typeof candidate.put === 'function' &&
      typeof candidate.prepare !== 'function'
    ) {
      return { kv: candidate, bindingName: name };
    }
  }
  for (const [key, val] of Object.entries(env) as [string, any][]) {
    if (
      val &&
      typeof val === 'object' &&
      typeof val.get === 'function' &&
      typeof val.put === 'function' &&
      typeof val.prepare !== 'function'
    ) {
      return { kv: val, bindingName: key };
    }
  }
  return null;
}

// نوشتن کاربر بدون D1 فقط در حافظهٔ همان ایزوله می‌ماند؛ بعد از رفرش یا رفتن
// درخواست به ایزولهٔ دیگر، کاربر ناپدید می‌شود و ساب‌لینکش 403 می‌گیرد.
// پس عملیات کاربران را بدون D1 آماده قبول نمی‌کنیم و پیام قابل‌فهم می‌دهیم.
function requireDurableUserStore(env: MiliRecord = {}) {
  const detected = detectD1Binding(env);
  if (!detected) {
    throw new Error(
      'دیتابیس D1 به ورکر متصل نیست؛ تغییرات کاربران فقط در حافظه ذخیره می‌شود و با رفرش پاک می‌شود. ' +
      'در Cloudflare وارد Worker → Settings → Bindings شوید، یک D1 database با نام DB متصل کنید و دوباره تلاش کنید.'
    );
  }
  if (!memoryStore.d1SchemaReady) {
    throw new Error(
      'اتصال D1 پیدا شد اما جدول‌های دیتابیس آماده نشدند: ' +
      (memoryStore.d1Error || 'خطای نامشخص') +
      ' — یک‌بار صفحه را رفرش کنید یا اتصال D1 را در Cloudflare بررسی کنید.'
    );
  }
  return detected;
}

function safeBind(stmt, ...params) {
  const sanitized = params.map(p => {
    if (p === undefined) return null;
    if (typeof p === 'number' && !Number.isFinite(p)) return 0;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
  return stmt.bind(...sanitized);
}

export function getAdminUuid(env: MiliRecord = {}) {
  // UUID پیش‌فرض عمومی حذف شده است؛ فقط مقدار محیطی یا مسیر رندوم همین نصب
  const raw = env?.u || env?.U || env?.UUID || env?.uuid || memoryStore.adminPath || '';
  return String(raw).trim().toLowerCase();
}

// UUID کاربر اولیه: همیشه رندوم — هرگز UUID پیش‌فرض قدیمی
function generateSeedUuid() {
  return generateUuidV4();
}

// مسیر مدیریت تمیز و غیر-UUID: یک اسلاگ رندوم ۲۴ کاراکتری برای هر نصب.
// UUID فقط برای اعتبارنامهٔ پروتکل کلاینت است و دیگر در آدرس پنل/ساب دیده نمی‌شود.
function generateAdminPathValue() {
  const bytes = getRandomBytesSafe(12);
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `panel-${hex}`;
}

// مسیرهای قدیمی/حدس‌پذیر (UUID، admin، panel و...) در اولین اجرا به مسیر رندوم
// منتقل می‌شوند. مسیر دلخواه طولانی کاربر (مثل my-control-room) دست نمی‌خورد.
function isLegacyAdminPathValue(value = '') {
  const clean = String(value || '').trim().toLowerCase();
  if (!clean) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clean)) return true;
  if (['admin', 'panel', 'dashboard', 'manage', 'login', 'control'].includes(clean)) return true;
  return clean.length < 8;
}

async function saveAdminPathValues(env, adminPath, legacyPath = '') {
  const detectedD1 = detectD1Binding(env);
  const detectedKv = detectKvBinding(env);
  const now = Date.now();
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      const rows = [[ 'admin_path', adminPath ]];
      if (legacyPath) rows.push(['admin_path_legacy', legacyPath]);
      await detectedD1.db.batch(rows.map(([key, value]) => detectedD1.db.prepare(
        'INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      ).bind(key, value, now)));
    } catch (_e) {}
  }
  if (detectedKv) {
    try { await detectedKv.kv.put('admin_path', adminPath); } catch (_e) {}
    if (legacyPath) { try { await detectedKv.kv.put('admin_path_legacy', legacyPath); } catch (_e) {} }
  }
}

// مسیر مدیریت بدون UUID پیش‌فرض عمومی:
// اگر متغیر محیطی u/UUID تنظیم نشده باشد، یک اسلاگ رندوم یکتا برای همین نصب ساخته
// و در D1/KV ذخیره می‌شود؛ بنابراین هیچ مسیر قابل حدسی روی استقرار وجود ندارد.
export async function getOrCreateAdminPath(env: MiliRecord = {}) {
  const envValue = env?.u || env?.U || env?.UUID || env?.uuid;
  const envPath = String(envValue || '').trim().toLowerCase();
  // مسیر صریح و امن محیطی همیشه اولویت دارد.
  if (envPath && !isLegacyAdminPathValue(envPath)) return envPath;
  if (memoryStore.adminPath && !isLegacyAdminPathValue(memoryStore.adminPath)) return memoryStore.adminPath;
  if (memoryStore.adminPath) memoryStore.adminPath = '';

  await ensureD1Schema(env);
  const key = 'admin_path';
  const detectedD1 = detectD1Binding(env);
  const detectedKv = detectKvBinding(env);
  let stored = '';
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      const row = await detectedD1.db.prepare('SELECT value FROM system_config WHERE key = ?').bind(key).first();
      if (row && row.value) stored = String(row.value).trim().toLowerCase();
    } catch (_e) {}
  }
  if (!stored && detectedKv) {
    try {
      const kvVal = await detectedKv.kv.get(key);
      if (kvVal) stored = String(kvVal).trim().toLowerCase();
    } catch (_e) {}
  }
  // مسیر ذخیره‌شدهٔ امن (panel-…) پایدار می‌ماند؛ مهم نیست env قدیمی چه بوده.
  if (stored && !isLegacyAdminPathValue(stored)) {
    memoryStore.adminPath = stored;
    return stored;
  }

  const legacyPath = isLegacyAdminPathValue(stored) ? stored : (isLegacyAdminPathValue(envPath) ? envPath : '');
  const generated = generateAdminPathValue();
  memoryStore.adminPath = generated;
  await saveAdminPathValues(env, generated, legacyPath);
  return generated;
}

// توکن نشست مدیریت: مشتق‌شده از هش رمز عبور (با تغییر رمز، نشست‌های قبلی باطل می‌شوند)
export async function buildAdminSessionToken(env: MiliRecord = {}) {
  const hash = await getAdminPasswordHash(env);
  if (!hash) return '';
  return (await sha256Hex(hash + '::mili-session::v1')).slice(0, 40);
}

export async function verifyAdminSession(env: MiliRecord = {}, token = '') {
  const clean = String(token || '').trim();
  if (!clean) return false;
  const expected = await buildAdminSessionToken(env);
  return Boolean(expected) && timingSafeEqualStr(clean, expected);
}

// چرخش مسیر مدیریت: تولید UUID جدید و ذخیره آن (امکان تغییر مسیر در هر زمان)
export async function rotateAdminPath(env: MiliRecord = {}) {
  await ensureD1Schema(env);
  const generated = generateAdminPathValue();
  memoryStore.adminPath = generated;

  const detectedD1 = detectD1Binding(env);
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      await detectedD1.db.prepare(
        'INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      ).bind('admin_path', generated, Date.now()).run();
    } catch (_e) {}
  }
  const detectedKv = detectKvBinding(env);
  if (detectedKv) {
    try { await detectedKv.kv.put('admin_path', generated); } catch (_e) {}
  }
  await addAuditLog(env, 'چرخش مسیر مدیریت', 'Admin path rotated', '');
  return generated;
}

// پوستهٔ سایت عمومی: یک‌بار برای هر استقرار انتخاب و ذخیره می‌شود تا ریشه
// همیشه همان سایت واقعی/رندوم را نشان دهد، نه صفحهٔ ورود پنل.
export async function getOrCreateCamouflageSite(env: MiliRecord = {}, choices = []) {
  const list = (Array.isArray(choices) ? choices : []).map(String).filter(Boolean);
  if (!list.length) return '';
  const envChoice = String(env?.SITE_SKIN || env?.CAMOUFLAGE_SITE || '').trim().toLowerCase();
  if (envChoice && list.includes(envChoice)) return envChoice;
  if (memoryStore.camouflageSite && list.includes(memoryStore.camouflageSite)) return memoryStore.camouflageSite;

  await ensureD1Schema(env);
  const key = 'camouflage_site';
  const detectedD1 = detectD1Binding(env);
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      const row = await detectedD1.db.prepare('SELECT value FROM system_config WHERE key = ?').bind(key).first();
      const value = String(row?.value || '').trim().toLowerCase();
      if (value && list.includes(value)) {
        memoryStore.camouflageSite = value;
        return value;
      }
    } catch (_e) {}
  }
  const detectedKv = detectKvBinding(env);
  if (detectedKv) {
    try {
      const value = String(await detectedKv.kv.get(key) || '').trim().toLowerCase();
      if (value && list.includes(value)) {
        memoryStore.camouflageSite = value;
        return value;
      }
    } catch (_e) {}
  }

  const bytes = getRandomBytesSafe(4);
  const idx = bytes.reduce((acc, b) => (acc * 256 + b) % list.length, 0);
  const chosen = list[idx] || list[0];
  memoryStore.camouflageSite = chosen;
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      await detectedD1.db.prepare(
        'INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      ).bind(key, chosen, Date.now()).run();
    } catch (_e) {}
  }
  if (detectedKv) {
    try { await detectedKv.kv.put(key, chosen); } catch (_e) {}
  }
  return chosen;
}

// ساخت خودکار جداول D1 (Auto-Migration)
// ستون‌های جدول users به‌تفکیک نوع — برای جدول‌هایی که با اسکیمای قدیمی‌تر
// ساخته شده‌اند و ALTER TABLE لازم دارند.
const USER_TABLE_COLUMNS = {
  sub_key: "TEXT NOT NULL DEFAULT ''",
  sub_node_count: 'INTEGER NOT NULL DEFAULT 0',
  status: "TEXT NOT NULL DEFAULT 'active'",
  enabled: 'INTEGER NOT NULL DEFAULT 1',
  data_limit_gb: 'REAL NOT NULL DEFAULT 0',
  used_bytes: 'INTEGER NOT NULL DEFAULT 0',
  lifetime_bytes: 'INTEGER NOT NULL DEFAULT 0',
  request_count: 'INTEGER NOT NULL DEFAULT 0',
  expire_days: 'INTEGER NOT NULL DEFAULT 0',
  expire_at: 'INTEGER NOT NULL DEFAULT 0',
  start_on_first_use: 'INTEGER NOT NULL DEFAULT 1',
  first_connected_at: 'INTEGER NOT NULL DEFAULT 0',
  ip_limit: 'INTEGER NOT NULL DEFAULT 50',
  node_scope: "TEXT NOT NULL DEFAULT 'all'",
  preset: "TEXT NOT NULL DEFAULT 'iran-fast'",
  note: "TEXT DEFAULT ''",
  config_json: "TEXT NOT NULL DEFAULT '{}'",
  created_at: 'INTEGER NOT NULL DEFAULT 0',
  updated_at: 'INTEGER NOT NULL DEFAULT 0'
};

const SYSTEM_CONFIG_COLUMNS = {
  value: "TEXT NOT NULL DEFAULT ''",
  updated_at: 'INTEGER NOT NULL DEFAULT 0'
};

// افزودن ستون‌های جاافتادهٔ یک جدول؛ خروجی: فهرست خطاها (خالی = بدون مشکل)
async function addMissingColumns(db, table, columns: MiliRecord = {}) {
  const errors = [];
  let existing = new Set();
  try {
    const info = await db.prepare(`PRAGMA table_info(${table})`).all();
    existing = new Set((info?.results || []).map(row => String(row.name || '').toLowerCase()));
  } catch (err) {
    return [err?.message || String(err)];
  }
  for (const [name, type] of Object.entries(columns)) {
    if (existing.has(name.toLowerCase())) continue;
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`).run();
    } catch (err) {
      errors.push(`${table}.${name}: ${err?.message || String(err)}`);
    }
  }
  return errors;
}

// تأیید واقعی نوشته‌شدن کلیدهای تنظیمات در D1 (تست خواندنی پس از ذخیره)
export async function verifyConfigInD1(env: MiliRecord = {}, keys = []) {
  const wanted = (Array.isArray(keys) ? keys : []).map(key => String(key));
  const state = await ensureD1Schema(env);
  const detected = detectD1Binding(env);
  if (!detected || !state.d1Enabled || !memoryStore.d1SchemaReady) {
    return { checked: wanted.length, found: 0, missing: wanted, error: state.error || 'D1 در دسترس نیست' };
  }
  try {
    const res = await detected.db.prepare(`SELECT key FROM system_config`).all();
    const stored = new Set((res?.results || []).map(row => String(row.key)));
    const missing = wanted.filter(key => !stored.has(key));
    return { checked: wanted.length, found: wanted.length - missing.length, missing, error: null };
  } catch (err) {
    return { checked: wanted.length, found: 0, missing: wanted, error: err?.message || String(err) };
  }
}

export async function ensureD1Schema(env: MiliRecord = {}, force = false) {
  const detected = detectD1Binding(env);
  if (!detected) {
    ensureMemorySeeded(env);
    return { d1Enabled: false, bindingName: null, migrated: false };
  }
  const { db, bindingName } = detected;
  if (memoryStore.d1SchemaReady && !force) {
    return { d1Enabled: true, bindingName, migrated: true };
  }
  if (schemaInitPromise && !force) {
    return await schemaInitPromise;
  }
  schemaInitPromise = _runEnsureD1Schema(env, db, bindingName, force);
  try {
    return await schemaInitPromise;
  } catch (err) {
    // خطای موقت D1 (محدودیت، قطعی شبکه یا مهاجرت نیمه‌کاره) نباید کل ورکر را
    // با 1101 از کار بیندازد؛ پنل روی حافظهٔ امن ادامه می‌دهد و درخواست بعدی
    // دوباره تلاش می‌کند. علت برای تشخیص در پنل نگه داشته می‌شود.
    memoryStore.d1SchemaReady = false;
    memoryStore.d1Error = 'schema: ' + (err?.message || String(err));
    return { d1Enabled: true, bindingName, migrated: false, error: memoryStore.d1Error };
  } finally {
    schemaInitPromise = null;
  }
}

// نسخهٔ اسکیما: با هر تغییر ستون/جدول یک عدد بالا می‌رود تا دیتابیس‌های قدیمی
// که کاربر دارند هم مهاجرت شوند. قبلاً مسیر سریع هنگام وجود کاربر، مهاجرت را
// کامل رد می‌کرد و ستون‌های تازه در D1 ساخته نمی‌شدند (باگ ذخیره‌نشدن).
const D1_SCHEMA_VERSION = '5';

async function _runEnsureD1Schema(env, db, bindingName, force) {
  let hasUsers = false;
  let schemaVersion = '';

  if (!force) {
    try {
      const [usersRes, cfgRes] = await Promise.all([
        db.prepare(`SELECT * FROM users ORDER BY created_at DESC`).all(),
        db.prepare(`SELECT key, value FROM system_config`).all()
      ]);
      const userRows = usersRes?.results || [];
      const cfgRows = cfgRes?.results || [];
      const now = Date.now();
      const stored: MiliRecord = {};
      for (const r of cfgRows) {
        if (!r || !r.key) continue;
        if (r.key === 'admin_path' && r.value && !isLegacyAdminPathValue(r.value)) {
          memoryStore.adminPath = String(r.value).trim().toLowerCase();
        }
        if (r.key === 'admin_password_hash' && r.value) memoryStore.adminPasswordHash = String(r.value).trim();
        if (r.key === 'schema_version' && r.value) schemaVersion = String(r.value).trim();
        if (r.key === 'cf_token' || r.key === 'schema_version' || r.key.startsWith('secret_')) continue;
        stored[r.key] = r.value;
      }
      if (Object.keys(stored).length) {
        memoryStore.globalConfig = { ...memoryStore.globalConfig, ...stored };
      }
      if (userRows.length > 0) {
        memoryStore.users.clear();
        for (const r of userRows) {
          const u = mapUserRow(r);
          if (u) memoryStore.users.set(u.id, u);
        }
        memoryStore.lastUsersSyncAt = now;
        hasUsers = true;
      }
      memoryStore.lastSyncAt = now;
    } catch (_fastErr) {}
  }

  // فقط وقتی نسخهٔ اسکیما تأیید شده باشد از مهاجرت عبور می‌کنیم؛ دیتابیس قدیمی
  // یا دیتابیسی که نسخه ندارد یک‌بار کامل مهاجرت می‌شود.
  if (hasUsers && schemaVersion === D1_SCHEMA_VERSION) {
    memoryStore.d1SchemaReady = true;
    return { d1Enabled: true, bindingName, migrated: true, error: memoryStore.d1Error };
  }

  const ddlStatements = [
    `CREATE TABLE IF NOT EXISTS system_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      sub_key TEXT NOT NULL DEFAULT '',
      uuid TEXT NOT NULL UNIQUE,
      sub_node_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      enabled INTEGER NOT NULL DEFAULT 1,
      data_limit_gb REAL NOT NULL DEFAULT 0,
      used_bytes INTEGER NOT NULL DEFAULT 0,
      lifetime_bytes INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      expire_days INTEGER NOT NULL DEFAULT 0,
      expire_at INTEGER NOT NULL DEFAULT 0,
      start_on_first_use INTEGER NOT NULL DEFAULT 1,
      first_connected_at INTEGER NOT NULL DEFAULT 0,
      ip_limit INTEGER NOT NULL DEFAULT 50,
      node_scope TEXT NOT NULL DEFAULT 'all',
      preset TEXT NOT NULL DEFAULT 'iran-fast',
      note TEXT DEFAULT '',
      config_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS preferred_nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ip TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 443,
      name TEXT NOT NULL,
      colo TEXT DEFAULT '',
      latency INTEGER DEFAULT 0,
      source TEXT DEFAULT 'manual',
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      detail TEXT NOT NULL,
      ip TEXT DEFAULT '',
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS traffic_hourly (
      hour_key TEXT PRIMARY KEY,
      bytes INTEGER NOT NULL DEFAULT 0,
      requests INTEGER NOT NULL DEFAULT 0
    )`,
    // استخر پروکسی تأییدشدهٔ هر کشور (خروجی واقعی تست‌شده با trace کلادفلر)
    `CREATE TABLE IF NOT EXISTS country_proxy_pool (
      code TEXT NOT NULL,
      proxy TEXT NOT NULL,
      unverified INTEGER NOT NULL DEFAULT 0,
      checked_at INTEGER NOT NULL,
      PRIMARY KEY (code, proxy)
    )`,
    // پروکسی تلگرام WEB (تک‌ردیفی): تنظیمات، وضعیت و آمار مصرف
    `CREATE TABLE IF NOT EXISTS telegram_proxy (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      secret TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'not_created',
      enabled INTEGER NOT NULL DEFAULT 0,
      last_seen INTEGER NOT NULL DEFAULT 0,
      traffic_total INTEGER NOT NULL DEFAULT 0,
      req_total INTEGER NOT NULL DEFAULT 0,
      req_today INTEGER NOT NULL DEFAULT 0,
      req_date TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    )`
  ];

  // هر دستور DDL جداگانه اجرا می‌شود؛ یک جدول مشکل‌دار نباید کل اسکیما (و در
  // نتیجه ذخیرهٔ تنظیمات در D1) را از کار بیندازد.
  const schemaErrors = [];
  let migrationComplete = true;
  for (const sql of ddlStatements) {
    try {
      await db.prepare(sql).run();
    } catch (err) {
      migrationComplete = false;
      schemaErrors.push(err?.message || String(err));
    }
  }

  // جدول‌هایی که با نسخهٔ قدیمی ساخته شده‌اند ستون‌های تازه را ندارند و همین
  // باعث می‌شد INSERT در D1 خطا بدهد و تنظیمات فقط در حافظه بماند.
  try {
    const userColumnErrors = await addMissingColumns(db, 'users', USER_TABLE_COLUMNS);
    if (userColumnErrors.length) migrationComplete = false;
    schemaErrors.push(...userColumnErrors);
  } catch (err) {
    migrationComplete = false;
    schemaErrors.push(err?.message || String(err));
  }
  try {
    const configColumnErrors = await addMissingColumns(db, 'system_config', SYSTEM_CONFIG_COLUMNS);
    if (configColumnErrors.length) migrationComplete = false;
    schemaErrors.push(...configColumnErrors);
  } catch (err) {
    migrationComplete = false;
    schemaErrors.push(err?.message || String(err));
  }

  // فقط اگر جدول‌های اصلی قابل خواندن باشند D1 آمادهٔ استفاده اعلام می‌شود
  let schemaUsable = true;
  try {
    await db.prepare(`SELECT COUNT(*) as cnt FROM users`).first();
    await db.prepare(`SELECT COUNT(*) as cnt FROM system_config`).first();
  } catch (err) {
    schemaUsable = false;
    schemaErrors.push(err?.message || String(err));
  }

  if (!schemaUsable) {
    memoryStore.d1SchemaReady = false;
    memoryStore.d1Error = schemaErrors.filter(Boolean).join(' | ') || 'D1 آماده نشد';
    ensureMemorySeeded(env);
    return {
      d1Enabled: false,
      bindingName,
      migrated: false,
      error: memoryStore.d1Error
    };
  }

  try {
    memoryStore.d1SchemaReady = true;

    // ثبت نسخهٔ اسکیما تا درخواست‌های بعدی از مهاجرت دوباره صرف‌نظر کنند.
    // اگر مهاجرت کامل نشده باشد نسخه ثبت نمی‌شود تا در ایزولهٔ بعدی دوباره تلاش شود.
    if (migrationComplete) {
      try {
        await safeBind(
          db.prepare(
            `INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
          ),
          'schema_version',
          D1_SCHEMA_VERSION,
          Date.now()
        ).run();
      } catch (err) {
        schemaErrors.push('schema_version: ' + (err?.message || String(err)));
      }
    }

    memoryStore.d1Error = schemaErrors.filter(Boolean).join(' | ') || null;

    // هیچ کاربر پیش‌فرضی هنگام راه‌اندازی ساخته نمی‌شود. فقط ردیف قدیمی
    // نسخه‌های قبلی (با همان یادداشت مشخص) یک‌بار پاک می‌شود.
    try {
      await safeBind(
        db.prepare(`DELETE FROM users WHERE note = ?`).bind('کاربر اولیه پیش‌فرض miliconfig')
      );
    } catch (_cleanupErr) {}

    return { d1Enabled: true, bindingName, migrated: true, error: memoryStore.d1Error };
  } catch (err) {
    // خطای پاک‌سازی کاربر قدیمی نباید D1 را از کار بیندازد؛ ستون‌های جدول قبلاً بررسی شده‌اند
    memoryStore.d1SchemaReady = true;
    memoryStore.d1Error = err?.message || String(err);
    return { d1Enabled: true, bindingName, migrated: true, error: memoryStore.d1Error };
  }
}

function ensureMemorySeeded(env: MiliRecord = {}) {
  if (memoryStore.initialized) return;
  memoryStore.initialized = true;
  const envSnap = getEnvConfigSnapshot(env);
  memoryStore.globalConfig = { ...envSnap };
  // کاربر پیش‌فرض ساخته نمی‌شود؛ پنل با لیست خالی بالا می‌آید.
  for (const [id, user] of memoryStore.users) {
    if (user?.note === 'کاربر اولیه پیش‌فرض miliconfig' || id === 'mili-default') {
      memoryStore.users.delete(id);
    }
  }
}

// کلید اشتراک عمومی: از نام کاربر ساخته می‌شود، نه UUID. نام‌های فارسی/یونیکد
// مجازند و فقط فاصله/کاراکترهای ناامن URL به خط تیره تبدیل می‌شوند. خروجی پایدار
// است و getUserByIdOrToken همان کلید را برای پیدا کردن کاربر می‌پذیرد.
export function buildUserSubKey(value = '') {
  const normalized = String(value || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s_\u200c]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.slice(0, 48) || 'user';
}

// کلیدهای نام‌محور باید یکتا باشند. برای نام تکراری، پسوند عددی اضافه می‌شود تا
// دو کاربر هرگز یک ساب‌لینک مشترک نگیرند. ترتیب بر اساس زمان ساخت است تا کلید
// کاربران قدیمی با هر بار خواندن تغییر نکند.
function assignUserSubKeys(users = []) {
  const used = new Set();
  const ordered = [...users].sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
  for (const user of ordered) {
    if (!user) continue;
    const base = buildUserSubKey(user.username || user.id || 'user');
    // کلید ذخیره‌شده حفظ می‌شود تا با حذف/تغییر نام کاربر دیگران، آدرس ساب
    // کاربران دیگر جابه‌جا نشود؛ فقط اگر خالی یا تکراری باشد کلید تازه ساخته می‌شود.
    let key = buildUserSubKey(user.subKey || '') || base;
    if (used.has(key)) {
      key = base;
      let suffix = 2;
      while (used.has(key)) key = `${base}-${suffix++}`;
    }
    used.add(key);
    if (user.subKey !== key) {
      user.subKey = key;
      user._subKeyDirty = true;
    }
  }
  return users;
}

// کلیدهای ساب را بعد از تخصیص در D1 تثبیت می‌کند؛ بدون این کار با حذف یک
// کاربر، پسوند کاربر بعدی عوض می‌شد و لینک ساب او می‌شکست.
async function persistUserSubKeys(db, users = []) {
  if (!db || typeof db.batch !== 'function') return;
  const dirty = users.filter(u => u && u._subKeyDirty && u.subKey);
  if (!dirty.length) return;
  try {
    await db.batch(dirty.map(u => db.prepare('UPDATE users SET sub_key = ? WHERE id = ?').bind(u.subKey, u.id)));
    for (const u of dirty) delete u._subKeyDirty;
  } catch (_e) {}
}

function mapUserRow(row) {
  if (!row) return null;
  let parsedConfig: MiliRecord = {};
  try {
    parsedConfig = typeof row.config_json === 'string' ? JSON.parse(row.config_json) : (row.config_json || row.config || {});
  } catch (_e) {
    parsedConfig = {};
  }
  const subNodeCount = normalizeNodeLimit(row.sub_node_count ?? row.subNodeCount ?? parsedConfig.subNodeCount);
  // عمداً CONFIG_DEFAULTS قبل از parsedConfig قرار نمی‌گیرد؛ وگرنه فیلدهای
  // جدیدِ پیش‌فرض، تنظیمات قدیمی region/p را «صریح» جلوه می‌دهند و مهاجرت
  // خودکار Placement/ProxyIP انجام نمی‌شود.
  const effectiveConfig = normalizeEffectiveConfig({
    ...parsedConfig,
    subNodeCount
  });
  const uid = String(row.id);
  const pending = memoryStore.pendingUserFlush.get(uid) || { bytes: 0, reqs: 0 };
  const username = String(row.username || row.id);
  return {
    id: uid,
    username,
    subKey: String(row.sub_key || '').trim() || buildUserSubKey(username || uid),
    uuid: String(row.uuid || '').toLowerCase(),
    subNodeCount,
    status: String(row.status || 'active'),
    enabled: Boolean(row.enabled === undefined ? true : Number(row.enabled) !== 0),
    dataLimitGb: Number(row.data_limit_gb ?? row.dataLimitGb ?? 0),
    usedBytes: Number(row.used_bytes ?? row.usedBytes ?? 0) + (Number(pending.bytes) || 0),
    lifetimeBytes: Number(row.lifetime_bytes ?? row.lifetimeBytes ?? 0) + (Number(pending.bytes) || 0),
    requestCount: Number(row.request_count ?? row.requestCount ?? 0) + (Number(pending.reqs) || 0),
    expireDays: Number(row.expire_days ?? row.expireDays ?? 0),
    expireAt: Number(row.expire_at ?? row.expireAt ?? 0),
    startOnFirstUse: Boolean(row.start_on_first_use === undefined ? (row.startOnFirstUse ?? true) : Number(row.start_on_first_use) !== 0),
    firstConnectedAt: Number(row.first_connected_at ?? row.firstConnectedAt ?? 0),
    ipLimit: Number(row.ip_limit ?? row.ipLimit ?? 50),
    nodeScope: String(row.node_scope || row.nodeScope || 'all'),
    preset: String(row.preset || 'iran-fast'),
    note: String(row.note || ''),
    config: effectiveConfig,
    createdAt: Number(row.created_at ?? row.createdAt ?? Date.now()),
    updatedAt: Number(row.updated_at ?? row.updatedAt ?? Date.now())
  };
}

// ============================================================================
// مدیریت سیستم رمز عبور مدیر (بررسی، راه‌اندازی اول، تغییر پسورد)
// ============================================================================
export async function getAdminPasswordHash(env: MiliRecord = {}) {
  await ensureD1Schema(env);
  if (memoryStore.adminPasswordHash) return memoryStore.adminPasswordHash;

  const detectedD1 = detectD1Binding(env);
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      const row = await detectedD1.db.prepare(`SELECT value FROM system_config WHERE key = 'admin_password_hash'`).first();
      if (row && row.value) {
        memoryStore.adminPasswordHash = String(row.value).trim();
        return memoryStore.adminPasswordHash;
      }
    } catch (_e) {}
  }

  const detectedKv = detectKvBinding(env);
  if (detectedKv) {
    try {
      const kvVal = await detectedKv.kv.get('admin_password_hash');
      if (kvVal) {
        memoryStore.adminPasswordHash = String(kvVal).trim();
        return memoryStore.adminPasswordHash;
      }
    } catch (_e) {}
  }

  return memoryStore.adminPasswordHash || '';
}

export async function hasAdminPassword(env: MiliRecord = {}) {
  const hash = await getAdminPasswordHash(env);
  return Boolean(hash && hash.length > 0);
}

export async function setAdminPassword(env: MiliRecord = {}, plainPassword, clientIp = '') {
  if (!plainPassword || String(plainPassword).trim().length < 4) {
    throw new Error('رمز عبور باید حداقل ۴ کاراکتر باشد.');
  }
  // اطمینان از آماده بودن اسکیما پیش از نوشتن؛ رفع باگ «فراموش شدن رمز»
  await ensureD1Schema(env);
  const cleanPass = String(plainPassword).trim();
  const hash = await sha256Hex(cleanPass);
  memoryStore.adminPasswordHash = hash;

  const now = Date.now();
  const detectedD1 = detectD1Binding(env);
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      await safeBind(
        detectedD1.db.prepare(
          `INSERT INTO system_config (key, value, updated_at) VALUES ('admin_password_hash', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ),
        hash,
        now
      ).run();
    } catch (_e) {}
  }

  const detectedKv = detectKvBinding(env);
  if (detectedKv) {
    try {
      await detectedKv.kv.put('admin_password_hash', hash);
    } catch (_e) {}
  }

  await addAuditLog(env, 'تعیین رمز عبور مدیر', 'Admin password updated', clientIp);
  return true;
}

export async function verifyAdminPassword(env: MiliRecord = {}, candidatePassword) {
  const cleanPass = String(candidatePassword || '').trim();
  if (!cleanPass) return false;
  const hash = await getAdminPasswordHash(env);
  if (!hash) return false;
  const candHash = await sha256Hex(cleanPass);
  return timingSafeEqualStr(candHash, hash);
}

export async function changeAdminPassword(env: MiliRecord = {}, currentPassword, newPassword, clientIp = '') {
  const isMatch = await verifyAdminPassword(env, currentPassword);
  if (!isMatch) {
    throw new Error('رمز عبور فعلی نادرست است.');
  }
  return await setAdminPassword(env, newPassword, clientIp);
}

// تنظیمات سراسری پنل
// ----------------------------------------------------------------------------
export async function loadGlobalConfig(env: MiliRecord = {}, force = false): Promise<MiliRecord> {
  await ensureD1Schema(env);
  const envSnap = getEnvConfigSnapshot(env);
  const detectedD1 = detectD1Binding(env);
  const detectedKv = detectKvBinding(env);

  if (!force && memoryStore.lastSyncAt > 0 && Date.now() - memoryStore.lastSyncAt < 15000) {
    return normalizeEffectiveConfig({
      ...CONFIG_DEFAULTS,
      ...envSnap,
      ...memoryStore.globalConfig
    });
  }

  let stored: MiliRecord = {};
  if (detectedKv) {
    try {
      const kvRaw = await detectedKv.kv.get('c');
      if (kvRaw) stored = { ...stored, ...JSON.parse(kvRaw) };
    } catch (_e) {}
  }

  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      const res = await detectedD1.db.prepare(`SELECT key, value FROM system_config`).all();
      const rows = res?.results || [];
      for (const r of rows) {
        // کلیدهای محرمانه (توکن بروزرسانی) وارد پیکربندی عمومی نمی‌شوند
        if (!r || !r.key) continue;
        if (r.key === 'admin_path' && r.value && !isLegacyAdminPathValue(r.value)) {
          memoryStore.adminPath = String(r.value).trim().toLowerCase();
        }
        if (r.key === 'admin_password_hash' && r.value) memoryStore.adminPasswordHash = String(r.value).trim();
        if (r.key === 'cf_token' || r.key === 'schema_version' || r.key.startsWith('secret_')) continue;
        stored[r.key] = r.value;
      }
    } catch (_e) {}
  }

  memoryStore.globalConfig = { ...memoryStore.globalConfig, ...stored };
  memoryStore.lastSyncAt = Date.now();
  return normalizeEffectiveConfig({
    ...CONFIG_DEFAULTS,
    ...envSnap,
    ...memoryStore.globalConfig
  });
}

export async function saveGlobalConfig(env: MiliRecord = {}, newValues: MiliRecord = {}) {
  await ensureD1Schema(env);
  const detectedD1 = detectD1Binding(env);
  const detectedKv = detectKvBinding(env);
  const now = Date.now();

  // پورت HTTP اختیاری است و مقدار خالی یک انتخاب معتبر («فقط TLS») است؛
  // حذف کلید در نسخهٔ قبلی باعث می‌شد بعد از بازخوانی، پورت‌های پیش‌فرض
  // دوباره برگردند و ذخیره‌نشدن تنظیمات به نظر برسد.
  const preservesEmpty = (key) => key === 'httpPorts';
  for (const [k, v] of Object.entries(newValues || {})) {
    if ((v === '' || v === null || v === undefined) && !preservesEmpty(k)) {
      delete memoryStore.globalConfig[k];
    } else {
      memoryStore.globalConfig[k] = v == null ? '' : String(v);
    }
  }

  if (detectedD1 && memoryStore.d1SchemaReady) {
    // همهٔ کلیدها در یک batch نوشته می‌شوند (اتمی و سریع) و خطای واقعی D1
    // ذخیره می‌شود تا در پنل به‌جای پیام «ذخیره شد» به‌صورت صادقانه گزارش گردد.
    try {
      const statements = [];
      for (const [k, v] of Object.entries(newValues || {})) {
        if ((v === '' || v === null || v === undefined) && !preservesEmpty(k)) {
          statements.push(safeBind(detectedD1.db.prepare(`DELETE FROM system_config WHERE key = ?`), k));
        } else {
          statements.push(safeBind(
            detectedD1.db.prepare(
              `INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            ),
            k,
            v == null ? '' : String(v),
            now
          ));
        }
      }
      if (statements.length) await detectedD1.db.batch(statements);
      memoryStore.lastD1WriteAt = now;
      memoryStore.lastD1WriteError = null;
    } catch (err) {
      memoryStore.lastD1WriteError = err?.message || String(err);
    }
  }

  if (detectedKv) {
    try {
      await detectedKv.kv.put('c', JSON.stringify(memoryStore.globalConfig));
      await detectedKv.kv.put('c_ver', String(now));
    } catch (_e) {}
  }

  memoryStore.lastSyncAt = now;
  return await loadGlobalConfig(env, true);
}

export async function resetGlobalConfig(env: MiliRecord = {}) {
  await ensureD1Schema(env);
  const detectedD1 = detectD1Binding(env);
  const detectedKv = detectKvBinding(env);
  memoryStore.globalConfig = {};

  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      // فقط کلیدهای تنظیمات پاک می‌شوند؛ رمز مدیر، مسیر پنل و توکن بروزرسانی
      // باید بمانند تا بعد از بازنشانی هم دسترسی و آپدیت از دست نرود.
      await detectedD1.db.prepare(
        `DELETE FROM system_config
         WHERE key NOT IN ('admin_password_hash', 'admin_path', 'cf_token')
           AND key NOT LIKE 'secret_%'`
      ).run();
    } catch (_e) {}
  }
  if (detectedKv) {
    try {
      await detectedKv.kv.put('c', JSON.stringify({}));
      await detectedKv.kv.put('c_ver', String(Date.now()));
    } catch (_e) {}
  }
  memoryStore.lastSyncAt = Date.now();
  return await loadGlobalConfig(env, true);
}

// لیست کاربران
// ── استخر پروکسی تأییدشدهٔ هر کشور (تب چندلوکیشن) ──────────────────────────
// ساب‌لیک در حالت MULTI فیدها را تست نمی‌کند؛ از همین جدول (که با تست واقعی
// خروجی پر شده است) استفاده می‌کند تا هم سریع باشد و هم کشور درست بماند.
// پروکسی‌های عمومی سریع می‌میرند؛ پس استخر ذخیره‌شده حداکثر ۱۲ دقیقه معتبر است
// و cron هر ۱۰ دقیقه آن را بازسازی می‌کند.
const COUNTRY_POOL_DEFAULT_TTL_MS = 12 * 60 * 1000;

export async function loadCountryProxyPool(env: MiliRecord = {}, code = '', ttlMs = COUNTRY_POOL_DEFAULT_TTL_MS) {
  const detected = detectD1Binding(env);
  const cc = String(code || '').trim().toUpperCase();
  if (!detected || !cc) return [];
  try {
    await ensureD1Schema(env);
    const since = Date.now() - Math.max(60000, Number(ttlMs) || COUNTRY_POOL_DEFAULT_TTL_MS);
    const res = await detected.db
      .prepare(`SELECT proxy, unverified FROM country_proxy_pool WHERE code = ? AND checked_at >= ? ORDER BY unverified ASC, checked_at DESC LIMIT 24`)
      .bind(cc, since)
      .all();
    return (res?.results || [])
      .map(row => ({ proxy: String(row.proxy || ''), unverified: Number(row.unverified) === 1 }))
      .filter(item => item.proxy);
  } catch (_e) {
    return [];
  }
}

export async function saveCountryProxyPool(env: MiliRecord = {}, code = '', entries = []) {
  const detected = detectD1Binding(env);
  const cc = String(code || '').trim().toUpperCase();
  if (!detected || !cc) return 0;
  const rows = (Array.isArray(entries) ? entries : [])
    .filter(item => item && item.proxy)
    .slice(0, 24);
  if (!rows.length) return 0;
  try {
    await ensureD1Schema(env);
    const now = Date.now();
    await detected.db.prepare(`DELETE FROM country_proxy_pool WHERE code = ?`).bind(cc).run();
    const stmt = detected.db.prepare(
      `INSERT OR REPLACE INTO country_proxy_pool (code, proxy, unverified, checked_at) VALUES (?, ?, ?, ?)`
    );
    for (const row of rows) {
      await stmt.bind(cc, String(row.proxy), row.unverified ? 1 : 0, now).run();
    }
    return rows.length;
  } catch (_e) {
    return 0;
  }
}

export async function listUsers(env: MiliRecord = {}, force = false) {
  await ensureD1Schema(env);
  const detectedD1 = detectD1Binding(env);

  if (detectedD1 && memoryStore.d1SchemaReady) {
    if (!force && memoryStore.lastUsersSyncAt > 0 && Date.now() - memoryStore.lastUsersSyncAt < 15000 && memoryStore.users.size > 0) {
      assignUserSubKeys([...memoryStore.users.values()]);
      return Array.from(memoryStore.users.values()).sort((a, b) => b.createdAt - a.createdAt);
    }
    try {
      const res = await detectedD1.db.prepare(`SELECT * FROM users ORDER BY created_at DESC`).all();
      const users = (res?.results || []).map(mapUserRow).filter(Boolean);
      assignUserSubKeys(users);
      await persistUserSubKeys(detectedD1.db, users);
      memoryStore.users.clear();
      for (const u of users) memoryStore.users.set(u.id, u);
      memoryStore.lastUsersSyncAt = Date.now();
      return users.sort((a, b) => b.createdAt - a.createdAt);
    } catch (_e) {}
  }

  ensureMemorySeeded(env);
  assignUserSubKeys([...memoryStore.users.values()]);
  return Array.from(memoryStore.users.values()).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getUserByIdOrToken(env: MiliRecord = {}, token = '') {
  if (!token) return null;
  const clean = String(token).trim();
  const cleanLower = clean.toLowerCase().replace(/^\/+|\/+$/g, '');
  const users = await listUsers(env);
  for (const u of users) {
    if (
      u.id.toLowerCase() === cleanLower ||
      u.uuid.toLowerCase() === cleanLower ||
      u.username.toLowerCase() === cleanLower ||
      String(u.subKey || '').toLowerCase() === cleanLower ||
      buildUserSubKey(u.username) === cleanLower ||
      (u.config?.d && u.config.d.trim().replace(/^\/+|\/+$/g, '').toLowerCase() === cleanLower)
    ) {
      return u;
    }
  }
  return null;
}

// ایجاد کاربر جدید با قفل سخت‌گیرانه حداکثر ۳ کاربر
export async function createUser(env: MiliRecord = {}, payload: MiliRecord = {}, clientIp = '') {
  await ensureD1Schema(env);
  const detectedD1 = requireDurableUserStore(env);

  // محدودیت قطعی حداکثر ۳ کاربر طبق درخواست کاربر
  const currentUsers = await listUsers(env);
  if (currentUsers.length >= MAX_USERS_LIMIT) {
    throw new Error(`سقف مجاز ایجاد کاربر (حداکثر ${MAX_USERS_LIMIT} کاربر) پر شده است. برای افزودن کاربر جدید، لطفاً یکی از کاربران قبلی را حذف کنید.`);
  }

  const globalCfg = await loadGlobalConfig(env);
  const now = Date.now();

  const presetId = payload.preset || 'iran-fast';
  const presetDef = USER_PRESETS[presetId] || {};
  const rawName = String(payload.username || payload.name || '').trim();
  const id = payload.id && String(payload.id).trim() ? String(payload.id).trim() : generateShortId('mili');
  const username = rawName || id;
  const uuid = isValidUuid(payload.uuid) ? String(payload.uuid).trim().toLowerCase() : generateUuidV4();

  const subNodeCount = normalizeNodeLimit(
    payload.subNodeCount ?? payload.config?.subNodeCount ?? globalCfg.subNodeCount
  );

  // هر کاربر تازه، مجموعهٔ آدرس اختصاصی خودش را از مخزن می‌گیرد؛ آدرس‌های
  // کاربران قبلی حذف می‌شوند تا دو کاربر آی‌پی یکسان نداشته باشند.
  const manualYx = payload.yx ?? payload.config?.yx ?? '';
  const manualYxURL = payload.yxURL ?? payload.config?.yxURL ?? '';
  const addressMix = presetId === 'direct-only'
    ? null
    : buildRandomUserAddressMix({
        existingUsers: currentUsers,
        poolCountries: presetDef.poolCountries,
        // پروفایل آدرس نسخهٔ ۳.۲۰: ۵ آی‌پی از هر کشور + IPv6 + دامنه
        perCountry: presetDef.poolPerCountry ?? 5,
        ipv6Count: presetDef.poolIpv6 ?? 3,
        domainCount: presetDef.poolDomains ?? 4,
        extraYx: manualYx,
        extraYxURL: manualYxURL
      });

  const seededUserConfig = buildUserDefaultConfig(
    payload.usePanelDefaults !== false ? globalCfg : CONFIG_DEFAULTS,
    presetId,
    {
      ...(payload.config || {}),
      // پورت‌های سطح بالای API هم باید مثل پورت‌های config اعمال شوند؛
      // قبلاً فقط برای تصمیم randomize خوانده می‌شدند و مقدارشان نادیده می‌ماند.
      ...(payload.ports !== undefined ? { ports: payload.ports } : {}),
      ...(payload.httpPorts !== undefined ? { httpPorts: payload.httpPorts } : {}),
      wk: payload.wk ?? payload.config?.wk ?? globalCfg.wk ?? CONFIG_DEFAULTS.wk,
      ev: payload.ev ?? payload.config?.ev ?? globalCfg.ev ?? CONFIG_DEFAULTS.ev,
      et: payload.et ?? payload.config?.et ?? globalCfg.et ?? CONFIG_DEFAULTS.et,
      ex: payload.ex ?? payload.config?.ex ?? globalCfg.ex ?? CONFIG_DEFAULTS.ex,
      es: payload.es ?? payload.config?.es ?? globalCfg.es ?? CONFIG_DEFAULTS.es,
      sspass: payload.sspass ?? payload.config?.sspass ?? globalCfg.sspass ?? '',
      ssmethod: payload.ssmethod ?? payload.config?.ssmethod ?? globalCfg.ssmethod ?? 'aes-128-gcm',
      ech: payload.ech ?? payload.config?.ech ?? globalCfg.ech ?? CONFIG_DEFAULTS.ech,
      tp: payload.tp ?? payload.config?.tp ?? globalCfg.tp ?? CONFIG_DEFAULTS.tp,
      customDNS: payload.customDNS ?? payload.config?.customDNS ?? globalCfg.customDNS ?? CONFIG_DEFAULTS.customDNS,
      customECHDomain: payload.customECHDomain ?? payload.config?.customECHDomain ?? globalCfg.customECHDomain ?? CONFIG_DEFAULTS.customECHDomain,
      alpn: payload.alpn ?? payload.config?.alpn ?? globalCfg.alpn ?? CONFIG_DEFAULTS.alpn,
      d: payload.d ?? payload.config?.d ?? '',
      p: payload.p ?? payload.config?.p ?? globalCfg.p ?? CONFIG_DEFAULTS.p,
      yx: payload.yx ?? payload.config?.yx ?? globalCfg.yx ?? CONFIG_DEFAULTS.yx,
      yxURL: payload.yxURL ?? payload.config?.yxURL ?? globalCfg.yxURL ?? CONFIG_DEFAULTS.yxURL,
      s: payload.s ?? payload.config?.s ?? globalCfg.s ?? CONFIG_DEFAULTS.s,
      homepage: payload.homepage ?? payload.config?.homepage ?? globalCfg.homepage ?? CONFIG_DEFAULTS.homepage,
      scu: payload.scu ?? payload.config?.scu ?? globalCfg.scu ?? CONFIG_DEFAULTS.scu,
      ena: payload.ena ?? payload.config?.ena ?? globalCfg.ena ?? CONFIG_DEFAULTS.ena,
      epd: payload.epd ?? payload.config?.epd ?? globalCfg.epd ?? CONFIG_DEFAULTS.epd,
      epi: payload.epi ?? payload.config?.epi ?? globalCfg.epi ?? CONFIG_DEFAULTS.epi,
      egi: payload.egi ?? payload.config?.egi ?? globalCfg.egi ?? CONFIG_DEFAULTS.egi,
      ae: payload.ae ?? payload.config?.ae ?? globalCfg.ae ?? CONFIG_DEFAULTS.ae,
      rm: payload.rm ?? payload.config?.rm ?? globalCfg.rm ?? CONFIG_DEFAULTS.rm,
      qj: payload.qj ?? payload.config?.qj ?? globalCfg.qj ?? CONFIG_DEFAULTS.qj,
      dkby: payload.dkby ?? payload.config?.dkby ?? globalCfg.dkby ?? CONFIG_DEFAULTS.dkby,
      yxby: payload.yxby ?? payload.config?.yxby ?? globalCfg.yxby ?? CONFIG_DEFAULTS.yxby,
      ipv4: payload.ipv4 ?? payload.config?.ipv4 ?? globalCfg.ipv4 ?? CONFIG_DEFAULTS.ipv4,
      ipv6: payload.ipv6 ?? payload.config?.ipv6 ?? globalCfg.ipv6 ?? CONFIG_DEFAULTS.ipv6,
      ispMobile: payload.ispMobile ?? payload.config?.ispMobile ?? globalCfg.ispMobile ?? CONFIG_DEFAULTS.ispMobile,
      ispUnicom: payload.ispUnicom ?? payload.config?.ispUnicom ?? globalCfg.ispUnicom ?? CONFIG_DEFAULTS.ispUnicom,
      ispTelecom: payload.ispTelecom ?? payload.config?.ispTelecom ?? globalCfg.ispTelecom ?? CONFIG_DEFAULTS.ispTelecom,
      jk: payload.jk ?? payload.config?.jk ?? globalCfg.jk ?? CONFIG_DEFAULTS.jk,
      fp: payload.fp ?? payload.config?.fp ?? globalCfg.fp ?? 'chrome',
      patt: payload.patt ?? payload.config?.patt ?? globalCfg.patt ?? '/?ed=2048',
      fragmentPreset: payload.fragmentPreset ?? payload.config?.fragmentPreset ?? globalCfg.fragmentPreset ?? 'mci',
      fragmentLength: payload.fragmentLength ?? payload.config?.fragmentLength ?? globalCfg.fragmentLength ?? '100-200',
      fragmentInterval: payload.fragmentInterval ?? payload.config?.fragmentInterval ?? globalCfg.fragmentInterval ?? '10-20',
      fragmentPackets: payload.fragmentPackets ?? payload.config?.fragmentPackets ?? globalCfg.fragmentPackets ?? 'tlshello',
      ipRotation: payload.ipRotation ?? payload.config?.ipRotation ?? globalCfg.ipRotation ?? 15,
      subNodeCount,
      ...(addressMix ? {
        yx: addressMix.yx,
        yxURL: addressMix.yxURL,
        egi: 'yes',
        epi: 'yes',
        epd: 'yes',
        yxby: 'no'
      } : {})
    }
  );
  // هر مقدار صریحی که از فرم/API آمده انتخاب کاربر است؛ حتی اگر با مقدار
  // پیش‌فرض یکی باشد نباید دوباره تصادفی شود. فقط ساخت بدون تنظیم پورت تصادفی است.
  const hasExplicitPorts = payload.ports !== undefined || payload.config?.ports !== undefined;
  const hasExplicitHttpPorts = payload.httpPorts !== undefined || payload.config?.httpPorts !== undefined;
  const mergedUserConfig = ensureSubscriptionPortVariety(seededUserConfig, {
    randomize: !hasExplicitPorts,
    randomizeHttp: !hasExplicitHttpPorts
  });

  // مقادیر ارسالی کاربر اولویت دارند؛ در نبود آن‌ها تنظیمات اختصاصی همان پریست
  // اعمال می‌شود تا هر دکمهٔ ساخت سریع، سهمیه و محدودیت منحصربه‌فرد خودش را داشته باشد.
  const dataLimitGb = Math.max(0, Number(payload.dataLimitGb ?? presetDef.dataLimitGb ?? 0) || 0);
  const expireDays = Math.max(0, parseInt(payload.expireDays ?? presetDef.expireDays ?? 0, 10) || 0);
  const startOnFirstUse = payload.startOnFirstUse !== undefined
    ? Boolean(payload.startOnFirstUse)
    : presetDef.startOnFirstUse !== false;
  const expireAt = !startOnFirstUse && expireDays > 0 ? now + expireDays * 86400 * 1000 : 0;
  const ipLimit = Math.max(1, parseInt(payload.ipLimit ?? presetDef.ipLimit ?? 50, 10) || 50);
  const nodeScope = String(payload.nodeScope || presetDef.nodeScope || 'all');
  const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : true;
  const note = String(payload.note || '');

  const userObj = {
    id,
    username,
    subKey: buildUserSubKey(username || id),
    uuid,
    subNodeCount,
    status: enabled ? 'active' : 'disabled',
    enabled,
    dataLimitGb,
    usedBytes: 0,
    lifetimeBytes: 0,
    requestCount: 0,
    expireDays,
    expireAt,
    startOnFirstUse,
    firstConnectedAt: 0,
    ipLimit,
    nodeScope,
    preset: presetId,
    note,
    config: mergedUserConfig,
    createdAt: now,
    updatedAt: now
  };

  // کلید نام‌محور همین‌جا یکتا می‌شود تا ردیف D1 از ابتدا پسوند درست داشته باشد
  // و لینک /sub/name با کاربر تکراری به شخص اشتباه نرسد.
  assignUserSubKeys([...memoryStore.users.values(), userObj]);
  memoryStore.users.set(id, userObj);
  memoryStore.lastUsersSyncAt = now;

  let insertError = null;
  if (detectedD1) {
    try {
      await safeBind(
        detectedD1.db.prepare(
          `INSERT INTO users (
            id, username, sub_key, uuid, sub_node_count, status, enabled,
            data_limit_gb, used_bytes, lifetime_bytes, request_count,
            expire_days, expire_at, start_on_first_use, first_connected_at,
            ip_limit, node_scope, preset, note, config_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ),
        userObj.id,
        userObj.username,
        userObj.subKey || buildUserSubKey(userObj.username || userObj.id),
        userObj.uuid,
        userObj.subNodeCount,
        userObj.status,
        userObj.enabled ? 1 : 0,
        userObj.dataLimitGb,
        0,
        0,
        0,
        userObj.expireDays,
        userObj.expireAt,
        userObj.startOnFirstUse ? 1 : 0,
        0,
        userObj.ipLimit,
        userObj.nodeScope,
        userObj.preset,
        userObj.note,
        JSON.stringify(userObj.config),
        now,
        now
      ).run();
      // تأیید واقعی نوشتن: اگر ردیف در D1 نباشد، کاربر «ساخته‌شده» ولی ناپایدار است
      const check = await detectedD1.db.prepare(`SELECT id FROM users WHERE id = ?`).bind(userObj.id).first();
      if (!check || !check.id) throw new Error('ردیف کاربر پس از نوشتن در D1 پیدا نشد');
    } catch (err) {
      insertError = err?.message || String(err);
    }
  }

  if (insertError) {
    memoryStore.users.delete(userObj.id);
    throw new Error('ذخیرهٔ کاربر در D1 ناموفق بود: ' + insertError);
  }

  assignUserSubKeys([...memoryStore.users.values()]);
  await addAuditLog(env, 'ساخت کاربر جدید', `${userObj.username} (${currentUsers.length + 1}/3)`, clientIp);
  return userObj;
}

export async function updateUser(env: MiliRecord = {}, userId, payload: MiliRecord = {}, clientIp = '') {
  const detectedD1 = requireDurableUserStore(env);
  const existing = await getUserByIdOrToken(env, userId);
  if (!existing) return null;
  const now = Date.now();

  const subNodeCount = normalizeNodeLimit(
    payload.subNodeCount ?? payload.config?.subNodeCount ?? existing.subNodeCount
  );

  const updatedConfig = ensureSubscriptionPortVariety(normalizeEffectiveConfig({
    ...existing.config,
    ...(payload.config || {}),
    ...(payload.ports !== undefined ? { ports: payload.ports } : {}),
    ...(payload.httpPorts !== undefined ? { httpPorts: payload.httpPorts } : {}),
    ...(payload.wk !== undefined ? { wk: payload.wk } : {}),
    ...(payload.ev !== undefined ? { ev: payload.ev } : {}),
    ...(payload.et !== undefined ? { et: payload.et } : {}),
    ...(payload.ex !== undefined ? { ex: payload.ex } : {}),
    ...(payload.es !== undefined ? { es: payload.es } : {}),
    ...(payload.sspass !== undefined ? { sspass: payload.sspass } : {}),
    ...(payload.ssmethod !== undefined ? { ssmethod: payload.ssmethod } : {}),
    ...(payload.ech !== undefined ? { ech: payload.ech } : {}),
    ...(payload.tp !== undefined ? { tp: payload.tp } : {}),
    ...(payload.customDNS !== undefined ? { customDNS: payload.customDNS } : {}),
    ...(payload.customECHDomain !== undefined ? { customECHDomain: payload.customECHDomain } : {}),
    ...(payload.alpn !== undefined ? { alpn: payload.alpn } : {}),
    ...(payload.d !== undefined ? { d: payload.d } : {}),
    ...(payload.p !== undefined ? { p: payload.p } : {}),
    ...(payload.yx !== undefined ? { yx: payload.yx } : {}),
    ...(payload.yxURL !== undefined ? { yxURL: payload.yxURL } : {}),
    ...(payload.s !== undefined ? { s: payload.s } : {}),
    ...(payload.homepage !== undefined ? { homepage: payload.homepage } : {}),
    ...(payload.scu !== undefined ? { scu: payload.scu } : {}),
    ...(payload.ena !== undefined ? { ena: payload.ena } : {}),
    ...(payload.epd !== undefined ? { epd: payload.epd } : {}),
    ...(payload.epi !== undefined ? { epi: payload.epi } : {}),
    ...(payload.egi !== undefined ? { egi: payload.egi } : {}),
    ...(payload.ae !== undefined ? { ae: payload.ae } : {}),
    ...(payload.rm !== undefined ? { rm: payload.rm } : {}),
    ...(payload.qj !== undefined ? { qj: payload.qj } : {}),
    ...(payload.dkby !== undefined ? { dkby: payload.dkby } : {}),
    ...(payload.yxby !== undefined ? { yxby: payload.yxby } : {}),
    ...(payload.ipv4 !== undefined ? { ipv4: payload.ipv4 } : {}),
    ...(payload.ipv6 !== undefined ? { ipv6: payload.ipv6 } : {}),
    ...(payload.ispMobile !== undefined ? { ispMobile: payload.ispMobile } : {}),
    ...(payload.ispUnicom !== undefined ? { ispUnicom: payload.ispUnicom } : {}),
    ...(payload.ispTelecom !== undefined ? { ispTelecom: payload.ispTelecom } : {}),
    ...(payload.jk !== undefined ? { jk: payload.jk } : {}),
    ...(payload.fp !== undefined ? { fp: payload.fp } : {}),
    ...(payload.patt !== undefined ? { patt: payload.patt } : {}),
    ...(payload.fragmentPreset !== undefined ? { fragmentPreset: payload.fragmentPreset } : {}),
    ...(payload.fragmentLength !== undefined ? { fragmentLength: payload.fragmentLength } : {}),
    ...(payload.fragmentInterval !== undefined ? { fragmentInterval: payload.fragmentInterval } : {}),
    ...(payload.fragmentPackets !== undefined ? { fragmentPackets: payload.fragmentPackets } : {}),
    ...(payload.ipRotation !== undefined ? { ipRotation: payload.ipRotation } : {}),
    subNodeCount
  }), { randomize: false });

  const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : existing.enabled;
  const expireDays = payload.expireDays !== undefined ? Math.max(0, parseInt(payload.expireDays, 10) || 0) : existing.expireDays;
  const startOnFirstUse = payload.startOnFirstUse !== undefined ? Boolean(payload.startOnFirstUse) : existing.startOnFirstUse;
  let expireAt = existing.expireAt;
  if (payload.expireDays !== undefined) {
    expireAt = !startOnFirstUse && expireDays > 0 ? now + expireDays * 86400 * 1000 : 0;
  }

  const updated = {
    ...existing,
    username: payload.username !== undefined && String(payload.username).trim() ? String(payload.username).trim() : existing.username,
    uuid: payload.uuid && isValidUuid(payload.uuid) ? String(payload.uuid).trim().toLowerCase() : existing.uuid,
    subNodeCount,
    enabled,
    status: enabled ? 'active' : 'disabled',
    dataLimitGb: payload.dataLimitGb !== undefined ? Math.max(0, Number(payload.dataLimitGb) || 0) : existing.dataLimitGb,
    expireDays,
    expireAt,
    startOnFirstUse,
    ipLimit: payload.ipLimit !== undefined ? Math.max(1, parseInt(payload.ipLimit, 10) || 50) : existing.ipLimit,
    nodeScope: payload.nodeScope !== undefined ? String(payload.nodeScope) : existing.nodeScope,
    preset: payload.preset !== undefined ? String(payload.preset) : existing.preset,
    note: payload.note !== undefined ? String(payload.note) : existing.note,
    config: updatedConfig,
    updatedAt: now
  };

  updated.subKey = buildUserSubKey(updated.username || updated.id);
  memoryStore.users.set(existing.id, updated);
  memoryStore.lastUsersSyncAt = now;
  assignUserSubKeys([...memoryStore.users.values()]);

  if (detectedD1) {
    try {
      await safeBind(
        detectedD1.db.prepare(
          `UPDATE users SET
            username = ?, sub_key = ?, uuid = ?, sub_node_count = ?, status = ?, enabled = ?,
            data_limit_gb = ?, expire_days = ?, expire_at = ?, start_on_first_use = ?,
            ip_limit = ?, node_scope = ?, preset = ?, note = ?, config_json = ?, updated_at = ?
           WHERE id = ?`
        ),
        updated.username,
        updated.subKey,
        updated.uuid,
        updated.subNodeCount,
        updated.status,
        updated.enabled ? 1 : 0,
        updated.dataLimitGb,
        updated.expireDays,
        updated.expireAt,
        updated.startOnFirstUse ? 1 : 0,
        updated.ipLimit,
        updated.nodeScope,
        updated.preset,
        updated.note,
        JSON.stringify(updated.config),
        now,
        existing.id
      ).run();
      const check = await detectedD1.db.prepare(`SELECT config_json, updated_at FROM users WHERE id = ?`).bind(existing.id).first();
      if (!check || Number(check.updated_at) !== Number(now)) throw new Error('تغییرات کاربر در D1 ثبت نشد');
      const storedCfg = JSON.parse(check.config_json || '{}');
      const wantedKeys = Object.keys(updated.config || {});
      const lost = wantedKeys.filter(key => !(key in storedCfg));
      if (lost.length) throw new Error('این کلیدها در D1 ذخیره نشدند: ' + lost.slice(0, 6).join(', '));
    } catch (err) {
      memoryStore.users.set(existing.id, existing);
      throw new Error('ذخیرهٔ تغییرات در D1 ناموفق بود: ' + (err?.message || String(err)));
    }
  }

  await addAuditLog(env, 'ویرایش کاربر', `${updated.username}`, clientIp);
  return updated;
}

export async function resetUserStats(env: MiliRecord = {}, userId, clientIp = '') {
  const detectedD1 = requireDurableUserStore(env);
  const existing = await getUserByIdOrToken(env, userId);
  if (!existing) return null;
  const now = Date.now();
  const updated = {
    ...existing,
    usedBytes: 0,
    requestCount: 0,
    firstConnectedAt: 0,
    expireAt: !existing.startOnFirstUse && existing.expireDays > 0 ? now + existing.expireDays * 86400 * 1000 : 0,
    updatedAt: now
  };
  memoryStore.pendingUserFlush.delete(existing.id);
  memoryStore.users.set(existing.id, updated);
  memoryStore.lastUsersSyncAt = now;

  if (detectedD1) {
    try {
      await safeBind(
        detectedD1.db.prepare(
          `UPDATE users SET used_bytes = 0, request_count = 0, first_connected_at = 0, expire_at = ?, updated_at = ? WHERE id = ?`
        ),
        updated.expireAt,
        now,
        existing.id
      ).run();
    } catch (_e) {}
  }
  await addAuditLog(env, 'صفر کردن مصرف کاربر', `${existing.username}`, clientIp);
  return updated;
}

export async function deleteUser(env: MiliRecord = {}, userId, clientIp = '') {
  const detectedD1 = requireDurableUserStore(env);
  const existing = await getUserByIdOrToken(env, userId);
  if (!existing) return false;
  memoryStore.users.delete(existing.id);
  memoryStore.pendingUserFlush.delete(existing.id);
  memoryStore.lastUsersSyncAt = Date.now();

  try {
    await safeBind(detectedD1.db.prepare(`DELETE FROM users WHERE id = ?`), existing.id).run();
    const stillThere = await detectedD1.db.prepare(`SELECT id FROM users WHERE id = ?`).bind(existing.id).first();
    if (stillThere && stillThere.id) throw new Error('ردیف کاربر پس از حذف در D1 باقی مانده است');
  } catch (err) {
    memoryStore.users.set(existing.id, existing);
    memoryStore.lastUsersSyncAt = Date.now();
    throw new Error('حذف کاربر از D1 ناموفق بود: ' + (err?.message || String(err)));
  }
  await addAuditLog(env, 'حذف کاربر', `${existing.username}`, clientIp);
  return true;
}

export async function recordUserActivity(env: MiliRecord = {}, userId, bytesDelta = 0, reqDelta = 0, ctx = null, forceFlush = false) {
  if (!userId) return;
  const now = Date.now();
  const safeBytes = Math.max(0, Number(bytesDelta) || 0);
  const safeReqs = Math.max(0, Number(reqDelta) || 0);
  if (safeBytes > 0 || safeReqs > 0) {
    const hourKey = new Date(now).toISOString().slice(0, 13);
    const prevHour = memoryStore.trafficHourly.get(hourKey) || { bytes: 0, requests: 0 };
    prevHour.bytes += safeBytes;
    prevHour.requests += safeReqs;
    memoryStore.trafficHourly.set(hourKey, prevHour);
    if (memoryStore.trafficHourly.size > 48) {
      const oldestKey = memoryStore.trafficHourly.keys().next().value;
      if (oldestKey) memoryStore.trafficHourly.delete(oldestKey);
    }

    const u = memoryStore.users.get(userId);
    if (u) {
      u.usedBytes = (u.usedBytes || 0) + safeBytes;
      u.lifetimeBytes = (u.lifetimeBytes || 0) + safeBytes;
      u.requestCount = (u.requestCount || 0) + safeReqs;
      if (!u.firstConnectedAt) {
        u.firstConnectedAt = now;
        if (u.startOnFirstUse && u.expireDays > 0 && !u.expireAt) {
          u.expireAt = now + u.expireDays * 86400 * 1000;
        }
      }
      u.updatedAt = now;
    }
  }

  // متد دقیق محاسبه حجم مصرفی و ریکوئست (همگام با tgpTrackTraffic در پروکسی تلگرام WEB):
  // انباشت بلادرنگ در حافظه همراه با قفل تراکنش، بازگشت خودکار در صورت خطای موقت D1،
  // و فلاش تضمینی در پایان نشست (forceFlush) با ctx.waitUntil
  const pending = memoryStore.pendingUserFlush.get(userId) || { bytes: 0, reqs: 0, lastFlushAt: 0, lock: false };
  pending.bytes += safeBytes;
  pending.reqs += safeReqs;
  memoryStore.pendingUserFlush.set(userId, pending);

  const shouldFlush =
    forceFlush ||
    pending.bytes >= 65536 ||
    pending.reqs >= 5 ||
    (now - pending.lastFlushAt >= 3000 && (pending.bytes > 0 || pending.reqs > 0));

  if (!shouldFlush || pending.lock) return;
  if (pending.bytes <= 0 && pending.reqs <= 0) return;

  const detectedD1 = detectD1Binding(env);
  if (!detectedD1 || !memoryStore.d1SchemaReady) return;

  pending.lock = true;
  const commitBytes = pending.bytes;
  const commitReqs = pending.reqs;
  pending.bytes = 0;
  pending.reqs = 0;
  pending.lastFlushAt = now;

  const task = (async () => {
    try {
      await safeBind(
        detectedD1.db.prepare(
          `UPDATE users SET
            used_bytes = used_bytes + ?,
            lifetime_bytes = lifetime_bytes + ?,
            request_count = request_count + ?,
            first_connected_at = CASE WHEN first_connected_at = 0 THEN ? ELSE first_connected_at END,
            expire_at = CASE WHEN start_on_first_use = 1 AND expire_days > 0 AND expire_at = 0 THEN ? + (expire_days * 86400000) ELSE expire_at END,
            updated_at = ?
           WHERE id = ?`
        ),
        commitBytes,
        commitBytes,
        commitReqs,
        now,
        now,
        now,
        userId
      ).run();
    } catch (_e) {
      pending.bytes += commitBytes;
      pending.reqs += commitReqs;
    } finally {
      pending.lock = false;
    }
  })();

  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
  return await task;
}

export async function addAuditLog(env: MiliRecord = {}, action, detail = '', ip = '') {
  const now = Date.now();
  memoryStore.auditLogs.unshift({
    id: memoryStore.auditLogs.length + 1,
    action: String(action || ''),
    detail: String(detail || ''),
    ip: String(ip || ''),
    createdAt: now
  });
  if (memoryStore.auditLogs.length > 50) {
    memoryStore.auditLogs.length = 50;
  }
  const detectedD1 = detectD1Binding(env);
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      await safeBind(
        detectedD1.db.prepare(`INSERT INTO audit_logs (action, detail, ip, created_at) VALUES (?, ?, ?, ?)`),
        String(action || ''),
        String(detail || ''),
        String(ip || ''),
        now
      ).run();
    } catch (_e) {}
  }
}

export async function getAuditLogs(env: MiliRecord = {}, limit = 15) {
  await ensureD1Schema(env);
  const detectedD1 = detectD1Binding(env);
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      const res = await safeBind(
        detectedD1.db.prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?`),
        limit
      ).all();
      if (res?.results?.length) {
        return res.results.map(r => ({
          id: r.id,
          action: r.action,
          detail: r.detail,
          ip: r.ip,
          createdAt: r.created_at
        }));
      }
    } catch (_e) {}
  }
  return memoryStore.auditLogs.slice(0, limit);
}

export async function getStorageDiagnostics(env: MiliRecord = {}) {
  const d1State = await ensureD1Schema(env);
  const kvDetected = detectKvBinding(env);
  const users = await listUsers(env);
  const logs = await getAuditLogs(env, 12);
  const hasPass = await hasAdminPassword(env);

  let totalUsedBytes = 0;
  let totalLifetimeBytes = 0;
  let totalRequests = 0;
  let activeUsers = 0;
  for (const u of users) {
    totalUsedBytes += u.usedBytes || 0;
    totalLifetimeBytes += u.lifetimeBytes || 0;
    totalRequests += u.requestCount || 0;
    if (u.enabled) activeUsers += 1;
  }

  return {
    d1Enabled: d1State.d1Enabled,
    d1BindingName: d1State.bindingName || 'DB',
    d1Migrated: d1State.migrated,
    d1Error: d1State.error || memoryStore.lastD1WriteError || null,
    d1LastWriteAt: memoryStore.lastD1WriteAt || 0,
    d1WriteError: memoryStore.lastD1WriteError || null,
    kvEnabled: Boolean(kvDetected),
    kvBindingName: kvDetected?.bindingName || 'C',
    hasPassword: hasPass,
    maxUsersLimit: MAX_USERS_LIMIT,
    uptimeMs: Date.now() - memoryStore.bootTime,
    bootTime: memoryStore.bootTime,
    totalUsers: users.length,
    activeUsers,
    disabledUsers: Math.max(0, users.length - activeUsers),
    totalUsedBytes,
    totalLifetimeBytes,
    totalRequests,
    recentLogs: logs
  };
}

// ============================================================================
// سیستم جامع بکاپ و بازیابی (Backup & Restore) برای ادمین و کاربران
// ============================================================================
export async function exportFullBackup(env: MiliRecord = {}) {
  await ensureD1Schema(env);
  const [users, globalConfig, adminPath, logs] = await Promise.all([
    listUsers(env, true),
    loadGlobalConfig(env),
    getOrCreateAdminPath(env),
    getAuditLogs(env, 30)
  ]);

  let telegramProxy = null;
  const detectedD1 = detectD1Binding(env);
  if (detectedD1 && memoryStore.d1SchemaReady) {
    try {
      telegramProxy = await detectedD1.db.prepare('SELECT * FROM telegram_proxy WHERE id = 1 LIMIT 1').first();
    } catch (_e) {}
  }

  return {
    app: 'miliconfig-os',
    version: VERSION,
    exportedAt: new Date().toISOString(),
    adminPath,
    globalConfig,
    users,
    telegramProxy: telegramProxy || null,
    auditLogs: logs || []
  };
}

export async function importFullBackup(env: MiliRecord = {}, payload: MiliRecord = {}, clientIp = '') {
  if (!payload || typeof payload !== 'object') {
    throw new Error('ساختار فایل بکاپ نامعتبر است');
  }
  const schema = await ensureD1Schema(env);
  const detectedD1 = detectD1Binding(env);
  const d1Ready = Boolean(detectedD1 && schema.d1Enabled && memoryStore.d1SchemaReady);
  const mode = payload.mode === 'replace' ? 'replace' : 'merge';
  const failures = [];

  let configRestored = false;
  if (payload.globalConfig && typeof payload.globalConfig === 'object') {
    await saveGlobalConfig(env, payload.globalConfig);
    if (d1Ready) {
      const keys = Object.keys(payload.globalConfig).filter(key => {
        const value = payload.globalConfig[key];
        return value !== '' && value !== null && value !== undefined;
      });
      const verification = await verifyConfigInD1(env, keys);
      if (verification.error || verification.missing.length) {
        failures.push('تنظیمات: ' + (verification.error || 'ذخیره نشد: ' + verification.missing.join(', ')));
      } else {
        configRestored = true;
      }
    } else {
      configRestored = true;
    }
  }

  let usersRestored = 0;
  let usersFailed = 0;
  if (Array.isArray(payload.users)) {
    let canReplace = true;
    if (mode === 'replace' && payload.users.length > 0) {
      if (d1Ready) {
        try {
          const current = await detectedD1.db.prepare('SELECT id FROM users').all();
          for (const r of (current?.results || [])) {
            await safeBind(detectedD1.db.prepare('DELETE FROM users WHERE id = ?'), r.id).run();
          }
          const check = await detectedD1.db.prepare('SELECT COUNT(*) as cnt FROM users').first();
          if (Number(check?.cnt || 0) > 0) throw new Error('ردیف‌های قبلی از D1 حذف نشدند');
        } catch (err) {
          canReplace = false;
          failures.push('حذف کاربران قبلی: ' + (err?.message || String(err)));
        }
      }
      if (canReplace) {
        memoryStore.users.clear();
        memoryStore.pendingUserFlush.clear();
      }
    }

    const incomingUsers = payload.users.slice(0, MAX_USERS_LIMIT);
    const now = Date.now();
    for (const u of incomingUsers) {
      if (!u || typeof u !== 'object') continue;
      const id = String(u.id || generateShortId('mili')).trim();
      const username = String(u.username || id).trim();
      const subKey = buildUserSubKey(u.subKey || username);
      if (memoryStore.users.size >= MAX_USERS_LIMIT && !memoryStore.users.has(id)) {
        usersFailed++;
        failures.push(`کاربر «${username}»: سقف ${MAX_USERS_LIMIT} کاربر تکمیل است`);
        continue;
      }
      const uuid = isValidUuid(u.uuid) ? String(u.uuid).trim().toLowerCase() : generateUuidV4();
      const subNodeCount = normalizeNodeLimit(u.subNodeCount);
      const status = String(u.status || 'active');
      const enabled = u.enabled !== false;
      const dataLimitGb = Math.max(0, Number(u.dataLimitGb) || 0);
      const usedBytes = Math.max(0, Number(u.usedBytes) || 0);
      const lifetimeBytes = Math.max(usedBytes, Number(u.lifetimeBytes) || 0);
      const requestCount = Math.max(0, Number(u.requestCount) || 0);
      const expireDays = Math.max(0, Number(u.expireDays) || 0);
      const expireAt = Math.max(0, Number(u.expireAt) || 0);
      const startOnFirstUse = u.startOnFirstUse !== false;
      const firstConnectedAt = Math.max(0, Number(u.firstConnectedAt) || 0);
      const ipLimit = Math.max(1, Number(u.ipLimit) || 50);
      const nodeScope = String(u.nodeScope || 'all');
      const preset = String(u.preset || 'iran-fast');
      const note = String(u.note || '');
      const config = normalizeEffectiveConfig(u.config || {});
      const createdAt = Number(u.createdAt || now);
      const userObj = {
        id, username, uuid, subNodeCount, status, enabled,
        dataLimitGb, usedBytes, lifetimeBytes, requestCount,
        expireDays, expireAt, startOnFirstUse, firstConnectedAt,
        ipLimit, nodeScope, preset, note,
        config, createdAt, updatedAt: now
      };

      if (!d1Ready) {
        // حالت بدون D1: فقط حافظهٔ همین ایزوله در دسترس است.
        memoryStore.users.set(id, userObj);
        usersRestored++;
        continue;
      }

      try {
        await safeBind(
          detectedD1.db.prepare(
            `INSERT INTO users (
              id, username, sub_key, uuid, sub_node_count, status, enabled,
              data_limit_gb, used_bytes, lifetime_bytes, request_count,
              expire_days, expire_at, start_on_first_use, ip_limit,
              node_scope, preset, config_json, note, first_connected_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              username = excluded.username,
              sub_key = excluded.sub_key,
              uuid = excluded.uuid,
              sub_node_count = excluded.sub_node_count,
              status = excluded.status,
              enabled = excluded.enabled,
              data_limit_gb = excluded.data_limit_gb,
              used_bytes = excluded.used_bytes,
              lifetime_bytes = excluded.lifetime_bytes,
              request_count = excluded.request_count,
              expire_days = excluded.expire_days,
              expire_at = excluded.expire_at,
              start_on_first_use = excluded.start_on_first_use,
              ip_limit = excluded.ip_limit,
              node_scope = excluded.node_scope,
              preset = excluded.preset,
              config_json = excluded.config_json,
              note = excluded.note,
              first_connected_at = excluded.first_connected_at,
              updated_at = excluded.updated_at`
          ),
          id, username, subKey, uuid, subNodeCount, status, enabled ? 1 : 0,
          dataLimitGb, usedBytes, lifetimeBytes, requestCount,
          expireDays, expireAt, startOnFirstUse ? 1 : 0, ipLimit,
          nodeScope, preset, JSON.stringify(config), note, firstConnectedAt,
          createdAt, now
        ).run();
        // تأیید واقعی نوشتن؛ قبلاً خطاها بی‌صدا رد می‌شدند و پیام «بازیابی شد»
        // حتی وقتی هیچ ردیفی در D1 ذخیره نشده بود نمایش داده می‌شد.
        const check = await detectedD1.db.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
        if (!check || !check.id) throw new Error('ردیف در D1 پیدا نشد');
        memoryStore.users.set(id, userObj);
        usersRestored++;
      } catch (err) {
        usersFailed++;
        failures.push(`کاربر «${username}»: ${err?.message || String(err)}`);
      }
    }
    memoryStore.lastUsersSyncAt = Date.now();
  }

  let telegramProxyRestored = false;
  if (payload.telegramProxy && typeof payload.telegramProxy === 'object' && payload.telegramProxy.secret) {
    if (d1Ready) {
      try {
        const tp = payload.telegramProxy;
        const now = Date.now();
        await safeBind(
          detectedD1.db.prepare(
            `INSERT OR REPLACE INTO telegram_proxy (
              id, name, secret, status, enabled, last_seen,
              traffic_total, req_total, req_today, req_date, created_at, updated_at
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ),
          String(tp.name || 'Telegram-Proxy'),
          String(tp.secret),
          String(tp.status || 'active'),
          tp.enabled ? 1 : 0,
          Number(tp.last_seen || tp.lastSeen || 0),
          Number(tp.traffic_total || tp.trafficBytes || 0),
          Number(tp.req_total || tp.requestsTotal || 0),
          Number(tp.req_today || tp.requestsToday || 0),
          String(tp.req_date || ''),
          Number(tp.created_at || now),
          now
        ).run();
        telegramProxyRestored = true;
      } catch (err) {
        failures.push('پروکسی تلگرام: ' + (err?.message || String(err)));
      }
    } else {
      failures.push('پروکسی تلگرام: D1 در دسترس نیست');
    }
  }

  await addAuditLog(
    env,
    'بازیابی بکاپ پنل',
    `${usersRestored} کاربر بازیابی شد${usersFailed ? ` · ${usersFailed} ناموفق` : ''} (${mode})`,
    clientIp
  );

  if (failures.length) {
    throw new Error('بازیابی کامل نشد — ' + failures.slice(0, 3).join(' | ') + (failures.length > 3 ? ' و ...' : ''));
  }

  return {
    success: true,
    mode,
    usersRestored,
    configRestored,
    telegramProxyRestored
  };
}
