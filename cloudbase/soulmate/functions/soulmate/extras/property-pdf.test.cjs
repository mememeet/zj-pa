const assert = require("node:assert/strict");
const test = require("node:test");
const { buildPdfBuffer, generatePropertyPdf, parseJpegDimensions } = require("./property-pdf");

test("buildPdfBuffer generates a valid multi-section Chinese PDF with Adobe-GB1 encoding and heart watermark", async () => {
  const doc = {
    title: "中建山水雅境 · 高层",
    subtitle: "新房项目 · 上海 · 宝山区",
    price: "400万起",
    units: ["A1 · 100㎡ · 3房2厅2卫", "B2 · 128㎡ · 4房2厅2卫"],
    facts: [
      { label: "区域", value: "上海 · 宝山区 · 顾村板块" },
      { label: "地铁参考", value: "7号线刘行站 / 1号线宝安公路站" },
    ],
    disclaimer: "来源参考资料，不含私人对话。",
  };
  const pdf = buildPdfBuffer(doc, []);
  const latin = pdf.toString("binary");
  assert.ok(latin.startsWith("%PDF-1.4\n"));
  assert.ok(latin.includes("/Encoding /UniGB-UCS2-H"));
  assert.ok(latin.includes("/BaseFont /STSong-Light"));
  assert.ok(latin.includes("/GS_WM"));
  assert.ok(latin.includes("%%EOF"));

  const out = await generatePropertyPdf({ document: doc });
  assert.equal(out.fileName, "知己Soulmate-中建山水雅境-高层.pdf");
});

test("parseJpegDimensions reads SOF0 width/height/components and rejects non-JPEG", () => {
  assert.equal(parseJpegDimensions(Buffer.from("not-a-jpeg")), null);
  const minimalSof0 = Buffer.from([
    0xff,
    0xd8, // SOI
    0xff,
    0xc0, // SOF0
    0x00,
    0x0b, // length 11
    0x08, // 8-bit precision
    0x01,
    0x90, // height 400
    0x02,
    0x58, // width 600
    0x03, // RGB
    0x01,
    0x11,
    0x00,
    0xff,
    0xd9, // EOI
  ]);
  assert.deepEqual(parseJpegDimensions(minimalSof0), { width: 600, height: 400, components: 3 });
});
