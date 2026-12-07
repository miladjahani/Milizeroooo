// ============================================================================
// miliconfig v3.1 - موتور هسته پروکسی (VLESS + Trojan + xhttp + SOCKS5/HTTP + GrainTCP)
// هستهٔ پروکسی ورکر + احراز هویت چندکاربره D1 و ثبت ترافیک
// ============================================================================

import { connect as cfConnect } from 'cloudflare:sockets';
import { PROXYIP_FALLBACKS, countryProxyCandidates, resolveProxyIpValue } from '../config/defaults.js';
import { isPrivateOrReservedTarget, isValidUuid, parseAddressAndPort, sha224Hex, sharedDecoder, timingSafeEqualStr } from './utils.js';
import { getXhttpPaddingMeta, selectFallbackProxyAddress } from '../subscription/generator.js';
import { recordUserActivity } from '../db/d1.js';
import { SsAeadSession } from './shadowsocksAead.js';

const ADDR_TYPE_IPV4 = 1;
const ADDR_TYPE_DOMAIN = 2;
const ADDR_TYPE_IPV6 = 3;

const PROXY_KIND_SOCKS5 = 'p5';
const PROXY_KIND_HTTP = 'pt';
const PROXY_KIND_HTTPS = 'pts';

const CHUNK_SIZE = 64 * 1024;
const DOWNLOAD_PACKET_SIZE = 32 * 1024;
const DOWNLOAD_TAIL = 512;
const DOWNLOAD_DELAY = 0;
const UPLOAD_PACKET_SIZE = 16 * 1024;
const UPLOAD_QUEUE_LIMIT = 4 * 1024 * 1024;
const CONNECT_RACE_COUNT = 2;
const FIRST_BYTE_TIMEOUT = 3500;

// زنجیرهٔ fallback: مقصد اول، سپس Oracle و BPB. این فهرست فقط وقتی استفاده
// می‌شود که مسیر نود proxyip داشته باشد؛ مسیر مستقیم/آدرس‌های دستی دست نمی‌خورند.
function proxyIpFallbackChain(primary = '', extras = PROXYIP_FALLBACKS) {
  const list = [];
  const seen = new Set();
  for (const value of [primary, ...extras]) {
    const text = String(value || '').trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(text);
  }
  return list;
}

// کش هش SHA-224 رمزهای Trojan در حافظه ایزوله برای کاهش مصرف CPU به نزدیک صفر و جلوگیری از Error 1101
const TROJAN_HASH_CACHE = new Map();
async function getCachedTrojanHash(pass = '') {
  const key = String(pass || '');
  if (TROJAN_HASH_CACHE.has(key)) return TROJAN_HASH_CACHE.get(key);
  const h = await sha224Hex(key);
  if (TROJAN_HASH_CACHE.size > 128) TROJAN_HASH_CACHE.clear();
  TROJAN_HASH_CACHE.set(key, h);
  return h;
}

const HEX_TABLE = Array.from({ length: 256 }, (_v, i) => (i + 256).toString(16).slice(1));

export function bytesToUuid(bytes, offset = 0) {
  const s = (
    HEX_TABLE[bytes[offset]] +
    HEX_TABLE[bytes[offset + 1]] +
    HEX_TABLE[bytes[offset + 2]] +
    HEX_TABLE[bytes[offset + 3]] +
    '-' +
    HEX_TABLE[bytes[offset + 4]] +
    HEX_TABLE[bytes[offset + 5]] +
    '-' +
    HEX_TABLE[bytes[offset + 6]] +
    HEX_TABLE[bytes[offset + 7]] +
    '-' +
    HEX_TABLE[bytes[offset + 8]] +
    HEX_TABLE[bytes[offset + 9]] +
    '-' +
    HEX_TABLE[bytes[offset + 10]] +
    HEX_TABLE[bytes[offset + 11]] +
    HEX_TABLE[bytes[offset + 12]] +
    HEX_TABLE[bytes[offset + 13]] +
    HEX_TABLE[bytes[offset + 14]] +
    HEX_TABLE[bytes[offset + 15]]
  ).toLowerCase();
  return isValidUuid(s) ? s : '';
}

export function toUint8Array(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return new Uint8Array(chunk || 0);
}

export function concatUint8Arrays(head, body) {
  const a = toUint8Array(head);
  const b = toUint8Array(body);
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a);
  out.set(b, a.byteLength);
  return out;
}

export function closeSocketSafe(ws) {
  try {
    if (ws && (ws.readyState === 1 || ws.readyState === 2)) ws.close();
  } catch (_e) {}
}

export function parseBase64EarlyData(b64Str) {
  if (!b64Str) return { earlyData: null, error: null };
  try {
    const clean = b64Str.replace(/-/g, '+').replace(/_/g, '/');
    return {
      earlyData: Uint8Array.from(atob(clean), c => c.charCodeAt(0)).buffer,
      error: null
    };
  } catch (error) {
    return { earlyData: null, error };
  }
}

export function parseOutboundProxyConfig(rawAddr) {
  let rem = String(rawAddr || '').trim();
  if (!rem) return null;
  let kind = PROXY_KIND_SOCKS5;
  const lower = rem.toLowerCase();
  if (lower.startsWith('https://')) {
    kind = PROXY_KIND_HTTPS;
    rem = rem.slice(8);
  } else if (lower.startsWith('http://')) {
    kind = PROXY_KIND_HTTP;
    rem = rem.slice(7);
  } else if (lower.startsWith('socks5://')) {
    rem = rem.slice(9);
  } else if (lower.startsWith('socks://')) {
    rem = rem.slice(8);
  }
  const slashIdx = rem.indexOf('/');
  if (slashIdx >= 0) rem = rem.slice(0, slashIdx);
  if (!rem) throw new Error('Invalid proxy address');
  const [hostPart, authPart] = rem.split('@').reverse();
  let username, password, hostname, socksPort;
  if (authPart) {
    const parts = authPart.split(':');
    if (parts.length !== 2) throw new Error('Invalid proxy auth format');
    [username, password] = parts;
  }
  const hostSegments = hostPart.split(':');
  const lastSeg = hostSegments.pop();
  socksPort = Number(lastSeg);
  if (Number.isNaN(socksPort)) {
    if (kind === PROXY_KIND_SOCKS5) throw new Error('Invalid proxy port');
    hostSegments.push(lastSeg);
    socksPort = kind === PROXY_KIND_HTTPS ? 443 : 80;
  }
  hostname = hostSegments.join(':');
  if (!hostname) throw new Error('Empty proxy hostname');
  return { username, password, hostname, socksPort, kind };
}

function createChunkQueue(packetSize, maxBytes = packetSize, maxItems = Math.max(1, maxBytes >> 8)) {
  let queue = [];
  let head = 0;
  let queuedBytes = 0;
  let mergeBuf = null;

  function compact() {
    if (head > 32 && head * 2 >= queue.length) {
      queue = queue.slice(head);
      head = 0;
    }
  }

  function shiftOne() {
    if (head >= queue.length) return null;
    const item = queue[head];
    queue[head++] = undefined;
    queuedBytes -= item.byteLength;
    compact();
    return item;
  }

  return {
    get empty() {
      return head >= queue.length;
    },
    clear() {
      queue = [];
      head = 0;
      queuedBytes = 0;
    },
    sow(data) {
      const len = data?.byteLength || 0;
      if (!len) return true;
      if (queuedBytes + len > maxBytes || queue.length - head >= maxItems) return false;
      queue.push(data);
      queuedBytes += len;
      return true;
    },
    bundle(first = null) {
      first ||= shiftOne();
      if (!first || head >= queue.length || first.byteLength >= packetSize) return [first, false];
      let total = first.byteLength;
      let end = head;
      while (end < queue.length) {
        const next = queue[end];
        const nextTotal = total + next.byteLength;
        if (nextTotal > packetSize) break;
        total = nextTotal;
        end++;
      }
      if (end === head) return [first, false];
      const out = (mergeBuf ||= new Uint8Array(packetSize));
      out.set(first);
      let offset = first.byteLength;
      while (head < end) {
        const item = queue[head];
        queue[head++] = undefined;
        queuedBytes -= item.byteLength;
        out.set(item, offset);
        offset += item.byteLength;
      }
      compact();
      return [out.subarray(0, total), true];
    }
  };
}

function createDownloadCoalescer(ws, onBytesSent = null) {
  const maxPacket = DOWNLOAD_PACKET_SIZE;
  const tail = DOWNLOAD_TAIL;
  const minThreshold = Math.max(4096, tail << 3);
  let buf = new Uint8Array(maxPacket);
  let offset = 0;
  let timer = 0;
  let microScheduled = false;
  let pushSeq = 0;
  let snapSeq = 0;
  let deferCount = 0;

  function flush() {
    if (timer) clearTimeout(timer);
    timer = 0;
    microScheduled = false;
    if (!offset) return;
    if (ws.readyState === 1) {
      ws.send(buf.subarray(0, offset).slice());
      if (onBytesSent) onBytesSent(offset);
    }
    buf = new Uint8Array(maxPacket);
    offset = 0;
    deferCount = 0;
  }

  function schedule() {
    if (timer || microScheduled) return;
    microScheduled = true;
    snapSeq = pushSeq;
    queueMicrotask(() => {
      microScheduled = false;
      if (!offset || timer) return;
      if (maxPacket - offset < tail) return flush();
      timer = setTimeout(() => {
        timer = 0;
        if (!offset) return;
        if (maxPacket - offset < tail) return flush();
        if (deferCount < 2 && (pushSeq !== snapSeq || offset < minThreshold)) {
          deferCount++;
          snapSeq = pushSeq;
          return schedule();
        }
        flush();
      }, Math.max(DOWNLOAD_DELAY, 1));
    });
  }

  return {
    send(chunk) {
      const data = toUint8Array(chunk);
      let pos = 0;
      const len = data.byteLength;
      if (!len) return;
      while (pos < len) {
        if (!offset && len - pos >= maxPacket) {
          const sz = Math.min(maxPacket, len - pos);
          if (ws.readyState === 1) {
            ws.send(pos || sz !== len ? data.subarray(pos, pos + sz) : data);
            if (onBytesSent) onBytesSent(sz);
          }
          pos += sz;
          continue;
        }
        const sz = Math.min(maxPacket - offset, len - pos);
        buf.set(data.subarray(pos, pos + sz), offset);
        offset += sz;
        pos += sz;
        pushSeq++;
        if (offset === maxPacket || maxPacket - offset < tail) flush();
        else schedule();
      }
    },
    flush
  };
}

function openRawSocket(address, port, fetcher = null, options = undefined) {
  const target = { hostname: address, port };
  if (fetcher && typeof fetcher.connect === 'function') {
    return options === undefined ? fetcher.connect(target) : fetcher.connect(target, options);
  }
  return options === undefined ? cfConnect(target) : cfConnect(target, options);
}

// اتصال مستقیم ورکر به بعضی مقصدها (مثل سایت‌های پشت خود کلادفلر) یا بی‌صدا
// معلق می‌ماند یا رد می‌شود. بدون مهلت، retryConnect هیچ‌وقت اجرا نمی‌شد و همان
// نود در کلاینت «بعضی سایت‌ها را باز نمی‌کند»؛ پس هر اتصال مهلت سخت دارد.
const CONNECT_TIMEOUT_MS = 2200;

function raceTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(label || 'connect-timeout'));
    }, ms);
    promise.then(value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function openVerifiedSocket(address, port, fetcher = null) {
  try {
    const sock = openRawSocket(address, port, fetcher);
    if (sock?.opened) await raceTimeout(sock.opened, CONNECT_TIMEOUT_MS, 'direct-timeout');
    return sock;
  } catch (err) {
    if (!fetcher) throw err;
    const sock = cfConnect({ hostname: address, port });
    if (sock?.opened) await raceTimeout(sock.opened, CONNECT_TIMEOUT_MS, 'direct-timeout');
    return sock;
  }
}

// مقصدهایی که مسیر مستقیم برایشان جواب نداده (معمولاً پشت کلادفلر هستند) در
// حافظهٔ ایزوله علامت می‌خورند تا اتصال بعدی همان سایت معطل ۲ ثانیه‌ای نشود.
const DEAD_DIRECT_HOSTS = new Map();
const DEAD_DIRECT_TTL_MS = 10 * 60 * 1000;

function markDirectDead(host) {
  if (!host) return;
  DEAD_DIRECT_HOSTS.set(String(host).toLowerCase(), Date.now() + DEAD_DIRECT_TTL_MS);
  if (DEAD_DIRECT_HOSTS.size > 400) {
    const now = Date.now();
    for (const [key, until] of DEAD_DIRECT_HOSTS) if (until <= now) DEAD_DIRECT_HOSTS.delete(key);
  }
}

function isDirectMarkedDead(host) {
  const key = String(host || '').toLowerCase();
  const until = DEAD_DIRECT_HOSTS.get(key);
  if (!until) return false;
  if (until <= Date.now()) {
    DEAD_DIRECT_HOSTS.delete(key);
    return false;
  }
  return true;
}

// آیا بستهٔ اول کلاینت یک TLS ClientHello با SNI است؟ (شرط کار کردن ProxyIP)
function hasTlsClientHello(bytes) {
  if (!bytes || bytes.byteLength < 6) return false;
  if (bytes[0] !== 0x16 || bytes[1] !== 0x03) return false;
  for (let i = 5; i < Math.min(bytes.byteLength, 2200); i++) {
    // امتداد server_name در ClientHello
    if (bytes[i] === 0x00 && bytes[i + 1] === 0x00) return true;
  }
  return false;
}

export async function connectRacedSocket(address, port, fetcher = null, raceCount = 1) {
  const count = Math.max(1, raceCount | 0);
  if (count <= 1) return openVerifiedSocket(address, port, fetcher);
  const tasks = Array.from({ length: count }, () => openVerifiedSocket(address, port, fetcher));
  const winner = await Promise.any(tasks);
  tasks.forEach(p => {
    p.then(sock => {
      if (sock !== winner) {
        try {
          sock.close();
        } catch (_e) {}
      }
    }, () => {});
  });
  return winner;
}

function wrapResidualSocket(sock, residualData) {
  let upstreamReader = null;
  const readable = new ReadableStream({
    start(controller) {
      controller.enqueue(residualData);
      upstreamReader = sock.readable.getReader();
    },
    async pull(controller) {
      const { value, done } = await upstreamReader.read();
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      try {
        upstreamReader?.cancel(reason);
      } catch (_e) {}
    }
  });
  return {
    readable,
    writable: sock.writable,
    closed: sock.closed,
    opened: sock.opened,
    close: () => sock.close()
  };
}

async function connectHttpTunnel(targetHost, targetPort, proxyCfg, fetcher = null, firstPacket = null) {
  const { username, password, hostname, socksPort, kind } = proxyCfg;
  const opts = kind === PROXY_KIND_HTTPS ? { secureTransport: 'on', allowHalfOpen: false } : undefined;
  const sock = openRawSocket(hostname, socksPort, fetcher, opts);
  if (sock?.opened) await sock.opened;
  const formattedHost = targetHost.includes(':') && !/^\[.*\]$/.test(targetHost) ? `[${targetHost}]` : targetHost;
  const authority = `${formattedHost}:${targetPort}`;
  let reqHeaders =
    `CONNECT ${authority} HTTP/1.1\r\n` +
    `Host: ${authority}\r\n` +
    `User-Agent: Mozilla/5.0\r\n` +
    `Proxy-Connection: Keep-Alive\r\n`;
  if (username) {
    reqHeaders += `Proxy-Authorization: Basic ${btoa(`${username}:${password || ''}`)}\r\n`;
  }
  reqHeaders += '\r\n';

  const writer = sock.writable.getWriter();
  const reader = sock.readable.getReader();
  try {
    await writer.write(new TextEncoder().encode(reqHeaders));
    let buf = new Uint8Array(0);
    let headerEnd = -1;
    while (headerEnd < 0) {
      const { value, done } = await reader.read();
      if (done || !value) throw new Error('Failed to open HTTP proxy tunnel');
      buf = concatUint8Arrays(buf, value);
      for (let i = 0; i + 3 < buf.length; i++) {
        if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
          headerEnd = i + 4;
          break;
        }
      }
      if (headerEnd < 0 && buf.length > 8192) throw new Error('Invalid proxy response');
    }
    const statusLine = sharedDecoder.decode(buf.subarray(0, Math.min(headerEnd, 128)));
    if (!statusLine.startsWith('HTTP/')) throw new Error('Invalid proxy response');
    const code = Number(statusLine.split(' ')[1]);
    if (!(code >= 200 && code < 300)) throw new Error('Proxy tunnel rejected');
    const residual = buf.subarray(headerEnd);
    if (firstPacket && firstPacket.byteLength) await writer.write(firstPacket);
    writer.releaseLock();
    reader.releaseLock();
    if (residual.byteLength) return wrapResidualSocket(sock, residual);
    return sock;
  } catch (err) {
    try { writer.releaseLock(); } catch (_e) {}
    try { reader.releaseLock(); } catch (_e) {}
    try { sock.close(); } catch (_e) {}
    throw err;
  }
}

export async function connectViaOutboundProxy(_addrType, targetHost, targetPort, proxyCfg, fetcher = null, firstPacket = null) {
  if (proxyCfg && (proxyCfg.kind === PROXY_KIND_HTTP || proxyCfg.kind === PROXY_KIND_HTTPS)) {
    return connectHttpTunnel(targetHost, targetPort, proxyCfg, fetcher, firstPacket);
  }
  const { username, password, hostname, socksPort } = proxyCfg;
  const sock = openRawSocket(hostname, socksPort, fetcher);
  const writer = sock.writable.getWriter();
  await writer.write(new Uint8Array(username ? [5, 2, 0, 2] : [5, 1, 0]));
  const reader = sock.readable.getReader();
  let residual = new Uint8Array(0);

  async function readExact(needed) {
    while (residual.length < needed) {
      const { value, done } = await reader.read();
      if (done || !value) throw new Error('Failed to open SOCKS5 connection');
      residual = concatUint8Arrays(residual, value);
    }
    return residual;
  }
  function consume(n) {
    const res = residual.subarray(0, n);
    residual = residual.subarray(n);
    return res;
  }

  let head = await readExact(2);
  if (head[0] !== 5 || head[1] === 255) throw new Error('No acceptable SOCKS5 auth method');
  const method = head[1];
  consume(2);
  if (method === 2) {
    if (!username || !password) throw new Error('SOCKS5 server requires auth');
    const enc = new TextEncoder();
    const uBytes = enc.encode(username);
    const pBytes = enc.encode(password);
    await writer.write(new Uint8Array([1, uBytes.length, ...uBytes, pBytes.length, ...pBytes]));
    head = await readExact(2);
    if (head[0] !== 1 || head[1] !== 0) throw new Error('SOCKS5 auth failed');
    consume(2);
  }
  const cleanHost = /^\[.*\]$/.test(String(targetHost)) ? String(targetHost).slice(1, -1) : String(targetHost);
  const hostBytes = new TextEncoder().encode(cleanHost);
  await writer.write(new Uint8Array([5, 1, 0, 3, hostBytes.length, ...hostBytes, targetPort >> 8, targetPort & 255]));
  head = await readExact(4);
  if (head[1] !== 0) throw new Error('SOCKS5 connect failed');
  const bindType = head[3];
  let replyLen = 10;
  if (bindType === 1) replyLen = 10;
  else if (bindType === 4) replyLen = 22;
  else if (bindType === 3) replyLen = 7 + (await readExact(5))[4];
  else throw new Error('Invalid SOCKS5 reply');
  await readExact(replyLen);
  consume(replyLen);
  if (firstPacket && firstPacket.byteLength) await writer.write(firstPacket);
  writer.releaseLock();
  reader.releaseLock();
  if (residual.length) return wrapResidualSocket(sock, residual);
  return sock;
}

// پارس هدر VLESS با پشتیبانی از چندکاربره (دریافت کالبک resolveUserByUuid)
export function parseVlessHeader(chunk, resolveUserFn) {
  const bytes = toUint8Array(chunk);
  if (bytes.byteLength < 24) return { hasError: true, message: 'invalid data' };
  const version = bytes.subarray(0, 1);
  const incomingUuid = bytesToUuid(bytes, 1);
  const matchedUser = incomingUuid ? resolveUserFn(incomingUuid) : null;
  if (!matchedUser) {
    return { hasError: true, message: 'invalid user' };
  }
  const optLen = bytes[17];
  const cmdIndex = 18 + optLen;
  if (bytes.byteLength < cmdIndex + 5) return { hasError: true, message: 'invalid data' };
  const cmd = bytes[cmdIndex];
  let isUDP = false;
  if (cmd === 1) {
    isUDP = false;
  } else if (cmd === 2) {
    isUDP = true;
  } else {
    return { hasError: true, message: 'command is not supported' };
  }
  const portIndex = 19 + optLen;
  const port = (bytes[portIndex] << 8) | bytes[portIndex + 1];
  let addrIndex = portIndex + 2;
  let addrLen = 0;
  let addrValIndex = addrIndex + 1;
  let hostname = '';
  const addressType = bytes[addrIndex];
  switch (addressType) {
    case ADDR_TYPE_IPV4:
      addrLen = 4;
      if (bytes.byteLength < addrValIndex + addrLen) return { hasError: true, message: 'invalid data' };
      hostname = `${bytes[addrValIndex]}.${bytes[addrValIndex + 1]}.${bytes[addrValIndex + 2]}.${bytes[addrValIndex + 3]}`;
      break;
    case ADDR_TYPE_DOMAIN:
      if (bytes.byteLength < addrValIndex + 1) return { hasError: true, message: 'invalid data' };
      addrLen = bytes[addrValIndex++];
      if (bytes.byteLength < addrValIndex + addrLen) return { hasError: true, message: 'invalid data' };
      hostname = sharedDecoder.decode(bytes.subarray(addrValIndex, addrValIndex + addrLen));
      break;
    case ADDR_TYPE_IPV6: {
      addrLen = 16;
      if (bytes.byteLength < addrValIndex + addrLen) return { hasError: true, message: 'invalid data' };
      const parts = [];
      const dv = new DataView(bytes.buffer, bytes.byteOffset + addrValIndex, addrLen);
      for (let i = 0; i < 8; i++) parts.push(dv.getUint16(i * 2).toString(16));
      hostname = parts.join(':');
      break;
    }
    default:
      return { hasError: true, message: `invalid addressType: ${addressType}` };
  }
  if (!hostname) return { hasError: true, message: 'addressValue is empty' };
  return {
    hasError: false,
    addressType,
    port,
    hostname,
    isUDP,
    rawIndex: addrValIndex + addrLen,
    version,
    matchedUser
  };
}

// پارس هدر Trojan با پشتیبانی از چندکاربره

// پارس هدر استاندارد Shadowsocks (SOCKS5 address request)
export function parseShadowsocksHeader(buffer) {
  const bytes = toUint8Array(buffer);
  if (bytes.byteLength < 7) {
    return { hasError: true, message: 'invalid shadowsocks data - too short' };
  }
  const atyp = bytes[0];
  let addrLen = 0;
  let addrIdx = 1;
  let hostname = '';
  switch (atyp) {
    case 1: // IPv4
      addrLen = 4;
      if (bytes.byteLength < 1 + 4 + 2) return { hasError: true, message: 'invalid SS IPv4 length' };
      hostname = bytes.subarray(addrIdx, addrIdx + addrLen).join('.');
      break;
    case 3: // Domain
      addrLen = bytes[addrIdx];
      addrIdx += 1;
      if (bytes.byteLength < addrIdx + addrLen + 2) return { hasError: true, message: 'invalid SS domain length' };
      hostname = sharedDecoder.decode(bytes.subarray(addrIdx, addrIdx + addrLen));
      break;
    case 4: { // IPv6
      addrLen = 16;
      if (bytes.byteLength < 1 + 16 + 2) return { hasError: true, message: 'invalid SS IPv6 length' };
      const dv = new DataView(bytes.buffer, bytes.byteOffset + addrIdx, addrLen);
      const parts = [];
      for (let i = 0; i < 8; i++) parts.push(dv.getUint16(i * 2).toString(16));
      hostname = parts.join(':');
      break;
    }
    default:
      return { hasError: true, message: `invalid SS addressType ${atyp}` };
  }
  if (!hostname) return { hasError: true, message: 'SS address is empty' };
  const portIdx = addrIdx + addrLen;
  const port = new DataView(bytes.buffer, bytes.byteOffset + portIdx, 2).getUint16(0);
  if (port < 1 || port > 65535) {
    return { hasError: true, message: `invalid SS port ${port}` };
  }
  return {
    hasError: false,
    addressType: atyp,
    port,
    hostname,
    rawPayload: bytes.subarray(portIdx + 2)
  };
}

export async function parseTrojanHeader(buffer, resolveTrojanUserFn) {
  const bytes = toUint8Array(buffer);
  if (bytes.byteLength < 58) {
    return { hasError: true, message: 'invalid trojan data - too short' };
  }
  if (bytes[56] !== 0x0d || bytes[57] !== 0x0a) {
    return { hasError: true, message: 'invalid trojan header format' };
  }
  const incomingHash = sharedDecoder.decode(bytes.subarray(0, 56));
  const matchedUser = await resolveTrojanUserFn(incomingHash);
  if (!matchedUser) {
    return { hasError: true, message: 'invalid trojan password' };
  }
  const socksBuf = bytes.subarray(58);
  if (socksBuf.byteLength < 6) {
    return { hasError: true, message: 'invalid SOCKS5 request data' };
  }
  const view = new DataView(socksBuf.buffer, socksBuf.byteOffset, socksBuf.byteLength);
  const cmd = view.getUint8(0);
  if (cmd !== 1) {
    return { hasError: true, message: 'unsupported command, only TCP is allowed' };
  }
  const atyp = view.getUint8(1);
  let addrLen = 0;
  let addrIdx = 2;
  let hostname = '';
  switch (atyp) {
    case 1:
      addrLen = 4;
      hostname = socksBuf.subarray(addrIdx, addrIdx + addrLen).join('.');
      break;
    case 3:
      addrLen = socksBuf[addrIdx];
      addrIdx += 1;
      hostname = sharedDecoder.decode(socksBuf.subarray(addrIdx, addrIdx + addrLen));
      break;
    case 4: {
      addrLen = 16;
      const dv = new DataView(socksBuf.buffer, socksBuf.byteOffset + addrIdx, addrLen);
      const parts = [];
      for (let i = 0; i < 8; i++) parts.push(dv.getUint16(i * 2).toString(16));
      hostname = parts.join(':');
      break;
    }
    default:
      return { hasError: true, message: `invalid addressType ${atyp}` };
  }
  if (!hostname) return { hasError: true, message: 'address is empty' };
  const portIdx = addrIdx + addrLen;
  const port = new DataView(socksBuf.buffer, socksBuf.byteOffset + portIdx, 2).getUint16(0);
  return {
    hasError: false,
    addressType: atyp,
    port,
    hostname,
    rawClientData: socksBuf.subarray(portIdx + 4),
    matchedUser
  };
}

function makeWebSocketReadableStream(ws, earlyDataHeader) {
  let cancelled = false;
  return new ReadableStream({
    start(controller) {
      ws.addEventListener('message', event => {
        if (!cancelled) controller.enqueue(toUint8Array(event.data));
      });
      ws.addEventListener('close', () => {
        if (!cancelled) {
          closeSocketSafe(ws);
          try { controller.close(); } catch (_e) {}
        }
      });
      ws.addEventListener('error', err => {
        try { controller.error(err); } catch (_e) {}
      });
      const { earlyData, error } = parseBase64EarlyData(earlyDataHeader);
      if (error) controller.error(error);
      else if (earlyData) controller.enqueue(toUint8Array(earlyData));
    },
    cancel() {
      cancelled = true;
      closeSocketSafe(ws);
    }
  });
}

async function pipeRemoteToWebSocket(remoteSocket, ws, vlessHeader, retryCallback, onBytesTransferred = null, encodeChunk = null) {
  let header = vlessHeader;
  let hasData = false;
  let retried = false;
  let firstByteTimer = null;

  if (retryCallback) {
    firstByteTimer = setTimeout(() => {
      if (!hasData && !retried) {
        retried = true;
        try { remoteSocket.close && remoteSocket.close(); } catch (_e) {}
        retryCallback();
      }
    }, FIRST_BYTE_TIMEOUT);
  }

  const coalescer = createDownloadCoalescer(ws, onBytesTransferred);
  let reader = null;
  let useByob = true;
  let buffer = new ArrayBuffer(CHUNK_SIZE);

  try {
    try {
      reader = remoteSocket.readable.getReader({ mode: 'byob' });
    } catch (_e) {
      useByob = false;
      reader = remoteSocket.readable.getReader();
    }
    for (;;) {
      const res = useByob ? await reader.read(new Uint8Array(buffer, 0, CHUNK_SIZE)) : await reader.read();
      if (res.done) break;
      const val = res.value;
      let chunk = toUint8Array(val);
      const nextBuf =
        useByob && val?.buffer instanceof ArrayBuffer && val.buffer.byteLength >= CHUNK_SIZE
          ? val.buffer
          : new ArrayBuffer(CHUNK_SIZE);
      if (!chunk.byteLength) continue;
      if (!hasData) {
        hasData = true;
        if (firstByteTimer) {
          clearTimeout(firstByteTimer);
          firstByteTimer = null;
        }
      }
      if (ws.readyState !== 1) throw new Error('WebSocket is not open');
      if (header) {
        chunk = concatUint8Arrays(header, chunk);
        header = null;
      }
      // مسیر Shadowsocks AEAD: هر بستهٔ سرور→کلاینت باید رمز شود
      if (encodeChunk) chunk = await encodeChunk(chunk);
      if (!chunk || !chunk.byteLength) continue;
      if (chunk.byteLength >= CHUNK_SIZE >> 1) {
        coalescer.flush();
        ws.send(chunk);
        if (onBytesTransferred) onBytesTransferred(chunk.byteLength);
        if (useByob) buffer = new ArrayBuffer(CHUNK_SIZE);
      } else {
        coalescer.send(chunk.slice());
        if (useByob) buffer = nextBuf;
      }
    }
    coalescer.flush();
  } catch (_e) {
    if (!retried) closeSocketSafe(ws);
  } finally {
    try { coalescer.flush(); } catch (_e) {}
    try { reader?.releaseLock(); } catch (_e) {}
  }

  if (firstByteTimer) clearTimeout(firstByteTimer);
  if (!hasData && !retried && retryCallback) retryCallback();
}

async function handleUdpDns(udpChunk, ws, vlessHeader, fetcher = null) {
  try {
    const sock = await connectRacedSocket('8.8.4.4', 53, fetcher, 1);
    const writer = sock.writable.getWriter();
    await writer.write(udpChunk);
    writer.releaseLock();
    await pipeRemoteToWebSocket(sock, ws, vlessHeader, null);
  } catch (_e) {}
}

async function establishOutboundAndPipe(
  addressType,
  host,
  port,
  rawClientData,
  ws,
  vlessRespHeader,
  remoteState,
  effectiveCfg,
  fetcher = null,
  onBytesTransferred = null,
  requestColo = ''
) {
  const fallbackAddr = String(effectiveCfg.p || '').trim()
    ? resolveProxyIpValue(effectiveCfg.p, requestColo)
    : '';
  // نود کشوری (cc + proxyip): خروجی باید واقعاً همان کشور باشد؛ پس فقط
  // مقصدهای همان کشور جایگزین می‌شوند و پراکسی کشور دیگر (Oracle/BPB) هرگز
  // وسط کار نمی‌آید. نتیجه: برچسب کشور هیچ‌وقت دروغ نمی‌شود.
  const egressCc = /^[A-Z]{2}$/.test(String(effectiveCfg.egressCc || '').trim().toUpperCase())
    ? String(effectiveCfg.egressCc).trim().toUpperCase()
    : '';
  const egressLock = Boolean(egressCc && fallbackAddr);
  const fallbackCandidates = proxyIpFallbackChain(
    fallbackAddr,
    egressLock ? countryProxyCandidates(egressCc) : PROXYIP_FALLBACKS
  );
  const workerRegion = String(effectiveCfg.placementColo || effectiveCfg.wk || 'CF').trim().toUpperCase();
  const enableRegionMatch = (effectiveCfg.rm || '').toLowerCase() !== 'no';
  const qjMode = (effectiveCfg.qj || '').toLowerCase();
  const downgradeEnabled = qjMode === 'no';
  const proxyOnly = qjMode === 'only';

  let parsedProxy = null;
  let proxyEnabled = false;
  if (effectiveCfg.s && String(effectiveCfg.s).trim()) {
    try {
      parsedProxy = parseOutboundProxyConfig(effectiveCfg.s);
      proxyEnabled = Boolean(parsedProxy);
    } catch (_e) {
      proxyEnabled = false;
    }
  }

  const firstPacket = toUint8Array(rawClientData);
  if (firstPacket.byteLength && onBytesTransferred) {
    onBytesTransferred(firstPacket.byteLength);
  }

  async function connectAndSend(targetHost, targetPort, useProxy = false) {
    if (isPrivateOrReservedTarget(targetHost)) {
      throw new Error('blocked-private-target');
    }
    if (!useProxy && isDirectMarkedDead(targetHost)) {
      throw new Error('direct-blocked-host');
    }
    const remoteSock = useProxy
      ? await connectViaOutboundProxy(addressType, targetHost, targetPort, parsedProxy, fetcher, firstPacket)
      : await connectRacedSocket(targetHost, targetPort, fetcher, CONNECT_RACE_COUNT).catch((err) => {
          markDirectDead(targetHost);
          throw err;
        });
    const writer = remoteSock.writable.getWriter();
    if (!useProxy && firstPacket.byteLength) await writer.write(firstPacket);
    return { remoteSock, writer };
  }

  function detachIfCurrent(sock, writer) {
    if (remoteState.socket !== sock) return;
    try { writer?.releaseLock(); } catch (_e) {}
    remoteState.socket = null;
    remoteState.writer = null;
  }

  async function connectFallbackRoute(useProxy = false) {
    if (fallbackCandidates.length) {
      for (const candidate of fallbackCandidates) {
        try {
          const parsed = parseAddressAndPort(candidate);
          if (!parsed?.address) continue;
          const { remoteSock, writer } = await connectAndSend(parsed.address, parsed.port || 443, useProxy);
          bindRemote(remoteSock, writer, null);
          return true;
        } catch (_e) {}
      }
      return false;
    }
    const fb = await selectFallbackProxyAddress(workerRegion, enableRegionMatch);
    if (!fb) return false;
    try {
      const { remoteSock, writer } = await connectAndSend(fb.domain, fb.port || port, useProxy);
      bindRemote(remoteSock, writer, null);
      return true;
    } catch (_e) {
      return false;
    }
  }

  function bindRemote(sock, writer, retryCb) {
    try {
      if (remoteState.writer && remoteState.writer !== writer) {
        remoteState.writer.releaseLock();
      }
    } catch (_e) {}
    remoteState.socket = sock;
    remoteState.writer = writer;
    remoteState.drainUpload?.();
    sock.closed.catch(() => {}).finally(() => {
      if (remoteState.socket === sock) closeSocketSafe(ws);
    });
    pipeRemoteToWebSocket(sock, ws, vlessRespHeader, retryCb, onBytesTransferred, remoteState.encodeDown || null).finally(() => {
      if (remoteState.socket === sock) {
        try { writer.releaseLock(); } catch (_e) {}
        remoteState.writer = null;
      }
    });
  }

  async function retryConnect(mode = 'fail') {
    if (proxyOnly && proxyEnabled) {
      closeSocketSafe(ws);
      return;
    }
    // نود کشوردار: فقط پراکسی‌های همان کشور دوباره امتحان می‌شوند؛ رفتن به
    // مسیر مستقیم یعنی خروج از کشور دیگر با برچسب دروغ، پس بسته می‌شود.
    if (egressLock) {
      if (!(await connectFallbackRoute(false))) closeSocketSafe(ws);
      return;
    }
    // بستن ناگهانی مقصد: اول همان مقصد اصلی را یک بار دیگر امتحان کن؛ اگر نشد،
    // مسیر جایگزین (ProxyIP) فقط وقتی معنا دارد که بستهٔ کلاینت TLS با SNI باشد.
    if (mode === 'close' && !(downgradeEnabled && proxyEnabled)) {
      try {
        const { remoteSock, writer } = await connectAndSend(host, port, false);
        bindRemote(remoteSock, writer, () => { detachIfCurrent(remoteSock, writer); retryConnect('close'); });
        return;
      } catch (_retryErr) {
        if (!hasTlsClientHello(firstPacket) && !fallbackAddr) {
          closeSocketSafe(ws);
          return;
        }
      }
    }
    if (downgradeEnabled && proxyEnabled) {
      try {
        const { remoteSock, writer } = await connectAndSend(host, port, true);
        bindRemote(remoteSock, writer, null);
        return;
      } catch (_proxyErr) {
        if (!(await connectFallbackRoute(proxyEnabled))) closeSocketSafe(ws);
      }
    } else {
      if (!(await connectFallbackRoute(proxyEnabled))) closeSocketSafe(ws);
    }
  }

  // برای نود کشوردار، اول ProxyIP همان کشور امتحان می‌شود تا رنگ خروجی
  // واقعاً همان کشور باشد؛ ترتیب قبلی «مستقیم اول» باعث می‌شد همهٔ کشورها
  // عملاً از Colo نزدیک ایران خارج شوند. اگر هیچ پراکسی همان کشور جواب نداد،
  // اتصال بسته می‌شود تا کاربر نود با کشور دروغین نگیرد.
  if (egressLock && !proxyEnabled && fallbackCandidates.length && hasTlsClientHello(firstPacket)) {
    if (await connectFallbackRoute(false)) return;
    closeSocketSafe(ws);
    return;
  }

  // مسیر مستقیم اولویت دارد تا نود حتی وقتی ProxyIP کند/مسدود است پینگ بدهد؛
  // اگر مقصد مستقیم جواب نداد، زنجیرهٔ ProxyIP/Oracle/BPB به‌عنوان fallback
  // اجرا می‌شود. این ترتیب قبلاً برعکس بود و باعث تایم‌اوت همهٔ نودها می‌شد.
  try {
    const firstHopProxy = proxyOnly && proxyEnabled ? true : downgradeEnabled ? false : proxyEnabled;
    const { remoteSock, writer } = await connectAndSend(host, port, firstHopProxy);
    bindRemote(remoteSock, writer, () => {
      detachIfCurrent(remoteSock, writer);
      retryConnect('close');
    });
  } catch (_err) {
    await retryConnect('fail');
  }
}

export async function handleWebSocketUpgrade(request, env, ctx, globalCfg, allUsers, adminUuid) {
  const reqUrl = new URL(request.url);
  const requestColo = String(request.cf?.colo || '').toUpperCase();
  const rawQueryProxy = reqUrl.searchParams.get('proxyip')
    || reqUrl.searchParams.get('proxy_ip')
    || reqUrl.searchParams.get('p')
    || '';
  const queryP = rawQueryProxy ? resolveProxyIpValue(rawQueryProxy, requestColo) : '';
  const queryWk = (reqUrl.searchParams.get('wk') || '').toUpperCase();
  const queryRm = reqUrl.searchParams.get('rm') || '';
  const queryS = reqUrl.searchParams.get('s') || '';
  const queryCc = reqUrl.searchParams.get('cc') || '';
  const queryPlRaw = String(reqUrl.searchParams.get('pl') || '').trim().toUpperCase();
  const queryPl = /^[A-Z]{3}$/.test(queryPlRaw) ? queryPlRaw : '';
  // نود کشوری (cc + s): اگر پروکسی از کار بیفتد هرگز بی‌صدا به مسیر مستقیم
  // کلادفلر سقوط نمی‌کند (رنگ خروجی به کشور دیگری نمی‌پرد)، فقط اتصال بسته می‌شود.
  const countryProxyLock = Boolean(queryS && /^[A-Za-z]{2}$/.test(queryCc));
  // نود کشوردار با ProxyIP مسیر: کشور خروجی باید واقعاً همان cc باشد.
  const egressCcLock = /^[A-Za-z]{2}$/.test(queryCc) ? queryCc.toUpperCase() : '';

  // تابع تشخیص کاربر بر اساس UUID در VLESS
  function resolveVlessUser(incomingUuid) {
    const lower = String(incomingUuid || '').toLowerCase();
    for (const u of allUsers) {
      if (u.uuid.toLowerCase() === lower) {
        if (!u.enabled) return null;
        if (u.dataLimitGb > 0 && u.usedBytes >= u.dataLimitGb * 1073741824) return null;
        if (u.expireAt > 0 && Date.now() > u.expireAt) return null;
        return u;
      }
    }
    if (lower === adminUuid.toLowerCase()) {
      return { id: allUsers[0]?.id || null, username: 'admin', uuid: adminUuid, config: globalCfg };
    }
    return null;
  }

  // تابع تشخیص کاربر بر اساس هش SHA-224 رمز عبور در Trojan (مجهز به کش O(1) و مقایسه زمان‌ثابت)
  async function resolveTrojanUser(incomingHash) {
    for (const u of allUsers) {
      const pass = (u.config?.tp && String(u.config.tp).trim()) || u.uuid;
      const hash = await getCachedTrojanHash(pass);
      if (timingSafeEqualStr(hash, incomingHash)) {
        if (!u.enabled) return null;
        if (u.dataLimitGb > 0 && u.usedBytes >= u.dataLimitGb * 1073741824) return null;
        if (u.expireAt > 0 && Date.now() > u.expireAt) return null;
        return u;
      }
    }
    const adminPass = (globalCfg.tp && String(globalCfg.tp).trim()) || adminUuid;
    const adminHash = await getCachedTrojanHash(adminPass);
    if (timingSafeEqualStr(adminHash, incomingHash)) {
      return { id: allUsers[0]?.id || null, username: 'admin', uuid: adminUuid, config: globalCfg };
    }
    return null;
  }

  const pair = new WebSocketPair();
  const [clientWs, serverWs] = Object.values(pair);
  serverWs.accept();
  serverWs.binaryType = 'arraybuffer';

  let remoteState = { socket: null, writer: null, drainUpload: null };
  let isDnsSession = false;
  let detectedProto = null;
  let matchedUserObj = null;
  let sessionBytes = 0;
  let draining = false;
  let closed = false;
  const uploadQueue = createChunkQueue(UPLOAD_PACKET_SIZE, UPLOAD_QUEUE_LIMIT, UPLOAD_QUEUE_LIMIT >> 8);
  const fetcher = request.fetcher;

  let authRecorded = false;
  function markAuthenticatedAndFlushInitial(initialBytes = 0) {
    sessionBytes += Number(initialBytes) || 0;
    if (matchedUserObj?.id && !authRecorded) {
      authRecorded = true;
      const delta = sessionBytes;
      sessionBytes = 0;
      recordUserActivity(env, matchedUserObj.id, delta, 1, ctx, false).catch(() => {});
    }
  }

  function addTransferredBytes(n) {
    const bytes = Number(n) || 0;
    if (bytes <= 0) return;
    sessionBytes += bytes;
    if (matchedUserObj?.id) {
      const delta = sessionBytes;
      sessionBytes = 0;
      recordUserActivity(env, matchedUserObj.id, delta, authRecorded ? 0 : 1, ctx, false).catch(() => {});
      authRecorded = true;
    }
  }

  function flushSessionTraffic() {
    if (matchedUserObj?.id) {
      const bytesToRecord = sessionBytes;
      sessionBytes = 0;
      recordUserActivity(env, matchedUserObj.id, bytesToRecord, authRecorded ? 0 : 1, ctx, true).catch(() => {});
      authRecorded = true;
    }
  }

  function closeTransport() {
    if (closed) return;
    closed = true;
    uploadQueue.clear();
    try { remoteState.writer?.releaseLock(); } catch (_e) {}
    remoteState.writer = null;
    try { remoteState.socket?.close(); } catch (_e) {}
    closeSocketSafe(serverWs);
    flushSessionTraffic();
  }

  function enqueueUpload(chunk) {
    const data = toUint8Array(chunk);
    if (!data.byteLength) return true;
    addTransferredBytes(data.byteLength);
    if (!uploadQueue.sow(data)) {
      closeTransport();
      return false;
    }
    remoteState.drainUpload?.();
    return true;
  }

  async function drainUploadQueue() {
    if (draining || closed || !remoteState.writer) return;
    draining = true;
    try {
      for (;;) {
        if (closed || !remoteState.writer) break;
        const [bundled] = uploadQueue.bundle();
        if (!bundled) break;
        await remoteState.writer.write(bundled);
      }
    } catch (_e) {
      closeTransport();
    } finally {
      draining = false;
      if (!uploadQueue.empty && !closed && remoteState.writer) queueMicrotask(drainUploadQueue);
    }
  }

  remoteState.drainUpload = () => {
    if (!draining && !uploadQueue.empty && remoteState.writer) queueMicrotask(drainUploadQueue);
  };

  // ---- Shadowsocks AEAD: فهرست رمزهای ممکن برای یافتن کاربر درست ----
  function ssCandidates() {
    const list = [];
    const seen = new Set();
    const push = (pw, user) => {
      const key = String(pw || '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      list.push({ pw: key, user });
    };
    const qp = (reqUrl.searchParams.get('sspass') || '').trim();
    if (qp) push(qp, allUsers.find(u => (u.config?.sspass || u.uuid) === qp) || null);
    allUsers.slice(0, 24).forEach(u => push(u.config?.sspass || u.uuid, u));
    if (adminUuid) {
      push(
        globalCfg.sspass || adminUuid,
        { id: allUsers[0]?.id || null, username: 'admin', uuid: adminUuid, config: globalCfg }
      );
    }
    return list;
  }

  async function tryShadowsocksAead(data) {
    const primary = String(globalCfg.ssmethod || 'aes-128-gcm') === 'aes-256-gcm' ? 'aes-256-gcm' : 'aes-128-gcm';
    const ciphers = primary === 'aes-256-gcm' ? ['aes-256-gcm', 'aes-128-gcm'] : ['aes-128-gcm', 'aes-256-gcm'];
    for (const cand of ssCandidates()) {
      const userMethod = String(cand.user?.config?.ssmethod || '');
      const ordered = userMethod === 'aes-256-gcm' ? ['aes-256-gcm', 'aes-128-gcm'] : ciphers;
      for (const cipher of ordered) {
        try {
          const session = await SsAeadSession.create(cand.pw, cipher);
          const plain = await session.pushIncoming(data);
          if (!plain || plain.byteLength < 7) continue;
          const header = parseShadowsocksHeader(plain);
          if (header.hasError) continue;
          return {
            user: cand.user || allUsers[0] || null,
            header,
            decode: chunk => session.pushIncoming(chunk),
            encode: chunk => session.encodeOutgoing(chunk)
          };
        } catch (_e) {}
      }
    }
    return null;
  }

  const earlyDataHeader = request.headers.get('sec-websocket-protocol') || '';
  const wsReadable = makeWebSocketReadableStream(serverWs, earlyDataHeader);

  wsReadable
    .pipeTo(
      new WritableStream({
        async write(chunk) {
          if (closed) return;
          let data = toUint8Array(chunk);
          // شادوساکس AEAD: ورودی کلاینت رمزشده است
          if (remoteState.ssDecode) {
            try {
              const plain = await remoteState.ssDecode(data);
              if (!plain || !plain.byteLength) return;
              data = plain;
            } catch (_e) {
              return closeTransport();
            }
          }
          if (isDnsSession) return await handleUdpDns(data, serverWs, null, fetcher);
          if (remoteState.socket && remoteState.writer) {
            if (!enqueueUpload(data)) return;
            return;
          }
          if (detectedProto) {
            if (!enqueueUpload(data)) return;
            return;
          }

          // تلاش برای VLESS
          if (data.byteLength >= 24) {
            const vlessRes = parseVlessHeader(data, resolveVlessUser);
            if (!vlessRes.hasError) {
              detectedProto = 'vless';
              matchedUserObj = vlessRes.matchedUser;
              markAuthenticatedAndFlushInitial(data.byteLength);
              const userCfg = {
                ...globalCfg,
                ...(matchedUserObj?.config || {}),
                ...(queryP ? { p: queryP } : {}),
                ...(queryWk ? { wk: queryWk } : {}),
                ...(queryRm ? { rm: queryRm } : {}),
                ...(queryS ? { s: queryS } : {}),
                ...(queryPl ? { placementColo: queryPl } : {}),
                ...(countryProxyLock ? { qj: 'only' } : {}),
                ...(egressCcLock ? { egressCc: egressCcLock } : {})
              };
              if (vlessRes.isUDP) {
                if (vlessRes.port === 53) isDnsSession = true;
                else throw new Error('UDP proxy only enabled for DNS port 53');
              }
              const respHeader = new Uint8Array([vlessRes.version[0], 0]);
              const rawPayload = data.subarray(vlessRes.rawIndex);
              if (isDnsSession) return handleUdpDns(rawPayload, serverWs, respHeader, fetcher);
              await establishOutboundAndPipe(
                vlessRes.addressType,
                vlessRes.hostname,
                vlessRes.port,
                rawPayload,
                serverWs,
                respHeader,
                remoteState,
                userCfg,
                fetcher,
                addTransferredBytes,
                requestColo
              );
              return;
            }
          }

          // تلاش برای Trojan
          if (data.byteLength >= 58) {
            const trojanRes = await parseTrojanHeader(data, resolveTrojanUser);
            if (!trojanRes.hasError) {
              detectedProto = 'trojan';
              matchedUserObj = trojanRes.matchedUser;
              markAuthenticatedAndFlushInitial(data.byteLength);
              const userCfg = {
                ...globalCfg,
                ...(matchedUserObj?.config || {}),
                ...(queryP ? { p: queryP } : {}),
                ...(queryWk ? { wk: queryWk } : {}),
                ...(queryRm ? { rm: queryRm } : {}),
                ...(queryS ? { s: queryS } : {}),
                ...(queryPl ? { placementColo: queryPl } : {}),
                ...(countryProxyLock ? { qj: 'only' } : {}),
                ...(egressCcLock ? { egressCc: egressCcLock } : {})
              };
              await establishOutboundAndPipe(
                trojanRes.addressType,
                trojanRes.hostname,
                trojanRes.port,
                trojanRes.rawClientData,
                serverWs,
                null,
                remoteState,
                userCfg,
                fetcher,
                addTransferredBytes,
                requestColo
              );
              return;
            }
          }

          // تلاش برای Shadowsocks AEAD (aes-128-gcm/aes-256-gcm) — متد پیش‌فرض جدید
          if (data.byteLength >= 18) {
            const ssAead = await tryShadowsocksAead(data);
            if (ssAead) {
              detectedProto = 'ss';
              matchedUserObj = ssAead.user;
              markAuthenticatedAndFlushInitial(data.byteLength);
              remoteState.ssDecode = ssAead.decode;
              remoteState.encodeDown = ssAead.encode;
              const userCfg = {
                ...globalCfg,
                ...(matchedUserObj?.config || {}),
                ...(queryP ? { p: queryP } : {}),
                ...(queryWk ? { wk: queryWk } : {}),
                ...(queryRm ? { rm: queryRm } : {}),
                ...(queryS ? { s: queryS } : {}),
                ...(queryPl ? { placementColo: queryPl } : {}),
                ...(countryProxyLock ? { qj: 'only' } : {}),
                ...(egressCcLock ? { egressCc: egressCcLock } : {})
              };
              await establishOutboundAndPipe(
                ssAead.header.addressType,
                ssAead.header.hostname,
                ssAead.header.port,
                ssAead.header.rawPayload,
                serverWs,
                null,
                remoteState,
                userCfg,
                fetcher,
                addTransferredBytes,
                requestColo
              );
              return;
            }
          }

          // تلاش برای Shadowsocks (SS-WS) فقط با احراز هویت صریح (بدون دسترسی آزاد بدون رمز)
          if (data.byteLength >= 7) {
            const querySsPass = (reqUrl.searchParams.get('sspass') || '').trim();
            if (querySsPass) {
              const ssRes = parseShadowsocksHeader(data);
              if (!ssRes.hasError) {
                let ssUser = allUsers.find(u => u.enabled && timingSafeEqualStr(u.config?.sspass || u.uuid, querySsPass));
                if (!ssUser && adminUuid && timingSafeEqualStr(globalCfg.sspass || adminUuid, querySsPass)) {
                  ssUser = { id: allUsers[0]?.id || null, username: 'admin', uuid: adminUuid, config: globalCfg };
                }
                if (ssUser) {
                  if (ssUser.dataLimitGb > 0 && ssUser.usedBytes >= ssUser.dataLimitGb * 1073741824) {
                    throw new Error('User quota exceeded');
                  }
                  if (ssUser.expireAt > 0 && Date.now() > ssUser.expireAt) {
                    throw new Error('User expired');
                  }
                  detectedProto = 'ss';
                  matchedUserObj = ssUser;
                  markAuthenticatedAndFlushInitial(data.byteLength);
                  const userCfg = {
                    ...globalCfg,
                    ...(matchedUserObj?.config || {}),
                    ...(queryP ? { p: queryP } : {}),
                    ...(queryWk ? { wk: queryWk } : {}),
                    ...(queryRm ? { rm: queryRm } : {}),
                    ...(queryS ? { s: queryS } : {}),
                    ...(queryPl ? { placementColo: queryPl } : {}),
                    ...(countryProxyLock ? { qj: 'only' } : {}),
                ...(egressCcLock ? { egressCc: egressCcLock } : {})
                  };
                  await establishOutboundAndPipe(
                    ssRes.addressType,
                    ssRes.hostname,
                    ssRes.port,
                    ssRes.rawPayload,
                    serverWs,
                    null,
                    remoteState,
                    userCfg,
                    fetcher,
                    addTransferredBytes,
                    requestColo
                  );
                  return;
                }
              }
            }
          }

          throw new Error('Invalid protocol or authentication failed');
        }
      })
    )
    .catch(() => {})
    .finally(() => {
      closeTransport();
    });
  serverWs.addEventListener('close', () => closeTransport());
  serverWs.addEventListener('error', () => closeTransport());

  return new Response(null, { status: 101, webSocket: clientWs });
}

// ============================================================================
// پروتکل xhttp (HTTP POST Streaming) با پشتیبانی از چندکاربره
// ============================================================================
const XHTTP_HUFFMAN_LEN = [
  13, 23, 28, 28, 28, 28, 28, 28, 28, 24, 30, 28, 28, 30, 28, 28,
  28, 28, 28, 28, 28, 28, 30, 28, 28, 28, 28, 28, 28, 28, 28, 28,
  6, 10, 10, 12, 13, 6, 8, 11, 10, 10, 8, 11, 8, 6, 6, 6,
  5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 7, 8, 15, 6, 12, 10,
  13, 6, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 8, 7, 8, 13, 19, 13, 14, 6,
  15, 5, 6, 5, 6, 5, 6, 6, 6, 5, 7, 7, 6, 6, 6, 5,
  6, 7, 6, 5, 5, 6, 7, 7, 7, 7, 7, 15, 11, 14, 13, 28,
  20, 22, 20, 20, 22, 22, 22, 23, 22, 23, 23, 23, 23, 23, 24, 23,
  24, 24, 22, 23, 24, 23, 23, 23, 23, 21, 22, 23, 22, 23, 23, 24,
  22, 21, 20, 22, 22, 23, 23, 21, 23, 22, 22, 24, 21, 22, 23, 23,
  21, 21, 22, 21, 23, 22, 23, 23, 20, 22, 22, 22, 23, 22, 22, 23,
  26, 26, 20, 19, 22, 23, 22, 25, 26, 26, 26, 27, 27, 26, 24, 25,
  19, 21, 26, 27, 27, 26, 27, 24, 21, 21, 26, 26, 28, 27, 27, 27,
  20, 24, 20, 21, 22, 21, 21, 23, 22, 22, 25, 25, 24, 24, 26, 23,
  26, 27, 26, 26, 27, 27, 27, 27, 27, 28, 27, 27, 27, 27, 27, 26,
  30
];

const XHTTP_PAD_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function generateXhttpPaddingString(len) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += XHTTP_PAD_CHARS[Math.floor(Math.random() * XHTTP_PAD_CHARS.length)];
  }
  return out;
}

function calcHuffmanByteLen(str) {
  const bytes = new TextEncoder().encode(str);
  let bits = 0;
  for (let i = 0; i < bytes.length; i++) bits += XHTTP_HUFFMAN_LEN[bytes[i]];
  return Math.ceil(bits / 8);
}

export function validateXhttpPadding(request, padHeader, padKey) {
  let padVal = '';
  const hVal = request.headers.get(padHeader);
  if (hVal) {
    try {
      const parsed = new URL(hVal, 'https://x.invalid');
      padVal = parsed.searchParams.get(padKey) || hVal;
    } catch (_e) {
      padVal = hVal;
    }
  } else {
    try {
      padVal = new URL(request.url).searchParams.get(padKey) || '';
    } catch (_e) {
      padVal = '';
    }
  }
  if (!padVal) return true;
  const len = calcHuffmanByteLen(padVal);
  return len >= 98 && len <= 1002;
}

async function readXhttpHeader(readableStream, resolveUserFn) {
  const reader = readableStream.getReader({ mode: 'byob' });
  try {
    let res = await reader.readAtLeast(18, new Uint8Array(new ArrayBuffer(128 * 1024)));
    let totalRead = res.value.length;
    let buf = res.value;
    const version = buf[0];
    const incomingUuid = bytesToUuid(buf, 1);
    const matchedUser = incomingUuid ? resolveUserFn(incomingUuid) : null;
    if (!matchedUser) {
      try { reader.releaseLock(); } catch (_e) {}
      return null;
    }
    const optLen = buf[17];
    const addrOffset = 18 + optLen + 1 + 2 + 1;
    if (addrOffset + 1 > totalRead) {
      if (res.done) return null;
      const needed = addrOffset + 1 - totalRead;
      res = await reader.readAtLeast(needed, new Uint8Array(new ArrayBuffer(128 * 1024)));
      totalRead += res.value.length;
      buf = concatUint8Arrays(buf, res.value);
    }
    const cmd = buf[18 + optLen];
    if (cmd !== 1) return null;
    const port = (buf[addrOffset - 3] << 8) + buf[addrOffset - 2];
    const atyp = buf[addrOffset - 1];
    let headerLen = -1;
    if (atyp === ADDR_TYPE_IPV4) headerLen = addrOffset + 4;
    else if (atyp === ADDR_TYPE_IPV6) headerLen = addrOffset + 16;
    else if (atyp === ADDR_TYPE_DOMAIN) headerLen = addrOffset + 1 + buf[addrOffset];
    if (headerLen < 0) return null;
    const rem = headerLen - totalRead;
    if (rem > 0) {
      if (res.done) return null;
      res = await reader.readAtLeast(rem, new Uint8Array(new ArrayBuffer(128 * 1024)));
      totalRead += res.value.length;
      buf = concatUint8Arrays(buf, res.value);
    }
    let hostname = '';
    if (atyp === ADDR_TYPE_IPV4) {
      hostname = buf.slice(addrOffset, addrOffset + 4).join('.');
    } else if (atyp === ADDR_TYPE_DOMAIN) {
      hostname = sharedDecoder.decode(buf.slice(addrOffset + 1, addrOffset + 1 + buf[addrOffset]));
    } else if (atyp === ADDR_TYPE_IPV6) {
      hostname = buf
        .slice(addrOffset, addrOffset + 16)
        .reduce((acc, v, i, arr) => (i % 2 ? acc.concat(((arr[i - 1] << 8) + v).toString(16)) : acc), [])
        .join(':');
    }
    if (!hostname) return null;
    return {
      hostname,
      port,
      data: buf.slice(headerLen),
      resp: new Uint8Array([version, 0]),
      reader,
      done: res.done,
      matchedUser
    };
  } catch (_e) {
    try { reader.releaseLock(); } catch (_ig) {}
    return null;
  }
}

export async function handleXhttpPostRequest(request, env, ctx, globalCfg, allUsers, adminUuid) {
  if (!request.body) return new Response('Bad Request', { status: 400 });

  function resolveUserFn(incomingUuid) {
    const lower = String(incomingUuid || '').toLowerCase();
    for (const u of allUsers) {
      if (u.uuid.toLowerCase() === lower) {
        if (!u.enabled) return null;
        if (u.dataLimitGb > 0 && u.usedBytes >= u.dataLimitGb * 1073741824) return null;
        if (u.expireAt > 0 && Date.now() > u.expireAt) return null;
        return u;
      }
    }
    if (lower === adminUuid.toLowerCase()) {
      return { id: allUsers[0]?.id || null, username: 'admin', uuid: adminUuid, config: globalCfg };
    }
    return null;
  }

  const parsedHeader = await readXhttpHeader(request.body, resolveUserFn);
  if (!parsedHeader) {
    return new Response('Bad Request', { status: 400 });
  }

  if (isPrivateOrReservedTarget(parsedHeader.hostname)) {
    return new Response('Forbidden', { status: 403 });
  }
  const matchedUser = parsedHeader.matchedUser;
  const userUuid = matchedUser.uuid || adminUuid;
  const { header: xPadHeader, key: xPadKey } = getXhttpPaddingMeta(userUuid);
  if (!validateXhttpPadding(request, xPadHeader, xPadKey)) {
    return new Response('Bad Request', { status: 400 });
  }

  const requestColo = String(request.cf?.colo || '').toUpperCase();
  const requestUrl = new URL(request.url);
  const rawProxy = requestUrl.searchParams.get('proxyip')
    || requestUrl.searchParams.get('proxy_ip')
    || requestUrl.searchParams.get('p')
    || '';
  const queryPlRaw = String(requestUrl.searchParams.get('pl') || '').trim().toUpperCase();
  const queryPl = /^[A-Z]{3}$/.test(queryPlRaw) ? queryPlRaw : '';
  // نود کشوردار xHTTP: خروجی باید واقعاً همان کشور باشد.
  const queryCcRaw = String(requestUrl.searchParams.get('cc') || '').trim().toUpperCase();
  const queryCc = /^[A-Z]{2}$/.test(queryCcRaw) ? queryCcRaw : '';
  const userCfg = { ...globalCfg, ...(matchedUser?.config || {}), ...(queryPl ? { placementColo: queryPl } : {}) };
  const primaryProxy = resolveProxyIpValue(rawProxy || userCfg.p || '', requestColo);
  const countryLock = Boolean(queryCc && primaryProxy);
  const proxyCandidates = proxyIpFallbackChain(
    rawProxy || userCfg.p ? primaryProxy : '',
    countryLock ? countryProxyCandidates(queryCc) : PROXYIP_FALLBACKS
  );
  const tryConnect = async (host, port) => {
    try {
      return await connectRacedSocket(host, port, request.fetcher, 1);
    } catch (_e) {
      return null;
    }
  };

  let remoteSocket = null;
  // xHTTP هم مثل WebSocket پارامتر proxyip را از Query String می‌خواند؛
  // اگر بستهٔ اول TLS باشد، مسیر ProxyIP اولویت دارد.
  const preferProxy = proxyCandidates.length > 0 && hasTlsClientHello(parsedHeader.data);
  if (preferProxy) {
    for (const candidate of proxyCandidates) {
      const parsed = parseAddressAndPort(candidate);
      if (!parsed?.address) continue;
      remoteSocket = await tryConnect(parsed.address, parsed.port || 443);
      if (remoteSocket) break;
    }
  }
  // نود کشوردار فقط از پراکسی همان کشور وصل می‌شود؛ مستقیم/کشور دیگر نه.
  if (!remoteSocket && !countryLock) {
    remoteSocket = await tryConnect(parsedHeader.hostname, parsedHeader.port);
  }
  if (!remoteSocket && proxyCandidates.length) {
    for (const candidate of proxyCandidates) {
      const parsed = parseAddressAndPort(candidate);
      if (!parsed?.address) continue;
      remoteSocket = await tryConnect(parsed.address, parsed.port || 443);
      if (remoteSocket) break;
    }
  }
  if (!remoteSocket && !countryLock) {
    const fb = await selectFallbackProxyAddress(userCfg.placementColo || userCfg.wk || 'CF', true);
    if (fb) remoteSocket = await tryConnect(fb.domain, fb.port || parsedHeader.port);
  }
  if (!remoteSocket) {
    return new Response('Bad Gateway', { status: 502 });
  }

  if (matchedUser?.id) {
    recordUserActivity(env, matchedUser.id, parsedHeader.data?.length || 0, 1, ctx, false).catch(() => {});
  }
  const upPromise = (async () => {
    const writer = remoteSocket.writable.getWriter();
    try {
      if (parsedHeader.data && parsedHeader.data.length) {
        await writer.write(parsedHeader.data);
      }
      while (!parsedHeader.done) {
        const r = await parsedHeader.reader.read(new Uint8Array(new ArrayBuffer(64 * 1024)));
        if (r.done) break;
        if (r.value && r.value.length) {
          if (matchedUser?.id) recordUserActivity(env, matchedUser.id, r.value.length, 0, ctx, false).catch(() => {});
          await writer.write(r.value);
        }
      }
    } catch (_e) {} finally {
      try { await writer.close(); } catch (_e) {}
      try { parsedHeader.reader.releaseLock(); } catch (_e) {}
    }
  })();

  const { readable, writable } = new TransformStream();
  const downPromise = (async () => {
    const writer = writable.getWriter();
    const reader = remoteSocket.readable.getReader();
    try {
      await writer.write(parsedHeader.resp);
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        if (r.value && r.value.length) {
          if (matchedUser?.id) recordUserActivity(env, matchedUser.id, r.value.length, 0, ctx, false).catch(() => {});
          await writer.write(r.value);
        }
      }
      await writer.close();
    } catch (_e) {} finally {
      try { reader.releaseLock(); } catch (_e) {}
      try { writer.releaseLock(); } catch (_e) {}
    }
  })();

  const closedPromise = Promise.allSettled([upPromise, downPromise]).then(async () => {
    try { remoteSocket.close(); } catch (_e) {}
    if (matchedUser?.id) {
      await recordUserActivity(env, matchedUser.id, 0, 0, ctx, true).catch(() => {});
    }
  });

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(closedPromise);
  }

  const respHeaders = {
    'X-Accel-Buffering': 'no',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'Content-Type': 'application/octet-stream'
  };
  try {
    const padUrl = new URL('https://x.invalid/');
    padUrl.searchParams.set(xPadKey, generateXhttpPaddingString(100 + Math.floor(Math.random() * 901)));
    respHeaders[xPadHeader] = padUrl.toString();
  } catch (_e) {}

  return new Response(readable, { headers: respHeaders });
}
