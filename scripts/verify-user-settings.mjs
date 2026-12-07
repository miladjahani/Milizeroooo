// ============================================================================
// miliconfig v3.9 — تست تأثیر تنظیمات پنجرهٔ کاربر روی نودهای تولیدشده
// اجرا: node scripts/verify-user-settings.mjs
// شبکه قطع است؛ فقط ثبت‌نام WARP با پاسخ ساختگی انجام می‌شود.
// ============================================================================

import nodeCrypto from 'node:crypto';
if (!globalThis.crypto && nodeCrypto.webcrypto) {
  globalThis.crypto = nodeCrypto.webcrypto;
}

const WARP_JSON = {
  id: 'device-test',
  config: {
    client_id: 'AAAA',
    interface: { addresses: { v4: '172.16.0.2', v6: 'fd01::2' } },
    peers: [{ public_key: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=', endpoint: { host: 'engage.cloudflareclient.com:2408' } }]
  }
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const target = String(url && url.url ? url.url : url);
  if (target.startsWith('https://api.cloudflareclient.com/')) {
    return {
      ok: true,
      status: 200,
      json: async () => WARP_JSON,
      text: async () => JSON.stringify(WARP_JSON),
      headers: new Headers()
    };
  }
  return {
    ok: false,
    status: 404,
    json: async () => ({}),
    text: async () => '',
    headers: new Headers()
  };
};

const { generateUserNodesList, parseOpenVpnList, buildOvpnVariant, resolveOvpnTuningPresets } = await import('../src/subscription/generator.js');
const { generateClashConfig, generateSingboxConfig } = await import('../src/subscription/converters.js');
const { CONFIG_DEFAULTS, MAX_SUB_NODE_COUNT, PROXYIP_REGIONS, normalizePlacementValue, resolveProxyIpValue, sanitizeProxyTarget, encodeProxyTargetToken, decodeProxyTargetToken, countryProxyCandidates } = await import('../src/config/defaults.js');
const { USER_PRESETS, buildRandomUserAddressMix } = await import('../src/config/presets.js');
const { IP_POOL, IPV6_POOL, IP_POOL_COUNTRIES, IP_POOL_COUNTRY_NAMES, pickPoolIpsPerCountry } = await import('../src/config/ipPool.js');
const { scannedProxiesFor } = await import('../src/config/proxyPool.js');

// آیا این مقصد واقعاً از کشور خواسته‌شده خارج می‌شود؟ (پراکسی زندهٔ همان کشور
// یا دامنهٔ رسمی ProxyIP همان کشور)
const isRealCountryProxy = (cc, value) => {
  const clean = String(value || '').toLowerCase();
  const code = String(cc || '').toLowerCase();
  if (!clean || !/^[a-z]{2}$/.test(code)) return false;
  if (scannedProxiesFor(code.toUpperCase()).some(item => item.value.toLowerCase() === clean)) return true;
  return clean.startsWith('proxyip.' + code + '.');
};

const WORKER = 'panel.example.com';
const UUID = '351c9981-04b6-4103-aa4b-864aa9c01469';
const base = {
  ...CONFIG_DEFAULTS,
  ev: 'yes', et: 'no', ex: 'no', es: 'no',
  ena: 'yes', epi: 'no', epd: 'no', egi: 'no', yxby: 'yes', pd: 'no',
  sb: 'no', yx: '', yxURL: '', p: '', s: '',
  warp: 'no', warpPro: 'no', warpMl: 'no', warpMasque: 'no', ovpn: 'no',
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
  check(
    'ECH پورت HTTP را حذف نمی‌کند',
    ech.some(l => ['80', '8080', '8880', '2052', '2082', '2086', '2095'].includes(parseLink(l).port)),
    [...new Set(ech.map(l => parseLink(l).port))].join(',')
  );

  // آدرس و پورت واقعی ProxyIP نباید خام در مسیر دیده شود؛ فقط توکن px. می‌رود.
  const proxyParam = link => {
    const match = (parseLink(link).searchParams.get('path') || '').match(/proxyip=([^&]+)/);
    return match ? match[1] : '';
  };
  const proxyTargetFromPath = path => {
    const match = String(path || '').match(/proxyip=([^&]+)/);
    return match ? decodeProxyTargetToken(match[1]) : '';
  };
  const proxyIp = await build({ p: 'ProxyIP.DE.example.com:443' });
  check(
    'آدرس واسط ProxyIP در مسیر پوشانده می‌شود',
    tlsOnly(proxyIp).length > 0 && tlsOnly(proxyIp).every(l => {
      const raw = proxyParam(l);
      return raw.startsWith('px.') && decodeProxyTargetToken(raw) === 'ProxyIP.DE.example.com:443';
    }),
    proxyParam(tlsOnly(proxyIp)[0])
  );

  const sanctions = await build({ sb: 'yes', proxyMode: 'sync_placement', placement: 'auto', p: '' });
  check('تحریم‌شکن خودکار — proxyip=auto', tlsOnly(sanctions).every(l => proxyParam(l) === 'auto'));

  // انتخاب کشور در پنل نباید مسیر را با «undefined:443» بسازد و خروجی هر نود
  // باید یک پراکسی واقعی همان کشور باشد.
  const trProxies = new Set(scannedProxiesFor('TR').map(item => item.value));
  const trNodes = await build({ sb: 'yes', proxyMode: 'manual_proxyip', proxyRegion: 'TR', p: '' }, { country: 'TR' });
  const trPaths = tlsOnly(trNodes).map(l => parseLink(l).searchParams.get('path') || '');
  check(
    'کشور TR (ترکیه) نود واقعی می‌سازد',
    trPaths.length > 0 && trPaths.every(p => p.includes('cc=TR') && !p.includes('undefined')),
    trPaths[0] || 'empty'
  );
  check(
    'نودهای TR به پراکسی واقعی ترکیه وصل می‌شوند',
    trPaths.length > 0 && trPaths.every(p => trProxies.has(proxyTargetFromPath(p))),
    trPaths.length ? proxyTargetFromPath(trPaths[0]) : 'empty'
  );

  // همان قاعده باید برای همهٔ لوکیشن‌های پنل برقرار باشد، نه فقط ترکیه.
  const sampleLocations = ['DE', 'NL', 'JP', 'IE', 'AE', 'US'];
  const wrongLocations = [];
  for (const code of sampleLocations) {
    const nodes = tlsOnly(await build({ sb: 'yes', proxyMode: 'manual_proxyip', proxyRegion: code, p: '' }, { country: code }));
    const bad = nodes.filter(l => {
      const path = parseLink(l).searchParams.get('path') || '';
      return !path.includes('cc=' + code) || !isRealCountryProxy(code, proxyTargetFromPath(path));
    });
    const httpPort = nodes.filter(l => ['80', '8080', '8880'].includes(parseLink(l).port));
    if (!nodes.length || bad.length || httpPort.length) {
      wrongLocations.push(`${code}:${bad.length}/${nodes.length}${httpPort.length ? ' http' : ''}`);
    }
  }
  check(
    'هر کشور انتخابی نود خودش را با ProxyIP واقعی همان کشور می‌سازد',
    wrongLocations.length === 0,
    wrongLocations.join(' , ') || sampleLocations.join(',')
  );

  const autoColo = await build({ sb: 'yes', proxyMode: 'sync_placement', placement: 'auto', p: '' }, { colo: 'AMS' });
  const autoColoTls = tlsOnly(autoColo);
  check(
    'Placement خودکار — کشور خروجی Colo (AMS → هلند) در نام نود',
    autoColoTls.length > 0 && autoColoTls.every(l => decodeURIComponent(String(l).split('#')[1] || '').includes('هلند')),
    decodeURIComponent(String(autoColoTls[0] || '').split('#')[1] || '')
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
    'Placement دستی — ProxyIP کشوری DE در مسیر و نام آلمان',
    placementTls.length > 0 &&
      placementTls.every(l => proxyTargetFromPath(parseLink(l).searchParams.get('path')) === 'ProxyIP.DE.CMLiussss.net:443') &&
      placementTls.every(l => decodeURIComponent(String(l).split('#')[1] || '').includes('آلمان')),
    decodeURIComponent(String(placementTls[0] || '').split('#')[1] || '')
  );

  const multi = await build({
    sb: 'yes', placement: 'auto', proxyMode: 'multi_cmliu',
    proxyMultiRegions: 'DE,NL,IAD,BPB', p: ''
  });
  const multiPaths = multi.map(l => proxyTargetFromPath(parseLink(l).searchParams.get('path')));
  check(
    'مولتی‌لوکیشن CMLiu — DE/NL/IAD/BPB در مسیرها',
    ['ProxyIP.DE.CMLiussss.net:443', 'ProxyIP.NL.CMLiussss.net:443', 'ProxyIP.US.CMLiussss.net:443', 'bpb.yousef.isegaro.com:443'].every(host => multiPaths.includes(host))
  );

  const realMulti = await build({
    sb: 'yes', placement: 'off', proxyMode: 'multi_cmliu',
    proxyMultiRegions: 'DE,NL,GB,US,JP', p: ''
  });
  const realMultiPathList = realMulti.map(l => parseLink(l).searchParams.get('path') || '');
  const realMultiTargets = realMultiPathList.map(proxyTargetFromPath);
  check(
    'مولتی‌لوکیشن واقعی — هر کشور در ProxyIP مسیر، بدون pl',
    ['ProxyIP.DE.CMLiussss.net:443', 'ProxyIP.NL.CMLiussss.net:443', 'ProxyIP.GB.CMLiussss.net:443', 'ProxyIP.US.CMLiussss.net:443', 'ProxyIP.JP.CMLiussss.net:443'].every(host => realMultiTargets.includes(host)) &&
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
  const manualTargets = manualProxy.map(l => proxyTargetFromPath(parseLink(l).searchParams.get('path')));
  check(
    'ProxyIP دستی چندتایی — هر دو مقصد در ساب',
    manualTargets.includes('ProxyIP.DE.CMLiussss.net:443') && manualTargets.includes('ProxyIP.NL.CMLiussss.net:443')
  );

  const xhttpProxy = await build({ ex: 'yes', et: 'no', es: 'no', sb: 'yes', placement: 'manual_placement:AMS', proxyMode: 'sync_placement' });
  const xhttpLink = xhttpProxy.find(l => String(l).includes('type=xhttp'));
  check(
    'xHTTP — proxyip و ed در مسیر',
    Boolean(xhttpLink) &&
      proxyTargetFromPath(parseLink(xhttpLink).searchParams.get('path')) === 'ProxyIP.NL.CMLiussss.net:443' &&
      (parseLink(xhttpLink).searchParams.get('path') || '').includes('ed=2048')
  );
}

// ۳) منطقه و آدرس دستی
{
  const manual = await build({ ena: 'no', epi: 'yes', yxby: 'no', yx: '104.16.0.9:2053#آلمان' });
  check('آدرس دستی', manual.some(l => parseLink(l).hostname === '104.16.0.9' && parseLink(l).port === '2053'));

  const manualPorts = await build({
    ena: 'no', epi: 'yes', epd: 'no', egi: 'no', yxby: 'no', yxURL: '',
    ports: '2053,2083,2096', httpPorts: '8080,8880,2052',
    yx: '104.16.0.11#a,104.16.0.12#b,104.16.0.13#c'
  });
  const selectedPorts = new Set(manualPorts.map(l => parseLink(l).port));
  check(
    'همهٔ پورت‌های TLS و HTTP انتخاب‌شده روی آدرس‌های دستی اعمال می‌شوند',
    ['2053', '2083', '2096', '8080', '8880', '2052'].every(port => selectedPorts.has(port)),
    [...selectedPorts].join(',')
  );

  // حالت خودکار (subNodeCount=0) نباید هیچ سقف ثابتی داشته باشد و تعداد نود
  // باید با تعداد پورت‌های انتخابی بالا برود؛ یک آدرس و یک پروتکل، بدون WARP.
  const autoManual = { ena: 'no', epi: 'yes', yxby: 'no', yx: '104.16.0.20:443#one' };
  const autoOne = await build({ ...autoManual, ports: '443', httpPorts: '' });
  const autoSix = await build({ ...autoManual, ports: '443,2053,2083', httpPorts: '80,8080,8880' });
  check(
    'حالت خودکار — تعداد نود متناسب با پورت‌های انتخابی',
    autoOne.length === 1 && autoSix.length === 6 && autoSix.length === autoOne.length * 6,
    `${autoOne.length} → ${autoSix.length}`
  );

  // عدد صریح تنظیمات باید دقیقاً رعایت شود (بدون سقف ۳۵۰ قدیمی).
  const manyAddresses = Array.from({ length: 20 }, (_, i) => `104.16.${i + 1}.20:443#n${i}`).join(',');
  const many = await build({
    ena: 'no', epi: 'yes', yxby: 'no', yx: manyAddresses,
    ev: 'yes', et: 'yes', ex: 'yes', es: 'yes',
    ports: '443,2053,2083', httpPorts: '80,8080,8880', subNodeCount: 500,
    warp: 'no', warpPro: 'no', warpMl: 'no', warpMasque: 'no', ovpn: 'no'
  });
  check(
    'عدد نود درخواستی دقیقاً رعایت می‌شود (بدون سقف ۳۵۰ قدیمی)',
    many.length === 500 && many.length <= MAX_SUB_NODE_COUNT,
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

// ۵) WARP
{
  const warp = await build({ warp: 'yes', warpMtu: '1240', warpDns: 'both', awgv: '3', warpObf: 'off' });
  const wg = warp.filter(l => scheme(l) === 'wireguard');
  check('WARP ساخته می‌شود', wg.length >= 1, `${wg.length} node`);
  check('WARP MTU', wg.every(l => parseLink(l).searchParams.get('mtu') === '1240'));
  check('WARP DNS', wg.every(l => parseLink(l).searchParams.get('dns') === '1.1.1.1,1.0.0.1'));
  check('WARP نسخهٔ AmneziaWG', wg.every(l => parseLink(l).searchParams.get('awg') === '3'));

  const obfAll = (await build({ warp: 'yes', warpObf: 'all' })).filter(l => scheme(l) === 'wireguard');
  const obfOne = (await build({ warp: 'yes', warpObf: 'stealth' })).filter(l => scheme(l) === 'wireguard');
  const obfOff = (await build({ warp: 'yes', warpObf: 'off' })).filter(l => scheme(l) === 'wireguard');
  check('WARP پروفایل مبهم‌سازی', obfAll.length === obfOff.length + 4 && obfOne.length === obfOff.length + 1, `${obfOff.length}/${obfOne.length}/${obfAll.length}`);

  const pro = (await build({ warp: 'no', warpPro: 'yes', warpObf: 'off' })).filter(l => scheme(l) === 'wireguard');
  check('WARP PRO مستقل از WARP', pro.length === 1 && decodeURIComponent(String(pro[0]).split('#')[1]).includes('PRO'), decodeURIComponent(String(pro[0] || '').split('#')[1] || ''));

  const warpOff = (await build({ warp: 'no', warpPro: 'no', warpMl: 'no' })).filter(l => scheme(l) === 'wireguard');
  check('خاموش‌کردن کامل WARP', warpOff.length === 0);

  const ml = (await build({ warp: 'no', warpMl: 'yes', warpCount: 3, warpObf: 'off', warpFamily: 'domain' })).filter(l => scheme(l) === 'wireguard');
  check('WARP چندلوکیشن — تعداد', ml.length === 3, `${ml.length}`);
  check('WARP چندلوکیشن — خانوادهٔ دامنه', ml.every(l => parseLink(l).hostname === 'engage.cloudflareclient.com'));

  const mlV4 = (await build({ warp: 'no', warpMl: 'yes', warpCount: 2, warpObf: 'off', warpFamily: 'v4' })).filter(l => scheme(l) === 'wireguard');
  const mlV6 = (await build({ warp: 'no', warpMl: 'yes', warpCount: 2, warpObf: 'off', warpFamily: 'v6' })).filter(l => scheme(l) === 'wireguard');
  check('WARP چندلوکیشن — فقط IPv4', mlV4.length === 2 && mlV4.every(l => /^\d+\.\d+\.\d+\.\d+$/.test(parseLink(l).hostname)), mlV4.map(l => parseLink(l).hostname).join(','));
  check('WARP چندلوکیشن — فقط IPv6', mlV6.length === 2 && mlV6.every(l => parseLink(l).hostname.includes(':')), mlV6.map(l => parseLink(l).hostname).join(','));
}

// ۵-ب) گزینه‌های سطح کلاینت (DoH / TCP / UDP) در خروجی Clash
{
  const links = await build();
  const on = generateClashConfig(links, { doh: 'yes', tcp: 'yes', udp: 'yes', customDNS: 'https://1.1.1.1/dns-query' });
  const off = generateClashConfig(links, { doh: 'no', tcp: 'no', udp: 'no', customDNS: 'https://1.1.1.1/dns-query' });
  check('کلاینت: DoH / TCP / UDP', on.includes('tcp-concurrent: true') && off.includes('tcp-concurrent: false') && off.includes('udp: false') && on.includes('udp: true'));
}

// ۶) OpenVPN — پارس، فیلتر کشور/پروتکل، پروفایل‌های تنظیم
{
  const profile = [
    'client',
    'proto udp',
    'remote 1.2.3.4 1194',
    '<ca>',
    'CA',
    '</ca>',
    ''
  ].join('\n');
  const b64 = Buffer.from(profile, 'utf8').toString('base64');
  const cols = ['server01', '1.2.3.4', '1194', 'udp', 'DE', '', 'DE', '', '', '', '', '', '', '', b64];
  const csv = cols.join(',');

  const all = parseOpenVpnList(csv, { ovpn: 'yes', ovpnCount: 4 });
  const udp = parseOpenVpnList(csv, { ovpn: 'yes', ovpnCount: 4, ovpnProto: 'udp' });
  const tcp = parseOpenVpnList(csv, { ovpn: 'yes', ovpnCount: 4, ovpnProto: 'tcp' });
  const wrongCountry = parseOpenVpnList(csv, { ovpn: 'yes', ovpnCount: 4, ovpnCountries: 'NL' });
  check('OpenVPN پارس پروفایل', all.length === 1 && all[0].proto === 'udp');
  check('OpenVPN فیلتر UDP/TCP', udp.length === 1 && tcp.length === 0);
  check('OpenVPN فیلتر کشور', wrongCountry.length === 0);

  const variants = [
    { id: 'balanced', mtu: 1400, dns: '1.1.1.1' },
    { id: 'mobile', mtu: 1240, dns: '1.0.0.1' }
  ].map(preset => buildOvpnVariant(profile, { server: '1.2.3.4', port: 1194 }, preset, 'seed'));
  check('OpenVPN پروفایل تنظیم', variants[0].includes('tun-mtu ') && variants[0] !== variants[1]);
  check('OpenVPN انتخاب پروفایل تنظیم', resolveOvpnTuningPresets('mobile').length === 1 && resolveOvpnTuningPresets('mobile')[0].id === 'mobile' && resolveOvpnTuningPresets('all').length === 3);

  const allTuning = resolveOvpnTuningPresets('all').map(preset => buildOvpnVariant(profile, { server: '1.2.3.4', port: 1194 }, preset, 'seed'));
  check('OpenVPN هر سه پروفایل خروجی', allTuning.length === 3 && new Set(allTuning).size === 3);
}

// ——— استخر آی‌پی و پراکسی‌های اسکن‌شده (miliscanner) ———
{
  const scanned = await import('../src/config/proxyPool.js');
  const poolMod = await import('../src/config/ipPool.js');
  const { proxyIpHostForCode } = await import('../src/config/defaults.js');
  const { resolveSanctionsProxy, resolveCountryEgressProxies } = await import('../src/subscription/generator.js');

  check('فهرست پراکسی اسکن‌شده بارگذاری شد', scanned.SCANNED_PROXIES.length > 3000 && Object.keys(scanned.SCANNED_COUNTRY_COUNTS).length >= 19,
    scanned.SCANNED_PROXIES.length + ' proxy');
  check('آی‌پی اسکن‌شده به استخر تصادفی اضافه شد', poolMod.IP_POOL.length > 3700 && poolMod.IP_POOL.some(item => item.cc === 'PL'));
  check('نام کشورهای تازه در پنل', poolMod.poolCountryName('PL') === 'لهستان' && poolMod.poolCountryName('ES') === 'اسپانیا');

  const plPool = poolMod.pickPoolIps(5, 'PL');
  check('آی‌پی تصادفی فقط از کشور خواسته‌شده', plPool.length === 5 && plPool.every(item => item.cc === 'PL'));

  const plSanction = resolveSanctionsProxy({ region: 'PL' }, 'u1');
  check('تحریم‌شکن PL از پراکسی زندهٔ همان کشور', scanned.scannedProxiesFor('PL').some(item => item.value === plSanction), plSanction);

  const trHost = proxyIpHostForCode('TR');
  check('ترکیه به دامنهٔ مرده وصل نیست', !!trHost && !/CMLiussss/i.test(trHost) && /:\d+$/.test(trHost), trHost);
  check(
    'مقدار خراب ProxyIP نادیده گرفته می‌شود',
    sanitizeProxyTarget('undefined:443') === '' && sanitizeProxyTarget('null') === '' &&
      sanitizeProxyTarget('[object Object]') === '' && sanitizeProxyTarget('') === '' &&
      resolveProxyIpValue('undefined:443', 'FRA') === proxyIpHostForCode('DE'),
    resolveProxyIpValue('undefined:443', 'FRA')
  );
  check(
    'توکن مسیر ProxyIP رفت‌وبرگشت می‌شود و آدرس را لو نمی‌دهد',
    decodeProxyTargetToken(encodeProxyTargetToken('130.94.1.177:443')) === '130.94.1.177:443' &&
      !encodeProxyTargetToken('130.94.1.177:443').includes('130.94') &&
      encodeProxyTargetToken('130.94.1.177:443').startsWith('px.')
  );
  check(
    'ورکر توکن مسیر را به همان مقصد برمی‌گرداند',
    resolveProxyIpValue(encodeProxyTargetToken('89.45.45.144:443'), 'FRA') === '89.45.45.144:443'
  );
  const locationCodes = [...new Set(PROXYIP_REGIONS.filter(row => row.country).map(row => row.country))];
  const badEgress = [];
  for (const cc of locationCodes) {
    const resolved = await resolveCountryEgressProxies(cc, {});
    const candidates = countryProxyCandidates(cc);
    if (!resolved.proxies.length || !resolved.proxies.every(value => isRealCountryProxy(cc, value))) {
      badEgress.push(cc + ':' + (resolved.proxies.join('|') || 'empty'));
    } else if (!candidates.length || !candidates.every(value => isRealCountryProxy(cc, value))) {
      badEgress.push(cc + ':candidates');
    }
  }
  check(
    'همهٔ لوکیشن‌های پنل پراکسی واقعی همان کشور دارند',
    badEgress.length === 0 && locationCodes.length >= 23,
    badEgress.join(' , ') || locationCodes.length + ' کشور'
  );
  const trEgress = await resolveCountryEgressProxies('TR', {});
  check(
    'خروجی کشور TR فقط از پراکسی واقعی همان کشور',
    trEgress.proxies.length > 0 && trEgress.proxies.every(value => scanned.scannedProxiesFor('TR').some(item => item.value === value)) &&
      !trEgress.proxies.some(value => /CMLiussss/i.test(value)),
    trEgress.proxies.join(' , ')
  );
  check('کشور تازهٔ AU دامنهٔ زندهٔ رسمی دارد', /^ProxyIP\.AU\.CMLiussss\.net:\d+$/.test(proxyIpHostForCode('AU')));

  const esEgress = await resolveCountryEgressProxies('ES', {});
  check('خروجی کشور ES از پراکسی واقعی است', esEgress.proxies.length > 0 && scanned.scannedProxiesFor('ES').some(item => esEgress.proxies.includes(item.value)));
}

// ۴) نسخهٔ ۳.۲۰ — پریست‌های VLESS-only، پورت ۴۴۳/۸۰ و پروفایل آدرس ۵-از-هر-کشور
{
  const badPresets = Object.values(USER_PRESETS).filter(preset => {
    const c = preset.configOverrides || {};
    return c.ev !== 'yes' || c.et !== 'no' || c.ex !== 'no' || c.es !== 'no'
      || c.ports !== '443' || c.httpPorts !== '80';
  });
  check(
    'همهٔ دکمه‌های آماده فقط VLESS روی پورت ۴۴۳ و ۸۰ هستند',
    badPresets.length === 0,
    badPresets.map(p => p.id).join(',') || 'همه سالم'
  );

  const oneCountry = buildRandomUserAddressMix({ poolCountries: 'DE', perCountry: 5, ipv6Count: 3, domainCount: 4 });
  const twoCountries = buildRandomUserAddressMix({ poolCountries: 'DE,NL', perCountry: 5, ipv6Count: 3, domainCount: 4 });
  check(
    'استخر آدرس پریست: ۵ آی‌پی از هر کشور + IPv6 + دامنه',
    oneCountry.counts.ipv4 === 5 && twoCountries.counts.ipv4 === 10
      && oneCountry.counts.ipv6 >= 1 && oneCountry.counts.domain >= 1,
    `DE=${oneCountry.counts.ipv4} DE+NL=${twoCountries.counts.ipv4} v6=${oneCountry.counts.ipv6} dom=${oneCountry.counts.domain}`
  );

  check(
    'آدرس‌های پریست شامل IPv6 و دامنه در yx هستند',
    /\[.*:.*\]#IPv6/.test(oneCountry.yx) && oneCountry.yx.split(',').length >= 9,
    oneCountry.yx.split(',').length + ' خط'
  );

  const perCountry = pickPoolIpsPerCountry(5, 'DE');
  check(
    'انتخاب کشوری استخر ۵ آی‌پی یکتا می‌دهد',
    perCountry.length === 5 && new Set(perCountry.map(i => i.ip)).size === 5
  );

  check(
    'استخر آی‌پی نسخهٔ ۳.۲۰: بیش از ۴۷۰۰ آی‌پی در ۶۰+ کشور و ۶۰۰+ آی‌پی نسخهٔ ۶',
    IP_POOL.length > 4700 && IP_POOL_COUNTRIES.length >= 60 && IPV6_POOL.length > 600
      && IP_POOL_COUNTRIES.every(c => IP_POOL_COUNTRY_NAMES[c.cc]),
    `${IP_POOL.length} آی‌پی · ${IP_POOL_COUNTRIES.length} کشور · ${IPV6_POOL.length} IPv6`
  );

  const exact = await build({
    ena: 'no', epi: 'yes', yxby: 'no',
    yx: Array.from({ length: 4 }, (_, i) => `104.16.${i + 1}.30:443#n${i}`).join(','),
    ev: 'yes', et: 'no', ex: 'no', es: 'no',
    ports: '443', httpPorts: '80', subNodeCount: 12,
    warp: 'no', warpPro: 'no', warpMl: 'no', warpMasque: 'no', ovpn: 'no'
  });
  check(
    'موتور، تعداد درخواستی کمتر از منابع را دقیقاً می‌سازد (بدون کف)',
    exact.length === 12,
    `${exact.length} نود`
  );
}

// ۵) نام نودها در کلاینت‌ها: «نام کاربر | کشور | Mili پروتکل-پورت #شماره»
{
  const proxyUser = {
    uuid: UUID,
    username: 'ali',
    config: {
      ...base,
      ev: 'yes', et: 'no', ex: 'no', es: 'no',
      ports: '443', httpPorts: '80',
      ena: 'no', epi: 'yes', yxby: 'no',
      yx: '104.16.0.20:443#a,104.16.1.20:2053#b',
      sb: 'yes', proxyMode: 'manual_proxyip', p: 'ProxyIP.DE.CMLiussss.net:443'
    }
  };
  const named = await generateUserNodesList(proxyUser, WORKER, { uuid: UUID + '-names' });
  const namesOf = list => list.map(l => decodeURIComponent(String(l).split('#')[1] || ''));
  const names = namesOf(named);
  check(
    'نام نود: نام کاربر | کشور | Mili پروتکل-پورت #شماره',
    names.length > 0 && names.every(n => /^ali \| .+ \| Mili .+#\d+$/.test(n)),
    names[0]
  );
  check(
    'نام همهٔ نودها یکتاست (کلاینت نودی را جایگزین نمی‌کند)',
    new Set(names).size === names.length,
    `${new Set(names).size}/${names.length}`
  );
  const vlessNames = names.filter(n => n.includes('VLS-'));
  check(
    'کشور نام از مسیر خروج (proxyip) می‌آید نه آی‌پی آدرس',
    vlessNames.length > 0 && vlessNames.every(n => n.includes('آلمان')),
    vlessNames[0]
  );
  const warpUser = {
    uuid: UUID,
    username: 'ali',
    config: { ...base, ev: 'yes', et: 'no', ex: 'no', es: 'no', ports: '443', httpPorts: '80', warp: 'yes', warpCount: '2' }
  };
  const warpLinksNamed = namesOf(await generateUserNodesList(warpUser, WORKER, { uuid: UUID + '-names-warp' }))
    .filter(n => n.includes('Mili WARP'));
  const tr = await generateUserNodesList(proxyUser, WORKER, { uuid: UUID + '-names-tr', country: 'TR' });
  const trNames = namesOf(tr);
  check(
    'نام نود با کشور خروجی انتخاب‌شده هم‌خوان است (TR)',
    trNames.length > 0 && trNames.every(n => n.includes('ترکیه') && n.includes('ali |')),
    trNames[0]
  );

  const warpNames = warpLinksNamed;
  check(
    'نام نودهای WARP هم شمارهٔ یکتا دارد',
    warpNames.length > 0 && warpNames.every(n => /#\d+$/.test(n)),
    warpNames[0] || '—'
  );
}

const failed = results.filter(r => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
globalThis.fetch = realFetch;
if (failed.length) process.exitCode = 1;
