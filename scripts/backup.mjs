// 数据备份。
//
// 为什么不能 `cp data/jdpool.sqlite`：
// 这个库开了 WAL 模式，新数据先写进 `jdpool.sqlite-wal`，主库文件可能还是空的。
// 实测：主库 20KB、WAL 659KB，只复制主库会得到**表都不存在**的残缺库，
// 而且恢复时不报错 —— 对存简历的产品这是最不能有的事。
//
// 正确做法：`VACUUM INTO` —— 由 SQLite 自己把主库 + WAL 的完整内容写成一个新文件，
// 不用停服务、不用装 sqlite3。
//
// 用法：
//   node scripts/backup.mjs                    # 备份到 backups/
//   node scripts/backup.mjs /path/to/dir       # 指定目录
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const dbPath = process.env.JD_DB ?? 'data/jdpool.sqlite';
const outDir = resolve(process.argv[2] ?? 'backups');

if (!existsSync(dbPath)) {
  console.error(`找不到数据库：${dbPath}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
const outFile = join(outDir, `jdpool-${stamp}.sqlite`);

const db = new DatabaseSync(dbPath);
try {
  // VACUUM INTO 会生成一个**完整独立**的库文件（含 WAL 里还没落盘的内容）。
  // 注意：目标文件必须不存在，SQLite 不会覆盖。
  db.exec(`VACUUM INTO '${outFile.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

// 自检：备份出来的库里三张表都得在，行数也要能读出来
const check = new DatabaseSync(outFile, { readOnly: true });
try {
  const counts = {};
  for (const t of ['jds', 'resume_versions', 'decks']) {
    try {
      counts[t] = check.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
    } catch (err) {
      console.error(`⚠ 备份库里 ${t} 表有问题：${err.message}`);
      console.error('  这不是正常现象，请立即检查。');
      process.exit(2);
    }
  }
  const size = statSync(outFile).size;
  console.log(`备份完成：${outFile}`);
  console.log(`  大小 ${(size / 1024).toFixed(1)} KB`);
  console.log(`  行数 jds=${counts.jds} versions=${counts.resume_versions} decks=${counts.decks}`);
} finally {
  check.close();
}

// 图片放在 data/media/，不在 sqlite 里，要单独搬
const mediaDir = process.env.JD_MEDIA ?? 'data/media';
if (existsSync(mediaDir)) {
  console.log(`  注意：配图在 ${mediaDir}/，备份 sqlite 不包含它，要一起拷走`);
}
