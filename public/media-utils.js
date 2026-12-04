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
 * 照片的最长边上限。压太狠人脸会糊，1600 是常用平衡点。
 */
export const PHOTO_MAX_SIDE = 1600;
/**
 * 截图/图表的最长边上限。
 * 必须**有上限**：一张 4000×3000 的手机截图原样嵌进 PPTX，单张就能把文件撑到几十 MB，
 * 而 PPT 里的图几乎都是截图。2000 足够在投影上看清小字，又不会让文件失控。
 */
export const SHOT_MAX_SIDE = 2000;

/**
 * 算压缩后的尺寸。
 * - 照片按 PHOTO_MAX_SIDE 收
 * - 截图按 SHOT_MAX_SIDE 收（比照片宽松，因为细节是字）
 * 两者都有上限，不会出现「保原尺寸」导致文件失控的情况。
 */
export function fitSize(width, height, { isPhoto, maxSide, maxSideForShot }) {
  const limit = isPhoto ? maxSide : maxSideForShot;
  if (!limit) return { width, height };
  const longest = Math.max(width, height);
  if (longest <= limit) return { width, height };
  const k = limit / longest;
  return { width: Math.round(width * k), height: Math.round(height * k) };
}

/** 输出格式：JPEG 原样压，其余一律转 PNG（WebP 在老 Office/WPS 里不一定认） */
export function outputMime(isPhoto) {
  return isPhoto ? 'image/jpeg' : 'image/png';
}
