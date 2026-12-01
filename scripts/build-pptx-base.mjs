// 生成 PPTX 骨架：assets/pptx-base.pptx
//
// 为什么需要它：我们手写的 master/layout 会被 PowerPoint 判成「文件损坏」，
// 而 python-pptx 生成的同一套结构能正常打开（python-pptx / Powerpoint 对比测试见 CHANGELOG v1.7.0）。
// 骨架只提供**结构**（master + 11 个 layout + theme 骨架 + contentTypes），
// 配色、字体、每一页的内容都由 src/export/pptx.js 在运行时注入。
//
// 生成物已提交进仓库，所以正常使用不需要跑这个脚本；只有想换骨架版本时才需要。
// 依赖：python-pptx（构建期依赖，不进运行时）。来源与授权：python-pptx 是 MIT，
// 它生成的 OOXML 结构是 ECMA-376 标准定义，不含任何第三方设计素材或模板外观。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'assets/pptx-base.pptx');

const py = process.env.PYTHON ?? 'python';
const script = `
from pptx import Presentation
p = Presentation()
p.save(r"${OUT}")
print("slides=%d layouts=%d size=%dx%d" % (
    len(p.slides), len(p.slide_layouts), p.slide_width, p.slide_height))
`;

mkdirSync(dirname(OUT), { recursive: true });
try {
  const out = execFileSync(py, ['-c', script], { encoding: 'utf8' });
  console.log('骨架已生成:', OUT);
  console.log(out.trim());
} catch (err) {
  console.error('生成失败。需要 python 环境且有 python-pptx：pip install python-pptx');
  console.error(err.stderr?.toString?.() ?? err.message);
  process.exit(1);
}

if (!existsSync(OUT)) {
  console.error('脚本跑完了但没看到产物:', OUT);
  process.exit(1);
}
