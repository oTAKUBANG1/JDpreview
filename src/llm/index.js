// 大模型 provider：OpenAI 兼容协议。
//
// 设计原则（这个项目接入模型的底线）：
// 1. **默认不接** —— 没配就是纯规则引擎，行为和 v1.20 完全一样
// 2. **模型是建议者不是作者** —— 它的产出必须过校验才能进结果，不许直接写文件
// 3. **失败必须降级** —— 超时/限流/格式不对都退回规则引擎，不许把错误甩给用户
//
// 只实现一个适配器：OpenAI 的 /chat/completions 协议已经成了事实标准，
// DeepSeek / Kimi / 通义 / 本机 ollama / vLLM 都兼容它。加新厂商大概率只是改 base_url。

/** 默认值。没显式配置时按这个来，但 enabled=false 所以不会真的发请求 */
export const DEFAULT_CONFIG = {
  enabled: false,
  base_url: 'https://api.deepseek.com/v1',
  api_key: '',
  model: 'deepseek-chat',
  timeout_ms: 30000,
};

/** 允许用户填的字段。多出来的键一律忽略，避免配置文件被塞进奇怪的字段 */
const ALLOWED_KEYS = ['enabled', 'base_url', 'api_key', 'model', 'timeout_ms'];

/**
 * 归一化配置。坏值一律回退到默认，不抛错 —— 配置文件被人手改坏时，
 * 整个应用不该起不来。
 */
export function normalizeConfig(raw) {
  const out = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object') return out;

  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  if (typeof raw.base_url === 'string' && /^https?:\/\//i.test(raw.base_url.trim())) {
    out.base_url = raw.base_url.trim().replace(/\/+$/, '');
  }
  if (typeof raw.api_key === 'string') out.api_key = raw.api_key.trim();
  if (typeof raw.model === 'string' && raw.model.trim()) out.model = raw.model.trim();
  const t = Number(raw.timeout_ms);
  if (Number.isFinite(t) && t >= 3000 && t <= 120000) out.timeout_ms = Math.round(t);

  return out;
}

/** 给前端看的版本：**永远不返回 api_key 明文**，只说有没有配 */
export function publicConfig(config) {
  const c = normalizeConfig(config);
  return {
    enabled: c.enabled,
    base_url: c.base_url,
    model: c.model,
    timeout_ms: c.timeout_ms,
    has_key: Boolean(c.api_key),
    // 有没有真正可用：开了但没 key 等于没开
    ready: c.enabled && Boolean(c.api_key) && Boolean(c.base_url),
  };
}

/** 真正可用的条件：开关打开 + 有 key + 有 base_url */
export function isUsable(config) {
  const c = normalizeConfig(config);
  return Boolean(c.enabled && c.api_key && c.base_url && c.model);
}

/**
 * 建一个 provider。配置不完整时返回 null —— 调用方用 `if (!llm)` 判断要不要走模型。
 */
export function createLlm(config) {
  const c = normalizeConfig(config);
  if (!isUsable(c)) return null;

  /**
   * 发一次对话请求，要求模型返回 JSON。
   * @param {{system:string, user:string, timeoutMs?:number}} req
   * @returns {Promise<object>} 解析后的 JSON（调用方负责校验结构）
   */
  async function completeJson({ system, user, timeoutMs }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? c.timeout_ms);
    try {
      const res = await fetch(`${c.base_url}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${c.api_key}`,
        },
        body: JSON.stringify({
          model: c.model,
          temperature: 0,
          // 要求 JSON：OpenAI / DeepSeek / 多数兼容实现都认这个字段；
          // 不认的实现会被忽略，所以下面还要做「从文本里抠 JSON」的兜底
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`模型接口返回 ${res.status}${body ? `：${body.slice(0, 120)}` : ''}`);
      }

      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (!text) throw new Error('模型返回里没有内容');
      return extractJson(text);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: 'openai-compatible',
    model: c.model,
    baseUrl: c.base_url,
    completeJson,
  };
}

/**
 * 从模型输出里抠出 JSON。
 * 有的实现不认 response_format，会包一层 ```json ... ``` 或者加点前言，
 * 这里两种都兜住；实在抠不出来就抛错（让调用方降级）。
 */
export function extractJson(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error('模型返回为空');

  // 去掉 markdown 代码围栏
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;

  try {
    return JSON.parse(candidate);
  } catch {
    /* 继续尝试从第一个 { 到最后一个 } 截取 */
  }
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch {
      /* 落到下面抛错 */
    }
  }
  throw new Error('模型输出不是合法 JSON');
}
