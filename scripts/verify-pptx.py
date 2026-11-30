#!/usr/bin/env python3
"""PPTX/DOCX 人工验收的辅助脚本：用 python-pptx / python-docx 独立解析导出的文件。

为什么需要它：我们自己写的测试只能证明「zip 结构对不对」，证明不了「Office 能不能打开」。
这个脚本用第三方库（和我们的代码完全无关）重新读一遍，能抓出大部分结构错误。
但它仍然**不等于**真机打开——最终还得在 Word / WPS / PowerPoint 里点一下。

用法：
    python scripts/verify-pptx.py 路径/演示.pptx
    python scripts/verify-pptx.py 路径/演示.pptx 路径/简历.docx

退出码 0 = 解析通过；1 = 解析失败（会打印原因）。
"""
import json
import sys
from pathlib import Path


def check_pptx(path):
    from pptx import Presentation

    prs = Presentation(path)
    pages = []
    for slide in prs.slides:
        texts = [
            shape.text_frame.text.split("\n")
            for shape in slide.shapes
            if shape.has_text_frame and shape.text_frame.text.strip()
        ]
        pages.append(texts)
    return {
        "file": str(path),
        "kind": "pptx",
        "slide_width_emu": prs.slide_width,
        "slide_height_emu": prs.slide_height,
        "ratio": round(prs.slide_width / prs.slide_height, 4),
        "slides": len(prs.slides),
        "masters": len(prs.slide_masters),
        "layouts": [layout.name for layout in prs.slide_layouts],
        "pages": pages,
    }


def check_docx(path):
    import docx

    document = docx.Document(path)
    paragraphs = [p.text for p in document.paragraphs if p.text.strip()]
    styles = {}
    for p in document.paragraphs:
        if not p.text.strip():
            continue
        styles[p.style.name] = styles.get(p.style.name, 0) + 1
    return {
        "file": str(path),
        "kind": "docx",
        "paragraphs": len(paragraphs),
        "styles": styles,
        "first_lines": paragraphs[:5],
    }


def main(argv):
    files = argv[1:]
    if not files:
        print(__doc__)
        return 1
    failed = 0
    reports = []
    for name in files:
        path = Path(name)
        if not path.exists():
            print(f"[跳过] 文件不存在：{path}")
            failed += 1
            continue
        try:
            if path.suffix.lower() == ".pptx":
                report = check_pptx(path)
            elif path.suffix.lower() == ".docx":
                report = check_docx(path)
            else:
                print(f"[跳过] 不认识的扩展名：{path.suffix}")
                failed += 1
                continue
        except Exception as exc:  # noqa: BLE001 —— 这里就是要抓住一切解析失败
            print(f"[失败] {path}：{type(exc).__name__}: {exc}")
            failed += 1
            continue
        reports.append(report)
        print(f"[通过] {path}")
    if reports:
        print(json.dumps(reports, ensure_ascii=False, indent=2))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
