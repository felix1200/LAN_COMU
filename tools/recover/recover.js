#!/usr/bin/env node
// 内信 IntraChat - 二维码文件恢复工具
// 用法：把包含二维码 PNG 图片的文件夹拖拽到本程序图标上；
//       或命令行运行：recover.exe "D:\二维码文件夹"

const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const jsQR = require('jsqr');

function log(msg) {
  console.log(msg);
}

function fail(msg) {
  console.error('\n[错误] ' + msg);
  pauseAndExit(1);
}

function pauseAndExit(code) {
  try {
    const readline = require('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('\n按回车键退出...', () => {
      rl.close();
      process.exit(code);
    });
  } catch {
    process.exit(code);
  }
}

function decodeText(file) {
  const buf = fs.readFileSync(file);
  const png = PNG.sync.read(buf);
  const data = new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength);
  const code = jsQR(data, png.width, png.height, { inversionAttempts: 'dontInvert' });
  return code ? code.data : null;
}

function parseFrame(text) {
  const i = text.indexOf(':');
  const j = text.indexOf(':', i + 1);
  if (i < 0 || j < 0) {
    return null;
  }
  const index = parseInt(text.slice(0, i), 10);
  const total = parseInt(text.slice(i + 1, j), 10);
  const payload = text.slice(j + 1);
  if (!Number.isInteger(index) || !Number.isInteger(total)) {
    return null;
  }
  return { index, total, payload };
}

function main() {
  const target = process.argv[2];
  if (!target) {
    fail('未指定二维码图片所在文件夹。\n请把包含二维码 PNG 的文件夹拖拽到本程序图标上，\n或命令行运行：recover.exe "文件夹路径"');
  }

  let dir = target;
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    fail('路径不存在：' + target);
  }
  if (stat.isFile()) {
    dir = path.dirname(target);
  }

  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.png$/i.test(f))
    .sort();

  if (files.length === 0) {
    fail('在 ' + dir + ' 中未找到任何 PNG 二维码图片');
  }

  log('目录：' + dir);
  log('共找到 ' + files.length + ' 张二维码图片，开始解码…\n');

  const frames = new Map();
  let meta = null;

  for (const f of files) {
    const filePath = path.join(dir, f);
    let text;
    try {
      text = decodeText(filePath);
    } catch (e) {
      log('  [跳过] ' + f + '：图片读取失败（' + (e && e.message ? e.message : '未知') + '）');
      continue;
    }
    if (!text) {
      log('  [跳过] ' + f + '：未识别出二维码');
      continue;
    }
    const frame = parseFrame(text);
    if (!frame) {
      log('  [跳过] ' + f + '：内容格式不符');
      continue;
    }
    if (frame.index === 0) {
      const fileName = Buffer.from(frame.payload, 'base64').toString('utf-8');
      meta = { total: frame.total, fileName };
      log('  [元信息] 数据块总数=' + meta.total + '，原文件名=' + fileName);
    } else {
      frames.set(frame.index, frame.payload);
    }
  }

  if (!meta) {
    fail('缺少序号 0 的元信息二维码（#000），无法还原。\n请确认二维码完整且按原始顺序保存。');
  }

  const total = meta.total;
  const missing = [];
  for (let i = 1; i <= total; i += 1) {
    if (!frames.has(i)) {
      missing.push(i);
    }
  }
  if (missing.length > 0) {
    const preview = missing.slice(0, 20).join(', ') + (missing.length > 20 ? ' …' : '');
    fail('缺少数据块：' + preview + '\n（共缺失 ' + missing.length + ' 块，请确认二维码齐全）');
  }

  const parts = [];
  for (let i = 1; i <= total; i += 1) {
    parts.push(Buffer.from(frames.get(i), 'base64'));
  }
  const content = Buffer.concat(parts);

  const safeName = (path.basename(meta.fileName) || 'restored.bin').replace(/[\\/:*?"<>|]/g, '_');
  const outPath = path.join(dir, safeName);
  fs.writeFileSync(outPath, content);

  log('\n还原成功！');
  log('输出文件：' + outPath);
  log('文件大小：' + content.length + ' 字节');
  pauseAndExit(0);
}

main();
