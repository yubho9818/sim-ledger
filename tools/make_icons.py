#!/usr/bin/env python3
"""
심동섭 가계부 — 홈 화면 아이콘 생성 스크립트
  python3 tools/make_icons.py

토스 블루 그라데이션 배경 위에 흰색 지갑 + 원화(₩) 심볼을 그려
icon-512.png / icon-192.png / apple-touch-icon.png 를 만듭니다.
(고해상도로 그린 뒤 LANCZOS 로 줄여 계단 현상을 없앱니다.)
"""
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MASTER = 1024
SS = 3  # 슈퍼샘플링 배율


def s(v):
    return int(round(v * SS))


def rr(draw, box, radius, fill):
    """둥근 사각형 (박스는 1024 기준 좌표)"""
    x0, y0, x1, y1 = box
    draw.rounded_rectangle([s(x0), s(y0), s(x1), s(y1)], radius=s(radius), fill=fill)


def make_background(size):
    """대각선 토스 블루 그라데이션 + 은은한 원형 하이라이트 (1024 기준 -> size)"""
    w = h = size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    t = (xx + yy) / (2.0 * (w - 1))
    c1 = np.array([84, 166, 255], dtype=np.float32)   # 밝은 하늘빛 파랑 (왼쪽 위)
    c2 = np.array([18, 86, 208], dtype=np.float32)    # 진한 토스 블루 (오른쪽 아래)
    rgb = c1[None, None, :] * (1 - t[:, :, None]) + c2[None, None, :] * t[:, :, None]

    # 왼쪽 위 부드러운 빛무리
    cx, cy = w * 0.22, h * 0.14
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    glow = np.clip(1 - dist / (w * 0.75), 0, 1) ** 2 * 0.16
    rgb = rgb * (1 - glow[:, :, None]) + np.array([255, 255, 255], dtype=np.float32) * glow[:, :, None]

    arr = np.clip(rgb, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr, "RGB").convert("RGBA")
    return img


def hex_rgba(hex_color, alpha=255):
    h = hex_color.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)


def draw_icon():
    W = MASTER * SS
    base = make_background(W)

    # 장식용 반투명 원
    deco = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    dd = ImageDraw.Draw(deco)
    dd.ellipse([s(650), s(-140), s(1140), s(350)], fill=(255, 255, 255, 20))
    dd.ellipse([s(-190), s(690), s(300), s(1180)], fill=(255, 255, 255, 15))
    base = Image.alpha_composite(base, deco)

    # ---- 지갑 그림자 ----
    shadow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    rr(sd, (188, 342, 860, 838), 96, (8, 40, 110, 95))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=s(26)))
    base = Image.alpha_composite(base, shadow)

    # ---- 지갑 안쪽 카드(위로 살짝 보이는 카드) ----
    layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    rr(d, (286, 226, 730, 450), 58, hex_rgba("#BFD9FF"))
    # 카드 칩 같은 포인트
    rr(d, (330, 286, 420, 320), 17, hex_rgba("#8FBEFF"))
    base = Image.alpha_composite(base, layer)

    # ---- 지갑 본체 ----
    layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    rr(d, (176, 308, 848, 800), 94, (255, 255, 255, 255))
    # 본체 위쪽 은은한 하이라이트 라인
    rr(d, (210, 344, 814, 372), 14, (240, 246, 255, 255))
    base = Image.alpha_composite(base, layer)

    # ---- 오른쪽 잠금 끈(클래스프) ----
    layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    rr(d, (736, 482, 906, 626), 72, hex_rgba("#DCE9FF"))
    d.ellipse([s(786), s(528), s(848), s(590)], fill=hex_rgba("#1B64DA"))
    base = Image.alpha_composite(base, layer)

    # ---- 원화(₩) 심볼: W 형태 + 가로 두 줄 ----
    layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    won = hex_rgba("#1B64DA")
    stroke = s(46)
    pts = [(312, 478), (378, 668), (444, 478), (510, 668), (576, 478)]
    # 살짝 어긋난 이음새 없이 이어지도록 선분마다 둥근 캡
    for i in range(len(pts) - 1):
        p0 = (s(pts[i][0]), s(pts[i][1]))
        p1 = (s(pts[i + 1][0]), s(pts[i + 1][1]))
        d.line([p0, p1], fill=won, width=stroke)
    r = stroke // 2
    for (px, py) in pts:
        d.ellipse([s(px) - r, s(py) - r, s(px) + r, s(py) + r], fill=won)
    # 가로 두 줄
    bar = s(30)
    for y in (585, 641):
        d.line([(s(286), s(y)), (s(602), s(y))], fill=won, width=bar)
        rr(d, (286, y - 15, 602, y + 15), 15, won)

    base = Image.alpha_composite(base, layer)

    master = base.convert("RGB").resize((MASTER, MASTER), Image.LANCZOS)
    return master


def save_sizes(master):
    outputs = [
        ("icon-512.png", 512),
        ("icon-192.png", 192),
        ("apple-touch-icon.png", 180),
    ]
    for name, size in outputs:
        img = master.resize((size, size), Image.LANCZOS).convert("RGB")
        path = os.path.join(ROOT, name)
        img.save(path, format="PNG", optimize=True)
        print(f"저장: {name} ({img.size[0]}x{img.size[1]}, {os.path.getsize(path):,} bytes)")


def main():
    master = draw_icon()
    save_sizes(master)
    # 미리보기용(저장소 밖 필요 없음) — 1024 원본은 남기지 않습니다.
    print("아이콘 3종 생성 완료 ✅")


if __name__ == "__main__":
    main()
