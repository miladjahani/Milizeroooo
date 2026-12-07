// ============================================================================
// miliconfig v3.20 - پریست‌های ساخت سریع کاربر
// هر پریست تنظیمات موتور مخصوص خودش را دارد (فرگمنت، خروجی، WARP و...).
// قاعدهٔ ثابت نسخهٔ ۳.۲۰: پروتکل همهٔ پریست‌ها فقط VLESS است و پورت‌ها همیشه
// ۴۴۳ (TLS) و ۸۰ (HTTP) هستند؛ بقیهٔ تنظیمات سبک هر پریست تعیین می‌کند.
// استخر آدرس هر پریست هم «۵ آی‌پی از هر کشور + IPv6 + دامنه» است.
// ============================================================================

import {
  CONFIG_DEFAULTS,
  DIRECT_DOMAINS,
  normalizeEffectiveConfig,
  OFFICIAL_DIRECT_IPV6
} from './defaults.js';
import { EDGE_PROXY_IPS, GLOBAL_HTTP_SOURCES, GLOBAL_SOCKS5_SOURCES } from './sources.js';
import { IPV6_POOL, pickPoolIpsPerCountry, poolCountryName } from './ipPool.js';

// حداقل‌های مشترک همهٔ پریست‌ها: فقط VLESS روی ۴۴۳ و ۸۰
const VLESS_ONLY_BASE = {
  ev: 'yes', // VLESS روشن
  et: 'no', // Trojan خاموش
  ex: 'no', // xHTTP خاموش
  es: 'no', // Shadowsocks خاموش
  ports: '443',
  httpPorts: '80',
  tcp: 'yes',
  udp: 'yes'
};

// استخر آدرس هر کاربر: IPv4 از مخزن (به‌صورت پیش‌فرض ۵ آی‌پی از هر کشور)،
// IPv6 از استخر نسخهٔ ۶ و دامنه‌ها از فهرست مستقیم. آدرس‌های تکراری کاربران
// قبلی کنار گذاشته می‌شوند تا هر کاربر مجموعهٔ اختصاصی خودش را بگیرد.
export function collectUserAddressUsage(users = []) {
  const hosts = new Set();
  const urls = new Set();
  const addHost = (value) => {
    let text = String(value || '').trim();
    if (!text) return;
    text = text.split('#')[0].trim();
    if (/^[a-z0-9+.-]+:\/\//i.test(text)) text = text.replace(/^[a-z0-9+.-]+:\/\//i, '');
    if (text.includes('@')) text = text.split('@').pop();
    if (text.startsWith('[')) {
      const close = text.indexOf(']');
      text = close > -1 ? text.slice(1, close) : text;
    } else if ((text.match(/:/g) || []).length === 1) {
      text = text.split(':')[0];
    }
    text = text.trim().toLowerCase();
    if (text) hosts.add(text);
  };
  for (const user of (Array.isArray(users) ? users : [])) {
    const cfg = user?.config || {};
    String(cfg.yx || '').split(',').map(s => s.trim()).filter(Boolean).forEach(addHost);
    addHost(cfg.p);
    addHost(cfg.s);
    String(cfg.yxURL || '').split(',').map(s => s.trim()).filter(Boolean).forEach(url => urls.add(url));
  }
  return { hosts, urls };
}

function mixShuffle(list, random) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function buildRandomUserAddressMix(options = {}) {
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const used = collectUserAddressUsage(options.existingUsers || []);
  const manualYx = String(options.extraYx || '').split(',').map(s => s.trim()).filter(Boolean);
  const manualUrls = String(options.extraYxURL || '').split(',').map(s => s.trim()).filter(Boolean);
  manualYx.forEach(line => {
    let host = line.split('#')[0].trim().replace(/^[a-z0-9+.-]+:\/\//i, '').split('@').pop();
    if (host.startsWith('[')) host = host.slice(0, host.indexOf(']'));
    else if ((host.match(/:/g) || []).length === 1) host = host.split(':')[0];
    if (host) used.hosts.add(host.toLowerCase());
  });
  manualUrls.forEach(url => used.urls.add(url));

  // IPv4: ۵ آی‌پی تصادفی از هر کشور استخر (کشورهای پریست یا همهٔ کشورها).
  // آی‌پی‌های مصرف‌شدهٔ کاربران قبلی رد می‌شوند تا ساب‌ها روی هم نیفتند.
  const perCountry = Math.max(1, parseInt(options.perCountry ?? 5, 10) || 5);
  const ipv4 = [];
  for (const item of mixShuffle(pickPoolIpsPerCountry(perCountry, options.poolCountries || '', random), random)) {
    const host = String(item.ip || '').toLowerCase();
    if (!host || used.hosts.has(host)) continue;
    used.hosts.add(host);
    ipv4.push({ host, label: poolCountryName(item.cc), cc: item.cc });
  }

  // IPv6: ترکیب استخر نسخهٔ ۶ (نسخهٔ ۳.۱۷) با آی‌پی‌های رسمی کلادفلر
  const ipv6Count = Math.max(0, parseInt(options.ipv6Count ?? 3, 10) || 0);
  const ipv6 = [];
  const v6Seen = new Set();
  for (const host of mixShuffle([...IPV6_POOL, ...OFFICIAL_DIRECT_IPV6], random)) {
    if (ipv6.length >= ipv6Count) break;
    const key = String(host || '').trim().toLowerCase();
    if (!key || v6Seen.has(key) || used.hosts.has(key)) continue;
    v6Seen.add(key);
    used.hosts.add(key);
    ipv6.push(key);
  }

  // دامنه‌ها: آدرس نود همان دامنهٔ مستقیم کلادفلر است (برای پینگ سالم)
  const domainCount = Math.max(0, parseInt(options.domainCount ?? 4, 10) || 0);
  const domainSeen = new Set();
  const domains = [];
  for (const item of mixShuffle(DIRECT_DOMAINS, random)) {
    if (domains.length >= domainCount) break;
    const host = String(item.domain || '').toLowerCase();
    if (!host || domainSeen.has(host) || used.hosts.has(host)) continue;
    domainSeen.add(host);
    used.hosts.add(host);
    domains.push({ host, label: item.name || host });
  }

  const proxyIps = [];
  for (const item of mixShuffle(EDGE_PROXY_IPS, random)) {
    if (proxyIps.length >= (options.proxyIpCount ?? 6)) break;
    const host = String(item.domain || '').toLowerCase();
    if (!host || used.hosts.has(host)) continue;
    used.hosts.add(host);
    proxyIps.push({ host, label: item.region || 'ProxyIP' });
  }

  const socksFeeds = [];
  for (const url of mixShuffle(GLOBAL_SOCKS5_SOURCES, random)) {
    if (socksFeeds.length >= (options.socksFeedCount ?? 2)) break;
    if (!url || used.urls.has(url)) continue;
    used.urls.add(url);
    socksFeeds.push(url);
  }
  const httpFeeds = [];
  for (const url of mixShuffle(GLOBAL_HTTP_SOURCES, random)) {
    if (httpFeeds.length >= (options.httpFeedCount ?? 2)) break;
    if (!url || used.urls.has(url)) continue;
    used.urls.add(url);
    httpFeeds.push(url);
  }

  const autoYx = [
    ...ipv4.map(item => `${item.host}#${item.label}`),
    ...ipv6.map(host => `[${host}]#IPv6`),
    ...domains.map(item => `${item.host}#${item.label}`)
    // دامنه‌های ProxyIP عمداً در Address نود قرار نمی‌گیرند؛ فقط مقصد مسیر
    // (proxyip= در path) هستند و Address باید یک آدرس واقعی برای پینگ باشد.
  ];
  const seenYx = new Set();
  const yx = [...manualYx, ...autoYx].filter(line => {
    const key = line.split('#')[0].trim().toLowerCase();
    if (!key || seenYx.has(key)) return false;
    seenYx.add(key);
    return true;
  }).join(',');
  const yxURL = [...new Set([...manualUrls, ...socksFeeds, ...httpFeeds])].join(',');
  return {
    yx,
    yxURL,
    counts: {
      ipv4: ipv4.length,
      ipv6: ipv6.length,
      domain: domains.length,
      proxyIp: proxyIps.length,
      socks: socksFeeds.length,
      http: httpFeeds.length
    }
  };
}

export const USER_PRESETS = {
  'iran-fast': {
    id: 'iran-fast',
    title: 'ایران — پرسرعت و ضد فیلتر (پیشنهادی)',
    subtitle: 'همراه اول · ایرانسل · مخابرات · دور زدن فیلتر Pages.dev',
    badges: ['VLESS · 443/80', 'فرگمنت 10-30/100-200', '۵ آی‌پی از هر کشور'],
    recommended: true,
    nodeScope: 'all',
    subNodeCount: 0,
    dataLimitGb: 0,
    expireDays: 0,
    ipLimit: 3,
    startOnFirstUse: true,
    poolCountries: 'DE',
    poolCount: 8,
    poolPerCountry: 5,
    poolIpv6: 3,
    poolDomains: 4,
    configOverrides: {
      ...VLESS_ONLY_BASE,
      fp: 'chrome',
      frag: 'yes',
      fragmentPreset: 'mci',
      fragmentLength: '100-200',
      fragmentInterval: '10-20',
      fragmentPackets: 'tlshello',
      ech: 'no',
      dkby: 'no',
      epd: 'yes',
      epi: 'yes',
      egi: 'yes',
      ena: 'yes',
      ipv4: 'yes',
      ipv6: 'yes',
      sb: 'yes',
      sourceEngine: 'cfnew',
      sbRegion: 'DE',
      proxyMode: 'manual_proxyip',
      proxyRegion: 'DE',
      ipRotation: 'off',
      warp: 'yes',
      warpCount: '3',
      warpMasque: 'no'
    }
  },
  'pages-iran': {
    id: 'pages-iran',
    title: 'ایران — ضد فیلتر قوی (ویژه Pages.dev فیلترشده)',
    subtitle: 'عبور از فیلترینگ SNI و مسدودی دامنهٔ pages.dev و workers.dev',
    badges: ['VLESS · 443/80', 'ECH + DoH', 'فرگمنت خاموش'],
    recommended: false,
    nodeScope: 'all',
    subNodeCount: 0,
    dataLimitGb: 0,
    expireDays: 0,
    ipLimit: 2,
    startOnFirstUse: true,
    poolCountries: 'DE,NL',
    poolCount: 8,
    poolPerCountry: 5,
    poolIpv6: 3,
    poolDomains: 4,
    configOverrides: {
      ...VLESS_ONLY_BASE,
      fp: 'chrome',
      alpn: 'h2,http/1.1',
      frag: 'no',
      fragmentPreset: 'off',
      fragmentLength: '10-30',
      fragmentInterval: '20-40',
      fragmentPackets: 'tlshello',
      ech: 'yes',
      dkby: 'no',
      epd: 'yes',
      epi: 'yes',
      egi: 'yes',
      ena: 'yes',
      ipv4: 'yes',
      ipv6: 'yes',
      sb: 'yes',
      sourceEngine: 'cfnew',
      sbRegion: 'NL',
      proxyMode: 'manual_proxyip',
      proxyRegion: 'NL',
      ipRotation: 'off',
      warp: 'yes',
      warpCount: '3',
      warpMasque: 'no'
    }
  },
  'iran-heavy': {
    id: 'iran-heavy',
    title: 'ایران — مصرف سنگین (نامحدود)',
    subtitle: 'استریم · بازی · دانلود · OpenVPN',
    badges: ['VLESS · 443/80', 'بدون فرگمنت', 'OpenVPN + WARP'],
    recommended: false,
    nodeScope: 'all',
    subNodeCount: 0,
    dataLimitGb: 0,
    expireDays: 0,
    ipLimit: 5,
    startOnFirstUse: true,
    poolCountries: 'TR,DE',
    poolCount: 8,
    poolPerCountry: 5,
    poolIpv6: 3,
    poolDomains: 4,
    configOverrides: {
      ...VLESS_ONLY_BASE,
      fp: 'safari',
      frag: 'no',
      fragmentPreset: 'off',
      fragmentLength: '50-100',
      fragmentInterval: '5-10',
      fragmentPackets: 'tlshello',
      ech: 'no',
      dkby: 'no',
      epd: 'yes',
      epi: 'yes',
      egi: 'yes',
      ena: 'yes',
      ipv4: 'yes',
      ipv6: 'yes',
      sb: 'yes',
      sourceEngine: 'cfnew',
      sbRegion: 'TR',
      proxyMode: 'manual_proxyip',
      proxyRegion: 'TR',
      ipRotation: 'off',
      warp: 'yes',
      warpCount: '3',
      warpMasque: 'no',
      ovpn: 'yes',
      ovpnCount: '4',
      ovpnProto: 'auto',
      ovpnTuning: 'all'
    }
  },
  'international': {
    id: 'international',
    title: 'بین‌المللی — بدون فرگمنت',
    subtitle: 'اینترنت بدون محدودیت · سرعت حداکثری',
    badges: ['VLESS · 443/80', 'WARP MASQUE', 'بدون فرگمنت'],
    recommended: false,
    nodeScope: 'all',
    subNodeCount: 0,
    dataLimitGb: 0,
    expireDays: 0,
    ipLimit: 6,
    startOnFirstUse: true,
    poolCountries: 'US,DE,GB,NL',
    poolCount: 8,
    poolPerCountry: 5,
    poolIpv6: 3,
    poolDomains: 4,
    configOverrides: {
      ...VLESS_ONLY_BASE,
      fp: 'safari',
      alpn: 'h2,http/1.1',
      frag: 'no',
      fragmentPreset: 'off',
      ech: 'no',
      dkby: 'no',
      epd: 'yes',
      epi: 'no',
      egi: 'yes',
      ena: 'yes',
      ipv4: 'yes',
      ipv6: 'yes',
      sb: 'no',
      sourceEngine: 'cfnew',
      sbRegion: 'US',
      proxyMode: 'manual_proxyip',
      proxyRegion: 'IAD',
      ipRotation: 'off',
      warp: 'yes',
      warpCount: '3',
      warpMasque: 'yes',
      warpMasqueCount: '2'
    }
  },
  'multi-location': {
    id: 'multi-location',
    title: 'چند لوکیشن واقعی — ProxyIP',
    subtitle: 'خروجی هر نود از کشور خودش؛ آدرس نود فقط برای پینگ',
    badges: ['VLESS · 443/80', '۱۲ خروجی واقعی', '۵ کشور در ساب'],
    recommended: false,
    nodeScope: 'all',
    subNodeCount: 0,
    dataLimitGb: 0,
    expireDays: 0,
    ipLimit: 4,
    startOnFirstUse: true,
    poolCountries: 'DE,NL,US,TR,FR,GB',
    poolCount: 12,
    poolPerCountry: 2,
    poolIpv6: 2,
    poolDomains: 3,
    configOverrides: {
      ...VLESS_ONLY_BASE,
      fp: 'firefox',
      frag: 'no',
      fragmentPreset: 'off',
      fragmentLength: '20-50',
      fragmentInterval: '10-20',
      fragmentPackets: 'tlshello',
      ech: 'no',
      dkby: 'no',
      epd: 'yes',
      epi: 'yes',
      egi: 'yes',
      ena: 'yes',
      ipv4: 'yes',
      ipv6: 'yes',
      sb: 'yes',
      sourceEngine: 'cfnew',
      sbRegion: 'DE',
      placement: 'off',
      proxyMode: 'multi_cmliu',
      proxyRegion: 'DE',
      proxyMultiRegions: 'DE,NL,GB,FR,FI,SE,CH,SG,JP,KR,HK,US',
      ipRotation: 'off',
      warp: 'yes',
      warpCount: '2',
      warpMl: 'no',
      warpMasque: 'no'
    }
  },
  'nexus-clean': {
    id: 'nexus-clean',
    title: 'آی‌پی تمیز — خروجی کشور',
    subtitle: 'آی‌پی‌های تمیز · کشور خروجی یکدست',
    badges: ['VLESS · 443/80', 'ProxyIP کشوری', 'فرگمنت سبک'],
    recommended: false,
    nodeScope: 'all',
    subNodeCount: 0,
    dataLimitGb: 0,
    expireDays: 0,
    ipLimit: 3,
    startOnFirstUse: true,
    poolCountries: 'DE,NL,US,GB',
    poolCount: 8,
    poolPerCountry: 5,
    poolIpv6: 3,
    poolDomains: 4,
    configOverrides: {
      ...VLESS_ONLY_BASE,
      sourceEngine: 'nexus',
      region: 'DE',
      frag: 'yes',
      fragmentPreset: 'mci',
      ech: 'no',
      dkby: 'no',
      epd: 'yes',
      epi: 'yes',
      egi: 'no',
      ena: 'yes',
      ipv4: 'yes',
      ipv6: 'yes',
      sb: 'yes',
      proxyMode: 'manual_proxyip',
      proxyRegion: 'DE',
      ipRotation: 'off',
      warp: 'yes',
      warpCount: '3',
      warpMasque: 'no'
    }
  },
  'direct-only': {
    id: 'direct-only',
    title: 'فقط سرور اصلی (بدون CDN)',
    subtitle: 'وقتی مسیر CDN مشکل دارد یا تست خود سرور',
    badges: ['VLESS · 443/80', 'فقط نود سرور اصلی', 'بدون لوکیشن'],
    recommended: false,
    nodeScope: 'origin',
    subNodeCount: 0,
    dataLimitGb: 0,
    expireDays: 0,
    ipLimit: 50,
    startOnFirstUse: true,
    poolCountries: '',
    poolCount: 0,
    poolPerCountry: 0,
    poolIpv6: 0,
    poolDomains: 0,
    configOverrides: {
      ...VLESS_ONLY_BASE,
      ena: 'yes',
      epd: 'no',
      epi: 'no',
      egi: 'no',
      ech: 'no',
      frag: 'no',
      fragmentPreset: 'off',
      yxby: 'yes'
    }
  }
};

export function buildUserDefaultConfig(basePanelConfig = {}, presetId = 'iran-fast', customOverrides = {}) {
  const preset = USER_PRESETS[presetId] || USER_PRESETS['iran-fast'];
  return normalizeEffectiveConfig({
    ...CONFIG_DEFAULTS,
    ...(basePanelConfig || {}),
    ...(preset.configOverrides || {}),
    // ۰ = خودکار؛ موتور دقیقاً بر اساس تنظیمات (پروتکل، پورت، آدرس، کشور)
    // نود می‌سازد و هیچ کف/سقف ثابتی اعمال نمی‌شود.
    subNodeCount: 0,
    ...(customOverrides || {})
  });
}

