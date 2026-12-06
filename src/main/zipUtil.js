'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Standard IEEE 802.3 CRC-32 table (works on all Node versions without zlib.crc32)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const d = date instanceof Date ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const dosTime =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((d.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function walkForZip(rootDir, curDir = rootDir, entries = []) {
  const list = fs.readdirSync(curDir, { withFileTypes: true });
  list.sort((a, b) => a.name.localeCompare(b.name));
  if (curDir !== rootDir && list.length === 0) {
    const rel = path.relative(rootDir, curDir).split(path.sep).join('/') + '/';
    entries.push({ isDir: true, rel, abs: curDir, stat: fs.statSync(curDir) });
    return entries;
  }
  for (const item of list) {
    const abs = path.join(curDir, item.name);
    if (item.isDirectory()) {
      walkForZip(rootDir, abs, entries);
    } else if (item.isFile()) {
      const rel = path.relative(rootDir, abs).split(path.sep).join('/');
      entries.push({ isDir: false, rel, abs, stat: fs.statSync(abs) });
    }
  }
  return entries;
}

/**
 * Create a standard PKZIP archive from srcDir contents without relying on OS binaries.
 */
function zipDir(srcDir, outZip) {
  const absSrc = path.resolve(srcDir);
  if (!fs.existsSync(absSrc)) {
    throw new Error(`Source directory does not exist: ${srcDir}`);
  }
  fs.mkdirSync(path.dirname(path.resolve(outZip)), { recursive: true });
  const entries = walkForZip(absSrc);
  const cdRecords = [];
  let offset = 0;

  const fd = fs.openSync(outZip, 'w');
  try {
    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.rel, 'utf8');
      const { dosTime, dosDate } = toDosTimeDate(entry.stat.mtime);

      let raw = Buffer.alloc(0);
      let payload = Buffer.alloc(0);
      let method = 0;
      let crc = 0;

      if (!entry.isDir) {
        raw = fs.readFileSync(entry.abs);
        crc = crc32(raw);
        if (raw.length > 0) {
          const deflated = zlib.deflateRawSync(raw);
          if (deflated.length < raw.length) {
            payload = deflated;
            method = 8;
          } else {
            payload = raw;
            method = 0;
          }
        }
      }

      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4); // version needed: 2.0
      lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
      lfh.writeUInt16LE(method, 8);
      lfh.writeUInt16LE(dosTime, 10);
      lfh.writeUInt16LE(dosDate, 12);
      lfh.writeUInt32LE(crc, 14);
      lfh.writeUInt32LE(payload.length, 18);
      lfh.writeUInt32LE(raw.length, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(0, 28); // extra length

      fs.writeSync(fd, lfh);
      fs.writeSync(fd, nameBuf);
      if (payload.length > 0) fs.writeSync(fd, payload);

      cdRecords.push({
        localOffset: offset,
        method,
        dosTime,
        dosDate,
        crc,
        compSize: payload.length,
        uncompSize: raw.length,
        nameBuf,
        extAttr: entry.isDir ? 0x10 : 0
      });

      offset += 30 + nameBuf.length + payload.length;
    }

    const cdOffset = offset;
    let cdSize = 0;
    for (const rec of cdRecords) {
      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(0x02014b50, 0);
      cdh.writeUInt16LE(20, 4); // version made by
      cdh.writeUInt16LE(20, 6); // version needed
      cdh.writeUInt16LE(0x0800, 8); // UTF-8
      cdh.writeUInt16LE(rec.method, 10);
      cdh.writeUInt16LE(rec.dosTime, 12);
      cdh.writeUInt16LE(rec.dosDate, 14);
      cdh.writeUInt32LE(rec.crc, 16);
      cdh.writeUInt32LE(rec.compSize, 20);
      cdh.writeUInt32LE(rec.uncompSize, 24);
      cdh.writeUInt16LE(rec.nameBuf.length, 28);
      cdh.writeUInt16LE(0, 30); // extra len
      cdh.writeUInt16LE(0, 32); // comment len
      cdh.writeUInt16LE(0, 34); // disk number start
      cdh.writeUInt16LE(0, 36); // internal attrs
      cdh.writeUInt32LE(rec.extAttr, 38);
      cdh.writeUInt32LE(rec.localOffset, 42);

      fs.writeSync(fd, cdh);
      fs.writeSync(fd, rec.nameBuf);
      cdSize += 46 + rec.nameBuf.length;
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(cdRecords.length, 8);
    eocd.writeUInt16LE(cdRecords.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    eocd.writeUInt16LE(0, 20);
    fs.writeSync(fd, eocd);
  } finally {
    fs.closeSync(fd);
  }
}

function safeResolveEntry(destRoot, entryName) {
  const normalized = String(entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized === '.' || normalized === './') return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some(p => p === '..')) {
    throw new Error(`Unsafe ZIP entry path: ${entryName}`);
  }
  const resolved = path.resolve(destRoot, ...parts);
  if (resolved !== destRoot && !resolved.startsWith(destRoot + path.sep)) {
    throw new Error(`Unsafe ZIP entry path: ${entryName}`);
  }
  return { resolved, isDir: normalized.endsWith('/') };
}

function parseZip64Extra(extraBuf, needUncomp, needComp, needOffset) {
  const out = {};
  let pos = 0;
  while (pos + 4 <= extraBuf.length) {
    const id = extraBuf.readUInt16LE(pos);
    const size = extraBuf.readUInt16LE(pos + 2);
    pos += 4;
    if (id === 0x0001 && pos + size <= extraBuf.length) {
      let cur = pos;
      if (needUncomp && cur + 8 <= pos + size) {
        out.uncompSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needComp && cur + 8 <= pos + size) {
        out.compSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needOffset && cur + 8 <= pos + size) {
        out.localOffset = Number(extraBuf.readBigUInt64LE(cur));
      }
      break;
    }
    pos += size;
  }
  return out;
}

function readExact(reader, offset, length) {
  if (Buffer.isBuffer(reader)) {
    return reader.subarray(offset, offset + length);
  }
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = fs.readSync(reader.fd, buf, total, length - total, offset + total);
    if (n <= 0) break;
    total += n;
  }
  return total === length ? buf : buf.subarray(0, total);
}

function extractFromReader(reader, totalSize, destDir) {
  const destRoot = path.resolve(destDir);
  fs.mkdirSync(destRoot, { recursive: true });
  if (totalSize < 22) throw new Error('Invalid ZIP archive: file too small');

  const tailLen = Math.min(totalSize, 65557);
  const tailStart = totalSize - tailLen;
  const tail = readExact(reader, tailStart, tailLen);

  let eocdRel = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen === tail.length) {
        eocdRel = i;
        break;
      }
      if (eocdRel === -1) eocdRel = i;
    }
  }
  if (eocdRel === -1) throw new Error('Invalid ZIP archive: End of Central Directory not found');

  const eocdOffset = tailStart + eocdRel;
  let totalEntries = tail.readUInt16LE(eocdRel + 10);
  let cdSize = tail.readUInt32LE(eocdRel + 12);
  let cdOffset = tail.readUInt32LE(eocdRel + 16);

  if ((cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) && eocdOffset >= 20) {
    const loc = readExact(reader, eocdOffset - 20, 20);
    if (loc.length === 20 && loc.readUInt32LE(0) === 0x07064b50) {
      const z64Off = Number(loc.readBigUInt64LE(8));
      const z64 = readExact(reader, z64Off, 56);
      if (z64.length === 56 && z64.readUInt32LE(0) === 0x06064b50) {
        totalEntries = Number(z64.readBigUInt64LE(32));
        cdSize = Number(z64.readBigUInt64LE(40));
        cdOffset = Number(z64.readBigUInt64LE(48));
      }
    }
  }

  const cdBuf = readExact(reader, cdOffset, cdSize);
  let cursor = 0;

  for (let idx = 0; idx < totalEntries && cursor + 46 <= cdBuf.length; idx++) {
    const sig = cdBuf.readUInt32LE(cursor);
    if (sig !== 0x02014b50) throw new Error('Invalid ZIP archive: bad Central Directory header');

    const flags = cdBuf.readUInt16LE(cursor + 8);
    const method = cdBuf.readUInt16LE(cursor + 10);
    const crc = cdBuf.readUInt32LE(cursor + 16);
    let compSize = cdBuf.readUInt32LE(cursor + 20);
    let uncompSize = cdBuf.readUInt32LE(cursor + 24);
    const nameLen = cdBuf.readUInt16LE(cursor + 28);
    const extraLen = cdBuf.readUInt16LE(cursor + 30);
    const commentLen = cdBuf.readUInt16LE(cursor + 32);
    const extAttr = cdBuf.readUInt32LE(cursor + 38);
    let localOffset = cdBuf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const rawName = cdBuf.subarray(nameStart, nameStart + nameLen);
    const extraBuf = cdBuf.subarray(nameStart + nameLen, nameStart + nameLen + extraLen);
    cursor = nameStart + nameLen + extraLen + commentLen;

    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      const z64 = parseZip64Extra(
        extraBuf,
        uncompSize === 0xffffffff,
        compSize === 0xffffffff,
        localOffset === 0xffffffff
      );
      if (z64.uncompSize !== undefined) uncompSize = z64.uncompSize;
      if (z64.compSize !== undefined) compSize = z64.compSize;
      if (z64.localOffset !== undefined) localOffset = z64.localOffset;
    }

    const entryName = rawName.toString((flags & 0x0800) ? 'utf8' : 'latin1');
    const target = safeResolveEntry(destRoot, entryName);
    if (!target) continue;

    const isDirectory = target.isDir || ((extAttr & 0x10) !== 0 && uncompSize === 0 && compSize === 0);
    if (isDirectory) {
      fs.mkdirSync(target.resolved, { recursive: true });
      continue;
    }

    const lfh = readExact(reader, localOffset, 30);
    if (lfh.length < 30 || lfh.readUInt32LE(0) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for ${entryName}`);
    }
    const lhNameLen = lfh.readUInt16LE(26);
    const lhExtraLen = lfh.readUInt16LE(28);
    const dataOffset = localOffset + 30 + lhNameLen + lhExtraLen;
    const compBuf = compSize > 0 ? readExact(reader, dataOffset, compSize) : Buffer.alloc(0);

    let outBuf;
    if (method === 0) {
      outBuf = compBuf;
    } else if (method === 8) {
      outBuf = zlib.inflateRawSync(compBuf);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${entryName}`);
    }

    if (outBuf.length > 0 && crc32(outBuf) !== crc) {
      throw new Error(`CRC mismatch extracting ZIP entry: ${entryName}`);
    }

    fs.mkdirSync(path.dirname(target.resolved), { recursive: true });
    fs.writeFileSync(target.resolved, outBuf);
  }
}

/**
 * Extract a PKZIP file on disk to destDir without spawning PowerShell or external unzip tools.
 */
function unzipFile(zipPath, destDir) {
  const stat = fs.statSync(zipPath);
  const fd = fs.openSync(zipPath, 'r');
  try {
    extractFromReader({ fd }, stat.size, destDir);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Extract an in-memory PKZIP Buffer directly to destDir.
 */
function unzipBuffer(zipBuf, destDir) {
  extractFromReader(zipBuf, zipBuf.length, destDir);
}

module.exports = {
  crc32,
  zipDir,
  unzipFile,
  unzipBuffer
};
