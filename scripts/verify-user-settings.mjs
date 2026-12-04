// ============================================================================
// miliconfig v3.9 — تست تأثیر تنظیمات پنجرهٔ کاربر روی نودهای تولیدشده
// اجرا: node scripts/verify-user-settings.mjs
// شبکه قطع است؛ تولید نودها بدون تماس شبکه تست می‌شود.
// ============================================================================

import nodeCrypto from 'node:crypto';
if (!globalThis.crypto && nodeCrypto.webcrypto) {
  globalThis.crypto = nodeCrypto.webcrypto;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({
  ok: false,
  status: 404,
  json: async () => ({}),
  text: async () => '',
  headers: new Headers()
});
const { generateUserNodesList, parseCustomPreferredString } = await import('../src/subscription/generator.js');
const { generateClashConfig, generateSingboxConfig } = await import('../src/subscription/converters.js');
const { CONFIG_DEFAULTS, MAX_SUB_NODE_COUNT, normalizePlacementValue, resolveProxyIpValue } = await import('../src/config/defaults.js');

const WORKER = 'panel.example.com';
const UUID = '351c9981-04b6-4103-aa4b-864aa9c01469';
// دوازده آدرس دستی قطعی: موتور «حداقل نود» برای هر آدرس یک نود می‌سازد و
// پروتکل‌های فعال را گردشی روی همین آدرس‌ها پخش می‌کند.
const MANUAL_IPS = Array.from({ length: 12 }, (_, i) => `104.16.${i + 1}.20:443`);
const MANUAL_YX = MANUAL_IPS.join(',');
const base = {
  ...CONFIG_DEFAULTS,
  ev: 'yes', et: 'no', ex: 'no', es: 'no',
  ena: 'no', epi: 'yes', epd: 'no', egi: 'no', yxby: 'no', pd: 'no',
  sb: 'no', yx: MANUAL_YX, yxURL: '', p: '', s: '',
  ipMode: 'country', ipRotation: 'off'
};

let index = 0;
async function build(cfgPatch = {}, extra = {}, workerDomain = WORKER) {
  index += 1;
  const user = { uuid: UUID, config: { ...base, ...cfgPatch } };
  const links = await generateUserNodesList(user, workerDomain, { uuid: UUID + index, ...extra });
  return links;
}

const scheme = link => String(link).split('://')[0].toLowerCase();
const parseLink = link => new URL(String(link));
const hostsOf = links => links.map(link => parseLink(link).hostname);
const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

// ۰) نگاشت Coloهای Placement به ProxyIPهای واقعی (FRA→DE، AMS→NL)
check(
  'نگاشت ProxyIP از Colo به کشور واقعی',
  resolveProxyIpValue('auto', 'FRA') === 'ProxyIP.DE.CMLiussss.net:443' &&
    resolveProxyIpValue('auto', 'AMS') === 'ProxyIP.NL.CMLiussss.net:443' &&
    resolveProxyIpValue('ProxyIP.FRA.CMLiussss.net:443', '') === 'ProxyIP.DE.CMLiussss.net:443',
  resolveProxyIpValue('auto', 'FRA')
);

// ۱) پروتکل‌ها
{
  const onlyVless = await build();
  const withTrojan = await build({ et: 'yes' });
  const withSs = await build({ es: 'yes' });
  const withXhttp = await build({ ex: 'yes' });
  check('پروتکل VLESS', onlyVless.every(l => scheme(l) === 'vless'), `${onlyVless.length} node`);
  check('پروتکل Trojan', withTrojan.some(l => scheme(l) === 'trojan') && !onlyVless.some(l => scheme(l) === 'trojan'));
  check('پروتکل Shadowsocks', withSs.some(l => scheme(l) === 'ss'));
  check('پروتکل xHTTP', withXhttp.some(l => scheme(l) === 'vless' && String(l).includes('type=xhttp')));
}

// ۲) پورت‌ها و مسیر/امنیت
{
  const p2053 = await build({ ports: '2053', httpPorts: '' });
  const ports = p2053.map(l => parseLink(l).port);
  check('پورت‌های نود', ports.length > 0 && ports.every(p => p === '2053'), ports.join(','));

  const tlsOnly = links => links.filter(l => parseLink(l).searchParams.get('security') === 'tls');
  const noFrag = await build({ frag: 'no', fragmentPreset: 'off' });
  const withFrag = await build({ frag: 'yes', fragmentPreset: 'mci' });
  check('فرگمنت', !noFrag.some(l => String(l).includes('fragment=')) && tlsOnly(withFrag).every(l => String(l).includes('fragment=')));

  const alpn = await build({ alpn: 'h2,http/1.1' });
  check('ALPN', tlsOnly(alpn).every(l => parseLink(l).searchParams.get('alpn') === 'h2,http/1.1'));

  const fp = await build({ fp: 'firefox' });
  check('اثر انگشت TLS', tlsOnly(fp).every(l => parseLink(l).searchParams.get('fp') === 'firefox'));

  const customFrag = await build({ frag: 'yes', fragmentPreset: 'custom', fragmentLength: '5-10', fragmentInterval: '1-2', fragmentPackets: '1-1' });
  check('فرگمنت سفارشی', tlsOnly(customFrag).every(l => parseLink(l).searchParams.get('fragment') === '5-10,1-2,1-1'));

  const path = await build({ patt: '/ws' });
  check('مسیر WebSocket', tlsOnly(path).every(l => parseLink(l).searchParams.get('path').startsWith('/ws')));

  const sni = await build({ sniHosts: 'edge.example.net' });
  check('دامنهٔ SNI/Host', tlsOnly(sni).some(l => parseLink(l).searchParams.get('sni') === 'edge.example.net'));

  const noHttp = await build({ dkby: 'yes', httpPorts: '80,8080' });
  check('حذف پورت HTTP', noHttp.length > 0 && noHttp.every(l => parseLink(l).protocol === 'vless:' && !['80', '8080'].includes(parseLink(l).port)));
}

// ۲-ب) رمزها، ECH و آدرس واسط (ProxyIP)
{
  const tlsOnly = links => links.filter(l => parseLink(l).searchParams.get('security') === 'tls');
  const trojan = await build({ et: 'yes', tp: 'secret-tp' });
  check('رمز Trojan', tlsOnly(trojan).filter(l => scheme(l) === 'trojan').every(l => parseLink(l).username === 'secret-tp'));

  const ss = await build({ es: 'yes', ssmethod: 'aes-256-gcm', sspass: 'ss-secret' });
  const ssUser = ss.filter(l => scheme(l) === 'ss').map(l => Buffer.from(String(l).split('://')[1].split('@')[0], 'base64').toString());
  check('رمز و متد Shadowsocks', ssUser.length > 0 && ssUser.every(v => v === 'aes-256-gcm:ss-secret'), ssUser[0] || 'empty');

  const ech = await build({ ech: 'yes', customDNS: 'https://1.1.1.1/dns-query', customECHDomain: 'cloudflare-ech.com' });
  check('ECH', tlsOnly(ech).every(l => (parseLink(l).searchParams.get('ech') || '').startsWith('cloudflare-ech.com+https://')));
  // موتور حداقل‌نود اولین پورت TLS انتخاب‌شده را برای همهٔ آدرس‌ها به‌کار می‌برد
  // تا با یک نود در هر آدرس، پوشش کامل حفظ شود.
  check(
    'حداقل نود — اولین پورت TLS روی همهٔ آدرس‌ها',
    ech.length > 0 && [...new Set(ech.map(l => parseLink(l).port))].join(',') === '443',
    [...new Set(ech.map(l => parseLink(l).port))].join(',')
  );

  const proxyIp = await build({ p: 'ProxyIP.DE.example.com:443' });
  check('آدرس واسط ProxyIP', tlsOnly(proxyIp).every(l => (parseLink(l).searchParams.get('path') || '').includes('proxyip=ProxyIP.DE.example.com:443')));

  const sanctions = await build({ sb: 'yes', proxyMode: 'sync_placement', placement: 'auto', p: '' });
  check('تحریم‌شکن خودکار — proxyip=auto', tlsOnly(sanctions).every(l => (parseLink(l).searchParams.get('path') || '').includes('proxyip=auto')));

  const autoColo = await build({ sb: 'yes', proxyMode: 'sync_placement', placement: 'auto', p: '' }, { colo: 'AMS' });
  const autoColoTls = tlsOnly(autoColo);
  check(
    'Placement خودکار — Colo از request.cf.colo در Remark',
    autoColoTls.length > 0 && autoColoTls.every(l => decodeURIComponent(String(l).split('#')[1] || '').includes('[Placement: AMS]'))
  );

  const placementOff = await build({ sb: 'yes', placement: 'off', proxyMode: 'sync_placement', p: '' });
  const placementOffPaths = placementOff.map(l => parseLink(l).searchParams.get('path') || '');
  check(
    'Placement خاموش — بدون pl و بدون اجبار ProxyIP',
    normalizePlacementValue('off').mode === 'off' &&
      placementOff.length > 0 &&
      placementOffPaths.every(path => !path.includes('pl=') && !path.includes('proxyip=')),
    placementOffPaths[0] || ''
  );

  const placement = await build({ sb: 'yes', placement: 'manual_placement:FRA', proxyMode: 'sync_placement', p: '' });
  const placementTls = tlsOnly(placement);
  check(
    'Placement دستی — ProxyIP کشور DE و Remark',
    placementTls.length > 0 &&
      placementTls.every(l => (parseLink(l).searchParams.get('path') || '').includes('proxyip=ProxyIP.DE.CMLiussss.net:443')) &&
      placementTls.every(l => decodeURIComponent(String(l).split('#')[1] || '').includes('[Placement: FRA]')) &&
      placementTls.every(l => decodeURIComponent(String(l).split('#')[1] || '').includes('🇩🇪 DE')),
    decodeURIComponent(String(placementTls[0] || '').split('#')[1] || '')
  );

  const multi = await build({
    sb: 'yes', placement: 'auto', proxyMode: 'multi_cmliu',
    proxyMultiRegions: 'DE,NL,IAD,BPB', p: ''
  });
  const multiPaths = multi.map(l => parseLink(l).searchParams.get('path') || '').join('\n');
  check(
    'مولتی‌لوکیشن CMLiu — DE/NL/IAD/BPB در مسیرها',
    ['ProxyIP.DE.CMLiussss.net:443', 'ProxyIP.NL.CMLiussss.net:443', 'ProxyIP.US.CMLiussss.net:443', 'bpb.yousef.isegaro.com:443'].every(host => multiPaths.includes(host))
  );

  const realMulti = await build({
    sb: 'yes', placement: 'off', proxyMode: 'multi_cmliu',
    proxyMultiRegions: 'DE,NL,GB,US,JP', p: ''
  });
  const realMultiPathList = realMulti.map(l => parseLink(l).searchParams.get('path') || '');
  const realMultiPaths = realMultiPathList.join('\n');
  check(
    'مولتی‌لوکیشن واقعی — هر کشور در ProxyIP مسیر، بدون pl',
    ['ProxyIP.DE.CMLiussss.net:443', 'ProxyIP.NL.CMLiussss.net:443', 'ProxyIP.GB.CMLiussss.net:443', 'ProxyIP.US.CMLiussss.net:443', 'ProxyIP.JP.CMLiussss.net:443'].every(host => realMultiPaths.includes(host)) &&
      realMulti.every(l => !String(parseLink(l).searchParams.get('path') || '').includes('pl=')),
    realMultiPathList.slice(0, 3).join(' | ')
  );

  check(
    'آدرس نود از ProxyIP دستی جدا می‌ماند',
    (await build({
      ena: 'no', epi: 'yes', epd: 'no', egi: 'no', yxby: 'no',
      yx: 'ProxyIP.DE.CMLiussss.net:443#proxy', ports: '443', httpPorts: ''
    })).every(l => !String(parseLink(l).hostname).toLowerCase().includes('cmliussss')),
    'ProxyIP فقط در path استفاده می‌شود'
  );

  const manualProxy = await build({
    sb: 'yes', proxyMode: 'manual_proxyip', ports: '2053', httpPorts: '8080',
    ena: 'no', epi: 'yes', yxby: 'no',
    yx: '104.16.0.20:2053#a,104.16.0.21:2053#b',
    p: 'ProxyIP.DE.CMLiussss.net:443,ProxyIP.NL.CMLiussss.net:443'
  });
  const manualPaths = manualProxy.map(l => parseLink(l).searchParams.get('path') || '').join('\n');
  check(
    'ProxyIP دستی چندتایی — هر دو مقصد در ساب',
    manualPaths.includes('ProxyIP.DE.CMLiussss.net:443') && manualPaths.includes('ProxyIP.NL.CMLiussss.net:443')
  );

  const xhttpProxy = await build({ ev: 'no', ex: 'yes', et: 'no', es: 'no', sb: 'yes', placement: 'manual_placement:AMS', proxyMode: 'sync_placement' });
  const xhttpLink = xhttpProxy.find(l => String(l).includes('type=xhttp'));
  check(
    'xHTTP — proxyip و ed در مسیر',
    Boolean(xhttpLink) &&
      (parseLink(xhttpLink).searchParams.get('path') || '').includes('proxyip=ProxyIP.NL.CMLiussss.net:443') &&
      (parseLink(xhttpLink).searchParams.get('path') || '').includes('ed=2048')
  );
}

// ۳) منطقه و آدرس دستی
{
  const manual = await build({ ena: 'no', epi: 'yes', yxby: 'no', yx: '104.16.0.9:2053#آلمان' });
  check('آدرس دستی', manual.some(l => parseLink(l).hostname === '104.16.0.9' && parseLink(l).port === '2053'));

  // موتور حداقل‌نود: یک آدرس = یک نود (حتی با چند پورت/پروتکل انتخاب‌شده)
  const manualPorts = await build({
    ena: 'no', epi: 'yes', epd: 'no', egi: 'no', yxby: 'no', yxURL: '',
    ports: '2053,2083,2096', httpPorts: '8080,8880,2052',
    yx: '104.16.0.11#a,104.16.0.12#b,104.16.0.13#c'
  });
  const selectedPorts = new Set(manualPorts.map(l => parseLink(l).port));
  check(
    'حداقل نود — یک نود برای هر آدرس دستی (اولین پورت TLS)',
    manualPorts.length === 3 && selectedPorts.size === 1 && selectedPorts.has('2053'),
    `${manualPorts.length} نود · پورت‌ها ${[...selectedPorts].join(',')}`
  );

  // پوشش کامل آدرس‌ها: همهٔ آی‌پی‌های دستی باید در ساب باشند، هر کدام یک‌بار
  const manyManual = Array.from({ length: 40 }, (_, i) => `104.18.${i + 1}.7:443`).join(',');
  const covered = await build({ yx: manyManual, ports: '443,2053,2083', httpPorts: '80,8080' });
  const coveredHosts = new Set(covered.map(l => parseLink(l).hostname));
  check(
    'حداقل نود — همهٔ آدرس‌ها با یک نود در ساب حاضرند',
    covered.length === 40 && coveredHosts.size === 40 &&
      Array.from({ length: 40 }, (_, i) => `104.18.${i + 1}.7`).every(ip => coveredHosts.has(ip)),
    `${covered.length} نود / ${coveredHosts.size} آدرس`
  );

  const autoManual = { ena: 'no', epi: 'yes', yxby: 'no', yx: '104.16.0.20:443#one' };
  const autoOne = await build({ ...autoManual, ports: '443', httpPorts: '' });
  const autoSix = await build({ ...autoManual, ports: '443,2053,2083', httpPorts: '80,8080,8880' });
  check(
    'حالت خودکار — تعداد نود با تعداد پورت‌ها بالا نمی‌رود',
    autoOne.length === 1 && autoSix.length === 1,
    `${autoOne.length} → ${autoSix.length}`
  );

  // کادر آدرس دستی: همهٔ قالب‌های ورودی باید یکسان پذیرفته شوند
  const formats = [
    '104.16.5.5',
    '104.16.5.6:2053',
    '104.16.5.7:2053#نام دار',
    '[2606:4700::5]:8443',
    '2606:4700::6',
    'multi.example.com:2096',
    '104.16.5.1 104.16.5.2\n104.16.5.3,104.16.5.4؛104.16.5.8',
    '104.16.6.1-104.16.6.2',
    '104.16.6.0/30'
  ].join('\n');
  const parsedFormats = parseCustomPreferredString(formats);
  const parsedHosts = new Set([
    ...parsedFormats.ipList.map(item => item.ip),
    ...parsedFormats.domainList.map(item => item.domain)
  ]);
  check(
    'کادر آدرس دستی — همهٔ قالب‌ها (IPv4/IPv6/دامنه/رنج/CIDR/جداکننده‌ها)',
    ['104.16.5.5', '104.16.5.6', '104.16.5.7', '2606:4700::5', '2606:4700::6', 'multi.example.com',
      '104.16.5.1', '104.16.5.2', '104.16.5.3', '104.16.5.4', '104.16.5.8',
      '104.16.6.1', '104.16.6.2', '104.16.6.0', '104.16.6.1', '104.16.6.2', '104.16.6.3'].every(h => parsedHosts.has(h)),
    `${parsedHosts.size} آدرس`
  );

  // حتی اگر درخواست ۵۰۰ نود بدهد، سقف سخت ۳۵۰ باید حفظ شود.
  const manyAddresses = Array.from({ length: 20 }, (_, i) => `104.16.${i + 1}.20:443#n${i}`).join(',');
  const many = await build({
    ena: 'no', epi: 'yes', yxby: 'no', yx: manyAddresses,
    ev: 'yes', et: 'yes', ex: 'yes', es: 'yes',
    ports: '443,2053,2083', httpPorts: '80,8080,8880', subNodeCount: 500
  });
  check(
    'سقف سخت ۳۵۰ نود برای ساب‌های بزرگ',
    many.length > 0 && many.length <= MAX_SUB_NODE_COUNT,
    `${many.length} نود`
  );

  // Placement فقط مسیر/نام را عوض می‌کند و منبع Address دست‌نخورده می‌ماند.
  const placementAddresses = await build({
    placement: 'manual_placement:FRA', proxyMode: 'multi_cmliu', proxyMultiRegions: 'DE,NL',
    ena: 'no', epi: 'yes', yxby: 'no', yx: '104.16.0.20:2053#آلمان', p: '', sb: 'yes'
  });
  check(
    'Placement/ProxyIP آدرس دستی را تغییر نمی‌دهد',
    placementAddresses.some(l => parseLink(l).hostname === '104.16.0.20' && parseLink(l).port === '2053')
  );
}

// ۳-ب) ضد فیلتر خودکار برای دامنهٔ فیلترشدهٔ Cloudflare Pages (*.pages.dev) در ایران
{
  const pagesLinks = await build(
    { ena: 'yes', pd: 'yes', pdCount: 3, epi: 'no', epd: 'no', egi: 'no', frag: 'yes', fragmentPreset: 'off' },
    {},
    'my-panel.pages.dev'
  );
  const pagesHosts = hostsOf(pagesLinks);
  const pagesTls = pagesLinks.filter(l => parseLink(l).searchParams.get('security') === 'tls');
  check(
    'ضد فیلتر Pages.dev — جایگزینی خودکار آدرس اتصال فیلترشده با آی‌پی تمیز Anycast',
    pagesHosts.length > 0 && pagesHosts.every(h => !h.endsWith('.pages.dev')),
    pagesHosts.join(',')
  );
  check(
    'ضد فیلتر Pages.dev — اعمال Mixed-Case SNI و فرگمنت اجباری TLS',
    pagesTls.length > 0 &&
      pagesTls.every(l => {
        const u = parseLink(l);
        const sniVal = u.searchParams.get('sni') || '';
        const fragVal = u.searchParams.get('fragment') || '';
        return sniVal.toLowerCase() === 'my-panel.pages.dev' && sniVal !== 'my-panel.pages.dev' && fragVal.length > 0;
      }),
    pagesTls[0] ? `${parseLink(pagesTls[0]).searchParams.get('sni')} / frag=${parseLink(pagesTls[0]).searchParams.get('fragment')}` : ''
  );
  const sbJson = JSON.parse(generateSingboxConfig(pagesTls));
  const sbVless = sbJson.outbounds.find(o => o.type === 'vless');
  check(
    'ضد فیلتر Pages.dev در Sing-box/Hiddify — فعال‌سازی tls.fragment و record_fragment',
    Boolean(sbVless && sbVless.tls && sbVless.tls.fragment === true && sbVless.tls.record_fragment === true)
  );
}

// ۴) آی‌پی ثابت
{
  const fixed1 = await build({ ipMode: 'fixed', ev: 'yes', et: 'yes', ex: 'yes', es: 'yes' });
  const fixed2 = await build({ ipMode: 'fixed', ev: 'yes', et: 'yes', ex: 'yes', es: 'yes' });
  const hosts1 = hostsOf(fixed1.filter(l => scheme(l) !== 'wireguard'));
  const hosts2 = hostsOf(fixed2.filter(l => scheme(l) !== 'wireguard'));
  check('آی‌پی ثابت — یک آدرس برای همهٔ نودها', hosts1.length > 0 && new Set(hosts1).size === 1, hosts1[0] || 'empty');
  check('آی‌پی ثابت — پایدار بین دو تولید', hosts1.join(',') === hosts2.join(','));
  check('آی‌پی ثابت — بدون نود WARP ناهمگون', fixed1.every(l => scheme(l) !== 'wireguard'));
  const pinned = await build({ ipMode: 'fixed', ipPinned: '104.17.0.7:8443' });
  check('آی‌پی ثابت سفارشی', pinned.every(l => parseLink(l).hostname === '104.17.0.7' && parseLink(l).port === '8443'));
  const countryHosts = hostsOf(await build());
  check('حالت کشور ثابت (پیش‌فرض) دست‌نخورده', countryHosts.length > 0 && new Set(countryHosts).size >= 1);
}

// ۴-ب) لوکیشن ثابت: کشور دارای ProxyIP رسمی باید از مسیر همان کشور برود و
// کشور بدون دامنهٔ رسمی هرگز دامنهٔ ناموجود نسازد (قبلاً ساب ترکیه به
// ProxyIP.TR.CMLiussss.net اشاره می‌کرد که NXDOMAIN است و خروجی کشور دیگری بود).
{
  const deLinks = await build({}, { country: 'DE' });
  check(
    'ساب کشور با ProxyIP رسمی — مسیر همان کشور',
    deLinks.length > 0 && deLinks.every(l =>
      decodeURIComponent(parseLink(l).searchParams.get('path') || '').includes('proxyip=ProxyIP.DE.CMLiussss.net:443')),
    `${deLinks.length} نود`
  );
  const trLinks = await build({}, { country: 'TR' });
  check(
    'کشور بدون ProxyIP رسمی — بدون دامنهٔ ناموجود و بدون برچسب دروغین',
    trLinks.length > 0 && trLinks.every(l => !String(l).includes('ProxyIP.TR.CMLiussss.net')),
    `${trLinks.length} نود`
  );
  check(
    'ساب کشور بدون ProxyIP رسمی — همهٔ نودها آدرس سالم دارند',
    trLinks.every(l => Boolean(parseLink(l).hostname))
  );
}

// ۵-ب) گزینه‌های سطح کلاینت (DoH / TCP / UDP) در خروجی Clash
{
  const links = await build();
  const on = generateClashConfig(links, { doh: 'yes', tcp: 'yes', udp: 'yes', customDNS: 'https://1.1.1.1/dns-query' });
  const off = generateClashConfig(links, { doh: 'no', tcp: 'no', udp: 'no', customDNS: 'https://1.1.1.1/dns-query' });
  check('کلاینت: DoH / TCP / UDP', on.includes('tcp-concurrent: true') && off.includes('tcp-concurrent: false') && off.includes('udp: false') && on.includes('udp: true'));
}

// ۶) شادوساکس AEAD — رفت‌وبرگشت واقعی با یک کلاینت مستقل SIP004
// (رمزنگاری مستقل با node:crypto نوشته می‌شود تا پیاده‌سازی سرور جدا سنجیده شود؛
// قبلاً aes-256-gcm کلید ۱۶ بایتی می‌ساخت و هیچ کلاینتی پاسخ نمی‌گرفت.)
{
  const { SsAeadSession } = await import('../src/core/shadowsocksAead.js');
  const nodeCrypto = (await import('node:crypto')).default;
  const evp = (password, keyLen) => {
    const pw = Buffer.from(String(password), 'utf8');
    let prev = Buffer.alloc(0);
    let out = Buffer.alloc(0);
    while (out.length < keyLen) {
      prev = nodeCrypto.createHash('md5').update(Buffer.concat([prev, pw])).digest();
      out = Buffer.concat([out, prev]);
    }
    return out.subarray(0, keyLen);
  };
  const subkey = (master, salt, keyLen) => Buffer.from(nodeCrypto.hkdfSync('sha1', master, salt, Buffer.from('ss-subkey'), keyLen));
  const seal = (key, nonce, data) => {
    const c = nodeCrypto.createCipheriv(`aes-${key.length * 8}-gcm`, key, nonce, { authTagLength: 16 });
    return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
  };
  const open = (key, nonce, data) => {
    const d = nodeCrypto.createDecipheriv(`aes-${key.length * 8}-gcm`, key, nonce, { authTagLength: 16 });
    d.setAuthTag(data.subarray(data.length - 16));
    return Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  };
  const inc = (n) => { for (let i = 0; i < n.length; i++) { n[i] = (n[i] + 1) & 0xff; if (n[i] !== 0) break; } };
  const clientEncode = (password, cipher, chunk) => {
    const keyLen = cipher === 'aes-256-gcm' ? 32 : 16;
    const master = evp(password, keyLen);
    const salt = nodeCrypto.randomBytes(keyLen);
    const key = subkey(master, salt, keyLen);
    const nonce = Buffer.alloc(12);
    const len = Buffer.from([chunk.length >> 8, chunk.length & 0xff]);
    const lenCt = seal(key, nonce, len); inc(nonce);
    const payCt = seal(key, nonce, Buffer.from(chunk)); inc(nonce);
    return { bytes: Buffer.concat([salt, Buffer.from(lenCt), Buffer.from(payCt)]), master, keyLen };
  };
  const clientDecode = (master, keyLen, payload) => {
    const salt = payload.subarray(0, keyLen);
    const rest = payload.subarray(keyLen);
    const key = subkey(master, salt, keyLen);
    const nonce = Buffer.alloc(12);
    const len = open(key, nonce, rest.subarray(0, 18)); inc(nonce);
    const size = (len[0] << 8) | len[1];
    return Buffer.from(open(key, nonce, rest.subarray(18, 18 + size + 16))).toString();
  };
  const payload = Buffer.concat([Buffer.from([3, 11]), Buffer.from('example.com'), Buffer.from([1, 187]), Buffer.from('ping')]);
  let ssOk = true;
  for (const cipher of ['aes-128-gcm', 'aes-256-gcm']) {
    const { bytes, master, keyLen } = clientEncode('ss-secret', cipher, payload);
    const server = await SsAeadSession.create('ss-secret', cipher);
    const plain = await server.pushIncoming(new Uint8Array(bytes));
    const reply = await server.encodeOutgoing(new TextEncoder().encode('HTTP/1.1 204 No Content'));
    if (!plain || !Buffer.from(plain).equals(payload)) ssOk = false;
    if (clientDecode(master, keyLen, Buffer.from(reply)) !== 'HTTP/1.1 204 No Content') ssOk = false;
  }
  check('شادوساکس AEAD — رفت‌وبرگشت aes-128-gcm و aes-256-gcm با کلاینت SIP004', ssOk);

  const ssLinks = await build({ ev: 'no', et: 'no', ex: 'no', es: 'yes', ssmethod: 'aes-256-gcm', sspass: 'ss-secret' });
  // URL استاندارد برای schemeهای غیر‌ویژه، query را جدا نمی‌کند؛ دستی می‌خوانیم.
  const ssPluginOf = (link) => {
    const q = link.indexOf('?');
    const query = q > -1 ? link.slice(q + 1).split('#')[0] : '';
    return new URLSearchParams(query).get('plugin') || '';
  };
  const ssUserOf = (link) => {
    const body = link.slice(5);
    const at = body.indexOf('@');
    return Buffer.from(body.slice(0, at), 'base64').toString();
  };
  check(
    'شادوساکس — قالب SIP002 با v2ray-plugin و پورت/میزبان درست',
    ssLinks.length > 0 &&
      ssLinks.every(l => l.startsWith('ss://')) &&
      ssLinks.every(l => ssUserOf(l) === 'aes-256-gcm:ss-secret') &&
      ssLinks.every(l => ssPluginOf(l).startsWith('v2ray-plugin;tls;') && ssPluginOf(l).includes(';host=') && ssPluginOf(l).includes(';path='))
  );
}

const failed = results.filter(r => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
globalThis.fetch = realFetch;
if (failed.length) process.exitCode = 1;
