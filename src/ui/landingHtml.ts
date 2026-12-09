// ============================================================================
// Public landing page for the deployment root.
//
// The root is a plain informational page: what this service is, how access is
// given, and who to contact. It has no form, no login, no third-party content
// and no imitation of another brand, which keeps the deployment honest and
// keeps report-driven abuse mail away.
// ============================================================================

import { BRAND_NAME, BRAND_UPPER, VERSION } from '../config/defaults.ts';
import { FAVICON_DATA_URI } from './icons.ts';
import { escapeHtml } from '../core/utils.ts';

const LANDING_CSS = `
:root{
  color-scheme:light dark;
  --ink:#0b1220; --muted:#5b6b84; --line:rgba(15,32,60,.10);
  --card:#ffffff; --soft:#f4f7fb; --brand:#0f766e; --brand-2:#0e7490;
  --accent:#2563eb; --shadow:0 18px 50px rgba(15,32,60,.08);
}
@media (prefers-color-scheme:dark){
  :root{ --ink:#e8eefb; --muted:#93a3bd; --line:rgba(148,180,255,.14);
    --card:#0d1526; --soft:#0a1120; --brand:#5eead4; --brand-2:#7dd3fc;
    --accent:#8fb4ff; --shadow:0 22px 60px rgba(0,0,0,.45); }
  body{ background:#070d18; }
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{
  font-family:"Vazirmatn","Segoe UI",Tahoma,system-ui,sans-serif;
  background:var(--soft); color:var(--ink); line-height:1.9;
  -webkit-font-smoothing:antialiased;
}
a{color:inherit;text-decoration:none}
.wrap{width:min(1040px,calc(100% - 36px));margin:0 auto}
header{padding:26px 0;display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{display:flex;align-items:center;gap:11px;font-weight:800;letter-spacing:-.01em}
.mark{
  width:38px;height:38px;border-radius:12px;display:grid;place-items:center;flex:none;
  background:linear-gradient(150deg,var(--brand),var(--brand-2));color:#04120f;
  font-weight:900;font-size:.82rem;font-family:ui-monospace,Menlo,monospace;
}
.brand small{display:block;font-weight:600;font-size:.72rem;color:var(--muted);margin-top:-4px}
.nav{display:flex;gap:16px;font-size:.76rem;color:var(--muted);margin-inline-start:auto}
.nav a:hover{color:var(--brand)}
.tag{
  font-family:ui-monospace,Menlo,monospace;font-size:.66rem;letter-spacing:.14em;
  text-transform:uppercase;color:var(--muted);border:1px solid var(--line);
  border-radius:999px;padding:6px 11px;white-space:nowrap;
}
main{padding:26px 0 8px}
.hero{
  border:1px solid var(--line);border-radius:26px;background:var(--card);
  box-shadow:var(--shadow);padding:clamp(24px,4vw,48px);position:relative;overflow:hidden;
}
.hero::before{
  content:"";position:absolute;inset:-40% 40% 40% -30%;
  background:radial-gradient(closest-side,rgba(15,118,110,.16),transparent 70%);
  pointer-events:none;
}
.eyebrow{
  display:inline-flex;align-items:center;gap:8px;font-family:ui-monospace,Menlo,monospace;
  font-size:.68rem;letter-spacing:.16em;text-transform:uppercase;color:var(--brand);
}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 12px currentColor}
h1{
  margin:16px 0 0;font-size:clamp(2rem,5.4vw,3.4rem);line-height:1.16;letter-spacing:-.04em;
  max-width:20ch;position:relative;
}
h1 span{background:linear-gradient(100deg,var(--brand),var(--accent));-webkit-background-clip:text;background-clip:text;color:transparent}
.lede{max-width:58ch;margin:18px 0 0;color:var(--muted);font-size:.98rem}
.pills{display:flex;flex-wrap:wrap;gap:8px;margin-top:24px}
.pill{
  border:1px solid var(--line);border-radius:999px;padding:7px 12px;font-size:.74rem;
  color:var(--muted);background:color-mix(in srgb,var(--card) 70%,transparent);
}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:16px}
.card{
  border:1px solid var(--line);border-radius:18px;background:var(--card);
  padding:20px;display:flex;flex-direction:column;gap:8px;
}
.card h2{margin:0;font-size:.94rem;letter-spacing:-.01em}
.card p{margin:0;color:var(--muted);font-size:.8rem}
.card .num{font-family:ui-monospace,Menlo,monospace;font-size:.68rem;color:var(--brand)}
.note{
  margin-top:16px;border:1px solid var(--line);border-radius:18px;background:var(--card);
  padding:20px;display:grid;gap:10px;
}
.note h2{margin:0;font-size:.94rem}
.note p{margin:0;color:var(--muted);font-size:.8rem}
.note a{color:var(--brand);border-bottom:1px solid color-mix(in srgb,var(--brand) 40%,transparent)}
footer{
  display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;
  padding:26px 0 40px;color:var(--muted);font-size:.72rem;
}
footer code{font-family:ui-monospace,Menlo,monospace;color:var(--brand)}
@media (max-width:820px){ .grid{grid-template-columns:1fr} header{flex-direction:column;align-items:flex-start} }
`;

function html(value: string): string {
  return escapeHtml(String(value || ''));
}

export interface LandingOptions {
  /** Version label shown in the footer. */
  version?: string;
  /** Optional contact address shown in the abuse notice. */
  contact?: string;
}

/**
 * Render the neutral root page.
 *
 * The page explains the service, states that access is invitation only, and
 * gives an abuse contact. Nothing on it is interactive, so it cannot be
 * mistaken for a credential form.
 */
export function renderLandingPage(host = '', options: LandingOptions = {}): string {
  const hostLabel = html(String(host || 'localhost').replace(/^https?:\/\//, ''));
  const version = html(options.version || VERSION);
  const contact = html(options.contact || `abuse@${String(host || 'localhost').replace(/^https?:\/\//, '')}`);

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0f766e">
<title>${html(BRAND_NAME)} — درگاه شبکهٔ خصوصی</title>
<link rel="icon" href="${FAVICON_DATA_URI}">
<style>${LANDING_CSS}</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <span class="mark">${html(BRAND_UPPER.slice(0, 2))}</span>
      <span>${html(BRAND_NAME)}<small>درگاه شبکهٔ خصوصی</small></span>
    </div>
    <nav class="nav" aria-label="صفحه">
      <a href="#service">سرویس</a>
      <a href="#access">دسترسی</a>
      <a href="#abuse">گزارش</a>
    </nav>
    <span class="tag">edge · ${hostLabel}</span>
  </header>

  <main>
    <section class="hero">
      <span class="eyebrow"><span class="dot"></span>سرویس شخصی · دسترسی با دعوت</span>
      <h1>یک درگاه <span>خصوصی</span> برای اتصال امن.</h1>
      <p class="lede">
        این دامنه یک سرویس شخصی و کوچک است. دسترسی فقط برای کاربرانی است که
        از قبل حساب گرفته‌اند و لینک اشتراک اختصاصی خود را دارند. این صفحه
        فرم ورود ندارد و هیچ اطلاعاتی از بازدیدکننده ذخیره نمی‌کند.
      </p>
      <div class="pills">
        <span class="pill">بدون تبلیغ</span>
        <span class="pill">بدون فروش</span>
        <span class="pill">بدون جمع‌آوری اطلاعات</span>
        <span class="pill">فقط دعوت‌شده‌ها</span>
      </div>
    </section>

    <div class="grid" id="service">
      <section class="card">
        <span class="num">01</span>
        <h2>این سرویس چیست؟</h2>
        <p>یک شبکهٔ خصوصی شخصی روی لبهٔ کلادفلر که برای دسترسی امن به اینترنت استفاده می‌شود.</p>
      </section>
      <section class="card" id="access">
        <span class="num">02</span>
        <h2>چطور دسترسی بگیرم؟</h2>
        <p>دسترسی عمومی نیست. اگر لینک اشتراک خود را دارید، همان را در کلاینت خود وارد کنید.</p>
      </section>
      <section class="card">
        <span class="num">03</span>
        <h2>وضعیت سرویس</h2>
        <p>سرویس در حال اجراست. برای دیدن وضعیت اشتراک، از نشانی اختصاصی خودتان استفاده کنید.</p>
      </section>
    </div>

    <section class="note" id="abuse">
      <h2>گزارش سوءاستفاده</h2>
      <p>
        این سرویس برای استفادهٔ شخصی و قانونی است. اگر محتوای نامناسبی از این
        دامنه دیدید یا فکر می‌کنید این سرویس برای سوءاستفاده به کار می‌رود،
        به <a href="mailto:${contact}">${contact}</a> بنویسید. هر گزارش بررسی می‌شود
        و حساب متخلف قطع می‌شود.
      </p>
      <p>
        هیچ صفحه‌ای در این دامنه نام تجاری دیگری را جعل نمی‌کند، هیچ فرم
        ورود عمومی ندارد و هیچ محتوای شخص ثالثی میزبانی نمی‌شود.
      </p>
    </section>
  </main>

  <footer class="footer">
    <span>${html(BRAND_NAME)} · نسخهٔ ${version}</span>
    <span>noindex · nofollow · <code>${hostLabel}</code></span>
  </footer>
</div>
</body>
</html>`;
}
