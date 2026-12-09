// ============================================================================
// Public subscription status page.
//
// One column, one job: show the account state and hand over the four
// subscription links. The layout is a soft "ledger" card with a usage ring,
// metric chips and copy buttons; no admin surface is referenced.
// ============================================================================

import { BRAND_UPPER } from '../config/defaults.ts';
import { FAVICON_DATA_URI, icon } from './icons.ts';
import { formatBytes, escapeHtml } from '../core/utils.ts';

const STATUS_CSS = `
:root{
  color-scheme:light dark;
  --ink:#070b11; --card:#0f1622; --card-2:#132030;
  --line:rgba(148,180,255,.14); --line-2:rgba(148,180,255,.3);
  --text:#e8eefb; --muted:#93a5c0;
  --mint:#7cf0c8; --sky:#6aa9ff; --amber:#ffd479; --rose:#ff8f9e;
  --radius:24px; --font:"Vazirmatn","Segoe UI",Tahoma,system-ui,sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  --shadow:0 24px 60px rgba(0,0,0,.45);
}
@media (prefers-color-scheme:light){
  :root{
    --ink:#f2f6fb; --card:#ffffff; --card-2:#f6f9fd;
    --line:rgba(16,42,80,.12); --line-2:rgba(16,42,80,.24);
    --text:#0c1826; --muted:#5b6b84;
    --mint:#0f766e; --sky:#1d4ed8; --amber:#a16207; --rose:#be123c;
    --shadow:0 20px 50px rgba(16,42,80,.1);
  }
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{
  min-height:100vh;padding:clamp(14px,3vw,34px) 14px 40px;
  font-family:var(--font);color:var(--text);line-height:1.85;
  background:
    radial-gradient(700px 420px at 88% -10%, rgba(124,240,200,.16), transparent 62%),
    radial-gradient(600px 380px at 6% 4%, rgba(106,169,255,.14), transparent 60%),
    var(--ink);
  -webkit-font-smoothing:antialiased;
}
.wrap{width:min(760px,100%);margin:0 auto;display:grid;gap:14px}
.card{
  border:1px solid var(--line);border-radius:var(--radius);background:var(--card);
  box-shadow:var(--shadow);padding:clamp(18px,3vw,28px);
}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px}
.mark{
  width:38px;height:38px;border-radius:12px;display:grid;place-items:center;flex:none;
  background:linear-gradient(150deg,var(--mint),var(--sky));color:#04140f;
  font-family:var(--mono);font-weight:900;font-size:.72rem;
}
.brand b{display:block;font-size:.86rem;letter-spacing:.02em}
.brand small{display:block;color:var(--muted);font-size:.66rem;margin-top:-3px}
.pill{
  display:inline-flex;align-items:center;gap:7px;border-radius:999px;padding:6px 11px;
  font-size:.7rem;border:1px solid color-mix(in srgb,var(--mint) 40%,transparent);
  background:color-mix(in srgb,var(--mint) 10%,transparent);color:var(--mint);
}
.pill::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.pill.off{border-color:color-mix(in srgb,var(--rose) 45%,transparent);background:color-mix(in srgb,var(--rose) 10%,transparent);color:var(--rose)}
.hero{display:grid;grid-template-columns:auto minmax(0,1fr);gap:clamp(16px,3vw,26px);align-items:center;margin-top:16px}
.ring{position:relative;width:132px;height:132px;flex:none}
.ring svg{transform:rotate(-90deg)}
.ring .track{stroke:color-mix(in srgb,var(--mint) 16%,transparent)}
.ring .bar{stroke:url(#g1);stroke-linecap:round;transition:stroke-dashoffset .6s ease}
.ring-label{position:absolute;inset:0;display:grid;place-items:center;text-align:center}
.ring-label b{display:block;font-size:1.22rem;font-family:var(--mono);letter-spacing:-.02em}
.ring-label small{display:block;color:var(--muted);font-size:.62rem;margin-top:-2px}
h1{margin:0;font-size:clamp(1.25rem,3.4vw,1.7rem);letter-spacing:-.035em}
.hello{color:var(--muted);font-size:.78rem;margin:2px 0 0}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.chip{
  border:1px solid var(--line);border-radius:12px;padding:7px 11px;
  font-size:.7rem;color:var(--muted);background:var(--card-2);
}
.chip b{color:var(--text);font-family:var(--mono);font-size:.74rem}
.section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
.section-head h2{display:flex;align-items:center;gap:8px;margin:0;font-size:.94rem}
.section-head h2 svg{width:18px;height:18px;color:var(--mint)}
.section-head small{color:var(--muted);font-size:.68rem}
.links{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.link{
  border:1px solid var(--line);border-radius:18px;padding:15px;background:var(--card-2);
  display:flex;flex-direction:column;gap:9px;min-width:0;
}
.link-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.link-icon{
  width:30px;height:30px;border-radius:9px;display:grid;place-items:center;
  background:color-mix(in srgb,var(--mint) 12%,transparent);color:var(--mint);
}
.link-icon svg{width:16px;height:16px}
.badge{
  font-family:var(--mono);font-size:.56rem;letter-spacing:.08em;color:var(--muted);
  border:1px solid var(--line);border-radius:6px;padding:3px 6px;
}
.link h3{margin:0;font-size:.84rem}
.link p{margin:0;color:var(--muted);font-size:.7rem;min-height:2.6em}
.actions{display:flex;gap:6px;margin-top:auto}
.btn{
  flex:1;border:1px solid var(--line-2);border-radius:11px;padding:8px 10px;
  font:inherit;font-size:.72rem;text-align:center;cursor:pointer;background:transparent;
  color:var(--text);transition:.18s;text-decoration:none;
}
.btn:hover{border-color:var(--mint);color:var(--mint)}
.btn.primary{
  background:linear-gradient(100deg,var(--mint),var(--sky));color:#04140f;border:0;font-weight:800;
}
.btn.primary:hover{filter:brightness(1.05);color:#04140f}
.steps{list-style:none;margin:0;padding:0;display:grid;gap:9px;counter-reset:s}
.steps li{
  display:flex;gap:10px;align-items:flex-start;font-size:.76rem;color:var(--muted);
  counter-increment:s;
}
.steps li::before{
  content:counter(s);flex:none;width:20px;height:20px;border-radius:50%;
  display:grid;place-items:center;font-family:var(--mono);font-size:.62rem;
  border:1px solid var(--line-2);color:var(--mint);background:var(--card-2);
}
.foot{
  display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;
  color:var(--muted);font-size:.66rem;padding:2px 4px 0;
}
.toast{
  position:fixed;inset-inline:0;bottom:18px;margin:auto;width:max-content;max-width:90%;
  background:var(--text);color:var(--card);border-radius:999px;padding:8px 16px;
  font-size:.74rem;opacity:0;transform:translateY(8px);pointer-events:none;transition:.2s;
}
.toast.on{opacity:1;transform:none}
@media (max-width:640px){
  .hero{grid-template-columns:1fr;justify-items:center;text-align:center}
  .chips{justify-content:center}
  .links{grid-template-columns:1fr}
}
`;

interface ShareLink {
  title: string;
  badge: string;
  icon: string;
  desc: string;
  url: string;
}

export function renderUserStatusPageHtml(user: MiliUser, nodes: MiliNode[] = [], originUrl = ''): string {
  const urlObj = new URL(originUrl || 'https://localhost');
  const baseUrl = `${urlObj.protocol}//${urlObj.host}`;
  const token = user.subKey || user.username || user.id || '';
  const baseSubUrl = `${baseUrl}/sub/${encodeURIComponent(token)}`;

  const usedBytes = Number(user.usedBytes || 0);
  const limitGb = Number(user.dataLimitGb || 0);
  const limitBytes = limitGb > 0 ? limitGb * 1073741824 : 0;
  const usedPercent = limitBytes > 0 ? Math.min(100, Math.round((usedBytes / limitBytes) * 100)) : 0;
  const ringPercent = limitBytes > 0 ? usedPercent : 0;

  const usageLabel = limitGb > 0
    ? `${formatBytes(usedBytes)} / ${limitGb} GB`
    : formatBytes(usedBytes);

  let expireLabel = 'بدون انقضا';
  if (Number(user.expireAt) > 0) {
    const days = Math.ceil((Number(user.expireAt) - Date.now()) / 86400000);
    expireLabel = days > 0 ? `${days} روز دیگر` : 'منقضی شده';
  } else if (user.startOnFirstUse && Number(user.expireDays) > 0) {
    expireLabel = `${user.expireDays} روز از اولین اتصال`;
  }

  const statusLabel = !user.enabled
    ? 'غیرفعال'
    : (user.startOnFirstUse && !user.firstConnectedAt ? 'شروع با اولین اتصال' : 'فعال');

  const links: ShareLink[] = [
    { title: 'ساب‌لینک معمولی', badge: 'BASE64', icon: 'link', desc: 'برای v2rayNG، NekoBox، Shadowrocket و بیشتر کلاینت‌ها', url: baseSubUrl },
    { title: 'Clash / Mihomo', badge: 'YAML', icon: 'layers', desc: 'پروفایل کامل Clash Meta، Mihomo و Stash', url: `${baseSubUrl}?target=clash` },
    { title: 'Sing-box', badge: 'JSON', icon: 'api', desc: 'خروجی JSON برای sing-box، Hiddify و NekoBox', url: `${baseSubUrl}?target=singbox` },
    { title: 'لینک‌های خام', badge: 'RAW', icon: 'terminal', desc: 'متن سادهٔ کانفیگ‌ها برای ورود دستی', url: `${baseSubUrl}?target=raw` }
  ];

  const safeName = escapeHtml(user.username || 'کاربر');
  const circumference = 2 * Math.PI * 54;
  const dashOffset = circumference - (circumference * ringPercent) / 100;

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="referrer" content="no-referrer">
<title>وضعیت اشتراک ${safeName} — ${escapeHtml(BRAND_UPPER)}</title>
<link rel="icon" href="${FAVICON_DATA_URI}">
<style>${STATUS_CSS}</style>
</head>
<body>
<div class="wrap">
  <section class="card">
    <div class="top">
      <div class="brand">
        <span class="mark">ML</span>
        <span><b>${escapeHtml(BRAND_UPPER)}</b><small>وضعیت اشتراک</small></span>
      </div>
      <span class="pill ${user.enabled ? '' : 'off'}">${statusLabel}</span>
    </div>

    <div class="hero">
      <div class="ring" role="img" aria-label="مصرف ${usedPercent} درصد">
        <svg width="132" height="132" viewBox="0 0 120 120">
          <defs>
            <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#7cf0c8"/>
              <stop offset="100%" stop-color="#6aa9ff"/>
            </linearGradient>
          </defs>
          <circle class="track" cx="60" cy="60" r="54" fill="none" stroke-width="9"/>
          <circle class="bar" cx="60" cy="60" r="54" fill="none" stroke-width="9"
            stroke-dasharray="${circumference.toFixed(1)}"
            stroke-dashoffset="${dashOffset.toFixed(1)}"/>
        </svg>
        <div class="ring-label">
          <b>${limitBytes > 0 ? `${usedPercent}%` : '∞'}</b>
          <small>${limitBytes > 0 ? 'مصرف' : 'نامحدود'}</small>
        </div>
      </div>
      <div>
        <h1>${safeName}</h1>
        <p class="hello">${nodes.length} نود آماده در اشتراک شما</p>
        <div class="chips">
          <span class="chip">مصرف <b>${escapeHtml(formatBytes(usedBytes))}</b></span>
          <span class="chip">سقف <b>${limitGb > 0 ? limitGb + ' GB' : 'نامحدود'}</b></span>
          <span class="chip">انقضا <b>${escapeHtml(expireLabel)}</b></span>
        </div>
        <p class="hello" style="margin-top:8px">${escapeHtml(usageLabel)}</p>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="section-head">
      <h2>${icon('link')}لینک‌های اشتراک</h2>
      <small>هر لینک یک خروجی مستقل است</small>
    </div>
    <div class="links">
      ${links.map(link => `
      <article class="link">
        <div class="link-top">
          <span class="link-icon">${icon(link.icon)}</span>
          <span class="badge">${link.badge}</span>
        </div>
        <h3>${escapeHtml(link.title)}</h3>
        <p>${escapeHtml(link.desc)}</p>
        <div class="actions">
          <a class="btn primary" href="${escapeHtml(link.url)}">افزودن</a>
          <button class="btn" type="button" data-copy="${escapeHtml(link.url)}">کپی</button>
        </div>
      </article>`).join('')}
    </div>
  </section>

  <section class="card">
    <div class="section-head">
      <h2>${icon('api')}در سه قدم</h2>
      <small>راهنمای کوتاه</small>
    </div>
    <ol class="steps">
      <li>لینک مناسب کلاینت خود را کپی کنید.</li>
      <li>در کلاینت، گزینهٔ افزودن از کلیپ‌بورد یا Import from URL را انتخاب کنید.</li>
      <li>پروفایل را به‌روزرسانی کنید تا نودها تازه شوند.</li>
    </ol>
  </section>

  <section class="card">
    <div class="section-head">
      <h2>${icon('database')}داده‌های من</h2>
      <small>فایل خوانا و قابل نگهداری</small>
    </div>
    <p class="hello" style="margin:0 0 12px">یک نسخهٔ کامل از اطلاعات حساب و تنظیمات خودتان را دانلود کنید.</p>
    <button class="btn primary" type="button" style="width:max-content;padding:9px 14px" onclick="downloadUserBackup()">دانلود بکاپ اطلاعات من</button>
  </section>

  <div class="foot">
    <span>${escapeHtml(baseUrl.replace(/^https?:\/\//, ''))}</span>
    <span>noindex · nofollow</span>
  </div>
</div>
<div class="toast" id="toast">کپی شد</div>
<script>
  document.querySelectorAll('[data-copy]').forEach(function (button) {
    button.addEventListener('click', function () {
      var value = button.getAttribute('data-copy') || '';
      var done = function () {
        var toast = document.getElementById('toast');
        toast.classList.add('on');
        setTimeout(function () { toast.classList.remove('on'); }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(done).catch(done);
      } else {
        done();
      }
    });
  });

  // دانلود بکاپ حساب: پیوند با نشانهٔ data-direct-download ساخته می‌شود تا
  // شنوندهٔ کلیک سراسری آن را دوباره نگیرد و حلقهٔ کلیک رخ ندهد.
  function downloadUserBackup() {
    var a = document.createElement('a');
    a.href = location.origin + '/api/status/' + encodeURIComponent(${JSON.stringify(token)}) + '/backup?backup=1';
    a.setAttribute('download', 'miliconfig-backup.json');
    a.setAttribute('data-direct-download', '1');
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  window.downloadUserBackup = downloadUserBackup;

  document.addEventListener('click', function (event) {
    var downloadLink = event.target && event.target.closest ? event.target.closest('a[download]') : null;
    if (downloadLink && downloadLink.hasAttribute('data-direct-download')) return;
  });
</script>
</body>
</html>`;
}
