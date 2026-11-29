import json
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRAIN_OUTPUTS = "/Users/daystarck/.gemini/antigravity/brain/c26329b7-2573-4d08-903d-4a47debfae88/browser_sandbox/outputs"


def make_png_pure(size, path):
    """Fallback pure-Python RGBA PNG generator if Pillow is unavailable."""
    width = height = size
    raw_rows = []
    cx, cy = size / 2.0, size / 2.0
    s = size * 0.28
    bw, bh = s * 0.6, s * 0.85
    border = max(1, size // 20)
    radius = max(2, size // 5)

    for y in range(height):
        row = bytearray([0])  # filter type 0
        for x in range(width):
            # Rounded rectangle check
            dx = max(radius - x, 0, x - (width - 1 - radius))
            dy = max(radius - y, 0, y - (height - 1 - radius))
            in_round = (dx * dx + dy * dy) <= (radius * radius)
            if not in_round:
                row.extend((0, 0, 0, 0))
                continue

            # Border check
            bx = max((radius - border) - x + border, 0, x - (width - 1 - radius))
            by = max((radius - border) - y + border, 0, y - (height - 1 - radius))
            is_border = (
                x < border or x >= width - border or y < border or y >= height - border
            )
            if is_border:
                r, g, b, a = 212, 175, 55, 255
            else:
                r, g, b, a = 10, 92, 68, 255

            # Roof triangle: (cx, cy-s), (cx-s, cy), (cx+s, cy)
            if (cy - s) <= y <= cy:
                ratio = (y - (cy - s)) / max(s, 0.001)
                if abs(x - cx) <= ratio * s:
                    r, g, b, a = 245, 215, 110, 255

            # House body
            if cy <= y <= (cy + bh) and (cx - bw) <= x <= (cx + bw):
                r, g, b, a = 255, 255, 255, 255

            row.extend((r, g, b, a))
        raw_rows.append(bytes(row))

    raw_data = b"".join(raw_rows)

    def chunk(tag, data):
        return (
            struct.pack("!I", len(data))
            + tag
            + data
            + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw_data, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(png)


def build_icons():
    icons_dir = os.path.join(ROOT, "icons")
    os.makedirs(icons_dir, exist_ok=True)
    try:
        from PIL import Image, ImageDraw

        for size in [16, 48, 128]:
            path = os.path.join(icons_dir, f"icon{size}.png")
            img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
            draw = ImageDraw.Draw(img)
            radius = max(2, size // 5)
            draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=(10, 92, 68, 255))
            border_w = max(1, size // 20)
            draw.rounded_rectangle(
                [border_w, border_w, size - 1 - border_w, size - 1 - border_w],
                radius=max(1, radius - border_w),
                outline=(212, 175, 55, 255),
                width=border_w,
            )
            cx, cy = size // 2, size // 2
            s = size * 0.28
            draw.polygon([(cx, cy - s), (cx - s, cy), (cx + s, cy)], fill=(245, 215, 110, 255))
            bw, bh = s * 0.6, s * 0.85
            draw.rectangle([cx - bw, cy, cx + bw, cy + bh], fill=(255, 255, 255, 255))
            img.save(path, "PNG")
        print("Icons built via Pillow.")
    except ImportError:
        for size in [16, 48, 128]:
            make_png_pure(size, os.path.join(icons_dir, f"icon{size}.png"))
        print("Icons built via pure Python PNG.")


def build_xls_parser():
    with open(os.path.join(BRAIN_OUTPUTS, "step_116.json"), encoding="utf-8") as f:
        s116 = json.load(f)["value"]
    with open(os.path.join(BRAIN_OUTPUTS, "step_114.json"), encoding="utf-8") as f:
        s114 = json.load(f)["value"]
    with open(os.path.join(BRAIN_OUTPUTS, "step_112.json"), encoding="utf-8") as f:
        s112 = json.load(f)["value"]

    part1 = s116["xlsPart1"]
    part_mid = s114["around6000to8600"][:2500]
    part2 = s112["xlsPart2"]
    part3 = s114["xlsPart3"]

    stitched = part1 + part_mid + part2 + part3
    assert len(stitched) == 20043, f"Expected 20043 chars, got {len(stitched)}"

    # Enhance with extractFirstLevelAdmin + CommonJS/Window export
    old_fn = """  function maskAddressToRoad(addr) {"""
    helper_fn = """  /**
   * 萃取台灣第一級行政區（直轄市 / 縣 / 市），供 Marketplace 地點欄位使用
   * 例：桃園市蘆竹區五福一路212號 -> 桃園市；屏東縣里港鄉 -> 屏東縣；新竹市東區 -> 新竹市
   */
  function extractFirstLevelAdmin(addr) {
    if (!addr) return '';
    const cleaned = String(addr).replace(/\\s+/g, '').replace(/[（(].*?[）)]/g, '');
    const m = cleaned.match(/^(?:台灣|臺灣)?(台北市|臺北市|新北市|桃園市|台中市|臺中市|台南市|臺南市|高雄市|基隆市|新竹市|嘉義市|新竹縣|苗栗縣|彰化縣|南投縣|雲林縣|嘉義縣|屏東縣|宜蘭縣|花蓮縣|台東縣|臺東縣|澎湖縣|金門縣|連江縣)/);
    if (m) return m[1];
    const mGeneric = cleaned.match(/^(.+?[縣市])/);
    return mGeneric ? mGeneric[1] : cleaned;
  }

  function maskAddressToRoad(addr) {"""

    assert old_fn in stitched, "Could not locate maskAddressToRoad"
    stitched = stitched.replace(old_fn, helper_fn, 1)

    old_ret = """  return {
    parseExcelFile,
    maskAddressToRoad
  };
})();"""
    new_ret = """  return {
    parseExcelFile,
    maskAddressToRoad,
    extractFirstLevelAdmin
  };
})();

if (typeof window !== 'undefined') {
  window.XlsParser = XlsParser;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = XlsParser;
}"""
    assert old_ret in stitched, "Could not locate return block"
    stitched = stitched.replace(old_ret, new_ret, 1)

    out_path = os.path.join(ROOT, "xls_parser.js")
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(stitched)
    print(f"Built {out_path} ({len(stitched)} chars)")


if __name__ == "__main__":
    build_icons()
    build_xls_parser()
