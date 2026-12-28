// Made from tools/sign.mts by `pnpm build:dist`. It contains:
//
// fflate 0.8.2
//
// License: MIT
//
// MIT License
//
// Copyright (c) 2023 Arjun Barrett
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// tools/sign.mts
import { createPrivateKey } from "node:crypto";
import { mkdir, readFile as readFile4, rm, writeFile } from "node:fs/promises";
import path5 from "node:path";
import { parseArgs } from "node:util";

// sdk/src/package-format.ts
import { createPublicKey, sign, verify } from "node:crypto";
var MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
var MAX_INDEX_BYTES = 5 * 1024 * 1024;
var PREFIX = Buffer.from("athenapkg-v1\0");
var END = Buffer.from("PK");
var END_BYTES = 22;
var IndexError = class extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
  code;
  name = "IndexError";
};
function checkPackage(zip, keys) {
  const parts = splitPackage(zip);
  if (!parts) return { state: "invalid" };
  if (!parts.comment.length) return { state: "unsigned" };
  const found = readComment(parts.comment);
  return found && isSignedBy(keys[found.key], parts.signed, found.signature) ? { state: "signed", key: found.key } : { state: "invalid" };
}
function signPackage(zip, key, privateKey) {
  const parts = splitPackage(zip);
  if (!parts) throw new Error("not a package: the ZIP has no clean end");
  if (parts.comment.length) throw new Error("the ZIP already has a comment");
  const comment = commentOf(key, signWith(privateKey, parts.signed));
  const signed = Buffer.concat([zip, comment]);
  signed.writeUInt16LE(comment.length, zip.length - 2);
  return signed;
}
function openIndex(envelope, keys) {
  if (Buffer.byteLength(envelope) > MAX_INDEX_BYTES) throw new IndexError("too_large");
  const { key, signature, index } = parseJson(envelope) ?? {};
  if (!isKeyName(key) || typeof signature !== "string" || typeof index !== "string")
    throw new IndexError("malformed");
  if (!isSignedBy(keys[key], Buffer.from(index), Buffer.from(signature, "base64")))
    throw new IndexError("bad_signature");
  const content = parseJson(index);
  if (content === void 0) throw new IndexError("malformed");
  return { key, index: content };
}
function sealIndex(index, key, privateKey) {
  const signature = signWith(privateKey, Buffer.from(index));
  const envelope = JSON.stringify({
    key,
    signature: signature.toString("base64"),
    index
  });
  if (Buffer.byteLength(envelope) > MAX_INDEX_BYTES) throw new IndexError("too_large");
  return envelope;
}
function splitPackage(zip) {
  const bytes = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = bytes.lastIndexOf(END);
  const comment = end + END_BYTES;
  if (end < 0 || comment > bytes.length) return void 0;
  const start = bytes.readUInt32LE(end + 16);
  const length = bytes.readUInt32LE(end + 12);
  if (comment + bytes.readUInt16LE(end + 20) !== bytes.length || // Something stands before the archive, or this end is not its own.
  start + length !== end)
    return void 0;
  const signed = Buffer.concat([PREFIX, bytes.subarray(0, comment)]);
  signed.writeUInt16LE(0, signed.length - 2);
  return { comment: bytes.subarray(comment), signed };
}
var commentOf = (key, signature) => Buffer.from(JSON.stringify({ format: 1, key, signature: signature.toString("base64") }));
function readComment(comment) {
  const { key, signature } = parseJson(comment.toString()) ?? {};
  if (!isKeyName(key) || typeof signature !== "string") return void 0;
  const bytes = Buffer.from(signature, "base64");
  return commentOf(key, bytes).equals(comment) ? { key, signature: bytes } : void 0;
}
var isKeyName = (value) => value === "primary" || value === "backup";
function isSignedBy(key, data, signature) {
  return key !== "" && verify(
    null,
    data,
    createPublicKey({
      key: Buffer.from(key, "base64"),
      type: "spki",
      format: "der"
    }),
    signature
  );
}
function signWith(privateKey, data) {
  if (privateKey.asymmetricKeyType !== "ed25519")
    throw new Error("an Ed25519 private key is needed");
  return sign(null, data, privateKey);
}
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}

// tools/index.mts
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path2 from "node:path";
import { isDeepStrictEqual } from "node:util";

// node_modules/.pnpm/fflate@0.8.2/node_modules/fflate/esm/index.mjs
import { createRequire } from "module";
var require2 = createRequire("/");
var Worker;
try {
  Worker = require2("worker_threads").Worker;
} catch (e) {
}
var u8 = Uint8Array;
var u16 = Uint16Array;
var i32 = Int32Array;
var fleb = new u8([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
  /* unused */
  0,
  0,
  /* impossible */
  0
]);
var fdeb = new u8([
  0,
  0,
  0,
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  4,
  4,
  5,
  5,
  6,
  6,
  7,
  7,
  8,
  8,
  9,
  9,
  10,
  10,
  11,
  11,
  12,
  12,
  13,
  13,
  /* unused */
  0,
  0
]);
var clim = new u8([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
var freb = function(eb, start) {
  var b = new u16(31);
  for (var i2 = 0; i2 < 31; ++i2) {
    b[i2] = start += 1 << eb[i2 - 1];
  }
  var r = new i32(b[30]);
  for (var i2 = 1; i2 < 30; ++i2) {
    for (var j = b[i2]; j < b[i2 + 1]; ++j) {
      r[j] = j - b[i2] << 5 | i2;
    }
  }
  return { b, r };
};
var _a = freb(fleb, 2);
var fl = _a.b;
var revfl = _a.r;
fl[28] = 258, revfl[258] = 28;
var _b = freb(fdeb, 0);
var fd = _b.b;
var revfd = _b.r;
var rev = new u16(32768);
for (i = 0; i < 32768; ++i) {
  x = (i & 43690) >> 1 | (i & 21845) << 1;
  x = (x & 52428) >> 2 | (x & 13107) << 2;
  x = (x & 61680) >> 4 | (x & 3855) << 4;
  rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
}
var x;
var i;
var hMap = (function(cd, mb, r) {
  var s = cd.length;
  var i2 = 0;
  var l = new u16(mb);
  for (; i2 < s; ++i2) {
    if (cd[i2])
      ++l[cd[i2] - 1];
  }
  var le = new u16(mb);
  for (i2 = 1; i2 < mb; ++i2) {
    le[i2] = le[i2 - 1] + l[i2 - 1] << 1;
  }
  var co;
  if (r) {
    co = new u16(1 << mb);
    var rvb = 15 - mb;
    for (i2 = 0; i2 < s; ++i2) {
      if (cd[i2]) {
        var sv = i2 << 4 | cd[i2];
        var r_1 = mb - cd[i2];
        var v = le[cd[i2] - 1]++ << r_1;
        for (var m = v | (1 << r_1) - 1; v <= m; ++v) {
          co[rev[v] >> rvb] = sv;
        }
      }
    }
  } else {
    co = new u16(s);
    for (i2 = 0; i2 < s; ++i2) {
      if (cd[i2]) {
        co[i2] = rev[le[cd[i2] - 1]++] >> 15 - cd[i2];
      }
    }
  }
  return co;
});
var flt = new u8(288);
for (i = 0; i < 144; ++i)
  flt[i] = 8;
var i;
for (i = 144; i < 256; ++i)
  flt[i] = 9;
var i;
for (i = 256; i < 280; ++i)
  flt[i] = 7;
var i;
for (i = 280; i < 288; ++i)
  flt[i] = 8;
var i;
var fdt = new u8(32);
for (i = 0; i < 32; ++i)
  fdt[i] = 5;
var i;
var flrm = /* @__PURE__ */ hMap(flt, 9, 1);
var fdrm = /* @__PURE__ */ hMap(fdt, 5, 1);
var max = function(a) {
  var m = a[0];
  for (var i2 = 1; i2 < a.length; ++i2) {
    if (a[i2] > m)
      m = a[i2];
  }
  return m;
};
var bits = function(d, p, m) {
  var o = p / 8 | 0;
  return (d[o] | d[o + 1] << 8) >> (p & 7) & m;
};
var bits16 = function(d, p) {
  var o = p / 8 | 0;
  return (d[o] | d[o + 1] << 8 | d[o + 2] << 16) >> (p & 7);
};
var shft = function(p) {
  return (p + 7) / 8 | 0;
};
var slc = function(v, s, e) {
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  return new u8(v.subarray(s, e));
};
var ec = [
  "unexpected EOF",
  "invalid block type",
  "invalid length/literal",
  "invalid distance",
  "stream finished",
  "no stream handler",
  ,
  "no callback",
  "invalid UTF-8 data",
  "extra field too long",
  "date not in range 1980-2099",
  "filename too long",
  "stream finishing",
  "invalid zip data"
  // determined by unknown compression method
];
var err = function(ind, msg, nt) {
  var e = new Error(msg || ec[ind]);
  e.code = ind;
  if (Error.captureStackTrace)
    Error.captureStackTrace(e, err);
  if (!nt)
    throw e;
  return e;
};
var inflt = function(dat, st, buf, dict) {
  var sl = dat.length, dl = dict ? dict.length : 0;
  if (!sl || st.f && !st.l)
    return buf || new u8(0);
  var noBuf = !buf;
  var resize = noBuf || st.i != 2;
  var noSt = st.i;
  if (noBuf)
    buf = new u8(sl * 3);
  var cbuf = function(l2) {
    var bl = buf.length;
    if (l2 > bl) {
      var nbuf = new u8(Math.max(bl * 2, l2));
      nbuf.set(buf);
      buf = nbuf;
    }
  };
  var final = st.f || 0, pos = st.p || 0, bt = st.b || 0, lm = st.l, dm = st.d, lbt = st.m, dbt = st.n;
  var tbts = sl * 8;
  do {
    if (!lm) {
      final = bits(dat, pos, 1);
      var type = bits(dat, pos + 1, 3);
      pos += 3;
      if (!type) {
        var s = shft(pos) + 4, l = dat[s - 4] | dat[s - 3] << 8, t = s + l;
        if (t > sl) {
          if (noSt)
            err(0);
          break;
        }
        if (resize)
          cbuf(bt + l);
        buf.set(dat.subarray(s, t), bt);
        st.b = bt += l, st.p = pos = t * 8, st.f = final;
        continue;
      } else if (type == 1)
        lm = flrm, dm = fdrm, lbt = 9, dbt = 5;
      else if (type == 2) {
        var hLit = bits(dat, pos, 31) + 257, hcLen = bits(dat, pos + 10, 15) + 4;
        var tl = hLit + bits(dat, pos + 5, 31) + 1;
        pos += 14;
        var ldt = new u8(tl);
        var clt = new u8(19);
        for (var i2 = 0; i2 < hcLen; ++i2) {
          clt[clim[i2]] = bits(dat, pos + i2 * 3, 7);
        }
        pos += hcLen * 3;
        var clb = max(clt), clbmsk = (1 << clb) - 1;
        var clm = hMap(clt, clb, 1);
        for (var i2 = 0; i2 < tl; ) {
          var r = clm[bits(dat, pos, clbmsk)];
          pos += r & 15;
          var s = r >> 4;
          if (s < 16) {
            ldt[i2++] = s;
          } else {
            var c = 0, n = 0;
            if (s == 16)
              n = 3 + bits(dat, pos, 3), pos += 2, c = ldt[i2 - 1];
            else if (s == 17)
              n = 3 + bits(dat, pos, 7), pos += 3;
            else if (s == 18)
              n = 11 + bits(dat, pos, 127), pos += 7;
            while (n--)
              ldt[i2++] = c;
          }
        }
        var lt = ldt.subarray(0, hLit), dt = ldt.subarray(hLit);
        lbt = max(lt);
        dbt = max(dt);
        lm = hMap(lt, lbt, 1);
        dm = hMap(dt, dbt, 1);
      } else
        err(1);
      if (pos > tbts) {
        if (noSt)
          err(0);
        break;
      }
    }
    if (resize)
      cbuf(bt + 131072);
    var lms = (1 << lbt) - 1, dms = (1 << dbt) - 1;
    var lpos = pos;
    for (; ; lpos = pos) {
      var c = lm[bits16(dat, pos) & lms], sym = c >> 4;
      pos += c & 15;
      if (pos > tbts) {
        if (noSt)
          err(0);
        break;
      }
      if (!c)
        err(2);
      if (sym < 256)
        buf[bt++] = sym;
      else if (sym == 256) {
        lpos = pos, lm = null;
        break;
      } else {
        var add = sym - 254;
        if (sym > 264) {
          var i2 = sym - 257, b = fleb[i2];
          add = bits(dat, pos, (1 << b) - 1) + fl[i2];
          pos += b;
        }
        var d = dm[bits16(dat, pos) & dms], dsym = d >> 4;
        if (!d)
          err(3);
        pos += d & 15;
        var dt = fd[dsym];
        if (dsym > 3) {
          var b = fdeb[dsym];
          dt += bits16(dat, pos) & (1 << b) - 1, pos += b;
        }
        if (pos > tbts) {
          if (noSt)
            err(0);
          break;
        }
        if (resize)
          cbuf(bt + 131072);
        var end = bt + add;
        if (bt < dt) {
          var shift = dl - dt, dend = Math.min(dt, end);
          if (shift + bt < 0)
            err(3);
          for (; bt < dend; ++bt)
            buf[bt] = dict[shift + bt];
        }
        for (; bt < end; ++bt)
          buf[bt] = buf[bt - dt];
      }
    }
    st.l = lm, st.p = lpos, st.b = bt, st.f = final;
    if (lm)
      final = 1, st.m = lbt, st.d = dm, st.n = dbt;
  } while (!final);
  return bt != buf.length && noBuf ? slc(buf, 0, bt) : buf.subarray(0, bt);
};
var et = /* @__PURE__ */ new u8(0);
var b2 = function(d, b) {
  return d[b] | d[b + 1] << 8;
};
var b4 = function(d, b) {
  return (d[b] | d[b + 1] << 8 | d[b + 2] << 16 | d[b + 3] << 24) >>> 0;
};
var b8 = function(d, b) {
  return b4(d, b) + b4(d, b + 4) * 4294967296;
};
function inflateSync(data, opts) {
  return inflt(data, { i: 2 }, opts && opts.out, opts && opts.dictionary);
}
var td = typeof TextDecoder != "undefined" && /* @__PURE__ */ new TextDecoder();
var tds = 0;
try {
  td.decode(et, { stream: true });
  tds = 1;
} catch (e) {
}
var dutf8 = function(d) {
  for (var r = "", i2 = 0; ; ) {
    var c = d[i2++];
    var eb = (c > 127) + (c > 223) + (c > 239);
    if (i2 + eb > d.length)
      return { s: r, r: slc(d, i2 - 1) };
    if (!eb)
      r += String.fromCharCode(c);
    else if (eb == 3) {
      c = ((c & 15) << 18 | (d[i2++] & 63) << 12 | (d[i2++] & 63) << 6 | d[i2++] & 63) - 65536, r += String.fromCharCode(55296 | c >> 10, 56320 | c & 1023);
    } else if (eb & 1)
      r += String.fromCharCode((c & 31) << 6 | d[i2++] & 63);
    else
      r += String.fromCharCode((c & 15) << 12 | (d[i2++] & 63) << 6 | d[i2++] & 63);
  }
};
function strFromU8(dat, latin1) {
  if (latin1) {
    var r = "";
    for (var i2 = 0; i2 < dat.length; i2 += 16384)
      r += String.fromCharCode.apply(null, dat.subarray(i2, i2 + 16384));
    return r;
  } else if (td) {
    return td.decode(dat);
  } else {
    var _a2 = dutf8(dat), s = _a2.s, r = _a2.r;
    if (r.length)
      err(8);
    return s;
  }
}
var slzh = function(d, b) {
  return b + 30 + b2(d, b + 26) + b2(d, b + 28);
};
var zh = function(d, b, z) {
  var fnl = b2(d, b + 28), fn = strFromU8(d.subarray(b + 46, b + 46 + fnl), !(b2(d, b + 8) & 2048)), es = b + 46 + fnl, bs = b4(d, b + 20);
  var _a2 = z && bs == 4294967295 ? z64e(d, es) : [bs, b4(d, b + 24), b4(d, b + 42)], sc = _a2[0], su = _a2[1], off = _a2[2];
  return [b2(d, b + 10), sc, su, fn, es + b2(d, b + 30) + b2(d, b + 32), off];
};
var z64e = function(d, b) {
  for (; b2(d, b) != 1; b += 4 + b2(d, b + 2))
    ;
  return [b8(d, b + 12), b8(d, b + 4), b8(d, b + 20)];
};
function unzipSync(data, opts) {
  var files = {};
  var e = data.length - 22;
  for (; b4(data, e) != 101010256; --e) {
    if (!e || data.length - e > 65558)
      err(13);
  }
  ;
  var c = b2(data, e + 8);
  if (!c)
    return {};
  var o = b4(data, e + 16);
  var z = o == 4294967295 || c == 65535;
  if (z) {
    var ze = b4(data, e - 12);
    z = b4(data, ze) == 101075792;
    if (z) {
      c = b4(data, ze + 32);
      o = b4(data, ze + 48);
    }
  }
  var fltr = opts && opts.filter;
  for (var i2 = 0; i2 < c; ++i2) {
    var _a2 = zh(data, o, z), c_2 = _a2[0], sc = _a2[1], su = _a2[2], fn = _a2[3], no = _a2[4], off = _a2[5], b = slzh(data, off);
    o = no;
    if (!fltr || fltr({
      name: fn,
      size: sc,
      originalSize: su,
      compression: c_2
    })) {
      if (!c_2)
        files[fn] = slc(data, b, b + sc);
      else if (c_2 == 8)
        files[fn] = inflateSync(data.subarray(b, b + sc), { out: new u8(su) });
      else
        err(14, "unknown compression type " + c_2);
    }
  }
  return files;
}

// sdk/src/speech.ts
var SPEECH_JOBS = ["hearLive", "hearFile", "speak"];

// sdk/src/address-class.ts
import { BlockList, isIP } from "node:net";
var nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  // 198.18.0.0/15, the benchmarking range, counts as public: Clash-style
  // fake-IP proxies resolve every name into it and carry the traffic out.
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
])
  nonPublic.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 96],
  // An IPv4 address in another one: translated by a gateway, or in a tunnel.
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8]
])
  nonPublic.addSubnet(network, prefix, "ipv6");
function addressClass(address) {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return addressClass(mapped);
  const family = isIP(address);
  if (!family) throw new Error("invalid_resolved_address");
  return nonPublic.check(address, family === 4 ? "ipv4" : "ipv6") ? "private" : "public";
}

// sdk/src/model-needs.ts
var MODEL_NEEDS = [
  "text",
  "image",
  "tools",
  "vision",
  "embedding",
  "decision",
  "listen",
  "voice"
];

// sdk/src/manifest-fields.ts
var ManifestError = class extends Error {
  code;
  constructor(code, message = code) {
    super(message);
    this.name = "ManifestError";
    this.code = code;
  }
};
function selectOptions(field) {
  if (field.type !== "select") return [];
  return field.options.map((option) => typeof option === "string" ? { value: option } : option);
}
var SAVING_TYPES = /* @__PURE__ */ new Set([
  "text",
  "url",
  "secret",
  "select",
  "switch",
  "number",
  "modelChoice"
]);
var FORM_TYPES = /* @__PURE__ */ new Set([...SAVING_TYPES, "steps", "copy"]);
var SETTINGS_TYPES = /* @__PURE__ */ new Set([...FORM_TYPES, "button", "status", "list"]);
var KNOWN_PARTS = {
  url: ["default"],
  steps: ["items", "link"],
  copy: ["text"],
  button: ["action"],
  status: ["action"],
  list: ["of"]
};
var ACTION = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function strings(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
function localeMap(value, maxLength = Infinity) {
  const record2 = object(value);
  if (!record2) return false;
  const values = Object.values(record2);
  return values.length <= 32 && values.every((item) => typeof item === "string" && item.length <= maxLength);
}
function englishText(value, maxLength) {
  return localeMap(value, maxLength) && Object.hasOwn(value, "en") && value.en.trim() !== "";
}
function checkShownField(name, field) {
  const refuse = (what) => {
    throw new ManifestError("invalid_field", `field ${name} ${what}`);
  };
  if (field.required !== void 0 && !SAVING_TYPES.has(field.type))
    refuse("saves nothing, so it cannot be required");
  switch (field.type) {
    case "steps": {
      const { items, link } = field;
      if (!Array.isArray(items) || items.length < 1 || items.length > 10 || !items.every((item) => englishText(item, 500)))
        refuse("must have 1 to 10 items, each with a text in English");
      if (link === void 0) return;
      const { label, url } = object(link) ?? {};
      if (!englishText(label, 200) || typeof url !== "string" || !URL.canParse(url) || new URL(url).protocol !== "https:")
        refuse("must have a link with a label in English and an https address");
      return;
    }
    case "copy":
      if (typeof field.text !== "string" || !field.text || field.text.length > 4e3)
        refuse("must have a text of at most 4000 characters");
      return;
    case "button":
    case "status":
      if (typeof field.action !== "string" || !ACTION.test(field.action))
        refuse("must name an action");
      return;
    case "list":
      if (field.of !== "accounts" && field.of !== "bots")
        refuse("must be a list of accounts or of bots");
  }
}
function httpsOrigin(value) {
  if (typeof value !== "string" || !value.startsWith("https://")) return void 0;
  if (!URL.canParse(value)) return void 0;
  const url = new URL(value);
  return url.pathname === "/" && !url.search && !url.hash ? url : void 0;
}
function checkSelectOptions(name, options, warnings) {
  if (!Array.isArray(options))
    throw new ManifestError("invalid_field", `select field ${name} must have options`);
  for (const raw of options) {
    if (typeof raw === "string") continue;
    const option = object(raw);
    if (!option || typeof option.value !== "string" || !option.value)
      throw new ManifestError(
        "invalid_field",
        `select field ${name} has an option without a value`
      );
    if (option.label !== void 0 && !localeMap(option.label, 200))
      throw new ManifestError(
        "invalid_field",
        `option ${option.value} of ${name} has an invalid label`
      );
    if (option.origin !== void 0) {
      const origin = httpsOrigin(option.origin);
      if (!origin || origin.username || origin.password)
        throw new ManifestError(
          "invalid_field",
          `option ${option.value} of ${name} has an invalid origin`
        );
    }
    for (const key of Object.keys(option))
      if (!["value", "label", "origin"].includes(key))
        warnings.push(`unknown option part ${name}.${key}`);
  }
}
function acceptableAddress(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost") return true;
  try {
    return addressClass(host) === "private";
  } catch {
    return false;
  }
}
function checkSecretSites(fields) {
  for (const [name, field] of Object.entries(fields)) {
    if (field.type !== "secret" || !field.sendTo) continue;
    const site = Object.hasOwn(fields, field.sendTo) ? fields[field.sendTo] : void 0;
    if (site?.type !== "select") continue;
    const options = selectOptions(site);
    if (site.required !== true || options.length === 0 || options.some((option) => !option.origin) || new Set(options.map(({ value }) => value)).size !== options.length)
      throw new ManifestError(
        "invalid_secret_send_to",
        `secret field ${name} needs ${field.sendTo} to be required, with a different value and an https origin on every option`
      );
  }
}
function parseFields(value, warnings, options) {
  const { mode } = options;
  const types = options.in === "settings" ? SETTINGS_TYPES : FORM_TYPES;
  const text = options.english ? englishText : localeMap;
  const record2 = object(value);
  if (!record2) throw new ManifestError("invalid_fields", "fields must be an object");
  const fields = {};
  for (const [name, raw] of Object.entries(record2)) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name) || name === "label")
      throw new ManifestError("invalid_field_name", `invalid field name ${name}`);
    let field = object(raw);
    if (!field || typeof field.type !== "string")
      throw new ManifestError("invalid_field", `field ${name} is invalid`);
    if (!types.has(field.type))
      throw new ManifestError(
        "unsupported_field_type",
        `field ${name} has unsupported type ${field.type}`
      );
    if (field.required !== void 0 && typeof field.required !== "boolean")
      throw new ManifestError("invalid_field", `field ${name} required must be a boolean`);
    if (field.type === "number") {
      const min = field.min;
      const max2 = field.max;
      for (const key of ["min", "max"])
        if (field[key] !== void 0 && (typeof field[key] !== "number" || !Number.isFinite(field[key])))
          throw new ManifestError("invalid_field", `field ${name}.${key} must be a finite number`);
      if (typeof min === "number" && typeof max2 === "number" && min > max2)
        throw new ManifestError("invalid_field", `field ${name}.min must not exceed max`);
    }
    if (field.givenToPlugin !== void 0 && (field.type !== "secret" || options.handsOverSecrets || typeof field.givenToPlugin !== "boolean"))
      throw new ManifestError(
        "invalid_field",
        `field ${name}.givenToPlugin is a boolean of a secret that is not given anyway`
      );
    if (field.type === "secret" && options.handsOverSecrets) {
      if (field.sendTo !== void 0)
        throw new ManifestError(
          "invalid_field",
          `secret field ${name} is given to the plugin and takes no sendTo`
        );
    } else if (field.type === "secret") {
      if (typeof field.sendTo !== "string" || field.sendTo.length === 0)
        throw new ManifestError(
          "secret_send_to_required",
          `secret field ${name} must declare sendTo`
        );
      if (field.sendTo.startsWith("https://")) {
        if (!httpsOrigin(field.sendTo))
          throw new ManifestError(
            "invalid_secret_send_to",
            `secret field ${name} has an invalid origin`
          );
      } else if (!Object.hasOwn(record2, field.sendTo)) {
        throw new ManifestError(
          "invalid_secret_send_to",
          `secret field ${name} must name a URL or select field at the same level`
        );
      } else if (!["url", "select"].includes(object(record2[field.sendTo])?.type)) {
        throw new ManifestError(
          "invalid_secret_send_to",
          `secret field ${name} must name a URL or select field`
        );
      }
    }
    checkShownField(name, field);
    if (field.type === "list") {
      if (field.of !== options.list)
        throw new ManifestError(
          "invalid_field",
          `field ${name} is a list this kind of plugin does not have`
        );
      if (Object.values(fields).some(({ type }) => type === "list"))
        throw new ManifestError("invalid_field", "only one list is shown");
    }
    if (field.type === "select") checkSelectOptions(name, field.options, warnings);
    if (field.type === "url" && Object.hasOwn(field, "default") && !acceptableAddress(field.default)) {
      const message = `url field ${name} has a default that is not an https address or an http address of a private network`;
      if (mode !== "load") throw new ManifestError("invalid_field", message);
      warnings.push(message);
      const { default: _, ...rest } = field;
      field = rest;
    }
    if (field.needs !== void 0 && (!Array.isArray(field.needs) || !field.needs.every((need) => MODEL_NEEDS.includes(need))))
      throw new ManifestError(
        "invalid_field",
        `field ${name} asks for something a model cannot be checked for`
      );
    if (field.label !== void 0 && !text(field.label, 200))
      throw new ManifestError("invalid_field", `field ${name} has an invalid label`);
    if (field.description !== void 0 && !text(field.description, 500))
      throw new ManifestError("invalid_field", `field ${name} has an invalid description`);
    const known = /* @__PURE__ */ new Set([
      "label",
      "description",
      "type",
      ...SAVING_TYPES.has(field.type) ? ["required", "sendTo", "givenToPlugin", "options", "needs", "min", "max"] : [],
      ...KNOWN_PARTS[field.type] ?? []
    ]);
    for (const key of Object.keys(field))
      if (!known.has(key)) warnings.push(`unknown field option ${name}.${key}`);
    fields[name] = field;
  }
  checkSecretSites(fields);
  if (mode !== "load") {
    for (const [name, field] of Object.entries(fields))
      if (field.type === "select" && field.required && !field.options.length)
        throw new ManifestError(
          "invalid_field",
          `select field ${name} is required and has nothing to choose`
        );
  }
  return fields;
}

// sdk/src/tool-schema.ts
var TYPES = /* @__PURE__ */ new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string"
]);
var ONE = [
  "additionalItems",
  "additionalProperties",
  "contains",
  "contentSchema",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties"
];
var LISTS = ["allOf", "anyOf", "items", "oneOf", "prefixItems"];
var BY_NAME = [
  "$defs",
  "definitions",
  "dependencies",
  "dependentSchemas",
  "patternProperties",
  "properties"
];
var NAMED = ["$defs", "definitions", "patternProperties", "properties"];
var REFS = ["$ref", "$dynamicRef", "$recursiveRef"];
var SAME_VALUE = ["$ref", "$recursiveRef", "else", "if", "not", "then"];
var SAME_VALUE_LISTS = ["allOf", "anyOf", "oneOf"];
var NOT_AT_THE_TOP = ["allOf", "anyOf", "enum", "not", "oneOf"];
var MAX_DEPTH = 32;
function schemaProblem(schema) {
  const refused = NOT_AT_THE_TOP.find((key) => Object.hasOwn(schema, key));
  if (refused) return `cannot have ${refused} at its top level`;
  const refs = [];
  const anchors = /* @__PURE__ */ new Map();
  const seen = [];
  let hasId = false;
  const problemOf = (value, depth) => {
    if (typeof value === "boolean") return void 0;
    const one = object(value);
    if (!one) return "holds something that is not a schema";
    if (depth > MAX_DEPTH) return "is too deep";
    seen.push(one);
    const { type, pattern } = one;
    const types = Array.isArray(type) ? type : [type];
    if (type !== void 0 && !(types.length && types.every((name) => TYPES.has(name))))
      return `has the unknown type ${JSON.stringify(type)}`;
    const malformed = malformedKeyword(one);
    if (malformed) return `has a ${malformed} of the wrong form`;
    const patterns = [
      ...pattern === void 0 ? [] : [pattern],
      ...Object.keys(object(one.patternProperties) ?? {})
    ];
    const broken = patterns.find((text) => !isPattern(text));
    if (broken !== void 0) return `has the invalid pattern ${JSON.stringify(broken)}`;
    for (const key of REFS) if (typeof one[key] === "string") refs.push(one[key]);
    for (const key of ["$anchor", "$dynamicAnchor"])
      if (typeof one[key] === "string") anchors.set(one[key], one);
    if (depth && one.$id !== void 0) hasId = true;
    const within = [
      ...ONE.map((key) => one[key]).filter((item) => !Array.isArray(item)),
      ...LISTS.map((key) => one[key]).filter((item) => Array.isArray(item)).flat(),
      ...BY_NAME.flatMap((key) => Object.values(object(one[key]) ?? {})).filter((item) => !Array.isArray(item))
    ];
    for (const item of within) {
      const problem2 = item !== void 0 && problemOf(item, depth + 1);
      if (problem2) return problem2;
    }
    return void 0;
  };
  const problem = problemOf(schema, 0);
  if (problem) return problem;
  const outside = refs.find((ref) => !ref.startsWith("#"));
  if (outside !== void 0) return "refers to something outside";
  if (hasId) return void 0;
  const leadsTo = (ref) => anchors.get(ref.slice(1)) ?? at(schema, ref);
  const lost = refs.find((ref) => leadsTo(ref) === void 0);
  if (lost !== void 0) return `refers to ${lost}, which is not there`;
  const ends = /* @__PURE__ */ new Map();
  const endless = (one) => {
    const schemaHere = object(one);
    if (!schemaHere) return false;
    const known = ends.get(one);
    if (known !== void 0) return !known;
    ends.set(one, false);
    const next = [
      ...SAME_VALUE.map((key) => schemaHere[key]),
      ...SAME_VALUE_LISTS.flatMap((key) => schemaHere[key] ?? []),
      ...["dependencies", "dependentSchemas"].flatMap(
        (key) => (
          // The first may name properties instead.
          Object.values(object(schemaHere[key]) ?? {}).map(object)
        )
      )
    ];
    if (next.some((item) => endless(typeof item === "string" ? leadsTo(item) : item))) return true;
    ends.set(one, true);
    return false;
  };
  return seen.some(endless) ? "refers to itself without an end" : void 0;
}
function malformedKeyword(one) {
  const isText = (value) => typeof value === "string";
  const wrong = (keys, fits) => keys.find((key) => one[key] !== void 0 && !fits(one[key]));
  return wrong(REFS, isText) ?? wrong(["enum", ...SAME_VALUE_LISTS], (value) => Array.isArray(value) && value.length > 0) ?? wrong(["required"], (value) => Array.isArray(value) && value.every(isText)) ?? wrong(NAMED, (value) => object(value) !== void 0);
}
function isPattern(text) {
  if (typeof text !== "string") return false;
  try {
    return Boolean(new RegExp(text, "u"));
  } catch {
    return false;
  }
}
function at(schema, ref) {
  let path6;
  try {
    path6 = decodeURIComponent(ref.slice(1));
  } catch {
    return void 0;
  }
  if (path6 === "") return schema;
  if (!path6.startsWith("/")) return void 0;
  let found = schema;
  for (const part of path6.slice(1).split("/")) {
    const name = part.replaceAll("~1", "/").replaceAll("~0", "~");
    if (found === null || typeof found !== "object" || !Object.hasOwn(found, name))
      return void 0;
    found = found[name];
  }
  return typeof found === "boolean" ? found : object(found);
}

// sdk/src/manifest-contributions.ts
var TOOL_NAME = /^[a-z][a-z0-9_]{0,31}$/;
var SERVICE = /^[a-z0-9][a-z0-9_]{0,63}$/;
var CHANNEL = /^[a-z0-9][a-z0-9-]{0,63}$/;
var HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
var MAX_SCHEMA_BYTES = 16 * 1024;
var only = (value) => Array.isArray(value) && value.length === 1 ? object(value[0]) : void 0;
function parseTools(contributes) {
  const refuse = (what) => {
    throw new ManifestError("invalid_tool", what);
  };
  const { toolSummary, tools } = contributes;
  if (typeof toolSummary !== "string" || !toolSummary.trim() || toolSummary.length > 200 || /[\p{Cc}\u2028\u2029]/u.test(toolSummary))
    return refuse("toolSummary must be one line of at most 200 characters");
  if (!Array.isArray(tools) || tools.length < 1 || tools.length > 32)
    return refuse("there must be 1 to 32 tools");
  const names = /* @__PURE__ */ new Set();
  return {
    toolSummary,
    tools: tools.map((raw) => {
      const tool = object(raw) ?? {};
      const { name, title, description, effect, investigation } = tool;
      if (typeof name !== "string" || !TOOL_NAME.test(name))
        return refuse(`invalid tool name ${String(name)}`);
      if (names.has(name)) return refuse(`tool ${name} is declared twice`);
      names.add(name);
      if (!englishText(title, 100)) return refuse(`tool ${name} needs a title in English`);
      if (typeof description !== "string" || !description.trim() || description.length > 1e3)
        return refuse(`tool ${name} needs a description of at most 1000 characters`);
      if (effect !== "local" && effect !== "read" && effect !== "write")
        return refuse(`the effect of tool ${name} is local, read or write`);
      if (investigation !== void 0 && investigation !== true)
        return refuse(`investigation of tool ${name} can only be true`);
      if (investigation && effect === "write")
        return refuse(`tool ${name} changes things: no investigation uses it`);
      const inputSchema = object(tool.inputSchema);
      if (inputSchema?.type !== "object" || new TextEncoder().encode(JSON.stringify(inputSchema)).length > MAX_SCHEMA_BYTES)
        return refuse(
          `the inputSchema of tool ${name} must be a JSON Schema of type object, at most 16 KB`
        );
      const problem = schemaProblem(inputSchema);
      if (problem) return refuse(`the inputSchema of tool ${name} ${problem}`);
      return {
        name,
        title,
        description,
        effect,
        ...investigation && { investigation },
        inputSchema
      };
    })
  };
}
function parseSources(value, byPhi) {
  const source = only(value);
  if (!source) throw new ManifestError("invalid_contributes", "there must be one source");
  const { service, watches } = source;
  if (service === void 0)
    throw new ManifestError(
      "unsupported_contribution",
      "a source with its own code is not supported yet"
    );
  if (!byPhi)
    throw new ManifestError("service_not_allowed", "only plugins Phi publishes name a service");
  if (typeof service !== "string" || !SERVICE.test(service) || watches !== void 0 && typeof watches !== "boolean")
    throw new ManifestError("invalid_contributes", "invalid source");
  return [{ service, watches: watches === true }];
}
function parseChannels(value, byPhi, warnings, mode) {
  const channel = only(value);
  if (!channel) throw new ManifestError("invalid_contributes", "there must be one IM channel");
  const refuse = (what) => {
    throw new ManifestError("invalid_channel", what);
  };
  const { id, hosts } = channel;
  if (id !== void 0 && !byPhi)
    throw new ManifestError(
      "channel_id_not_allowed",
      "only plugins Phi publishes name their channel"
    );
  if (id !== void 0 && (typeof id !== "string" || !CHANNEL.test(id)))
    return refuse("invalid channel id");
  if (!Array.isArray(hosts) || hosts.length < 1 || hosts.length > 16 || !hosts.every((host) => typeof host === "string" && HOST.test(host)))
    return refuse("hosts must be 1 to 16 host names");
  const fields = parseFields(channel.fields, warnings, {
    mode,
    in: "form",
    english: true,
    handsOverSecrets: true
  });
  if (!Object.values(fields).some(({ type }) => type === "secret"))
    return refuse("a bot needs at least one secret field");
  const pairing = object(channel.pairing);
  const prefix = pairing?.prefix;
  if (!pairing || !englishText(pairing.hint, 500) || prefix !== void 0 && prefix !== "/start " && prefix !== "/pair ")
    return refuse('pairing needs a hint in English, and its prefix is "/start " or "/pair "');
  const problems = object(channel.problems);
  if (channel.problems !== void 0 && (!problems || Object.keys(problems).length > 64 || !Object.entries(problems).every(
    ([code, text]) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(code) && englishText(text, 500)
  )))
    return refuse("problems must be texts in English by their codes");
  const appLink = object(channel.appLink);
  if (channel.appLink !== void 0 && (!appLink || !englishText(appLink.label, 200) || appLink.show !== "before-pairing" && appLink.show !== "always"))
    return refuse("invalid appLink");
  const setup = object(channel.setup);
  if (channel.setup !== void 0 && (!setup || !englishText(setup.hint, 500)))
    return refuse("setup needs a hint in English");
  return [
    {
      ...id !== void 0 && { id },
      hosts,
      fields,
      pairing: { hint: pairing.hint, ...prefix !== void 0 && { prefix } },
      ...problems && {
        problems
      },
      ...appLink && {
        appLink: {
          label: appLink.label,
          show: appLink.show
        }
      },
      ...setup && { setup: { hint: setup.hint } }
    }
  ];
}

// sdk/src/athena-plugin.ts
var PLUGIN_API_VERSION = "1.1.0";
var PLUGIN_CATEGORIES = {
  model: ["vendor", "cloud", "local", "decision"],
  source: ["mail", "files", "communication", "development", "other"],
  tool: ["search", "content", "life", "development", "other"],
  im: []
};
var PROVIDER_OFFERS = [
  "chat",
  "vision",
  "embedding",
  "image",
  "speech",
  "listen",
  "decision"
];
function pluginKind({ contributes }) {
  if (contributes.sources) return "source";
  if (contributes.tools) return "tool";
  if (contributes.imChannels) return "im";
  return "model";
}
function providersOf({
  contributes
}) {
  return contributes.providers ?? [];
}
function pluginActions({
  contributes
}) {
  return (contributes.tools ?? []).map(({ name, title, effect, investigation }) => ({
    name,
    title,
    effect,
    ...investigation && { investigation }
  }));
}
function pluginBinding({
  id,
  contributes: { sources, imChannels }
}) {
  if (sources) return `source:${sources[0].service}`;
  if (imChannels) return `im:${imChannels[0].id ?? id}`;
  return void 0;
}
function secretsGivenToPlugin({
  id,
  settings = {},
  contributes
}) {
  const given = (place, fields, all = false) => Object.entries(fields).flatMap(
    ([name, field]) => field.type === "secret" && (all || field.givenToPlugin) ? [
      {
        name: `${place}.${name}`,
        ...field.label && { label: field.label }
      }
    ] : []
  );
  return [
    ...given("settings", settings),
    ...providersOf({ contributes }).flatMap(
      (provider) => given(`providers.${provider.id}`, provider.instances?.fields ?? {})
    ),
    // A bot connects by itself.
    ...(contributes.imChannels ?? []).flatMap(
      (channel) => given(`imChannels.${channel.id ?? id}`, channel.fields, true)
    )
  ];
}
var ID = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/;
var CONTRIBUTION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
var SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
var PROVIDER_ABILITIES = /* @__PURE__ */ new Set([
  "responses",
  "chat",
  "embeddings",
  "decisions",
  "images",
  "images.edit",
  "image",
  "speech",
  "transcribe",
  ...SPEECH_JOBS,
  "videos.submit",
  "videos.status",
  "videos.content"
]);
function iconPath(value) {
  return /\.(svg|png)$/.test(value) && !/[\\:\0]/.test(value) && value.split("/").every((segment) => segment && segment !== "." && segment !== "..");
}
function parseOffers(value, provider, warnings) {
  if (value === void 0) return void 0;
  if (!Array.isArray(value)) {
    warnings.push(`invalid offers on provider ${provider}`);
    return void 0;
  }
  return value.filter((offer) => {
    if (PROVIDER_OFFERS.includes(offer)) return true;
    warnings.push(`unknown offer ${String(offer)} on provider ${provider}`);
    return false;
  });
}
var CONTRIBUTIONS = {
  providers: "model",
  sources: "source",
  tools: "tool",
  imChannels: "im"
};
function parseManifest(json, options = {}) {
  try {
    const root = object(json);
    if (!root || root.manifestVersion !== 1)
      throw new ManifestError("manifest_version", "manifestVersion must be 1");
    if (typeof root.id !== "string" || root.id.length > 128)
      throw new ManifestError("invalid_id", "plugin id must be a reverse-domain id");
    if (!ID.test(root.id))
      throw new ManifestError("invalid_id", "plugin id must be a reverse-domain id");
    if (!options.trusted && root.id.startsWith("ai.phi."))
      throw new ManifestError("reserved_id", "ai.phi. ids are for the plugins Phi publishes");
    if (typeof root.version !== "string" || !SEMVER.test(root.version))
      throw new ManifestError("invalid_version", "plugin version must be strict semver");
    const engines = object(root.engines);
    if (!engines || typeof engines.athenaPluginApi !== "string")
      throw new ManifestError("invalid_engine", "engines.athenaPluginApi is required");
    if (engines.athenaPluginApi.length > 64)
      throw new ManifestError("invalid_engine", "engines.athenaPluginApi is too long");
    const meta = object(root.meta);
    if (!meta || !localeMap(meta.name))
      throw new ManifestError("invalid_meta", "meta.name is required");
    const contributes = object(root.contributes);
    if (!contributes) throw new ManifestError("invalid_contributes", "providers are required");
    const unavailableContributions = [];
    const warnings = [];
    const dropsBadMeta = options.mode === "load";
    const badMeta = (message) => {
      if (!dropsBadMeta) throw new ManifestError("invalid_meta", message);
      warnings.push(message);
    };
    let summary;
    if (localeMap(meta.summary, 80)) summary = meta.summary;
    else if (meta.summary !== void 0)
      badMeta("meta.summary must be at most 80 characters in each language");
    let icon;
    if (typeof meta.icon === "string") {
      if (iconPath(meta.icon)) icon = meta.icon;
      else badMeta("meta.icon must be an .svg or .png file in the package");
    }
    const kinds = Object.keys(CONTRIBUTIONS).filter((key) => Object.hasOwn(contributes, key));
    const type = kinds.length === 1 || options.mode === "load" && kinds.includes("providers") ? kinds.find((key) => key === "providers") ?? kinds[0] : void 0;
    if (kinds.length > 1 && !type)
      throw new ManifestError("invalid_contributes", "a plugin brings one kind of contribution");
    for (const [key, entries] of Object.entries(contributes)) {
      if (key === type || key === "toolSummary" && type === "tools") continue;
      if (options.mode !== "load")
        throw new ManifestError("unsupported_contribution", `${key} is not supported yet`);
      warnings.push(`unsupported contribution type ${key}`);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const id = object(entry)?.id;
        if (typeof id === "string")
          unavailableContributions.push({
            type: key,
            id,
            reason: "unsupported_contribution"
          });
      }
    }
    if (!type && options.mode !== "load")
      throw new ManifestError("invalid_contributes", "providers are required");
    const kind = type ? CONTRIBUTIONS[type] : "model";
    const rawProviders = kind !== "model" || !type && options.mode === "load" ? [] : contributes.providers;
    if (!Array.isArray(rawProviders))
      throw new ManifestError("invalid_contributes", "providers must be an array");
    const providers = rawProviders.map((raw) => {
      try {
        const provider = object(raw);
        if (!provider || typeof provider.id !== "string" || !CONTRIBUTION_ID.test(provider.id))
          throw new ManifestError("invalid_contribution_id");
        if (!localeMap(provider.name) || !strings(provider.supports) || provider.supports.some((ability) => !PROVIDER_ABILITIES.has(ability)))
          throw new ManifestError("invalid_supports");
        const instances = provider.instances === void 0 ? void 0 : object(provider.instances);
        if (instances && (instances.fields === void 0 || !object(instances.fields)))
          throw new ManifestError("invalid_instances");
        const offers = parseOffers(provider.offers, provider.id, warnings);
        return {
          id: provider.id,
          name: provider.name,
          supports: provider.supports,
          ...offers ? { offers } : {},
          ...instances ? {
            instances: {
              ...localeMap(instances.label, 200) ? { label: instances.label } : {},
              fields: parseFields(instances.fields, warnings, {
                mode: options.mode,
                in: "form"
              })
            }
          } : {}
        };
      } catch (error) {
        if (options.mode !== "load") throw error;
        const provider = object(raw);
        const id = typeof provider?.id === "string" && CONTRIBUTION_ID.test(provider.id) ? provider.id : "unavailable";
        const name = localeMap(provider?.name) ? provider.name : { en: id };
        warnings.push(`unavailable provider ${id}`);
        return {
          id,
          name,
          supports: [],
          unavailable: {
            reason: error instanceof ManifestError ? error.code : "invalid"
          }
        };
      }
    });
    const contributionIds = /* @__PURE__ */ new Set();
    for (const provider of providers) {
      if (provider.unavailable?.reason === "invalid_contribution_id") continue;
      if (contributionIds.has(provider.id)) throw new ManifestError("duplicate_contribution_id");
      contributionIds.add(provider.id);
    }
    const byPhi = root.id.startsWith("ai.phi.");
    const contributions = kind === "tool" ? parseTools(contributes) : kind === "source" ? { sources: parseSources(contributes.sources, byPhi) } : kind === "im" ? {
      imChannels: parseChannels(contributes.imChannels, byPhi, warnings, options.mode)
    } : { providers };
    if (kind === "source" ? root.main !== void 0 : !root.main)
      throw new ManifestError(
        "invalid_main",
        kind === "source" ? "a source of a service Athena connects to has no main" : "main is required"
      );
    if (root.main !== void 0 && typeof root.main !== "string")
      throw new ManifestError("invalid_main", "main is a file name");
    const settings = root.settings === void 0 ? void 0 : parseFields(root.settings, warnings, {
      mode: options.mode,
      in: "settings",
      english: kind !== "model",
      ...kind === "source" && { list: "accounts" },
      ...kind === "im" && { list: "bots" }
    });
    const headings = PLUGIN_CATEGORIES[kind];
    let category = headings.find((item) => item === meta.category);
    if (meta.category !== void 0 && !category) {
      warnings.push(`unknown category ${String(meta.category)}`);
      category = headings.find((item) => item === "other");
    }
    const manifest = {
      manifestVersion: 1,
      id: root.id,
      version: root.version,
      engines: { athenaPluginApi: engines.athenaPluginApi },
      meta: {
        name: meta.name,
        ...icon === void 0 ? {} : { icon },
        ...summary ? { summary } : {},
        ...category ? { category } : {}
      },
      ...root.main !== void 0 && { main: root.main },
      ...object(root.ui)?.entry && typeof object(root.ui)?.entry === "string" ? { ui: { entry: object(root.ui).entry } } : {},
      ...settings ? { settings } : {},
      contributes: contributions
    };
    return { manifest, warnings, unavailableContributions };
  } catch (error) {
    return error instanceof ManifestError ? error : new ManifestError("invalid_manifest", String(error));
  }
}

// sdk/src/version.ts
var VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
var isVersion = (value) => typeof value === "string" && VERSION.test(value);
function compareVersions(left, right) {
  const [a, b] = [left, right].map((version) => {
    const match = VERSION.exec(version);
    if (!match) throw new Error(`not a version: ${version}`);
    return { numbers: match.slice(1, 4).map(Number), pre: match[4] };
  });
  for (let at2 = 0; at2 < 3; at2++)
    if (a.numbers[at2] !== b.numbers[at2]) return a.numbers[at2] - b.numbers[at2];
  if (a.pre === void 0 || b.pre === void 0)
    return Number(a.pre === void 0) - Number(b.pre === void 0);
  return comparePre(a.pre.split("."), b.pre.split("."));
}
function comparePre(a, b) {
  for (let at2 = 0; at2 < Math.min(a.length, b.length); at2++) {
    const [x2, y] = [a[at2], b[at2]];
    if (x2 === y) continue;
    const [isX, isY] = [/^\d+$/.test(x2), /^\d+$/.test(y)];
    if (isX && isY) return Number(x2) - Number(y);
    if (isX !== isY) return isX ? -1 : 1;
    return x2 < y ? -1 : 1;
  }
  return a.length - b.length;
}
function compatibleApi(range, apiVersion = PLUGIN_API_VERSION) {
  if (range.length > 64) return false;
  const version = apiVersion.split(".").map(Number);
  const compare = (left, right) => {
    for (let i2 = 0; i2 < 3; i2++) if (left[i2] !== right[i2]) return left[i2] - right[i2];
    return 0;
  };
  const accepts = (token) => {
    const match = /^(<=|>=|<|>|=|~|\^)?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(
      token
    );
    if (!match) return false;
    const [, operator = "", ...parts] = match;
    const specified = parts.findIndex((part) => part === void 0 || !/^\d+$/.test(part));
    const count = specified < 0 ? 3 : specified;
    if (count === 0) return operator === "" || operator === "=";
    const lower = Array.from({ length: 3 }, (_, i2) => i2 < count ? Number(parts[i2]) : 0);
    const upper = [...lower];
    const boundary = operator === "^" ? lower[0] ? 0 : lower[1] ? 1 : Math.min(count - 1, 2) : operator === "~" ? Math.min(count - 1, 1) : count - 1;
    upper[boundary] += 1;
    for (let i2 = boundary + 1; i2 < 3; i2++) upper[i2] = 0;
    const cmp = compare(version, lower);
    switch (operator) {
      case ">=":
        return cmp >= 0;
      case ">":
        return count === 3 ? cmp > 0 : compare(version, upper) >= 0;
      case "<":
        return cmp < 0;
      case "<=":
        return count === 3 ? cmp <= 0 : compare(version, upper) < 0;
      case "~":
      case "^":
        return cmp >= 0 && compare(version, upper) < 0;
      default:
        return count === 3 ? cmp === 0 : cmp >= 0 && compare(version, upper) < 0;
    }
  };
  return range.split("||").some((part) => {
    const tokens = part.trim().replace(/([<>=~^]+) +/g, "$1").replace(/(\S+) +- +(\S+)/g, ">=$1 <=$2").split(/\s+/);
    return tokens.length > 0 && tokens.every(accepts);
  });
}

// sdk/src/store-index.ts
var PUBLISHER_IDS = { phi: "ai.phi.", community: "community." };
var publisherOf = (id) => ["phi", "community"].find((publisher) => id.startsWith(PUBLISHER_IDS[publisher]));
var ID2 = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/;
var SHA256 = /^[0-9a-f]{64}$/;
var SHOWN_FILE = /^(?:README(?:\.[A-Za-z]{2,3}(?:_[A-Za-z0-9]{2,8})?)?\.md|icon\.(?:svg|png))$/;
function parseStoreIndex(value) {
  const index = record(value);
  if (index.schemaVersion !== 1) throw new Error("unknown schemaVersion");
  const { serial, publishedAt } = index;
  if (!isCount(serial)) throw new Error("serial is not a number above zero");
  if (typeof publishedAt !== "string") throw new Error("no publishedAt");
  if (!Array.isArray(index.plugins) || !Array.isArray(index.blocked))
    throw new Error("plugins and blocked must be lists");
  const seen = /* @__PURE__ */ new Set();
  const plugins = index.plugins.flatMap((item) => {
    const plugin = parsePlugin(record(item));
    if (!plugin || seen.has(plugin.id)) return [];
    seen.add(plugin.id);
    return [plugin];
  });
  return {
    schemaVersion: 1,
    serial,
    publishedAt,
    plugins,
    blocked: index.blocked.flatMap((item) => parseBlocked(record(item)))
  };
}
function parsePlugin(item) {
  const { id, publisher, kind, service, channel } = item;
  if (publisher !== "phi" && publisher !== "community") return void 0;
  if (!isId(id) || publisherOf(id) !== publisher || !isKind(kind) || !Array.isArray(item.versions))
    return void 0;
  const author = record(item.author);
  if (publisher === "community" && !(typeof author.name === "string" && isHttps(author.url)))
    return void 0;
  const versions = /* @__PURE__ */ new Map();
  for (const value of item.versions) {
    const version = parseVersion(record(value));
    if (version && !versions.has(version.version)) versions.set(version.version, version);
  }
  return {
    id,
    publisher,
    ...publisher === "community" && {
      author: { name: author.name, url: author.url }
    },
    kind,
    ...typeof service === "string" && { service },
    ...typeof channel === "string" && { channel },
    versions: [...versions.values()].sort((a, b) => compareVersions(b.version, a.version))
  };
}
function parseVersion(item) {
  const { version, athenaPluginApi, givenToPlugin } = item;
  const meta = record(item.meta);
  const { url, size, sha256: sha2562 } = record(item.package);
  const name = localized(meta.name);
  const summary = localized(meta.summary);
  if (!isVersion(version) || typeof athenaPluginApi !== "string" || !name || // Without this it would pass for one that is given no key.
  !(givenToPlugin === void 0 || isTexts(givenToPlugin)) || !(isHttps(url) || isLocal(url)) || !isCount(size) || size > MAX_PACKAGE_BYTES || !isSha256(sha2562))
    return void 0;
  return {
    version,
    athenaPluginApi,
    meta: {
      name,
      ...summary && { summary },
      ...typeof meta.category === "string" && { category: meta.category }
    },
    ...item.watches === true && { watches: true },
    ...Array.isArray(item.actions) && {
      actions: item.actions.flatMap((action) => parseAction(record(action)))
    },
    ...Array.isArray(item.offers) && {
      offers: item.offers.filter((offer) => typeof offer === "string")
    },
    ...givenToPlugin?.length && { givenToPlugin },
    package: { url, size, sha256: sha2562 },
    files: Object.fromEntries(
      Object.entries(record(item.files)).filter(
        (entry) => SHOWN_FILE.test(entry[0]) && isSha256(entry[1])
      )
    )
  };
}
function parseAction(item) {
  const { name, effect } = item;
  const title = localized(item.title);
  if (typeof name !== "string" || !title || effect !== "local" && effect !== "read" && effect !== "write")
    return [];
  return [
    {
      name,
      title,
      effect,
      ...item.investigation === true && { investigation: true }
    }
  ];
}
function parseBlocked(item) {
  if (!isId(item.id) || !Array.isArray(item.versions)) return [];
  return [
    {
      id: item.id,
      versions: item.versions.filter(isVersion),
      // Blocked with or without a reason that can be shown.
      reason: localized(item.reason) ?? {}
    }
  ];
}
var record = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
var isKind = (value) => typeof value === "string" && Object.hasOwn(PLUGIN_CATEGORIES, value);
var isTexts = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
var isId = (value) => typeof value === "string" && value.length <= 128 && ID2.test(value);
var isSha256 = (value) => typeof value === "string" && SHA256.test(value);
var isCount = (value) => Number.isSafeInteger(value) && value > 0;
var isHttps = (value) => typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:";
var isLocal = (value) => typeof value === "string" && URL.canParse(value) && ["http://127.0.0.1", "http://localhost"].includes(new URL(value).origin.replace(/:\d+$/, ""));
function localized(value) {
  const texts = Object.entries(record(value)).filter(
    (entry) => typeof entry[1] === "string"
  );
  return texts.length ? Object.fromEntries(texts) : void 0;
}

// tools/plugins.mts
import { globSync } from "node:fs";
import path from "node:path";
function pluginFolders(root) {
  return ["plugins/*", "community/*/*"].flatMap(
    (folders) => globSync(`${folders}/athena-plugin.json`, { cwd: root }).map((file) => path.join(root, path.dirname(file))).sort()
  );
}
var MAX_README_BYTES = 256 * 1024;
var ENTRY = "index.mjs";
function packedManifest(text) {
  const manifest = JSON.parse(text);
  return `${JSON.stringify(
    manifest.main === void 0 ? manifest : { ...manifest, main: ENTRY },
    null,
    2
  )}
`;
}
function readManifest(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("athena-plugin.json is not JSON");
  }
  const parsed = parseManifest(json, { mode: "install", trusted: true });
  if (parsed instanceof ManifestError) throw new Error(`athena-plugin.json: ${parsed.message}`);
  if (parsed.warnings.length) throw new Error(`athena-plugin.json: ${parsed.warnings.join("; ")}`);
  return parsed.manifest;
}

// tools/index.mts
var API_VERSIONS = [PLUGIN_API_VERSION];
var NEWEST = 3;
function buildIndex(input) {
  const files = /* @__PURE__ */ new Map();
  const plugins = /* @__PURE__ */ new Map();
  for (const item of input.packages) {
    const read = { ...readPackage(item), unusable: item.unusable };
    const versions = plugins.get(read.id) ?? [];
    if (versions.some(({ entry }) => entry.version === read.entry.version))
      throw new Error(`${read.id} ${read.entry.version} is there twice`);
    plugins.set(read.id, [...versions, read]);
  }
  for (const { id, versions, unpublished } of input.blocked)
    for (const version of versions)
      if (!unpublished && !plugins.get(id)?.some(({ entry }) => entry.version === version))
        throw new Error(
          `blocked.json: ${id} ${version} was never published; is it a typing error?`
        );
  for (const id of input.order)
    if (!plugins.has(id)) throw new Error(`order.json: there is no ${id}`);
  const place = (id) => input.order.includes(id) ? input.order.indexOf(id) : input.order.length;
  const listed = [...plugins].sort(([a], [b]) => place(a) - place(b) || (a < b ? -1 : 1)).map(([id, all]) => {
    const usable = all.filter(({ entry, unusable }) => !unusable && !isBlocked(input.blocked, id, entry.version)).sort((a, b) => compareVersions(b.entry.version, a.entry.version));
    const kept = keptVersions(usable.map(({ entry }) => entry));
    for (const { entry, shown } of usable)
      if (kept.includes(entry))
        for (const [name, bytes] of shown)
          files.set(`plugins/${id}/${entry.version}/${name}`, bytes);
    const { stands } = all[0];
    if (all.some((one) => !isDeepStrictEqual(one.stands, stands)))
      throw new Error(`${id} is not for the same thing in every version`);
    return { id, ...publisherOf2(id), ...stands, versions: kept };
  });
  const index = {
    schemaVersion: 1,
    serial: input.serial,
    publishedAt: input.publishedAt,
    plugins: listed,
    blocked: input.blocked.map(({ id, versions, reason }) => ({
      id,
      versions: [...versions],
      reason
    }))
  };
  if (JSON.stringify(parseStoreIndex(index)) !== JSON.stringify(index))
    throw new Error("Athena would not read the whole list");
  return { index, files };
}
function keptVersions(newestFirst) {
  const kept = new Set(newestFirst.slice(0, NEWEST));
  for (const api of API_VERSIONS) {
    const best = newestFirst.find(({ athenaPluginApi }) => compatibleApi(athenaPluginApi, api));
    if (best) kept.add(best);
  }
  return newestFirst.filter((version) => kept.has(version));
}
var isBlocked = (blocked, id, version) => blocked.some((item) => item.id === id && item.versions.includes(version));
function publisherOf2(id) {
  if (id.startsWith("ai.phi.")) return { publisher: "phi" };
  const [place, author, ...rest] = id.split(".");
  if (place !== "community" || !author || rest.length !== 1)
    throw new Error(`${id} belongs to nobody who may publish here`);
  return {
    publisher: "community",
    author: { name: author, url: `https://github.com/${author}` }
  };
}
var SHOWN = /^(?:README(?:\.[A-Za-z_]+)?\.md|icon\.(?:svg|png))$/;
function readPackage({ url, bytes }) {
  const files = new Map(Object.entries(unzipSync(bytes)));
  const file = files.get("athena-plugin.json");
  if (!file) throw new Error(`${url} has no athena-plugin.json at its root`);
  const manifestText = new TextDecoder().decode(file);
  const manifest = readManifest(manifestText);
  const { id, version, engines, meta, contributes } = manifest;
  const shown = new Map(
    [...files].filter(([name]) => SHOWN.test(name)).sort(([a], [b]) => a < b ? -1 : 1)
  );
  const icon = meta.icon && files.get(meta.icon);
  if (icon) {
    shown.delete("icon.svg");
    shown.delete("icon.png");
    shown.set(meta.icon.endsWith(".svg") ? "icon.svg" : "icon.png", icon);
  }
  const offers = [...new Set(providersOf(manifest).flatMap((item) => item.offers ?? []))];
  const [source] = contributes.sources ?? [];
  const channel = contributes.imChannels && pluginBinding(manifest).slice("im:".length);
  const actions = pluginActions(manifest);
  const givenToPlugin = secretsGivenToPlugin(manifest).map(({ name }) => name);
  return {
    id,
    manifest,
    manifestText,
    shown,
    stands: {
      kind: pluginKind(manifest),
      ...source && { service: source.service },
      ...channel && { channel }
    },
    entry: {
      version,
      athenaPluginApi: engines.athenaPluginApi,
      meta: {
        name: meta.name,
        ...meta.summary && { summary: meta.summary },
        ...meta.category && { category: meta.category }
      },
      ...source?.watches && { watches: true },
      ...actions.length && { actions },
      ...offers.length && { offers },
      ...givenToPlugin.length && { givenToPlugin },
      package: { url, size: bytes.length, sha256: sha256(bytes) },
      files: Object.fromEntries([...shown].map(([name, content]) => [name, sha256(content)]))
    }
  };
}
function parseBlocked2(value) {
  if (!Array.isArray(value)) throw new Error("blocked.json must be a list");
  return value.map((item) => {
    const { id, versions, reason, unpublished } = item ?? {};
    if (typeof id !== "string") throw new Error("blocked.json: an id is missing");
    if (!Array.isArray(versions) || !versions.length || !versions.every(isVersion))
      throw new Error(`blocked.json: ${id} needs a list of versions`);
    if (!reason?.en?.trim() || !Object.values(reason).every((text) => typeof text === "string"))
      throw new Error(`blocked.json: ${id} needs a reason in English`);
    return {
      id,
      versions,
      reason,
      ...unpublished === true && { unpublished }
    };
  });
}
async function packagesIn(work, folder) {
  const names = (await readdir(path2.join(work, folder))).sort();
  return Promise.all(
    names.map(async (file) => ({
      file,
      bytes: await readFile(path2.join(work, folder, file))
    }))
  );
}
var sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// tools/names.mts
import { readFile as readFile2 } from "node:fs/promises";
import path3 from "node:path";
async function readRepository(root) {
  const { name, site } = JSON.parse(
    await readFile2(path3.join(root, "repository.json"), "utf8")
  );
  if (!name || !/^[\w.-]+\/[\w.-]+$/.test(name))
    throw new Error("repository.json needs a name, as owner/name");
  if (!site || !/^https:\/\/.+\/$/.test(site))
    throw new Error("repository.json needs a site, from https:// to a last /");
  return { name, site };
}
var listUrl = ({ site }) => `${site}v1/index.json`;
var tagOf = (id, version) => `${id}-v${version}`;
var fileOf = (id, version) => `${id}-${version}.athenapkg`;
var downloadUrl = ({ name }, id, version) => `https://github.com/${name}/releases/download/${tagOf(id, version)}/${fileOf(id, version)}`;

// tools/online.mts
import { readFile as readFile3 } from "node:fs/promises";
import path4 from "node:path";
async function readKeys(root) {
  const {
    primary,
    backup,
    retired = []
  } = JSON.parse(await readFile3(path4.join(root, "keys.json"), "utf8"));
  if (!primary || !backup) throw new Error("keys.json needs both public keys; see SECURITY.md");
  return { current: { primary, backup }, retired };
}
function whoSigned(bytes, { current, retired }) {
  const by = (keys) => checkPackage(bytes, keys).state === "signed";
  if (by(current)) return "current";
  return retired.some((key) => by({ primary: key, backup: key })) ? "retired" : void 0;
}
async function onlineList(repository, ask = fetch) {
  const response = await ask(listUrl(repository));
  if (response.status === 404) return void 0;
  if (!response.ok) throw new Error(`the published list answered ${response.status}`);
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_INDEX_BYTES) throw new Error("the published list is over 5 MB");
  return text;
}
function openList(envelope, keys) {
  const { key, index } = openIndex(envelope, keys);
  return { key, index: parseStoreIndex(index) };
}
function mayReplace(online, next, { current, retired }) {
  const { key, index } = openList(next, current);
  if (online === void 0 || online === next) return;
  let before;
  try {
    before = openList(online, current);
  } catch (error) {
    const isOurs = retired.some((old) => {
      try {
        return openList(online, { primary: old, backup: old });
      } catch {
        return false;
      }
    });
    if (isOurs || key === "backup") return;
    throw error;
  }
  if (before.key !== key) {
    if (key === "backup") return;
    throw new Error("the backup key is in use; primary is no longer accepted");
  }
  if (index.serial <= before.index.serial)
    throw new Error(
      `list ${index.serial} is not newer than list ${before.index.serial}, which is published`
    );
}

// tools/sign.mts
async function signRelease(options) {
  const { work, root, repository, key, privateKey, keys, now = /* @__PURE__ */ new Date() } = options;
  const sources = await sourcesOf(root);
  const packages = [];
  for (const { file, bytes } of await packagesIn(work, "published")) {
    const signer = whoSigned(bytes, keys);
    if (!signer) throw new Error(`${file} is published but not signed by us`);
    const { id, version } = named(file, bytes);
    const source = sources.get(id);
    if (source?.version === version) {
      if (signer === "retired")
        throw new Error(`${id} ${version} is signed with a retired key: raise its version`);
      sources.delete(id);
    }
    packages.push({
      url: downloadUrl(repository, id, version),
      bytes,
      ...signer === "retired" && { unusable: true }
    });
  }
  const signed = path5.join(work, "signed");
  await rm(signed, { recursive: true, force: true });
  await mkdir(signed, { recursive: true });
  for (const { file, bytes } of await packagesIn(work, "unsigned")) {
    const { id, version } = named(file, bytes);
    const source = sources.get(id);
    if (!source) throw new Error(`${file} is not of a plugin that is new here`);
    await refuseOthers(file, bytes, source);
    sources.delete(id);
    const result = signPackage(bytes, key, privateKey);
    const check = checkPackage(result, keys.current);
    if (check.state !== "signed" || check.key !== key)
      throw new Error(`the private key is not the one of ${key} in keys.json`);
    packages.push({ url: downloadUrl(repository, id, version), bytes: result });
    await writeFile(path5.join(signed, file), result);
  }
  if (sources.size) throw new Error(`no package came of ${[...sources.keys()].join(", ")}`);
  const json = async (name) => JSON.parse(await readFile4(path5.join(root, name), "utf8"));
  const { index, files } = buildIndex({
    packages,
    blocked: parseBlocked2(await json("blocked.json")),
    order: await json("order.json"),
    // Always above the one before, whatever that was.
    serial: Math.floor(now.getTime() / 1e3),
    publishedAt: now.toISOString()
  });
  const envelope = sealIndex(JSON.stringify(index), key, privateKey);
  mayReplace(options.online, envelope, keys);
  const site = path5.join(work, "site");
  await rm(site, { recursive: true, force: true });
  for (const [name, bytes] of [...files, ["index.json", Buffer.from(envelope)]]) {
    const target = path5.join(site, "v1", name);
    await mkdir(path5.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  return index;
}
async function sourcesOf(root) {
  const sources = /* @__PURE__ */ new Map();
  for (const folder of pluginFolders(root)) {
    const manifest = packedManifest(
      await readFile4(path5.join(folder, "athena-plugin.json"), "utf8")
    );
    const { id, version } = JSON.parse(manifest);
    sources.set(id, { folder, version, manifest });
  }
  return sources;
}
function named(file, bytes) {
  const { id, manifest } = readPackage({ url: file, bytes });
  if (file !== fileOf(id, manifest.version))
    throw new Error(`${file} holds ${id} ${manifest.version}`);
  return { id, version: manifest.version };
}
async function refuseOthers(file, bytes, source) {
  const { manifestText, entry } = readPackage({ url: file, bytes });
  if (manifestText !== source.manifest)
    throw new Error(`the manifest in ${file} is not the one of its source`);
  for (const [name, hash] of Object.entries(entry.files)) {
    const same = await readFile4(path5.join(source.folder, name)).catch(() => void 0);
    if (!same || sha256(same) !== hash)
      throw new Error(`${name} in ${file} is not the one of its source`);
  }
}
async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      key: { type: "string", default: "primary" },
      root: { type: "string", default: "." }
    }
  });
  const [work] = positionals;
  const pem = process.env.PLUGIN_SIGNING_KEY;
  if (!work || !pem || values.key !== "primary" && values.key !== "backup") {
    console.error("Usage: PLUGIN_SIGNING_KEY=<pem> sign <work folder> [--key primary|backup]");
    process.exit(2);
  }
  const repository = await readRepository(values.root);
  const here = process.env.GITHUB_REPOSITORY;
  if (here && here.toLowerCase() !== repository.name.toLowerCase())
    throw new Error(`repository.json names ${repository.name}, not ${here}`);
  const index = await signRelease({
    work,
    repository,
    root: values.root,
    key: values.key,
    privateKey: createPrivateKey(pem),
    keys: await readKeys(values.root),
    online: await onlineList(repository)
  });
  console.log(`List ${index.serial} with ${index.plugins.length} plugins.`);
}

// <stdin>
await main(process.argv.slice(2));
