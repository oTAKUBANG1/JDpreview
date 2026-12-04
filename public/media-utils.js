// 配图相关的纯逻辑。
//
// 单独一个文件是为了能测：deck.js 在 import 时就绑 DOM 事件，node 里根本加载不了。
// 这里的函数不碰 document/fetch，给页面和测试共用。

/**
 * 这张图还有没有页面在引用。
 *
 * 用来决定「移除配图」时该不该顺手删文件：
 * - 只有一页用它 → 移除后没人引用 → 删
 * - 两页共用 → 移除一页后另一页还要用 → 留着
 * @param {{pages?: Array<{image?: {mediaId?: string}|null}>}} deck
 * @param {string} mediaId
 */
export function mediaStillReferenced(deck, mediaId) {
  if (!deck || !mediaId) return false;
  return (deck.pages ?? []).some((p) => p.image?.mediaId === mediaId);
}

/**
 * 算压缩后的尺寸。
 * 照片（JPEG）压到最长边 maxSide；截图（PNG/WebP）保持原尺寸。
 * 统一压会糊掉截图里的字，而 PPT 配图多半是截图。
 */
export function fitSize(width, height, { isPhoto, maxSide }) {
  if (!isPhoto || !maxSide) return { width, height };
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width, height };
  const k = maxSide / longest;
  return { width: Math.round(width * k), height: Math.round(height * k) };
}

/** 输出格式：JPEG 原样压，其余一律转 PNG（WebP 在老 Office/WPS 里不一定认） */
export function outputMime(isPhoto) {
  return isPhoto ? 'image/jpeg' : 'image/png';
}
