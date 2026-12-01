// ABOUTME: 二维码转化路由：文件 -> 分块二维码（可恢复），含逐张图片访问与 ZIP 打包下载
// ABOUTME: 编码协议（生成端 / 网页端 / 恢复程序三方一致）：
// ABOUTME:   每张二维码文本 = "序号:总块数:payload"（payload 为 base64）
// ABOUTME:   序号 0 为元信息块，payload = base64(原始文件名 utf-8)
// ABOUTME:   序号 1..N 为数据块，payload = base64(每块原始字节，块大小 CHUNK_BYTES)

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import JSZip from 'jszip';
import { authRequired } from '../auth';
import { config } from '../config';
import { ah, HttpError } from '../util';

const router = Router();

/** 每块原始字节数：2048 字节 -> base64 约 2732 字符，加前缀约 2745，落在 QR 版 40 L 纠错容量（约 2953）内 */
const CHUNK_BYTES = 2048;
/** 单文件上限：2MB（需求约定） */
const MAX_QRCODE_BYTES = 2 * 1024 * 1024;
/** 二维码临时目录（相对 uploadDir，运行时清理） */
const qrcodeBase = path.join(config.uploadDir, 'qrcode');
/** 生成结果保留时长（毫秒），超时目录在下次生成时清理 */
const JOB_TTL_MS = 60 * 60 * 1000;

fs.mkdirSync(qrcodeBase, { recursive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_QRCODE_BYTES },
});

function qrUploadSingle(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        next(new HttpError(413, '文件大小超过限制（2MB）'));
        return;
      }
      next(err instanceof Error ? err : new Error('文件上传失败'));
      return;
    }
    next();
  });
}

function cleanupExpiredJobs(): void {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(qrcodeBase)) {
      const dir = path.join(qrcodeBase, name);
      try {
        const st = fs.statSync(dir);
        if (st.isDirectory() && now - st.mtimeMs > JOB_TTL_MS) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      } catch {
        // 忽略单个目录清理失败
      }
    }
  } catch {
    // 目录不存在等情况忽略
  }
}

/** 生成全部二维码帧文本（含序号 0 的元信息块），返回帧数组与总数据块数 */
function buildFrames(buf: Buffer, originalName: string): { frames: string[]; total: number } {
  const total = Math.ceil(buf.length / CHUNK_BYTES);
  const frames: string[] = [];
  // 序号 0：元信息（原始文件名）
  frames.push(`0:${total}:${Buffer.from(originalName, 'utf-8').toString('base64')}`);
  for (let i = 0; i < total; i += 1) {
    const chunk = buf.subarray(i * CHUNK_BYTES, Math.min((i + 1) * CHUNK_BYTES, buf.length));
    frames.push(`${i + 1}:${total}:${chunk.toString('base64')}`);
  }
  return { frames, total };
}

/** 生成单个任务的全部二维码 PNG 并落盘，返回 PNG 文件总数 */
async function renderQrFrames(jobDir: string, frames: string[]): Promise<number> {
  for (let i = 0; i < frames.length; i += 1) {
    const png = await QRCode.toBuffer(frames[i], {
      errorCorrectionLevel: 'L',
      margin: 2,
      scale: 4,
      type: 'png',
    });
    fs.writeFileSync(path.join(jobDir, `${String(i).padStart(4, '0')}.png`), png);
    // 每张之间让出事件循环，避免长任务阻塞其它请求
    if (i % 20 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  return frames.length;
}

function validIndexName(name: string): boolean {
  return /^\d{4}\.png$/.test(name);
}

// 上传文件并生成二维码
router.post(
  '/qrcode/encode',
  authRequired,
  qrUploadSingle,
  ah(async (req: Request, res: Response) => {
    if (!req.file || !req.file.buffer) {
      throw new HttpError(400, '未接收到文件');
    }
    const buf = req.file.buffer;
    if (buf.length === 0) {
      throw new HttpError(400, '文件为空');
    }
    const originalName = (req.file.originalname || 'file').slice(0, 200);
    cleanupExpiredJobs();
    const jobId = crypto.randomBytes(16).toString('hex');
    const jobDir = path.join(qrcodeBase, jobId);
    fs.mkdirSync(jobDir, { recursive: true });

    try {
      const { frames, total } = buildFrames(buf, originalName);
      await renderQrFrames(jobDir, frames);
      res.json({
        jobId,
        totalFrames: frames.length,
        dataChunks: total,
        fileName: originalName,
        fileSize: buf.length,
      });
    } catch (err) {
      fs.rmSync(jobDir, { recursive: true, force: true });
      throw err;
    }
  }),
);

// 访问单张二维码图片（jobId 为随机凭证，供 <img> 直接引用）
router.get(
  '/qrcode/:jobId/:name',
  ah(async (req: Request, res: Response) => {
    const jobId = String(req.params.jobId);
    const name = String(req.params.name);
    if (!/^[a-f0-9]{32}$/.test(jobId)) {
      throw new HttpError(404, '二维码任务不存在');
    }
    const jobDir = path.join(qrcodeBase, jobId);
    if (name === 'download') {
      // 打包下载全部二维码
      if (!fs.existsSync(jobDir)) {
        throw new HttpError(404, '二维码任务不存在或已过期');
      }
      const files = fs
        .readdirSync(jobDir)
        .filter((f) => validIndexName(f))
        .sort();
      if (files.length === 0) {
        throw new HttpError(404, '二维码任务为空');
      }
      const zip = new JSZip();
      for (const f of files) {
        zip.file(f, fs.readFileSync(path.join(jobDir, f)));
      }
      const zipBuf = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'STORE',
      });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="qrcode-${jobId}.zip"`);
      res.send(zipBuf);
      return;
    }
    if (!validIndexName(name)) {
      throw new HttpError(400, '无效的二维码序号');
    }
    const filePath = path.join(jobDir, name);
    if (!fs.existsSync(filePath)) {
      throw new HttpError(404, '二维码不存在');
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(filePath);
  }),
);

export default router;
