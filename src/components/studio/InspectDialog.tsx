import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Recipe } from '@/lib/recipe';
import type { PipelineImage } from '@/lib/performance/LayerPipeline';
import { pixelHex, traceEdge, traceLayers } from '@/lib/effects/trace';
import { RenderWorkerClient, workerEnabled } from '@/lib/effects/workerClient';
import { draw, raster } from './surface';
import { labelFor } from './Controls';

type Props = {
  image: HTMLImageElement;
  recipe: Recipe;
  onClose: () => void;
  onEdit: (index: number) => void;
};
type Point = { x: number; y: number };
function clamp(n: number, size: number) {
  return Math.max(0, Math.min(size - 1, Math.floor(n)));
}

export default function InspectDialog({ image, recipe, onClose, onEdit }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frames, setFrames] = useState<PipelineImage[]>([]);
  const [error, setError] = useState('');
  const [point, place] = useState<Point | null>(null);
  const end = recipe.layers.length + 1;
  const [index, choose] = useState(end);
  const current = frames[index];

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let live = true;
    const worker = workerEnabled() ? new RenderWorkerClient() : null;
    async function load() {
      const source = () => raster(image, traceEdge(recipe));
      if (worker) {
        try {
          return await worker.trace(source(), recipe);
        } catch (e) {
          if (!live) throw e;
        }
      }
      return traceLayers(source(), recipe);
    }
    load()
      .then(images => {
        if (live) setFrames(images);
      })
      .catch(() => {
        if (live) setError('Could not inspect this stack. Try fewer layers.');
      })
      .finally(() => worker?.terminate());
    return () => {
      live = false;
      worker?.terminate();
      el.close();
    };
  }, [image, recipe]);
  useEffect(() => {
    if (!current || !canvas.current) return;
    const bitmap = new ImageData(current.width, current.height);
    bitmap.data.set(current.data);
    draw(canvas.current, bitmap);
  }, [current]);
  const width = current?.width ?? 1;
  const height = current?.height ?? 1;
  const { x, y } = point ?? { x: Math.floor(width / 2), y: Math.floor(height / 2) };
  const titles = [
    'Original',
    ...recipe.layers.map(layer => labelFor(layer.effectId)),
    'Mix ' + Math.round(recipe.mix * 100) + '%',
  ];
  const colors = frames.map(frame => pixelHex(frame, x, y));
  const pick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    place({
      x: clamp((width * (e.clientX - rect.left)) / rect.width, width),
      y: clamp((height * (e.clientY - rect.top)) / rect.height, height),
    });
  };
  return (
    <dialog
      ref={dialog}
      className="hx-transition hx-inspect"
      aria-labelledby="inspect-title"
      onCancel={onClose}
    >
      <div className="hx-row">
        <h2 id="inspect-title">Inspect layers</h2>
        <button onClick={onClose} aria-label="Close inspector">
          <X />
        </button>
      </div>
      {!current ? (
        <p role="status">{error || 'Preparing layer previews…'}</p>
      ) : (
        <>
          <div className="hx-trace">
            <div className="hx-proof">
              <div
                style={{
                  aspectRatio: String(width / height),
                  width: 'min(100cqw, ' + (100 * width) / height + 'cqh)',
                }}
              >
                <canvas
                  ref={canvas}
                  aria-label="Sample a pixel"
                  tabIndex={0}
                  aria-describedby="inspect-hint"
                  onPointerDown={e => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    pick(e);
                  }}
                  onPointerMove={e => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) pick(e);
                  }}
                  onKeyDown={e => {
                    if (!e.key.startsWith('Arrow')) return;
                    e.preventDefault();
                    const step = e.shiftKey ? 10 : 1;
                    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
                    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
                    place({ x: clamp(x + dx, width), y: clamp(y + dy, height) });
                  }}
                />
                <i
                  style={{
                    left: ((x + 0.5) / width) * 100 + '%',
                    top: ((y + 0.5) / height) * 100 + '%',
                    backgroundColor: colors[index],
                  }}
                />
              </div>
            </div>
            <div className="hx-trail" role="group" aria-label="Image after each step">
              {colors.map((hex, i) => {
                const layer = recipe.layers[i - 1];
                const off = layer && (!layer.visible || layer.opacity === 0);
                return (
                  <button key={i} aria-pressed={i === index} onClick={() => choose(i)}>
                    <span>{layer ? String(i).padStart(2, '0') : ''}</span>
                    <strong>
                      {titles[i]}
                      {off ? ' (off)' : ''}
                    </strong>
                    <i style={{ backgroundColor: hex }} />
                    <code>{hex}</code>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="hx-row hx-analysis">
            <output aria-live="polite">
              {titles[index]} / {colors[index]}
              <br />
              {x}, {y} on {width} × {height} preview
            </output>
            {index > 0 && index < end && (
              <button className="hx-primary" onClick={() => onEdit(index - 1)}>
                Edit layer
              </button>
            )}
          </div>
          <p id="inspect-hint">
            Pick a point or move with the arrow keys. Choose a row to see the image through that
            layer.
          </p>
        </>
      )}
    </dialog>
  );
}
