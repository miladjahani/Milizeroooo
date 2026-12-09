// ============================================================================
// Admin sign-in screen.
//
// Full-page auth surface with its own visual language: split layout, soft
// aurora light, one clear primary action. It replaces the old docs-shell plus
// modal gate, so the page has exactly one job.
// ============================================================================

import { VERSION } from '../config/defaults.ts';
import { FAVICON_DATA_URI } from './icons.ts';
import { PWA_HEAD_TAGS } from './pwa.ts';

const I18N = {
  fa: {
    dir: 'rtl',
    htmlLang: 'fa',
    switchLang: 'English',
    theme: 'حالت روز',
    themeDark: 'حالت شب',
    kicker: 'مرکز کنترل',
    headline: 'ورود به فضای کاری',
    loginTitle: 'ورود مدیر',
    setupTitle: 'راه‌اندازی اولیه',
    loginSub: 'برای ادامه، رمز عبور مدیر را وارد کنید.',
    setupSub: 'برای اولین اجرا یک رمز عبور مدیر تعیین کنید.',
    asideTitle: 'همه‌چیز در یک لبه.',
    asideCopy: 'کاربران، اشتراک‌ها، کشور خروجی و وضعیت سرویس را از یک صفحه مدیریت کنید.',
    asidePoint1: 'مدیریت کاربران و سهمیهٔ مصرف',
    asidePoint2: 'ساب‌لینک آماده برای همهٔ کلاینت‌ها',
    asidePoint3: 'گزارش زندهٔ وضعیت نودها',
    password: 'رمز عبور مدیر',
    passwordPh: 'رمز عبور را وارد کنید',
    newPassword: 'رمز عبور جدید',
    confirmPassword: 'تکرار رمز عبور',
    loginBtn: 'ورود',
    setupBtn: 'ذخیره و شروع',
    working: 'در حال بررسی…',
    recovery: 'رمز عبور را فراموش کرده‌اید؟',
    setupDone: 'پنل آماده است',
    setupDoneHint: 'این شناسهٔ مدیریت شماست. برای بازیابی رمز آن را نگه دارید.',
    copyId: 'کپی شناسه',
    goPanel: 'ورود به پنل',
    idCopied: 'کپی شد',
    recoveryTitle: 'بازیابی رمز',
    recoveryHint: 'مسیر مدیریت را وارد کنید. داشتن این مسیر یعنی دسترسی مدیر.',
    uuidLabel: 'مسیر مدیریت',
    uuidPh: 'panel-xxxxxxxx',
    recoverBtn: 'بازیابی',
    back: 'بازگشت',
    errWrong: 'رمز عبور اشتباه است.',
    errMismatch: 'دو رمز یکسان نیستند.',
    errShort: 'رمز عبور باید حداقل ۴ نویسه باشد.',
    errNetwork: 'ارتباط برقرار نشد. دوباره تلاش کنید.',
    errUuid: 'مسیر مدیریت معتبر نیست.',
    errFill: 'همهٔ فیلدها را پر کنید.',
    storage: 'دیتابیس D1 به ورکر متصل نیست. رمز و کاربران با هر ری‌استارت پاک می‌شوند. در کلادفلر یک D1 با نام DB متصل کنید.'
  },
  en: {
    dir: 'ltr',
    htmlLang: 'en',
    switchLang: 'فارسی',
    theme: 'Light mode',
    themeDark: 'Dark mode',
    kicker: 'Control center',
    headline: 'Sign in to your workspace',
    loginTitle: 'Admin sign in',
    setupTitle: 'First run setup',
    loginSub: 'Enter the admin password to continue.',
    setupSub: 'Set an admin password for this deployment.',
    asideTitle: 'Everything at one edge.',
    asideCopy: 'Manage users, subscriptions, egress country and service health from one place.',
    asidePoint1: 'Users and usage limits',
    asidePoint2: 'Ready-made subscription links',
    asidePoint3: 'Live node health',
    password: 'Admin password',
    passwordPh: 'Enter your password',
    newPassword: 'New password',
    confirmPassword: 'Confirm password',
    loginBtn: 'Sign in',
    setupBtn: 'Save and start',
    working: 'Checking…',
    recovery: 'Forgot the password?',
    setupDone: 'Panel is ready',
    setupDoneHint: 'This is your admin path. Keep it to recover the password later.',
    copyId: 'Copy path',
    goPanel: 'Open panel',
    idCopied: 'Copied',
    recoveryTitle: 'Recover password',
    recoveryHint: 'Enter the admin path. Owning this path proves admin access.',
    uuidLabel: 'Admin path',
    uuidPh: 'panel-xxxxxxxx',
    recoverBtn: 'Recover',
    back: 'Back',
    errWrong: 'Incorrect password.',
    errMismatch: 'Passwords do not match.',
    errShort: 'Password must be at least 4 characters.',
    errNetwork: 'Could not reach the server. Try again.',
    errUuid: 'Invalid admin path.',
    errFill: 'Fill in every field.',
    storage: 'The D1 database is not bound. Password and users are lost on restart. Bind a D1 database named DB in Cloudflare.'
  }
};

const LOGIN_CSS = `
:root{
  color-scheme:dark;
  --ink:#070b11; --panel:#0f1622; --panel-2:#131c2a;
  --line:rgba(148,180,255,.14); --line-2:rgba(148,180,255,.3);
  --text:#e8eefb; --muted:#94a5c0;
  --mint:#7cf0c8; --sky:#6aa9ff; --amber:#ffd479; --rose:#ff8f9e;
  --radius:26px; --radius-sm:16px;
  --font:"Vazirmatn","Segoe UI",Tahoma,system-ui,sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  --shadow:0 30px 80px rgba(0,0,0,.55);
}
body.light{
  color-scheme:light;
  --ink:#f3f6fb; --panel:#ffffff; --panel-2:#f7f9fd;
  --line:rgba(16,42,80,.12); --line-2:rgba(16,42,80,.26);
  --text:#0c1826; --muted:#5b6b84;
  --mint:#0f766e; --sky:#1d4ed8; --amber:#a16207; --rose:#be123c;
  --shadow:0 24px 60px rgba(16,42,80,.12);
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{
  font-family:var(--font);background:var(--ink);color:var(--text);
  line-height:1.8;-webkit-font-smoothing:antialiased;
  min-height:100vh;display:flex;align-items:center;justify-content:center;
  padding:clamp(14px,3vw,40px);
  transition:background .3s ease,color .3s ease;
}
body::before{
  content:"";position:fixed;inset:0;z-index:-2;pointer-events:none;
  background:
    radial-gradient(680px 420px at 12% -6%, rgba(124,240,200,.16), transparent 62%),
    radial-gradient(620px 380px at 92% 6%, rgba(106,169,255,.16), transparent 60%),
    radial-gradient(700px 500px at 50% 120%, rgba(255,212,121,.07), transparent 65%),
    var(--ink);
}
body::after{
  content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;opacity:.35;
  background-image:linear-gradient(var(--line) 1px,transparent 1px),linear-gradient(90deg,var(--line) 1px,transparent 1px);
  background-size:64px 64px;
  mask-image:radial-gradient(circle at 50% 20%,#000,transparent 72%);
}
.shell{
  width:min(1020px,100%);display:grid;grid-template-columns:1.05fr .95fr;
  gap:0;border:1px solid var(--line);border-radius:var(--radius);
  background:color-mix(in srgb,var(--panel) 92%,transparent);
  box-shadow:var(--shadow);overflow:hidden;backdrop-filter:blur(18px);
  animation:rise .5s cubic-bezier(.16,1,.3,1);
}
@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
.aside{
  padding:clamp(22px,3.4vw,42px);position:relative;
  display:flex;flex-direction:column;gap:26px;justify-content:space-between;
  background:
    radial-gradient(420px 300px at 100% 0%, rgba(106,169,255,.18), transparent 65%),
    linear-gradient(160deg, var(--panel-2), color-mix(in srgb,var(--panel) 60%,transparent));
  border-inline-end:1px solid var(--line);
}
/* direct mode keeps the same split layout; only the copy changes */
.brand{display:flex;align-items:center;gap:12px}
.mark{
  width:44px;height:44px;border-radius:14px;display:grid;place-items:center;flex:none;
  background:linear-gradient(150deg,var(--mint),var(--sky));color:#04140f;
  font-family:var(--mono);font-weight:900;font-size:.85rem;letter-spacing:.04em;
}
.brand b{display:block;font-size:1rem;letter-spacing:-.02em}
.brand small{display:block;color:var(--muted);font-size:.72rem;margin-top:-2px}
.aside h2{
  margin:0;font-size:clamp(1.6rem,3.1vw,2.35rem);line-height:1.2;letter-spacing:-.045em;
}
.aside h2 em{
  font-style:normal;background:linear-gradient(100deg,var(--mint),var(--sky));
  -webkit-background-clip:text;background-clip:text;color:transparent;
}
.aside p{margin:10px 0 0;color:var(--muted);font-size:.88rem;max-width:34ch}
.points{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.points li{display:flex;align-items:center;gap:10px;font-size:.82rem;color:var(--muted)}
.points svg{width:18px;height:18px;flex:none;color:var(--mint)}
.aside-foot{display:flex;gap:8px;flex-wrap:wrap;font-family:var(--mono);font-size:.64rem;color:var(--muted)}
.chip{border:1px solid var(--line);border-radius:999px;padding:5px 10px}
.card{padding:clamp(22px,3.2vw,38px);display:flex;flex-direction:column;gap:6px;min-width:0}
.card-top{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}
.eyebrow{
  font-family:var(--mono);font-size:.66rem;letter-spacing:.18em;text-transform:uppercase;color:var(--muted);
}
.tools{display:flex;gap:6px}
.tool{
  border:1px solid var(--line);background:transparent;color:var(--muted);
  border-radius:999px;padding:6px 11px;font:inherit;font-size:.7rem;cursor:pointer;
  transition:color .2s,border-color .2s,background .2s;
}
.tool:hover{color:var(--mint);border-color:var(--line-2);background:color-mix(in srgb,var(--mint) 8%,transparent)}
h1{margin:0;font-size:clamp(1.35rem,2.6vw,1.75rem);letter-spacing:-.03em}
.sub{margin:6px 0 18px;color:var(--muted);font-size:.82rem}
.warn{
  border:1px solid color-mix(in srgb,var(--amber) 45%,transparent);
  background:color-mix(in srgb,var(--amber) 10%,transparent);
  color:color-mix(in srgb,var(--amber) 85%,var(--text));
  border-radius:14px;padding:11px 13px;font-size:.74rem;margin-bottom:14px;
}
.err{
  display:none;border:1px solid color-mix(in srgb,var(--rose) 50%,transparent);
  background:color-mix(in srgb,var(--rose) 12%,transparent);color:var(--rose);
  border-radius:12px;padding:10px 12px;font-size:.76rem;margin-bottom:12px;
}
.field{margin-bottom:12px}
.field label{display:block;font-size:.74rem;color:var(--muted);margin-bottom:6px}
.wrap-input{position:relative;display:flex;align-items:center}
.wrap-input svg{position:absolute;inset-inline-start:13px;width:17px;height:17px;min-width:17px;color:var(--muted);opacity:.85;pointer-events:none}
.field input{
  width:100%;padding:13px 14px;padding-inline-start:40px;border-radius:14px;
  border:1px solid var(--line);background:var(--panel-2);color:var(--text);
  font:inherit;font-size:.9rem;outline:none;
  transition:border-color .2s,box-shadow .2s,background .2s;
}
.field input::placeholder{color:color-mix(in srgb,var(--muted) 75%,transparent)}
.field input:focus{
  border-color:var(--mint);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--mint) 20%,transparent);
}
.cta{
  width:100%;margin-top:8px;padding:13px 16px;border:0;border-radius:14px;
  background:linear-gradient(100deg,var(--mint),var(--sky));color:#04140f;
  font:inherit;font-size:.9rem;font-weight:800;cursor:pointer;
  transition:transform .16s ease,filter .16s ease,opacity .16s;
}
.cta:hover{filter:brightness(1.05);transform:translateY(-1px)}
.cta:active{transform:none}
.cta:disabled{opacity:.6;cursor:not-allowed;transform:none}
.ghost{
  align-self:flex-start;margin-top:12px;border:0;background:none;padding:0;
  color:var(--sky);font:inherit;font-size:.76rem;cursor:pointer;
}
.ghost:hover{text-decoration:underline}
.mono-id{
  font-family:var(--mono);font-size:.78rem;padding:11px 13px;border-radius:12px;
  border:1px dashed var(--line-2);background:var(--panel-2);color:var(--text);
  word-break:break-all;
}
.hidden{display:none!important}
.foot{
  margin-top:18px;padding-top:12px;border-top:1px solid var(--line);
  color:var(--muted);font-size:.68rem;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;
}
@media (max-width:860px){
  .shell{grid-template-columns:1fr;width:min(520px,100%)}
  .aside{border-inline-end:0;border-bottom:1px solid var(--line);padding:20px}
  .aside h2{font-size:1.35rem}
  .points,.aside-foot{display:none}
  .aside p{margin-top:6px}
}
@media (prefers-reduced-motion:reduce){.shell{animation:none}*{transition:none!important}}
`;

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as MiliRecord
  )[char]);
}

export interface LoginOptions {
  initialized?: boolean;
  storageWarning?: boolean;
  directGate?: boolean;
  recover?: boolean;
}

const LOCK_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';
const KEY_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="14" r="3.2"/><path d="M10.5 11.5 19 3m-3 3 2 2m-4 0 2 2"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

export function renderLoginPage(host = '', options: LoginOptions = {}): string {
  const initialized = options.initialized !== false;
  const directGate = options.directGate === true;
  const recover = options.recover === true;
  const storageWarning = options.storageWarning === true;
  const hostLabel = esc(String(host || 'localhost').trim() || 'localhost');

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#070b11">
<title>${initialized ? 'ورود مدیر' : 'راه‌اندازی اولیه'} — ${hostLabel}</title>
<link rel="icon" href="${FAVICON_DATA_URI}">
${PWA_HEAD_TAGS}
<style>${LOGIN_CSS}</style>
</head>
<body class="${directGate ? 'direct' : ''}">
<main class="shell">
  <aside class="aside">
    <div class="brand">
      <span class="mark">ML</span>
      <span><b>mili</b><small>control center</small></span>
    </div>
    <div>
      <h2 id="asideTitle">همه‌چیز در <em>یک لبه.</em></h2>
      <p id="asideCopy">کاربران، اشتراک‌ها، کشور خروجی و وضعیت سرویس را از یک صفحه مدیریت کنید.</p>
    </div>
    <ul class="points">
      <li>${CHECK_SVG}<span data-point="1">مدیریت کاربران و سهمیهٔ مصرف</span></li>
      <li>${CHECK_SVG}<span data-point="2">ساب‌لینک آماده برای همهٔ کلاینت‌ها</span></li>
      <li>${CHECK_SVG}<span data-point="3">گزارش زندهٔ وضعیت نودها</span></li>
    </ul>
    <div class="aside-foot">
      <span class="chip">edge · ${hostLabel}</span>
      <span class="chip">v${esc(VERSION)}</span>
    </div>
  </aside>

  <section class="card">
    <div class="card-top">
      <span class="eyebrow" id="kicker">مرکز کنترل</span>
      <div class="tools">
        <button class="tool" type="button" id="langBtn">English</button>
        <button class="tool" type="button" id="themeBtn">حالت روز</button>
      </div>
    </div>

    <h1 id="formTitle"></h1>
    <p class="sub" id="formSub"></p>

    <div class="warn ${storageWarning ? '' : 'hidden'}" id="storageWarn">${I18N.fa.storage}</div>
    <div class="err" id="errBox" role="alert"></div>

    <form id="loginForm" class="${initialized ? '' : 'hidden'}" novalidate>
      <div class="field">
        <label for="pwdInput" id="lblPassword"></label>
        <div class="wrap-input">${LOCK_SVG}<input type="password" id="pwdInput" autocomplete="current-password" dir="ltr" required></div>
      </div>
      <button type="submit" class="cta" id="loginBtn"></button>
      <button type="button" class="ghost" id="recoverLink"></button>
    </form>

    <form id="setupForm" class="${initialized ? 'hidden' : ''}" novalidate>
      <div class="field">
        <label for="newPwd" id="lblNewPassword"></label>
        <div class="wrap-input">${KEY_SVG}<input type="password" id="newPwd" autocomplete="new-password" dir="ltr" required></div>
      </div>
      <div class="field">
        <label for="confirmPwd" id="lblConfirmPassword"></label>
        <div class="wrap-input">${KEY_SVG}<input type="password" id="confirmPwd" autocomplete="new-password" dir="ltr" required></div>
      </div>
      <button type="submit" class="cta" id="setupBtn"></button>
    </form>

    <div id="doneCard" class="hidden">
      <div class="field">
        <label id="lblDone"></label>
        <div class="mono-id" id="doneId" dir="ltr"></div>
      </div>
      <button type="button" class="cta" id="goPanelBtn"></button>
      <button type="button" class="ghost" id="copyIdBtn"></button>
    </div>

    <form id="recoverForm" class="hidden" novalidate>
      <p class="sub" id="recoverHint"></p>
      <div class="field">
        <label for="recoverUuid" id="lblUuid"></label>
        <div class="wrap-input">${KEY_SVG}<input type="text" id="recoverUuid" dir="ltr" autocomplete="off"></div>
      </div>
      <div class="field">
        <label for="recoverPwd" id="lblRecoverPassword"></label>
        <div class="wrap-input">${LOCK_SVG}<input type="password" id="recoverPwd" dir="ltr" autocomplete="new-password"></div>
      </div>
      <button type="submit" class="cta" id="recoverBtn"></button>
      <button type="button" class="ghost" id="backLink"></button>
    </form>

    <div class="foot">
      <span>${esc(hostLabel)}</span>
      <span>v${esc(VERSION)}</span>
    </div>
  </section>
</main>

<script>
  var I18N = ${JSON.stringify(I18N).replace(/</g, '\\u003c')};
  var INITIALIZED = ${initialized ? 'true' : 'false'};
  var DIRECT_GATE = ${directGate ? 'true' : 'false'};
  var RECOVER_ON_LOAD = ${recover ? 'true' : 'false'};
  var STORAGE_WARNING = ${storageWarning ? 'true' : 'false'};
  var state = {
    lang: localStorage.getItem('mili_lang') === 'en' ? 'en' : 'fa',
    theme: localStorage.getItem('mili_theme') === 'light' ? 'light' : 'dark'
  };

  function t(key) { return (I18N[state.lang] || I18N.fa)[key] || key; }
  function byId(id) { return document.getElementById(id); }

  function apply() {
    var dict = I18N[state.lang] || I18N.fa;
    document.documentElement.lang = dict.htmlLang;
    document.documentElement.dir = dict.dir;
    byId('langBtn').textContent = dict.switchLang;
    byId('themeBtn').textContent = state.theme === 'light' ? dict.themeDark : dict.theme;
    byId('kicker').textContent = dict.kicker;
    byId('asideTitle').innerHTML = dict.asideTitle;
    byId('asideCopy').textContent = dict.asideCopy;
    byId('formTitle').textContent = INITIALIZED ? dict.loginTitle : dict.setupTitle;
    byId('formSub').textContent = INITIALIZED ? dict.loginSub : dict.setupSub;
    byId('lblPassword').textContent = dict.password;
    byId('pwdInput').placeholder = dict.passwordPh;
    byId('loginBtn').textContent = dict.loginBtn;
    byId('recoverLink').textContent = dict.recovery;
    byId('lblNewPassword').textContent = dict.newPassword;
    byId('lblConfirmPassword').textContent = dict.confirmPassword;
    byId('setupBtn').textContent = dict.setupBtn;
    byId('lblDone').textContent = dict.setupDone + ' — ' + dict.setupDoneHint;
    byId('copyIdBtn').textContent = dict.copyId;
    byId('goPanelBtn').textContent = dict.goPanel;
    byId('recoverHint').textContent = dict.recoveryHint;
    byId('lblUuid').textContent = dict.uuidLabel;
    byId('recoverUuid').placeholder = dict.uuidPh;
    byId('lblRecoverPassword').textContent = dict.newPassword;
    byId('recoverBtn').textContent = dict.recoverBtn;
    byId('backLink').textContent = dict.back;
    byId('storageWarn').textContent = dict.storage;
    byId('storageWarn').classList.toggle('hidden', !STORAGE_WARNING);
    var points = document.querySelectorAll('[data-point]');
    points.forEach(function (el) { el.textContent = dict['asidePoint' + el.getAttribute('data-point')]; });
    document.body.classList.toggle('light', state.theme === 'light');
  }

  function showErr(message) {
    var box = byId('errBox');
    box.textContent = message;
    box.style.display = 'block';
  }
  function clearErr() { byId('errBox').style.display = 'none'; }

  function showLogin() {
    clearErr();
    byId('recoverForm').classList.add('hidden');
    byId('doneCard').classList.add('hidden');
    byId('loginForm').classList.toggle('hidden', !INITIALIZED);
    byId('setupForm').classList.toggle('hidden', INITIALIZED);
    byId('formTitle').textContent = t(INITIALIZED ? 'loginTitle' : 'setupTitle');
    byId('formSub').textContent = t(INITIALIZED ? 'loginSub' : 'setupSub');
  }

  function showRecover() {
    clearErr();
    byId('loginForm').classList.add('hidden');
    byId('setupForm').classList.add('hidden');
    byId('doneCard').classList.add('hidden');
    byId('recoverForm').classList.remove('hidden');
    byId('formTitle').textContent = t('recoveryTitle');
    byId('formSub').textContent = t('recoveryHint');
  }

  async function postJson(url, payload) {
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    var data = await res.json().catch(function () { return { success: false }; });
    return { ok: res.ok, data: data };
  }

  function busy(button, on) {
    button.disabled = on;
    if (on) {
      button.dataset.label = button.textContent;
      button.textContent = t('working');
    } else if (button.dataset.label) {
      button.textContent = button.dataset.label;
    }
  }

  byId('loginForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    clearErr();
    var pwd = byId('pwdInput').value.trim();
    if (!pwd) { showErr(t('errFill')); return; }
    var button = byId('loginBtn');
    busy(button, true);
    try {
      var result = await postJson('/api/admin/login', { password: pwd });
      if (result.data && result.data.success) {
        window.location.href = result.data.redirect || '/';
        return;
      }
      showErr((result.data && result.data.message) || t('errWrong'));
    } catch (err) {
      showErr(t('errNetwork'));
    }
    busy(button, false);
  });

  byId('setupForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    clearErr();
    var first = byId('newPwd').value.trim();
    var second = byId('confirmPwd').value.trim();
    if (first.length < 4) { showErr(t('errShort')); return; }
    if (first !== second) { showErr(t('errMismatch')); return; }
    var button = byId('setupBtn');
    busy(button, true);
    try {
      var result = await postJson('/api/admin/setup-password', { password: first });
      if (result.data && result.data.success) {
        INITIALIZED = true;
        byId('setupForm').classList.add('hidden');
        byId('loginForm').classList.add('hidden');
        byId('recoverForm').classList.add('hidden');
        byId('doneId').textContent = result.data.adminId || '';
        var done = byId('doneCard');
        done.classList.remove('hidden');
        done.setAttribute('data-redirect', result.data.redirect || '/');
        byId('formTitle').textContent = t('setupDone');
        byId('formSub').textContent = t('setupDoneHint');
        busy(button, false);
        return;
      }
      showErr((result.data && result.data.message) || t('errNetwork'));
    } catch (err) {
      showErr(t('errNetwork'));
    }
    busy(button, false);
  });

  byId('recoverForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    clearErr();
    var adminPath = byId('recoverUuid').value.trim();
    var pwd = byId('recoverPwd').value.trim();
    if (!adminPath || pwd.length < 4) { showErr(t('errFill')); return; }
    var button = byId('recoverBtn');
    busy(button, true);
    try {
      var result = await postJson('/api/admin/reset-password', { adminId: adminPath, password: pwd });
      if (result.data && result.data.success) {
        window.location.href = result.data.redirect || '/';
        return;
      }
      showErr((result.data && result.data.message) || t('errUuid'));
    } catch (err) {
      showErr(t('errNetwork'));
    }
    busy(button, false);
  });

  byId('recoverLink').addEventListener('click', showRecover);
  byId('backLink').addEventListener('click', showLogin);
  byId('goPanelBtn').addEventListener('click', function () {
    window.location.href = byId('doneCard').getAttribute('data-redirect') || '/';
  });
  byId('copyIdBtn').addEventListener('click', function () {
    var text = byId('doneId').textContent || '';
    if (!text) return;
    var button = this;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { button.textContent = t('idCopied'); }).catch(function () {});
    }
  });
  byId('langBtn').addEventListener('click', function () {
    state.lang = state.lang === 'en' ? 'fa' : 'en';
    localStorage.setItem('mili_lang', state.lang);
    apply();
  });
  byId('themeBtn').addEventListener('click', function () {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    localStorage.setItem('mili_theme', state.theme);
    apply();
  });

  apply();
  if (!INITIALIZED) byId('newPwd').focus();
  else byId('pwdInput').focus();
  if (RECOVER_ON_LOAD) showRecover();
</script>
</body>
</html>`;
}
