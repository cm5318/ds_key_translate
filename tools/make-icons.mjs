// 生成 icons/icon{16,32,48,128}.png（零依赖，纯 node:zlib 写 PNG）。
// 运行：node tools/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'icons');
const SIZES = [16, 32, 48, 128];

const BG = [37, 99, 235]; // #2563eb
const FG = [255, 255, 255];

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    let c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function inRoundedRect(px, py, x0, y0, x1, y1, r) {
  const cx = Math.min(Math.max(px, x0 + r), x1 - r);
  const cy = Math.min(Math.max(py, y0 + r), y1 - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r && px >= x0 && px <= x1 && py >= y0 && py <= y1;
}

function inTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function drawIcon(size) {
  const ss = 4;
  const W = size * ss;
  const px = new Float32Array(W * W * 4); // 预乘 alpha

  const put = (x, y, color) => {
    const i = (y * W + x) * 4;
    px[i] = color[0];
    px[i + 1] = color[1];
    px[i + 2] = color[2];
    px[i + 3] = 255;
  };

  const radius = W * 0.22;
  const bx0 = W * 0.16;
  const bx1 = W * 0.84;
  const by0 = W * 0.18;
  const by1 = W * 0.66;
  const br = W * 0.13;

  // 对话气泡尾巴（白色三角）
  const tail = [W * 0.30, W * 0.62, W * 0.50, W * 0.62, W * 0.30, W * 0.86];
  // 气泡内三条“文字”横条
  const bars = [
    [W * 0.27, W * 0.30, W * 0.73, W * 0.37],
    [W * 0.27, W * 0.41, W * 0.63, W * 0.48],
    [W * 0.27, W * 0.52, W * 0.55, W * 0.59],
  ];

  for (let y = 0; y < W; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const fx = x + 0.5;
      const fy = y + 0.5;
      if (!inRoundedRect(fx, fy, 0, 0, W, W, radius)) continue;
      put(x, y, BG);
      const inBubble = inRoundedRect(fx, fy, bx0, by0, bx1, by1, br)
        || inTriangle(fx, fy, tail[0], tail[1], tail[2], tail[3], tail[4], tail[5]);
      if (inBubble) {
        put(x, y, FG);
        for (const [x0, y0, x1, y1] of bars) {
          if (inRoundedRect(fx, fy, x0, y0, x1, y1, (y1 - y0) / 2)) {
            put(x, y, BG);
            break;
          }
        }
      }
    }
  }

  // 下采样（预乘 alpha 平均）
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const i = ((y * ss + sy) * W + (x * ss + sx)) * 4;
          r += px[i];
          g += px[i + 1];
          b += px[i + 2];
          a += px[i + 3];
        }
      }
      const n = ss * ss;
      const o = (y * size + x) * 4;
      const alpha = a / n;
      out[o] = alpha > 0 ? Math.round(r / n) : 0;
      out[o + 1] = alpha > 0 ? Math.round(g / n) : 0;
      out[o + 2] = alpha > 0 ? Math.round(b / n) : 0;
      out[o + 3] = Math.round(alpha);
    }
  }
  return encodePng(size, size, out);
}

mkdirSync(outDir, { recursive: true });
for (const size of SIZES) {
  const file = join(outDir, `icon${size}.png`);
  writeFileSync(file, drawIcon(size));
  console.log(`wrote ${file}`);
}
