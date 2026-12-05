// 本地图片存储。
//
// 为什么要有这一层：PPT 里的图必须先落在本机某个地方，预览和导出才能共用同一张图。
// 代价是本地多出一类用户数据，所以「一键清除」必须能把它一起清掉 —— 这是先做数据层的原因。
//
// 布局：
//   data/media/<id>.<ext>     图片本体
//   data/media/<id>.json      元数据（原文件名、mime、字节数、时间）
// 用旁车 json 而不是加一张 sqlite 表：媒体是文件，放一起更好备份/迁移，也不用改 schema。
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** 只接受这几种图片。GIF/SVG 不接：前者要动画支持，后者是 XML 不是位图 */
export const ALLOWED_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** 单张图上限 8MB。压缩在前端做，传到这里的基本已经是压过的 */
export const MAX_BYTES = 8 * 1024 * 1024;

export function createMediaStore(dir) {
  mkdirSync(dir, { recursive: true });

  const extOf = (mime) => ALLOWED_MIME[mime];
  const pathOf = (id, ext) => join(dir, `${id}.${ext}`);
  const metaPath = (id) => join(dir, `${id}.json`);

  return {
    /**
     * 存一张图。
     * @param {{data: Buffer, mime: string, name?: string}} input
     * @returns {{ok: true, item: object} | {ok: false, error: string}}
     */
    save({ data, mime, name = '', width = 0, height = 0 }) {
      const ext = extOf(mime);
      if (!ext) return { ok: false, error: `不支持的图片格式：${mime || '未知'}` };
      if (!data?.length) return { ok: false, error: '图片是空的' };
      if (data.length > MAX_BYTES) {
        return { ok: false, error: `图片太大（${(data.length / 1024 / 1024).toFixed(1)}MB，上限 ${MAX_BYTES / 1024 / 1024}MB）` };
      }

      const id = randomUUID().replace(/-/g, '').slice(0, 16);
      // R1：尺寸完全由客户端上报，必须夹一下范围。
      // 正常路径没影响，但负数和 1e12 这种值不拦就会原样写进元数据、再进导出几何。
      const safeDim = (v) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return 0;
        return Math.min(Math.round(n), 10000); // 上限 10000px，够任何截图
      };
      const item = {
        id,
        ext,
        mime,
        bytes: data.length,
        name: String(name || '').slice(0, 120),
        // 像素尺寸：导出时要按它算比例，否则图片会被拉伸变形。
        // 上传方（浏览器）本来就知道，顺手带上，省得服务端解析图片头。
        width: safeDim(width),
        height: safeDim(height),
        created_at: new Date().toISOString(),
      };
      writeFileSync(pathOf(id, ext), data);
      writeFileSync(metaPath(id), JSON.stringify(item), 'utf8');
      return { ok: true, item };
    },

    /** 读元数据。没有就返回 null（不抛错，调用方自己决定怎么处理） */
    meta(id) {
      const safe = String(id ?? '').trim();
      if (!/^[a-f0-9]{8,32}$/.test(safe)) return null;
      const p = metaPath(safe);
      if (!existsSync(p)) return null;
      try {
        return JSON.parse(readFileSync(p, 'utf8'));
      } catch {
        return null;
      }
    },

    /** 读图本体。返回 { buffer, mime } 或 null */
    read(id) {
      const meta = this.meta(id);
      if (!meta) return null;
      const p = pathOf(meta.id, meta.ext);
      if (!existsSync(p)) return null;
      return { buffer: readFileSync(p), mime: meta.mime, bytes: statSync(p).size };
    },

    /** 删一张。返回是否真的删了 */
    remove(id) {
      const meta = this.meta(id);
      if (!meta) return false;
      for (const p of [pathOf(meta.id, meta.ext), metaPath(meta.id)]) {
        try {
          if (existsSync(p)) unlinkSync(p);
        } catch {
          /* 删不掉也不该让整个操作失败 */
        }
      }
      return true;
    },

    /** 列全部（新→旧）。给「已上传图片」列表用 */
    list() {
      const items = [];
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        try {
          items.push(JSON.parse(readFileSync(join(dir, f), 'utf8')));
        } catch {
          /* 坏掉的元数据跳过，不影响别的 */
        }
      }
      return items.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },

    /**
     * 清空。返回删了多少张。
     * 「一键清除本机数据」必须调到这里 —— 不然用户以为清干净了，图片还在盘上。
     */
    clearAll() {
      let n = 0;
      for (const f of readdirSync(dir)) {
        try {
          unlinkSync(join(dir, f));
          if (f.endsWith('.json')) n += 1;
        } catch {
          /* 忽略单个文件的失败 */
        }
      }
      return n;
    },

    /** 目录里占了多少字节（给界面显示，也方便自查） */
    totalBytes() {
      let total = 0;
      for (const f of readdirSync(dir)) {
        try {
          total += statSync(join(dir, f)).size;
        } catch {
          /* 忽略 */
        }
      }
      return total;
    },
  };
}
