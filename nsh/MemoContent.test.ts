import { expect, test } from "nsh/test";

import { fitImage, imageSize, memoPreview } from "./MemoContent";
import { noteParts } from "./noteLinks";

function bmp(width: number, height: number) {
  const bytes = new Uint8Array(54);
  bytes.set([0x42, 0x4d]);
  bytes[14] = 40;
  bytes[18] = width & 0xff;
  bytes[19] = (width >>> 8) & 0xff;
  bytes[20] = (width >>> 16) & 0xff;
  bytes[21] = (width >>> 24) & 0xff;
  bytes[22] = height & 0xff;
  bytes[23] = (height >>> 8) & 0xff;
  bytes[24] = (height >>> 16) & 0xff;
  bytes[25] = (height >>> 24) & 0xff;
  return bytes;
}

test("reads signed little-endian BMP dimensions and preserves top-down image proportions", () => {
  const core = new Uint8Array(22);
  core.set([0x42, 0x4d]);
  core[14] = 12;
  core[18] = 100;
  core[19] = 0;
  core[20] = 200;
  core[21] = 0;
  expect(imageSize(core, "image/bmp")).toEqual({ width: 100, height: 200 });
  expect(imageSize(bmp(0, 200), "image/bmp")).toBe(null);

  const dimensions = imageSize(bmp(100, 200), "image/bmp");
  expect(dimensions).toEqual({ width: 100, height: 200 });
  expect(fitImage(dimensions!.width, dimensions!.height)).toEqual({ width: 100, height: 200 });

  const topDown = imageSize(bmp(100, -200), "image/bmp");
  expect(topDown).toEqual({ width: 100, height: 200 });
  expect(fitImage(topDown!.width, topDown!.height)).toEqual({ width: 100, height: 200 });
});

test("previews tolerate invalid rich nodes and preserve Markdown labels and literal syntax", () => {
  expect(memoPreview('{"type":"doc","content":[null,42,"bad",{"type":"text","text":7},{"type":"paragraph","content":{}},{"type":"text","text":"valid"}]}')).toBe("valid");
  expect(memoPreview('{"type":"doc","content":[null]}')).toBe("");
  expect(memoPreview("[Wiki](https://example.com/Foo_(bar))")).toBe("Wiki");
  expect(memoPreview("Array<string> file_name.md _emphasis_")).toBe("Array<string> file_name.md emphasis");
  expect(memoPreview("![diagram](https://example.com/image_(wide).png)")).toBe("[图片]");
  expect(memoPreview("__bold__ _one_ _two_ snake_case_ <strong>text</strong>")).toBe("bold one two snake_case_ text");
  expect(memoPreview("before [broken](https://example.com/(after\nnext")).toBe("before [broken](https://example.com/(after next");
});

test("note links use the URL constructor and retain destination validation", () => {
  expect(noteParts("[Wiki](https://example.com/Foo_(bar))")).toEqual([
    { text: "Wiki", href: "https://example.com/Foo_(bar)" },
  ]);
  for (const source of ["https://[", "https://user:pass@example.com", "[unsafe](javascript:alert(1))"]) {
    expect(noteParts(source)).toEqual([{ text: source }]);
  }
});
