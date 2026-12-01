import { ArrowLeft, Download, FileUp, Loader2, QrCode } from 'lucide-react';
import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';

interface EncodeResult {
  jobId: string;
  totalFrames: number;
  dataChunks: number;
  fileName: string;
  fileSize: number;
}

const MAX_BYTES = 2 * 1024 * 1024;

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export default function QrCodePage() {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EncodeResult | null>(null);

  async function encode(file: File): Promise<void> {
    if (file.size > MAX_BYTES) {
      setError('文件超过 2MB，无法转换');
      return;
    }
    if (file.size === 0) {
      setError('文件为空，无法转换');
      return;
    }
    setError(null);
    setResult(null);
    setGenerating(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const data = await api<EncodeResult>('/api/qrcode/encode', { method: 'POST', formData });
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成二维码失败');
    } finally {
      setGenerating(false);
    }
  }

  function handlePick(e: ChangeEvent<HTMLInputElement>): void {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) {
      void encode(f);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) {
      void encode(f);
    }
  }

  async function downloadZip(): Promise<void> {
    if (!result) {
      return;
    }
    const res = await fetch(`/api/qrcode/${result.jobId}/download`);
    if (!res.ok) {
      setError('下载失败，请重试');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `qrcode-${result.jobId}.zip`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const estimated = result ? result.totalFrames : 0;

  return (
    <div className="min-h-screen bg-paper">
      {/* 顶栏 */}
      <header className="flex items-center gap-3 border-b border-line bg-white px-4 py-3">
        <button
          type="button"
          onClick={() => navigate('/chat')}
          className="flex h-8 w-8 items-center justify-center rounded-md text-sub transition-colors duration-100 hover:bg-paper-deep hover:text-main"
          title="返回聊天"
        >
          <ArrowLeft size={18} strokeWidth={1.75} />
        </button>
        <div className="flex items-center gap-2">
          <QrCode size={18} strokeWidth={1.75} className="text-signal" />
          <h1 className="text-[15px] font-medium text-main">二维码转化</h1>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-6">
        <p className="text-[13px] leading-6 text-sub">
          上传一个不超过 2MB 的文件，系统会把它切成多段并生成带顺序编号的二维码。扫描/读取时按序号从 0 到
          N 依次还原即可恢复原文件。
        </p>

        {/* 上传区 */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          className={`mt-5 flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed px-6 py-10 transition-colors duration-100 ${
            dragging ? 'border-signal bg-paper-deep' : 'border-line bg-white hover:border-signal'
          }`}
        >
          <FileUp size={28} strokeWidth={1.5} className="text-sub" />
          <p className="mt-3 text-[14px] text-main">点击选择文件，或将文件拖拽到此处</p>
          <p className="mt-1 font-mono text-[12px] text-sub">上限 2MB，任意文件类型</p>
          <input ref={inputRef} type="file" className="hidden" onChange={handlePick} />
        </div>

        {error && (
          <div className="mt-4 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
            {error}
          </div>
        )}

        {generating && (
          <div className="mt-5 flex items-center justify-center gap-2 rounded-md border border-line bg-white px-4 py-8 text-[14px] text-sub">
            <Loader2 size={16} className="animate-spin text-signal" />
            正在生成二维码，请稍候…
          </div>
        )}

        {result && !generating && (
          <div className="mt-5">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-line bg-white px-4 py-3">
              <div className="text-[14px] text-main">
                文件：<span className="font-medium">{result.fileName}</span>
                <span className="ml-2 font-mono text-[12px] text-sub">{formatSize(result.fileSize)}</span>
              </div>
              <div className="font-mono text-[12px] text-sub">
                二维码 <span className="text-signal">{result.totalFrames}</span> 张（含序号 0 文件名元信息）
              </div>
              <button
                type="button"
                onClick={() => void downloadZip()}
                className="ml-auto flex items-center gap-2 rounded-md bg-signal px-3 py-2 text-[13px] font-medium text-white transition-colors duration-100 hover:bg-signal-deep"
              >
                <Download size={14} strokeWidth={1.75} />
                下载全部（ZIP）
              </button>
            </div>

            {/* 二维码长列 */}
            <div className="mt-4 space-y-3">
              {Array.from({ length: estimated }, (_, i) => (
                <div key={i} className="flex items-start gap-4 rounded-md border border-line bg-white p-3">
                  <div className="flex w-20 shrink-0 flex-col items-center pt-1">
                    <span className="font-mono text-[13px] font-medium tabular-nums text-signal">
                      #{String(i).padStart(3, '0')}
                    </span>
                    <span className="mt-1 text-[11px] text-sub">{i === 0 ? '元信息' : `数据块 ${i}`}</span>
                  </div>
                  <img
                    src={`/api/qrcode/${result.jobId}/${String(i).padStart(4, '0')}.png`}
                    alt={`二维码 #${i}`}
                    loading="lazy"
                    className="h-auto w-[200px] rounded-sm border border-line"
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
