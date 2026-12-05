// 图片在框内按比例居中的几何计算。
//
// 为什么单独一个文件：**预览和导出必须用同一套几何**。
// v1.18 只在导出层算 fitBox，预览用的是原框 + CSS contain —— 视觉接近但几何不同源，
// 将来做预览里拖拽图片就会对不上（v1.11 立的「预览与导出同源」原则）。

/**
 * 把图片按 contain 放进框里并居中。
 *
 * 拿不到尺寸（缺 width/height，或值不合法）时返回原框 —— 等价于「不知道比例就不动」，
 * 不会算出负数或天文数字的几何。
 *
 * @param {{x:number,y:number,cx:number,cy:number}} box 目标框（EMU）
 * @param {{width:number,height:number}|null} imgSize 图片像素尺寸
 */
export function fitBox(box, imgSize) {
  const w0 = Number(imgSize?.width) || 0;
  const h0 = Number(imgSize?.height) || 0;
  // 防御：负数、NaN、超大值都当「没有可用尺寸」处理。
  // 客户端可以谎报，但绝不能因为谎报产出非法几何。
  if (!Number.isFinite(w0) || !Number.isFinite(h0) || w0 <= 0 || h0 <= 0) return box;
  const scale = Math.min(box.cx / w0, box.cy / h0);
  const cx = Math.round(w0 * scale);
  const cy = Math.round(h0 * scale);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return box;
  return {
    x: Math.round(box.x + (box.cx - cx) / 2),
    y: Math.round(box.y + (box.cy - cy) / 2),
    cx,
    cy,
  };
}
