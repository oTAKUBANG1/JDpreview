// 读 zip：给「以标准骨架为基底、往里面填内容」用（PPTX 导出现在走这条路）。
//
// 为什么按中央目录读、而不是按本地头顺序读：
// 骨架文件由第三方库生成，可能带 data descriptor、也可能文件顺序不固定。
// 中央目录是 zip 的权威索引，按它读最稳。我们自己的 zip.js 写出来的包两种读法都行。
import { inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/**
 * @param {Buffer} buf
 * @returns {Map<string, Buffer>} 文件名 → 解压后的内容（保持中央目录里的顺序）
 */
export function unzipEntries(buf) {
  // 1. 从尾部往前找 EOCD（后面最多跟 65535 字节注释）
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip：找不到中央目录结尾');

  const count = buf.readUInt16LE(eocd + 10);
  const cenOffset = buf.readUInt32LE(eocd + 16);

  const out = new Map();
  let p = cenOffset;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    // 2. 本地头里的文件名长度可能和中央目录不同（少见），以本地头为准算数据起点
    if (buf.readUInt32LE(localOffset) !== LOC_SIG) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    out.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
  }
  return out;
}
