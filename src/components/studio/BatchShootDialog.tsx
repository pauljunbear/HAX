import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileArchive, Sparkles, Upload, X } from 'lucide-react';
import {
  GpuBatchRunner,
  buildBatchZip,
  composeBatchSheet,
  createDemoVariationItems,
  formatBatchDuration,
  type BatchFrameResult,
  type BatchSheetLayout,
  type BatchSheetPaper,
  type BatchSourceItem,
} from '@/lib/batch/gpuBatchEngine';
import { mixPixels, type Recipe } from '@/lib/recipe';
import { loadImage, raster } from './surface';
import '../../styles/batch-shoot.css';

export interface BatchShootDialogProps {
  open: boolean;
  recipe: Recipe;
  recipeName: string;
  currentImage: HTMLImageElement | null;
  currentFilename: string;
  onClose: () => void;
}

const MAX_BATCH_ITEMS = 50;
const MAX_BATCH_EDGE = 2400;
const THUMB_MAX_EDGE = 320;
const PREVIEW_DEBOUNCE_MS = 120;

interface CompactImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function downsampleImage(src: CompactImage, maxEdge = THUMB_MAX_EDGE): CompactImage {
  const longest = Math.max(src.width, src.height);
  if (longest <= maxEdge || src.width <= 0 || src.height <= 0) {
    return { width: src.width, height: src.height, data: src.data };
  }
  const scale = maxEdge / longest;
  const dw = Math.max(1, Math.round(src.width * scale));
  const dh = Math.max(1, Math.round(src.height * scale));
  const out = new Uint8ClampedArray(dw * dh * 4);
  const ratioX = src.width / dw;
  const ratioY = src.height / dh;
  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor(y * ratioY);
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil((y + 1) * ratioY)));
    const yStep = Math.max(1, Math.floor((sy1 - sy0) / 2));
    const dstRow = y * dw * 4;
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor(x * ratioX);
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.ceil((x + 1) * ratioX)));
      const xStep = Math.max(1, Math.floor((sx1 - sx0) / 2));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let count = 0;
      for (let py = sy0; py < sy1; py += yStep) {
        const pRow = py * src.width * 4;
        for (let px = sx0; px < sx1; px += xStep) {
          const o = pRow + px * 4;
          sr += src.data[o];
          sg += src.data[o + 1];
          sb += src.data[o + 2];
          sa += src.data[o + 3];
          count++;
        }
      }
      const d = dstRow + x * 4;
      out[d] = Math.round(sr / count);
      out[d + 1] = Math.round(sg / count);
      out[d + 2] = Math.round(sb / count);
      out[d + 3] = Math.round(sa / count);
    }
  }
  return { width: dw, height: dh, data: out };
}

function mixCompactFrames(
  sourceThumb: CompactImage,
  resultThumb: CompactImage | undefined,
  strength: number
): CompactImage {
  if (
    !resultThumb ||
    resultThumb.width !== sourceThumb.width ||
    resultThumb.height !== sourceThumb.height
  ) {
    return sourceThumb;
  }
  if (strength >= 0.999) return resultThumb;
  if (strength <= 0.001) return sourceThumb;
  const mixed = new Uint8ClampedArray(resultThumb.data);
  mixPixels(sourceThumb.data, mixed, strength);
  return { width: sourceThumb.width, height: sourceThumb.height, data: mixed };
}

function mixFullResFrame(
  source: BatchSourceItem,
  fullResult: BatchFrameResult | undefined,
  strength: number
): CompactImage {
  if (!fullResult || strength <= 0.001) {
    return { width: source.width, height: source.height, data: source.data };
  }
  if (strength >= 0.999) {
    return {
      width: fullResult.image.width,
      height: fullResult.image.height,
      data: fullResult.image.data,
    };
  }
  const mixed = new Uint8ClampedArray(fullResult.image.data);
  mixPixels(source.data, mixed, strength);
  return { width: source.width, height: source.height, data: mixed };
}

const LAYOUT_OPTIONS: ReadonlyArray<{ id: BatchSheetLayout; label: string }> = [
  { id: 'grid-3x3', label: '3×3 Sheet' },
  { id: 'pair-2up', label: '2-Up Diptych' },
  { id: 'zine-spread', label: 'Zine Spread' },
];

const PAPER_OPTIONS: ReadonlyArray<{ id: BatchSheetPaper; label: string }> = [
  { id: 'cotton', label: 'Cotton' },
  { id: 'charcoal', label: 'Charcoal' },
];

const STRENGTH_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: '100%' },
  { value: 0.75, label: '75%' },
  { value: 0.5, label: '50%' },
  { value: 0, label: 'Original' },
];

function slugifyFilename(value: string): string {
  const clean = value
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'batch-shoot';
}

function drawImageDataOnCanvas(
  canvas: HTMLCanvasElement,
  image: { width: number; height: number; data: Uint8ClampedArray }
): void {
  if (canvas.width !== image.width) canvas.width = image.width;
  if (canvas.height !== image.height) canvas.height = image.height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const frame = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
    ctx.putImageData(frame, 0, 0);
  } catch {
    // Graceful no-op in canvas-limited test environments.
  }
}

async function encodeImageDataToPng(image: {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}): Promise<Blob> {
  const canvas = document.createElement('canvas');
  try {
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is unavailable.');
    const frame = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
    ctx.putImageData(frame, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Could not encode PNG.');
    return blob;
  } finally {
    canvas.width = 0;
  }
}

function isAcceptedImageFile(file: File): boolean {
  if (file.type && /^image\//i.test(file.type)) return true;
  return /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(file.name);
}

export function BatchShootDialog({
  open,
  recipe,
  recipeName,
  currentImage,
  currentFilename,
  onClose,
}: BatchShootDialogProps) {
  const [items, setItems] = useState<BatchSourceItem[]>([]);
  const [sourceThumbsById, setSourceThumbsById] = useState<Record<string, CompactImage>>({});
  const [resultThumbsById, setResultThumbsById] = useState<Record<string, CompactImage>>({});
  const [resultsById, setResultsById] = useState<Record<string, BatchFrameResult>>({});
  const [includedById, setIncludedById] = useState<Record<string, boolean>>({});
  const [strengthById, setStrengthById] = useState<Record<string, number>>({});
  const [layout, setLayout] = useState<BatchSheetLayout>('grid-3x3');
  const [paper, setPaper] = useState<BatchSheetPaper>('cotton');
  const [customTitle, setCustomTitle] = useState<{ recipeName: string; value: string } | null>(
    null
  );
  const title =
    customTitle && customTitle.recipeName === recipeName
      ? customTitle.value
      : `${recipeName || 'Studio'} Contact Sheet`;
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [lastTiming, setLastTiming] = useState<{
    count: number;
    totalMs: number;
    gpuCount: number;
    cpuCount: number;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const runnerRef = useRef<GpuBatchRunner | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbCanvasMapRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const pendingUrlsRef = useRef<Set<string>>(new Set());

  const revokeUrlLater = useCallback((url: string) => {
    pendingUrlsRef.current.add(url);
    window.setTimeout(() => {
      if (pendingUrlsRef.current.has(url)) {
        pendingUrlsRef.current.delete(url);
        URL.revokeObjectURL(url);
      }
    }, 30000);
  }, []);

  const triggerDownload = useCallback(
    (blob: Blob, filename: string) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = filename;
      link.href = url;
      link.click();
      revokeUrlLater(url);
    },
    [revokeUrlLater]
  );

  // Dispose persistent GPU runner, abort running batches, and revoke object URLs on close/unmount.
  useEffect(() => {
    if (!open) {
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
      runnerRef.current?.dispose();
      runnerRef.current = null;
      return;
    }

    if (!runnerRef.current) {
      runnerRef.current = new GpuBatchRunner();
    }

    const pendingUrls = pendingUrlsRef.current;
    return () => {
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
      runnerRef.current?.dispose();
      runnerRef.current = null;
      pendingUrls.forEach(url => URL.revokeObjectURL(url));
      pendingUrls.clear();
    };
  }, [open]);

  // Accessible modal focus management, Escape close, Tab trap, and non-input keydown blocking.
  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();

    const dialog = dialogRef.current;
    const onCaptureKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialog) {
        const focusable = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialog.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialog.contains(active)) {
          e.preventDefault();
          first.focus();
        }
        e.stopPropagation();
      }
    };

    const onBubbleKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', onCaptureKey, true);
    dialog?.addEventListener('keydown', onBubbleKey);
    return () => {
      window.removeEventListener('keydown', onCaptureKey, true);
      dialog?.removeEventListener('keydown', onBubbleKey);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open, onClose]);

  // Run batch processing automatically whenever items or recipe change while open.
  useEffect(() => {
    if (!open || items.length === 0) return;

    batchAbortRef.current?.abort();
    const controller = new AbortController();
    batchAbortRef.current = controller;

    if (!runnerRef.current) {
      runnerRef.current = new GpuBatchRunner();
    }
    const runner = runnerRef.current;

    const fullMixById: Record<string, number> = {};
    for (const item of items) fullMixById[item.id] = 1;

    const run = async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setIsProcessing(true);
      setProgress({ done: 0, total: items.length });
      setExportStatus(null);

      const summary = await runner.processBatch(items, recipe, {
        mixById: fullMixById,
        signal: controller.signal,
        onProgress: (done, total, result) => {
          if (controller.signal.aborted) return;
          const compactResult = downsampleImage(
            {
              width: result.image.width,
              height: result.image.height,
              data: result.image.data,
            },
            THUMB_MAX_EDGE
          );
          setProgress({ done, total });
          setResultsById(prev => ({ ...prev, [result.id]: result }));
          setResultThumbsById(prev => ({ ...prev, [result.id]: compactResult }));
        },
      });
      if (controller.signal.aborted) return;
      setLastTiming({
        count: summary.results.length,
        totalMs: summary.totalMs,
        gpuCount: summary.gpuCount,
        cpuCount: summary.cpuCount,
      });
      setIsProcessing(false);
      setProgress(null);
    };

    void run();

    return () => {
      controller.abort();
    };
  }, [open, items, recipe]);

  const activeProcessing = open && items.length > 0 && isProcessing;
  const activeProgress = activeProcessing ? progress : null;
  const activeTiming = items.length > 0 ? lastTiming : null;

  // Build compact (<= 320px) thumbnail list — zero full-res copies on progress ticks or UI edits.
  const mixedFrames = useMemo(() => {
    return items.map(item => {
      const strength = strengthById[item.id] ?? 1;
      const result = resultsById[item.id];
      const included = includedById[item.id] !== false;
      const sourceThumb = sourceThumbsById[item.id] ?? {
        width: item.width,
        height: item.height,
        data: item.data,
      };
      const resultThumb = resultThumbsById[item.id];
      return {
        item,
        result,
        strength,
        included,
        thumb: mixCompactFrames(sourceThumb, resultThumb, strength),
      };
    });
  }, [items, sourceThumbsById, resultThumbsById, resultsById, includedById, strengthById]);

  const includedFrames = useMemo(() => mixedFrames.filter(f => f.included), [mixedFrames]);

  // Paint individual compact thumbnail canvases when thumbnails or strength change.
  useEffect(() => {
    if (!open) return;
    for (const frame of mixedFrames) {
      const canvas = thumbCanvasMapRef.current.get(frame.item.id);
      if (canvas) drawImageDataOnCanvas(canvas, frame.thumb);
    }
  }, [open, mixedFrames]);

  // Debounce live contact sheet / diptych / zine spread preview so typing & progress ticks stay silky.
  useEffect(() => {
    if (!open || includedFrames.length === 0) return;

    const timerId = window.setTimeout(() => {
      const canvas = previewCanvasRef.current;
      if (!canvas) return;
      const sheet = composeBatchSheet(
        includedFrames.map(f => ({
          name: f.item.name,
          image: f.thumb,
        })),
        {
          layout,
          paper,
          title: title.trim() || `${recipeName} Contact Sheet`,
          recipeName,
          outputWidth: 960,
        }
      );
      drawImageDataOnCanvas(canvas, sheet);
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [open, includedFrames, layout, paper, title, recipeName]);

  const appendSourceItems = useCallback((incoming: BatchSourceItem[]) => {
    if (incoming.length === 0) return;
    setItems(prev => {
      const remaining = MAX_BATCH_ITEMS - prev.length;
      if (remaining <= 0) {
        setNotice(`Batch limit reached (${MAX_BATCH_ITEMS} photos). Remove a frame to add more.`);
        return prev;
      }
      const accepted = incoming.slice(0, remaining);
      if (incoming.length > remaining) {
        setNotice(`Added ${accepted.length} photo(s); capped at ${MAX_BATCH_ITEMS} total.`);
      } else {
        setNotice(null);
      }
      setSourceThumbsById(old => {
        const next = { ...old };
        for (const item of accepted) {
          next[item.id] = downsampleImage(
            { width: item.width, height: item.height, data: item.data },
            THUMB_MAX_EDGE
          );
        }
        return next;
      });
      setIncludedById(old => {
        const next = { ...old };
        for (const item of accepted) next[item.id] = true;
        return next;
      });
      setStrengthById(old => {
        const next = { ...old };
        for (const item of accepted) next[item.id] = 1;
        return next;
      });
      return [...prev, ...accepted];
    });
  }, []);

  const handleFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter(isAcceptedImageFile);
      if (files.length === 0) {
        setNotice('Choose JPEG, PNG, WebP, or GIF image files.');
        return;
      }
      setNotice(null);
      const decoded: BatchSourceItem[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const url = URL.createObjectURL(file);
        try {
          const img = await loadImage(url);
          const pixels = raster(img, MAX_BATCH_EDGE);
          decoded.push({
            id: `file-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name || `Frame ${i + 1}`,
            width: pixels.width,
            height: pixels.height,
            data: pixels.data,
          });
        } catch {
          setNotice(`Skipped unreadable image: ${file.name}`);
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      appendSourceItems(decoded);
    },
    [appendSourceItems]
  );

  const handleAddDemoVariations = useCallback(() => {
    if (!currentImage || !currentImage.naturalWidth || !currentImage.naturalHeight) return;
    try {
      const pixels = raster(currentImage, Math.min(MAX_BATCH_EDGE, 1600));
      const variations = createDemoVariationItems({
        name: currentFilename || 'studio-photo.jpg',
        width: pixels.width,
        height: pixels.height,
        data: pixels.data,
      });
      appendSourceItems(variations);
    } catch {
      setNotice('Could not read the current photo for demo variations.');
    }
  }, [currentImage, currentFilename, appendSourceItems]);

  const handleRemoveItem = useCallback((id: string) => {
    setItems(prev => prev.filter(item => item.id !== id));
    setSourceThumbsById(prev => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setResultThumbsById(prev => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setResultsById(prev => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setIncludedById(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setStrengthById(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleExportSheet = useCallback(async () => {
    if (includedFrames.length === 0 || isExporting || activeProcessing) return;
    setIsExporting(true);
    setExportStatus('Composing full-resolution sheet…');
    try {
      const sheet = composeBatchSheet(
        includedFrames.map(f => ({
          name: f.item.name,
          image: mixFullResFrame(f.item, f.result, f.strength),
        })),
        {
          layout,
          paper,
          title: title.trim() || `${recipeName} Contact Sheet`,
          recipeName,
          outputWidth: 2400,
        }
      );
      const blob = await encodeImageDataToPng(sheet);
      const base = slugifyFilename(title || recipeName);
      triggerDownload(blob, `${base}-${layout}.png`);
      setExportStatus(`Saved ${base}-${layout}.png (${sheet.width}×${sheet.height})`);
    } catch {
      setExportStatus('Could not export contact sheet PNG.');
    } finally {
      setIsExporting(false);
    }
  }, [
    includedFrames,
    isExporting,
    activeProcessing,
    layout,
    paper,
    title,
    recipeName,
    triggerDownload,
  ]);

  const handleExportZip = useCallback(async () => {
    if (includedFrames.length === 0 || isExporting || activeProcessing) return;
    setIsExporting(true);
    setExportStatus(`Packaging ${includedFrames.length} full-res PNGs…`);
    try {
      const files: Array<{ filename: string; bytes: Uint8Array }> = [];
      const manifestFrames: Array<{
        order: number;
        filename: string;
        sourceName: string;
        width: number;
        height: number;
        strength: number;
        engine: 'gpu' | 'cpu';
        ms: number;
      }> = [];

      for (let i = 0; i < includedFrames.length; i++) {
        const frame = includedFrames[i];
        const fullImage = mixFullResFrame(frame.item, frame.result, frame.strength);
        const blob = await encodeImageDataToPng(fullImage);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const filename = `${String(i + 1).padStart(2, '0')}-${slugifyFilename(frame.item.name)}.png`;
        files.push({ filename, bytes });
        manifestFrames.push({
          order: i + 1,
          filename,
          sourceName: frame.item.name,
          width: fullImage.width,
          height: fullImage.height,
          strength: frame.strength,
          engine: frame.result?.engine ?? 'cpu',
          ms: Math.round(frame.result?.ms ?? 0),
        });
      }

      const zipBytes = await buildBatchZip(files, {
        title: title.trim() || `${recipeName} Contact Sheet`,
        recipeName,
        paper,
        layout,
        totalMs: Math.round(activeTiming?.totalMs ?? 0),
        gpuCount: activeTiming?.gpuCount ?? 0,
        cpuCount: activeTiming?.cpuCount ?? 0,
        frames: manifestFrames,
      });

      const owned = new Uint8Array(zipBytes.byteLength);
      owned.set(zipBytes);
      const base = slugifyFilename(title || recipeName);
      triggerDownload(new Blob([owned.buffer], { type: 'application/zip' }), `${base}-batch.zip`);
      setExportStatus(`Saved ${base}-batch.zip (${files.length} photos + manifest)`);
    } catch {
      setExportStatus('Could not export batch ZIP.');
    } finally {
      setIsExporting(false);
    }
  }, [
    includedFrames,
    isExporting,
    activeProcessing,
    title,
    recipeName,
    paper,
    layout,
    activeTiming,
    triggerDownload,
  ]);

  if (!open) return null;

  const statusText = (() => {
    if (activeProcessing && activeProgress) {
      return `Rendering ${activeProgress.done}/${activeProgress.total}…`;
    }
    if (activeTiming && activeTiming.count > 0) {
      const engineLabel =
        activeTiming.gpuCount > 0 && activeTiming.cpuCount === 0
          ? 'GPU'
          : activeTiming.cpuCount > 0 && activeTiming.gpuCount === 0
            ? 'CPU'
            : 'GPU+CPU';
      return `${activeTiming.count} ${activeTiming.count === 1 ? 'photo' : 'photos'} · ${formatBatchDuration(activeTiming.totalMs)} (${engineLabel})`;
    }
    return `Ready · up to ${MAX_BATCH_ITEMS} photos`;
  })();

  const exportDisabled = includedFrames.length === 0 || activeProcessing || isExporting;
  const canDemo = Boolean(currentImage && currentImage.naturalWidth > 0);

  return (
    <div
      className="hx-batch-backdrop"
      role="presentation"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="hx-batch"
        role="dialog"
        aria-modal="true"
        aria-label="GPU Batch Shoot"
      >
        <header className="hx-batch-head">
          <div className="hx-batch-title-group">
            <h2>GPU Batch Shoot</h2>
            <span
              className="hx-batch-status"
              data-active={activeProcessing ? 'true' : 'false'}
              role="status"
              aria-live="polite"
            >
              {statusText}
            </span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="hx-batch-close"
            aria-label="Close GPU Batch Shoot"
            onClick={onClose}
          >
            <X size={20} strokeWidth={1.9} />
          </button>
        </header>

        <div className="hx-batch-toolbar">
          <label className="hx-batch-title-field">
            <span>Shoot title</span>
            <input
              type="text"
              aria-label="Shoot title"
              value={title}
              maxLength={48}
              onChange={e => setCustomTitle({ recipeName, value: e.target.value })}
              placeholder="Contact sheet title"
            />
          </label>

          <div className="hx-batch-segmented" role="group" aria-label="Sheet layout">
            {LAYOUT_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                className="hx-batch-seg-btn"
                aria-pressed={layout === opt.id}
                onClick={() => setLayout(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="hx-batch-segmented" role="group" aria-label="Paper stock">
            {PAPER_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                className="hx-batch-seg-btn"
                aria-pressed={paper === opt.id}
                onClick={() => setPaper(opt.id)}
              >
                <span className="hx-batch-swatch" data-paper={opt.id} aria-hidden="true" />
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="hx-batch-body">
          <section className="hx-batch-left" aria-label="Batch photos">
            <div className="hx-batch-ingest">
              <label
                className="hx-batch-drop"
                data-drag={isDragging ? 'true' : 'false'}
                onDragOver={e => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={e => {
                  e.preventDefault();
                  setIsDragging(false);
                }}
                onDrop={e => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
                }}
              >
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="hx-batch-file-input"
                  aria-label="Add photos"
                  onChange={e => {
                    if (e.target.files?.length) void handleFiles(e.target.files);
                    e.currentTarget.value = '';
                  }}
                />
                <Upload size={18} strokeWidth={1.9} aria-hidden="true" />
                <strong>Drop 2–50 photos or browse</strong>
                <span>One persistent GPU context applies “{recipeName}” across every frame</span>
              </label>

              <button
                type="button"
                className="hx-batch-demo-btn"
                disabled={!canDemo}
                onClick={handleAddDemoVariations}
              >
                <Sparkles size={15} strokeWidth={2} aria-hidden="true" />
                <span>Add Current Photo (4 Variations)</span>
              </button>

              {notice ? (
                <p className="hx-batch-note" role="alert">
                  {notice}
                </p>
              ) : null}
            </div>

            {mixedFrames.length > 0 ? (
              <div className="hx-batch-frames">
                {mixedFrames.map((frame, index) => (
                  <article
                    key={frame.item.id}
                    className="hx-batch-card"
                    data-included={frame.included ? 'true' : 'false'}
                  >
                    <div className="hx-batch-thumb-wrap">
                      <canvas
                        ref={el => {
                          if (el) thumbCanvasMapRef.current.set(frame.item.id, el);
                          else thumbCanvasMapRef.current.delete(frame.item.id);
                        }}
                      />
                      <label className="hx-batch-thumb-check">
                        <input
                          type="checkbox"
                          checked={frame.included}
                          aria-label={`Include ${frame.item.name}`}
                          onChange={e => {
                            const checked = e.target.checked;
                            setIncludedById(prev => ({ ...prev, [frame.item.id]: checked }));
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="hx-batch-remove"
                        aria-label={`Remove ${frame.item.name}`}
                        onClick={() => handleRemoveItem(frame.item.id)}
                      >
                        <X size={12} strokeWidth={2.2} />
                      </button>
                    </div>

                    <div className="hx-batch-card-meta">
                      <span className="hx-batch-num">{String(index + 1).padStart(2, '0')}</span>
                      <span className="hx-batch-name" title={frame.item.name}>
                        {frame.item.name}
                      </span>
                    </div>

                    <div
                      className="hx-batch-strength-row"
                      role="group"
                      aria-label={`Strength for ${frame.item.name}`}
                    >
                      {STRENGTH_OPTIONS.map(opt => (
                        <button
                          key={opt.label}
                          type="button"
                          className="hx-batch-strength-btn"
                          aria-pressed={Math.abs(frame.strength - opt.value) < 0.01}
                          onClick={() =>
                            setStrengthById(prev => ({ ...prev, [frame.item.id]: opt.value }))
                          }
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            ) : null}
          </section>

          <section className="hx-batch-right" aria-label="Sheet preview">
            {includedFrames.length > 0 ? (
              <canvas ref={previewCanvasRef} className="hx-batch-sheet-canvas" />
            ) : (
              <div className="hx-batch-empty">
                <strong>No frames on sheet yet</strong>
                <span>
                  Drop multiple photos on the left or tap “Add Current Photo (4 Variations)” to
                  preview your contact sheet or zine spread.
                </span>
              </div>
            )}
          </section>
        </div>

        <footer className="hx-batch-foot">
          <div className="hx-batch-summary">
            <span>
              <strong>{includedFrames.length}</strong> of {items.length} frames included ·{' '}
              {LAYOUT_OPTIONS.find(l => l.id === layout)?.label} on{' '}
              {paper === 'cotton' ? 'Cotton' : 'Charcoal'}
            </span>
            {exportStatus ? (
              <span role="status" aria-live="polite">
                {exportStatus}
              </span>
            ) : null}
          </div>

          <div className="hx-batch-export-actions">
            <button
              type="button"
              className="hx-batch-btn hx-batch-btn-secondary"
              disabled={exportDisabled}
              onClick={() => void handleExportZip()}
            >
              <FileArchive size={16} strokeWidth={1.9} aria-hidden="true" />
              <span>Export All Photos (.zip)</span>
            </button>
            <button
              type="button"
              className="hx-batch-btn hx-batch-btn-primary"
              disabled={exportDisabled}
              onClick={() => void handleExportSheet()}
            >
              <Download size={16} strokeWidth={1.9} aria-hidden="true" />
              <span>Export Contact Sheet (.png)</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
