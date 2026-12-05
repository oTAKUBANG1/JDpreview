// 模型配置的读写。
//
// 存哪：`data/llm.json`，和 sqlite 同一个目录。
// - 只存本机，不上传
// - **api_key 明文**（用户明确要求存本地、后续给别人用时存他们自己的机器）。
//   这是本地单用户工具的合理取舍，但界面上必须写清楚「这是明文，别把这台机器借人用」。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeConfig, publicConfig, DEFAULT_CONFIG } from './index.js';

export function createConfigStore(filePath) {
  const path = filePath;

  const read = () => {
    if (!existsSync(path)) return { ...DEFAULT_CONFIG };
    try {
      return normalizeConfig(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      // 配置文件坏了就当没配，别让应用起不来
      return { ...DEFAULT_CONFIG };
    }
  };

  const write = (patch) => {
    const current = read();
    // 只接受允许的字段；api_key 传空字符串表示「不改」（前端不回传明文）
    const next = { ...current };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.base_url === 'string') next.base_url = patch.base_url;
    if (typeof patch.model === 'string') next.model = patch.model;
    if (typeof patch.timeout_ms !== 'undefined') next.timeout_ms = patch.timeout_ms;
    if (typeof patch.api_key === 'string' && patch.api_key.trim()) {
      next.api_key = patch.api_key.trim();
      // 填了 key 就默认启用 —— 用户配 key 本来就是为了用。
      // 但如果这次显式传了 enabled=false，尊重用户的选择。
      if (typeof patch.enabled !== 'boolean') next.enabled = true;
    }
    if (patch.clear_key === true) {
      next.api_key = '';
      next.enabled = false; // 清掉 key 就没法用了，顺手关掉
    }
    const normalized = normalizeConfig(next);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(normalized, null, 2), 'utf8');
    return normalized;
  };

  return {
    read,
    write,
    public: () => publicConfig(read()),
    path,
  };
}
