// 测试专用的最小 zip 读取器：按本地文件头顺序遍历，返回 Map<文件名, Buffer>。
// 只支持我们自己的 zip.js 写法（无 data descriptor、无 zip64），够验证 DOCX/PPTX 用。
import { inflateRawSync } from 'node:zlib';

export function readZipEntries(buf) {
  const out = new Map();
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const csize = buf.readUInt32LE(off + 18);
    const nlen = buf.readUInt16LE(off + 26);
    const elen = buf.readUInt16LE(off + 28);
    const fname = buf.slice(off + 30, off + 30 + nlen).toString('utf8');
    const start = off + 30 + nlen + elen;
    const body = buf.slice(start, start + csize);
    out.set(fname, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    off = start + csize;
  }
  return out;
}
