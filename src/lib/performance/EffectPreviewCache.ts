import { applyEffect, effectsConfig } from '@/lib/effects';
import { filterThis } from '@/lib/performance/LayerPipeline';

interface CacheEntry {
  thumbnail: string; // Base64 data URL
  timestamp: number;
}

export class EffectPreviewCache {
  private cache = new Map<string, CacheEntry>();
  private source: string | null = null;
  private maxCacheSize = 100; // Maximum number of cached previews
  private thumbnailSize = 150; // Thumbnail dimensions
  private cacheExpiryMs = 1000 * 60 * 30; // 30 minutes

  constructor() {
    // Older metadata keys embedded the entire photo as a data URL.
    try {
      localStorage.removeItem('effectPreviewCacheMetadata');
      localStorage.removeItem('effectPreviewCache');
    } catch {
      // Private browsing may block access to storage.
    }
  }

  async generatePreview(
    imageUrl: string,
    effectId: string,
    settings?: Record<string, number>
  ): Promise<string> {
    if (this.source !== imageUrl) {
      this.clearCache();
      this.source = imageUrl;
    }
    const cache = this.cache;
    const effectSettings = settings ?? this.getDefaultSettings(effectId);
    const key = JSON.stringify([effectId, effectSettings]);
    const cached = cache.get(key);
    if (cached && Date.now() - cached.timestamp < this.cacheExpiryMs) {
      return cached.thumbnail;
    }

    const thumbnail = await this.renderThumbnail(imageUrl, effectId, effectSettings);
    // A previous photo may finish rendering after a replacement or clear.
    if (cache === this.cache) {
      cache.set(key, { thumbnail, timestamp: Date.now() });
      this.evictOldEntries();
    }
    return thumbnail;
  }

  private async renderThumbnail(
    imageUrl: string,
    effectId: string,
    settings: Record<string, number>
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const img = new Image();

      img.onload = async () => {
        try {
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) throw new Error('Failed to get 2D context');

          // Scale down maintaining aspect ratio (never upscale).
          const scale = Math.min(
            this.thumbnailSize / img.width,
            this.thumbnailSize / img.height,
            1
          );
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          // Apply the real effect directly on the ImageData. Built-in Konva
          // filters read params from `this`, so call through the same proxy the
          // live render pipeline uses. (The old detached-Konva-stage path never
          // resolved — this is the proven method used by the editor + GPU harness.)
          const [filterFunc, filterParams] = await applyEffect(effectId, settings);
          if (filterFunc) {
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            (filterFunc as (i: ImageData) => void).call(
              filterThis((filterParams || {}) as Record<string, number>),
              imageData
            );
            ctx.putImageData(imageData, 0, 0);
          }
          resolve(canvas.toDataURL('image/png'));
        } catch (error) {
          reject(error);
        }
      };

      img.onerror = () => reject(new Error('Failed to load image'));
      // Only set crossOrigin for remote URLs; data:/blob: are same-origin.
      if (/^https?:/i.test(imageUrl)) img.crossOrigin = 'anonymous';
      img.src = imageUrl;
    });
  }

  private getDefaultSettings(effectId: string): Record<string, number> {
    const config = effectsConfig[effectId];
    if (!config?.settings) return {};

    const settings: Record<string, number> = {};
    for (const [key, setting] of Object.entries(config.settings)) {
      const s = setting as { id?: string; defaultValue?: number };
      // config.settings is an array; use the setting's own id + defaultValue.
      settings[s.id ?? key] = s.defaultValue ?? 0;
    }
    return settings;
  }

  private evictOldEntries(): void {
    if (this.cache.size <= this.maxCacheSize) return;

    // Sort by timestamp and remove oldest
    const entries = Array.from(this.cache.entries());
    entries.sort((a, b) => a[1].timestamp - b[1].timestamp);

    const toRemove = entries.slice(0, entries.length - this.maxCacheSize);
    toRemove.forEach(([key]) => this.cache.delete(key));
  }

  clearCache(): void {
    this.source = null;
    this.cache = new Map();
  }

  // Pregenerate previews for common effects
  async pregenerateCommonPreviews(imageUrl: string): Promise<void> {
    const commonEffects = [
      'brightness',
      'contrast',
      'saturation',
      'blur',
      'vintage',
      'sepia',
      'blackWhite',
      'sharpen',
    ];

    const promises = commonEffects.map(effectId =>
      this.generatePreview(imageUrl, effectId).catch(err =>
        console.warn(`Failed to pregenerate preview for ${effectId}:`, err)
      )
    );

    await Promise.all(promises);
  }
}

// Singleton instance
let previewCache: EffectPreviewCache | null = null;

export function getEffectPreviewCache(): EffectPreviewCache {
  if (!previewCache) {
    previewCache = new EffectPreviewCache();
  }
  return previewCache;
}

export function clearEffectPreviewCache(): void {
  if (previewCache) {
    previewCache.clearCache();
  }
}
