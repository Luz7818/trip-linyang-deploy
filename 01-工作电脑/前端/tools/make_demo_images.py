# -*- coding: utf-8 -*-
"""一次性脚本：把 前端/杂 里的两张参考图加工成三路球机的「YOLO 车辆标注图」。

产出（均写入 web/assets/img/）：
  cam-incident.jpg    事件球机（demo-incident.jpg 原图 + 检测框）
  cam-upstream.jpg    上游球机（demo-upstream.png 内嵌的拥堵高速图 + 检测框）
  cam-downstream.jpg  下游球机（demo-incident.jpg 远景裁切 + 检测框）
  cam-incident-raw.jpg 事件球机原图（未标注，用于「原图 / 标注图」切换）

仅使用 Pillow，仅在开发机执行一次；产物已随前端一起交付，运行期不需要 Pillow。
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
IMG = HERE.parent / "web" / "assets" / "img"

CLASS_COLORS = {
    "car": (30, 110, 230),
    "truck": (245, 124, 0),
    "bus": (114, 46, 221),
    "motorcycle": (19, 194, 194),
}


def load_font(size: int) -> ImageFont.ImageFont:
    for name in ("msyhbd.ttc", "msyh.ttc", "arialbd.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def annotate(im: Image.Image, boxes: list[tuple[int, int, int, int, str, float]]) -> Image.Image:
    """在图上画出 YOLO 风格的检测框与类别置信度标签。"""
    im = im.convert("RGB")
    draw = ImageDraw.Draw(im)
    font = load_font(max(11, round(im.width / 105)))
    for x1, y1, x2, y2, label, score in boxes:
        color = CLASS_COLORS.get(label, (30, 110, 230))
        width = max(2, round(im.width / 640))
        draw.rectangle([x1, y1, x2, y2], outline=color, width=width)
        text = "%s %.2f" % (label, score)
        tw = int(draw.textlength(text, font=font))
        th = font.size + 6
        ty = y1 - th if y1 - th >= 0 else y2
        draw.rectangle([x1, ty, x1 + tw + 8, ty + th], fill=color)
        draw.text((x1 + 4, ty + 1), text, fill=(255, 255, 255), font=font)
    return im


def main() -> int:
    if not (IMG / "demo-incident.jpg").is_file():
        print("缺少 demo-incident.jpg", file=sys.stderr)
        return 1

    # ---------- 事件球机 ----------
    incident_src = Image.open(IMG / "demo-incident.jpg").convert("RGB")
    incident_src.save(IMG / "cam-incident-raw.jpg", quality=92)
    incident_boxes = [
        (724, 500, 926, 604, "car", 0.94),
        (922, 566, 1038, 704, "car", 0.92),
        (722, 366, 806, 428, "car", 0.88),
        (502, 296, 570, 356, "car", 0.86),
        (542, 274, 606, 316, "car", 0.79),
        (738, 292, 804, 350, "car", 0.83),
        (312, 238, 370, 282, "car", 0.76),
        (200, 232, 250, 262, "car", 0.68),
        (16, 192, 74, 218, "car", 0.61),
    ]
    annotate(incident_src, incident_boxes).save(IMG / "cam-incident.jpg", quality=92)

    # ---------- 上游球机 ----------
    up_src = Image.open(IMG / "demo-upstream.png").convert("RGB").crop((68, 218, 360, 384))
    up_src = up_src.resize((up_src.width * 3, up_src.height * 3), Image.LANCZOS)
    up_src.save(IMG / "cam-upstream-raw.jpg", quality=92)
    up_boxes = [
        (360, 190, 470, 262, "truck", 0.91),
        (196, 250, 264, 300, "car", 0.87),
        (88, 258, 154, 304, "car", 0.85),
        (228, 266, 296, 312, "car", 0.83),
        (556, 236, 620, 280, "car", 0.78),
        (610, 248, 668, 286, "car", 0.75),
        (664, 226, 716, 262, "car", 0.72),
        (150, 300, 212, 344, "car", 0.80),
        (2, 308, 46, 352, "car", 0.69),
        (470, 366, 560, 430, "bus", 0.88),
    ]
    annotate(up_src, up_boxes).save(IMG / "cam-upstream.jpg", quality=92)

    # ---------- 下游球机 ----------
    down_src = incident_src.crop((470, 150, 1420, 640))
    down_src.save(IMG / "cam-downstream-raw.jpg", quality=92)
    down_boxes = [
        (256, 146, 322, 216, "car", 0.89),
        (72, 158, 140, 216, "car", 0.86),
        (286, 152, 348, 196, "car", 0.77),
        (268, 214, 330, 262, "car", 0.91),
        (232, 222, 296, 262, "car", 0.84),
        (620, 268, 690, 304, "car", 0.79),
        (668, 272, 726, 306, "car", 0.74),
        (716, 258, 768, 290, "car", 0.70),
        (150, 196, 208, 232, "car", 0.72),
        (4, 200, 54, 230, "car", 0.63),
    ]
    annotate(down_src, down_boxes).save(IMG / "cam-downstream.jpg", quality=92)

    for name in (
        "cam-incident.jpg", "cam-incident-raw.jpg",
        "cam-upstream.jpg", "cam-upstream-raw.jpg",
        "cam-downstream.jpg", "cam-downstream-raw.jpg",
    ):
        p = IMG / name
        print("%-24s %6d bytes  %s" % (name, p.stat().st_size, Image.open(p).size))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
