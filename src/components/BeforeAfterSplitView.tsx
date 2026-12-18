'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import Image from 'next/image';

interface BeforeAfterSplitViewProps {
  // Back-compat props expected by tests
  beforeImage?: string | HTMLImageElement | null;
  afterImage?: string | HTMLCanvasElement | null;
  initialPosition?: number;
  onPositionChange?: (pos: number) => void;
  // Current props
  width?: number;
  height?: number;
  isActive?: boolean;
  onClose?: () => void;
}

function SplitImage({
  source,
  width,
  height,
  side,
  onRatio,
}: {
  source: BeforeAfterSplitViewProps['beforeImage' | 'afterImage'];
  width: number;
  height: number;
  side: 'Before' | 'After';
  onRatio?: (ratio: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!source || typeof source === 'string') return;
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);
  }, [source, width, height]);

  if (!source) return null;
  const testId = side.toLowerCase() + '-image';
  return typeof source === 'string' ? (
    <Image
      unoptimized
      fill
      src={source}
      alt={side}
      data-testid={testId}
      onLoad={({ currentTarget: photo }) => {
        if (photo.naturalWidth && photo.naturalHeight)
          onRatio?.(photo.naturalWidth / photo.naturalHeight);
      }}
    />
  ) : (
    <canvas
      ref={canvas}
      width={width}
      height={height}
      aria-label={side}
      data-testid={testId}
      className="absolute inset-0 h-full w-full"
    />
  );
}

export const BeforeAfterSplitView: React.FC<BeforeAfterSplitViewProps> = ({
  beforeImage,
  afterImage,
  initialPosition = 50,
  onPositionChange,
  width = 800,
  height = 600,
  isActive = true,
  onClose,
}) => {
  const [dividerPosition, setDividerPosition] = useState(initialPosition); // Percentage
  const [photoRatio, setPhotoRatio] = useState(width / height);
  const [isDragging, setIsDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const handleMouseDown = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    if (e.type === 'mousedown') e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleMouseMove = useCallback(
    (e: MouseEvent | TouchEvent) => {
      if (!isDragging || !containerRef.current) return;

      const rect = containerRef.current.getBoundingClientRect();
      let clientX: number;

      if ('touches' in e) {
        clientX = e.touches[0].clientX;
      } else {
        clientX = e.clientX;
      }

      const x = clientX - rect.left;
      const percentage = Math.max(0, Math.min(100, (x / rect.width) * 100));
      setDividerPosition(percentage);
      onPositionChange?.(percentage);
    },
    [isDragging, onPositionChange]
  );

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
    // Haptic feedback on touch devices
    if ('vibrate' in navigator) {
      try {
        navigator.vibrate(10);
      } catch {
        // Vibration not supported
      }
    }
  }, []);

  useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.addEventListener('touchmove', handleMouseMove);
      document.addEventListener('touchend', handleMouseUp);
      document.addEventListener('touchcancel', handleMouseUp);

      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        document.removeEventListener('touchmove', handleMouseMove);
        document.removeEventListener('touchend', handleMouseUp);
        document.removeEventListener('touchcancel', handleMouseUp);
      };
    }
  }, [isDragging, handleMouseMove, handleMouseUp]);

  // Keyboard controls
  useEffect(() => {
    if (!isActive) return;

    const handleKeyPress = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const delta = e.key === 'ArrowLeft' ? -5 : 5;
        const next = Math.max(0, Math.min(100, dividerPosition + delta));
        setDividerPosition(next);
        onPositionChange?.(next);
      } else if (e.key === 'Escape' && onClose) {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyPress);
    return () => window.removeEventListener('keydown', handleKeyPress);
  }, [isActive, onClose, onPositionChange, dividerPosition]);

  if (!isActive || !beforeImage || !afterImage) return null;
  const aspectRatio =
    typeof beforeImage !== 'string' && beforeImage.naturalHeight
      ? beforeImage.naturalWidth / beforeImage.naturalHeight
      : photoRatio;
  const maxWidth = Math.min(width, height * aspectRatio);

  return (
    <motion.div
      initial={false}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 bg-black/80 z-40 flex items-center justify-center"
      style={{ containerType: 'size' }}
      onClick={e => {
        if (e.target === e.currentTarget && onClose) {
          onClose();
        }
      }}
    >
      <div className="relative max-w-full max-h-full p-4">
        {/* Close button */}
        {onClose && (
          <button
            onClick={onClose}
            className="absolute top-0 right-0 -mt-10 text-white hover:text-gray-300 transition-colors z-50"
            aria-label="Close split view"
          >
            <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        )}

        {/* Labels */}
        <div className="absolute top-0 left-0 right-0 flex justify-between pl-4 pr-12 -mt-8 text-white text-sm font-medium">
          <span className="bg-black/50 px-3 py-1 rounded">Original</span>
          <span className="bg-black/50 px-3 py-1 rounded">Edited</span>
        </div>

        {/* Container */}
        <div
          ref={containerRef}
          className="relative overflow-hidden rounded-lg shadow-2xl cursor-ew-resize"
          style={{
            aspectRatio,
            width: `min(${maxWidth}px, 100cqw - 32px, (100cqh - 120px) * ${aspectRatio})`,
          }}
          data-testid="split-view-container"
        >
          {/* Before image */}
          <SplitImage
            side="Before"
            source={beforeImage}
            width={width}
            height={height}
            onRatio={setPhotoRatio}
          />

          {/* After image with clip */}
          <div
            className="absolute inset-0"
            style={{
              clipPath: `polygon(${dividerPosition}% 0, 100% 0, 100% 100%, ${dividerPosition}% 100%)`,
            }}
          >
            <SplitImage side="After" source={afterImage} width={width} height={height} />
          </div>

          {/* Divider line */}
          <div
            className="absolute top-0 bottom-0 w-1 bg-white shadow-lg cursor-ew-resize"
            style={{
              left: `${dividerPosition}%`,
              transform: 'translateX(-50%)',
              touchAction: 'none',
            }}
            tabIndex={0}
            role="slider"
            aria-label="Comparison divider"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={dividerPosition}
            onMouseDown={handleMouseDown}
            onTouchStart={handleMouseDown}
            data-testid="divider"
          >
            {/* Handle */}
            <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2">
              <div className="bg-white rounded-full p-2 shadow-lg">
                <svg
                  className="w-4 h-4 text-gray-800"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M8 9l4-4 4 4m0 6l-4 4-4-4"
                  />
                </svg>
              </div>
            </div>
          </div>
        </div>

        {/* Instructions */}
        <div className="absolute bottom-0 left-0 right-0 text-center text-white text-xs -mb-8">
          <span className="bg-black/50 px-3 py-1 rounded">Drag the divider or use arrow keys</span>
        </div>
      </div>
    </motion.div>
  );
};
