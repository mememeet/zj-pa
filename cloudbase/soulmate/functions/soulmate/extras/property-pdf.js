const { PublicError } = require("../business");

function toUtf16BeHex(text) {
  const s = String(text || "");
  let hex = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    hex += code.toString(16).padStart(4, "0").toUpperCase();
  }
  return `<${hex}>`;
}

function charWidthUnits(ch) {
  const code = ch.charCodeAt(0);
  if (code <= 0x7f) {
    if ("ilI.,:;!'|` ".includes(ch)) return 0.32;
    if ("mwMW@%#".includes(ch)) return 0.78;
    return 0.54;
  }
  return 1.0;
}

function wrapText(text, maxWidthPt, fontSize) {
  const lines = [];
  for (const para of String(text || "").split(/\r?\n/)) {
    if (!para) {
      lines.push("");
      continue;
    }
    let current = "";
    let width = 0;
    for (const ch of para) {
      const cw = charWidthUnits(ch) * fontSize;
      if (current && width + cw > maxWidthPt) {
        lines.push(current);
        current = ch;
        width = cw;
      } else {
        current += ch;
        width += cw;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function parseJpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    while (i < buf.length && buf[i] === 0xff) i++;
    if (i >= buf.length) break;
    const marker = buf[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (i + 2 > buf.length) break;
    const len = buf.readUInt16BE(i);
    if (len < 2 || i + len > buf.length) break;
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (i + 7 <= buf.length) {
        const height = buf.readUInt16BE(i + 3);
        const width = buf.readUInt16BE(i + 5);
        const components = buf[i + 7];
        if (width > 0 && height > 0 && (components === 1 || components === 3 || components === 4)) {
          return { width, height, components };
        }
      }
      break;
    }
    i += len;
  }
  return null;
}

function isAllowedImageUrl(url) {
  if (typeof url !== "string" || !url.startsWith("https://")) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (
      host === "localhost" ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.endsWith(".internal")
    )
      return false;
    return true;
  } catch {
    return false;
  }
}

async function fetchJpegImages(images) {
  const results = [];
  const list = Array.isArray(images) ? images.slice(0, 4) : [];
  await Promise.all(
    list.map(async (item, index) => {
      const candidates = [item?.original, item?.url].filter(isAllowedImageUrl);
      for (const url of candidates) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 4500);
          const res = await fetch(url, { signal: controller.signal });
          clearTimeout(timer);
          if (!res.ok) continue;
          const arr = await res.arrayBuffer();
          if (arr.byteLength <= 0 || arr.byteLength > 2 * 1024 * 1024) continue;
          const buf = Buffer.from(arr);
          const dim = parseJpegDimensions(buf);
          if (dim) {
            results[index] = {
              buf,
              width: dim.width,
              height: dim.height,
              components: dim.components,
              caption: String(item?.caption || "").slice(0, 40),
            };
            break;
          }
        } catch {
          // Ignore single image fetch failure; text content still generates cleanly.
        }
      }
    }),
  );
  return results.filter(Boolean);
}

function buildPdfBuffer(doc, jpegs) {
  const PAGE_W = 595;
  const PAGE_H = 842;
  const MARGIN = 44;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const pages = [];
  let cmds = [];
  let y = PAGE_H - MARGIN;

  const newPage = () => {
    if (cmds.length) pages.push(cmds.join("\n"));
    cmds = [];
    y = PAGE_H - MARGIN;
  };

  const ensureSpace = (height) => {
    if (y - height < MARGIN + 24) newPage();
  };

  const drawTextLine = (text, x, baselineY, size, rgb = [0.1, 0.1, 0.14]) => {
    cmds.push(
      `BT /F1 ${size} Tf ${rgb[0]} ${rgb[1]} ${rgb[2]} rg 1 0 0 1 ${x.toFixed(1)} ${baselineY.toFixed(1)} Tm ${toUtf16BeHex(text)} Tj ET`,
    );
  };

  const drawRect = (x, bottomY, w, h, rgb) => {
    cmds.push(
      `${rgb[0]} ${rgb[1]} ${rgb[2]} rg ${x.toFixed(1)} ${bottomY.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`,
    );
  };

  const drawRule = (yPos) => {
    cmds.push(
      `0.88 0.90 0.94 RG 0.6 w ${MARGIN} ${yPos.toFixed(1)} m ${PAGE_W - MARGIN} ${yPos.toFixed(1)} l S`,
    );
  };

  // Header brand banner
  drawRect(MARGIN, y - 24, CONTENT_W, 24, [0.95, 0.96, 0.99]);
  drawTextLine("知己安家 · 房源资料卡", MARGIN + 10, y - 16, 10, [0.15, 0.23, 0.46]);
  y -= 42;

  // Title
  const titleLines = wrapText(doc.title || "安家房源详情", CONTENT_W, 20);
  for (const line of titleLines) {
    ensureSpace(26);
    drawTextLine(line, MARGIN, y - 18, 20, [0.08, 0.09, 0.12]);
    y -= 26;
  }

  if (doc.subtitle) {
    for (const line of wrapText(doc.subtitle, CONTENT_W, 11)) {
      ensureSpace(18);
      drawTextLine(line, MARGIN, y - 12, 11, [0.42, 0.45, 0.52]);
      y -= 17;
    }
  }

  if (doc.price) {
    y -= 4;
    ensureSpace(28);
    drawTextLine(doc.price, MARGIN, y - 20, 22, [0.15, 0.23, 0.46]);
    y -= 32;
  }

  // Embedded JPEG photos (2-column grid)
  if (jpegs.length) {
    y -= 6;
    const gap = 12;
    const cellW = (CONTENT_W - gap) / 2;
    const cellH = 148;
    for (let i = 0; i < jpegs.length; i += 2) {
      ensureSpace(cellH + 28);
      for (let col = 0; col < 2; col++) {
        const img = jpegs[i + col];
        if (!img) continue;
        const x = MARGIN + col * (cellW + gap);
        const scale = Math.min(cellW / img.width, cellH / img.height);
        const drawW = img.width * scale;
        const drawH = img.height * scale;
        const drawX = x + (cellW - drawW) / 2;
        const drawY = y - cellH + (cellH - drawH) / 2;
        drawRect(x, y - cellH, cellW, cellH, [0.96, 0.97, 0.99]);
        cmds.push(
          `q ${drawW.toFixed(1)} 0 0 ${drawH.toFixed(1)} ${drawX.toFixed(1)} ${drawY.toFixed(1)} cm /Im${i + col + 1} Do Q`,
        );
        if (img.caption) {
          drawTextLine(img.caption, x + 2, y - cellH - 13, 9, [0.42, 0.45, 0.52]);
        }
      }
      y -= cellH + 24;
    }
  }

  // Units section
  if (Array.isArray(doc.units) && doc.units.length) {
    y -= 6;
    ensureSpace(32);
    drawRule(y);
    y -= 20;
    drawTextLine("户型资料", MARGIN, y, 13, [0.15, 0.23, 0.46]);
    y -= 18;
    for (const unit of doc.units.slice(0, 12)) {
      for (const line of wrapText(`• ${unit}`, CONTENT_W - 8, 11)) {
        ensureSpace(18);
        drawTextLine(line, MARGIN + 4, y, 11, [0.12, 0.13, 0.18]);
        y -= 17;
      }
    }
  }

  // Key facts section
  if (Array.isArray(doc.facts) && doc.facts.length) {
    y -= 8;
    ensureSpace(32);
    drawRule(y);
    y -= 20;
    drawTextLine("核心参数与参考信息", MARGIN, y, 13, [0.15, 0.23, 0.46]);
    y -= 18;
    const labelW = 92;
    const valW = CONTENT_W - labelW - 8;
    for (const fact of doc.facts.slice(0, 24)) {
      const label = String(fact?.label || "").slice(0, 20);
      const valLines = wrapText(String(fact?.value || ""), valW, 11);
      const rowH = Math.max(1, valLines.length) * 16 + 8;
      ensureSpace(rowH);
      drawTextLine(label, MARGIN, y, 11, [0.42, 0.45, 0.52]);
      let lineY = y;
      for (const vl of valLines) {
        drawTextLine(vl, MARGIN + labelW, lineY, 11, [0.12, 0.13, 0.18]);
        lineY -= 16;
      }
      y -= rowH;
    }
  }

  // Disclaimer footer
  y -= 10;
  ensureSpace(36);
  drawRule(y);
  y -= 16;
  const disclaimer =
    doc.disclaimer || "来源参考资料，具体在售房源、价格及交付标准需进一步核实。不含私人对话。";
  for (const line of wrapText(disclaimer, CONTENT_W, 9.5)) {
    ensureSpace(15);
    drawTextLine(line, MARGIN, y, 9.5, [0.48, 0.51, 0.58]);
    y -= 14;
  }

  if (cmds.length) pages.push(cmds.join("\n"));

  // Assemble PDF 1.4 objects
  const objects = [];
  const addObj = (content) => {
    objects.push(Buffer.isBuffer(content) ? content : Buffer.from(content, "binary"));
    return objects.length;
  };

  const catalogId = addObj(""); // placeholder 1
  const pagesId = addObj(""); // placeholder 2
  const fontDescId = addObj(
    "<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-250 -143 600 857] /ItalicAngle 0 /Ascent 857 /Descent -143 /CapHeight 700 /StemV 70 >>",
  );
  const cidFontId = addObj(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor ${fontDescId} 0 R /DW 1000 >>`,
  );
  const fontId = addObj(
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${cidFontId} 0 R] >>`,
  );

  const imageObjIds = [];
  for (const img of jpegs) {
    const cs =
      img.components === 1 ? "/DeviceGray" : img.components === 4 ? "/DeviceCMYK" : "/DeviceRGB";
    const header = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.buf.length} >>\nstream\n`,
      "binary",
    );
    const footer = Buffer.from("\nendstream", "binary");
    imageObjIds.push(addObj(Buffer.concat([header, img.buf, footer])));
  }

  const xobjDict = imageObjIds.length
    ? `/XObject << ${imageObjIds.map((id, idx) => `/Im${idx + 1} ${id} 0 R`).join(" ")} >>`
    : "";

  const pageIds = [];
  for (const streamStr of pages) {
    const streamBuf = Buffer.from(streamStr, "binary");
    const contentId = addObj(
      Buffer.concat([
        Buffer.from(`<< /Length ${streamBuf.length} >>\nstream\n`, "binary"),
        streamBuf,
        Buffer.from("\nendstream", "binary"),
      ]),
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontId} 0 R >> ${xobjDict} >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, "binary");
  objects[pagesId - 1] = Buffer.from(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
    "binary",
  );

  const chunks = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "binary")];
  let offset = chunks[0].length;
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(offset);
    const prefix = Buffer.from(`${i + 1} 0 obj\n`, "binary");
    const suffix = Buffer.from("\nendobj\n", "binary");
    chunks.push(prefix, objects[i], suffix);
    offset += prefix.length + objects[i].length + suffix.length;
  }
  const xrefStart = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "binary"));
  return Buffer.concat(chunks);
}

async function generatePropertyPdf(input) {
  const doc = input?.document;
  if (!doc || typeof doc !== "object" || !String(doc.title || "").trim()) {
    throw new PublicError("缺少房源资料，无法生成 PDF。");
  }
  const jpegs = await fetchJpegImages(doc.images);
  const pdf = buildPdfBuffer(doc, jpegs);
  const safeTitle = String(doc.title)
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .slice(0, 40);
  return {
    pdfBase64: pdf.toString("base64"),
    fileName: `${safeTitle || "安家房源详情"}.pdf`,
    sizeBytes: pdf.length,
    embeddedImages: jpegs.length,
  };
}

module.exports = { generatePropertyPdf, buildPdfBuffer, parseJpegDimensions };
