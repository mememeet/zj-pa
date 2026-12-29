import type { ShareDocument } from "../../lib/buyer-details";

interface Canvas2DContext {
  fillStyle: string | object;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  globalAlpha: number;
  save(): void;
  restore(): void;
  clip(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(offset: number, color: string): void };
}

function drawHeart(
  ctx: Canvas2DContext,
  cx: number,
  cy: number,
  s: number,
  color: string,
  withEyes = false,
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy + 0.82 * s);
  ctx.bezierCurveTo(
    cx - 0.62 * s,
    cy + 0.32 * s,
    cx - 1.05 * s,
    cy - 0.18 * s,
    cx - 0.95 * s,
    cy - 0.62 * s,
  );
  ctx.bezierCurveTo(cx - 0.86 * s, cy - 1.02 * s, cx - 0.34 * s, cy - 1.08 * s, cx, cy - 0.62 * s);
  ctx.bezierCurveTo(
    cx + 0.34 * s,
    cy - 1.08 * s,
    cx + 0.86 * s,
    cy - 1.02 * s,
    cx + 0.95 * s,
    cy - 0.62 * s,
  );
  ctx.bezierCurveTo(cx + 1.05 * s, cy - 0.18 * s, cx + 0.62 * s, cy + 0.32 * s, cx, cy + 0.82 * s);
  ctx.closePath();
  ctx.fill();
  if (withEyes) {
    ctx.fillStyle = "#191a24";
    const r = Math.max(1.8, s * 0.12);
    ctx.beginPath();
    ctx.arc(cx - s * 0.22, cy - s * 0.08, r, 0, Math.PI * 2);
    ctx.arc(cx + s * 0.22, cy - s * 0.08, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function roundRect(ctx: Canvas2DContext, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapLines(ctx: Canvas2DContext, text: string, maxW: number, maxLines = 3): string[] {
  const out: string[] = [];
  let line = "";
  for (const ch of String(text || "")) {
    const next = line + ch;
    if (line && ctx.measureText(next).width > maxW) {
      out.push(line);
      line = ch;
      if (out.length >= maxLines) break;
    } else {
      line = next;
    }
  }
  if (line && out.length < maxLines) out.push(line);
  return out;
}

function loadCanvasImage(
  canvas: WechatMiniprogram.Canvas,
  src: string,
): Promise<WechatMiniprogram.Image | null> {
  return new Promise((resolve) => {
    const img = canvas.createImage();
    const timer = setTimeout(() => resolve(null), 5000);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

export async function renderAndShareCard(
  component: WechatMiniprogram.Component.TrivialInstance,
  doc: ShareDocument,
): Promise<void> {
  const node = await new Promise<WechatMiniprogram.Canvas | null>((resolve) => {
    component
      .createSelectorQuery()
      .select("#share-card-canvas")
      .fields({ node: true, size: true })
      .exec((res: { node?: WechatMiniprogram.Canvas }[]) => resolve(res?.[0]?.node || null));
  });
  if (!node) throw Error("画布暂未就绪，请重试。");

  const W = 750;
  const facts = (doc.facts || []).slice(0, 6);
  const hasPhoto = Boolean(doc.images?.[0]?.url);
  const H = (hasPhoto ? 720 : 470) + facts.length * 46 + 150;
  node.width = W;
  node.height = H;
  const ctx = node.getContext("2d") as unknown as Canvas2DContext;

  // Outer warm mist background
  ctx.fillStyle = "#eef2fb";
  ctx.fillRect(0, 0, W, H);

  // Main rounded card
  const pad = 34;
  const cardW = W - pad * 2;
  const cardH = H - pad * 2;
  ctx.save();
  roundRect(ctx, pad, pad, cardW, cardH, 32);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.clip();

  // Soft background heart watermarks
  ctx.save();
  ctx.globalAlpha = 0.055;
  drawHeart(ctx, 565, 290, 86, "#e5484d", false);
  drawHeart(ctx, 170, H - 260, 74, "#e5484d", false);
  ctx.restore();

  // Top brand header band (PnL card style)
  const grad = ctx.createLinearGradient(pad, pad, pad + cardW, pad + 136);
  grad.addColorStop(0, "#1d2c5a");
  grad.addColorStop(1, "#354d8c");
  ctx.fillStyle = grad;
  ctx.fillRect(pad, pad, cardW, 128);

  drawHeart(ctx, pad + 56, pad + 64, 22, "#f0544f", true);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 28px sans-serif";
  ctx.fillText("知己 Soulmate · 安家精选卡", pad + 92, pad + 58);
  ctx.fillStyle = "rgba(255,255,255,0.78)";
  ctx.font = "20px sans-serif";
  ctx.fillText("和小安一起，慢慢找到理想的家", pad + 92, pad + 92);

  let y = pad + 162;

  // Subtitle + Title + Price
  if (doc.subtitle) {
    ctx.fillStyle = "#6b7280";
    ctx.font = "21px sans-serif";
    ctx.fillText(doc.subtitle.slice(0, 34), pad + 32, y);
    y += 38;
  }
  ctx.fillStyle = "#14161f";
  ctx.font = "bold 38px sans-serif";
  for (const line of wrapLines(ctx, doc.title || "安家房源精选", cardW - 64, 2)) {
    ctx.fillText(line, pad + 32, y);
    y += 48;
  }
  if (doc.price) {
    ctx.fillStyle = "#263a76";
    ctx.font = "bold 44px sans-serif";
    ctx.fillText(doc.price, pad + 32, y + 8);
    y += 58;
  }

  // Hero cover photo
  if (hasPhoto && doc.images[0]?.url) {
    const img = await loadCanvasImage(node, doc.images[0].url);
    const imgX = pad + 32;
    const imgW = cardW - 64;
    const imgH = 260;
    ctx.save();
    roundRect(ctx, imgX, y, imgW, imgH, 20);
    ctx.fillStyle = "#f2f5fc";
    ctx.fill();
    ctx.clip();
    if (img) {
      const scale = Math.max(imgW / img.width, imgH / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, imgX + (imgW - dw) / 2, y + (imgH - dh) / 2, dw, dh);
    }
    ctx.restore();
    y += imgH + 28;
  }

  // Key facts block
  if (facts.length) {
    const boxX = pad + 32;
    const boxW = cardW - 64;
    const boxH = facts.length * 46 + 24;
    roundRect(ctx, boxX, y, boxW, boxH, 20);
    ctx.fillStyle = "#f6f8fd";
    ctx.fill();
    let fy = y + 40;
    for (const f of facts) {
      ctx.fillStyle = "#6b7280";
      ctx.font = "22px sans-serif";
      ctx.fillText(String(f.label || "").slice(0, 8), boxX + 22, fy);
      ctx.fillStyle = "#181a24";
      ctx.font = "600 22px sans-serif";
      const val = String(f.value || "").slice(0, 22);
      ctx.fillText(val, boxX + 168, fy);
      fy += 46;
    }
    y += boxH + 26;
  }

  // Footer signature
  ctx.strokeStyle = "#e6ebf5";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad + 32, H - pad - 102);
  ctx.lineTo(pad + cardW - 32, H - pad - 102);
  ctx.stroke();

  drawHeart(ctx, pad + 48, H - pad - 66, 12, "#f0544f", false);
  ctx.fillStyle = "#263a76";
  ctx.font = "bold 22px sans-serif";
  ctx.fillText("知己 Soulmate · 安家知己", pad + 68, H - pad - 58);
  ctx.fillStyle = "#8a92a6";
  ctx.font = "18px sans-serif";
  ctx.fillText("信息供参考，具体在售与价格需核实 · 不含私人对话", pad + 32, H - pad - 24);

  ctx.restore();

  const tempFilePath = await new Promise<string>((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas: node,
      fileType: "png",
      quality: 1,
      success: (res) => resolve(res.tempFilePath),
      fail: () => reject(Error("分享卡生成失败，请重试。")),
    });
  });

  if (typeof wx.showShareImageMenu === "function") {
    try {
      await new Promise<void>((resolve, reject) => {
        wx.showShareImageMenu({
          path: tempFilePath,
          success: () => resolve(),
          fail: (err) => reject(err),
        });
      });
      return;
    } catch (err) {
      if (String((err as { errMsg?: string })?.errMsg || "").includes("cancel")) return;
    }
  }
  await wx.previewImage({ current: tempFilePath, urls: [tempFilePath] });
}
