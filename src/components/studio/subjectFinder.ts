import { parseSubject } from '@/lib/subject';
import { raster } from './surface';

export function canFindSubjects() {
  const { hostname, protocol } = window.location;
  return protocol === 'http:' && (hostname === '127.0.0.1' || hostname === 'localhost');
}

export function subjectPreview(image: HTMLImageElement) {
  return raster(image, 1008);
}

export async function findSubject(
  { width, height, data }: ImageData,
  label: string,
  signal: AbortSignal
) {
  if (!canFindSubjects()) throw new Error('Open the local Studio to find subjects.');
  signal.throwIfAborted();
  const response = await fetch(new URL('/api/local-subject', window.location.origin), {
    mode: 'same-origin',
    method: 'POST',
    cache: 'no-store',
    signal,
    redirect: 'error',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-imHAX-subject': encodeURIComponent(JSON.stringify({ label, width, height })),
    },
    body: new Uint8Array(data),
  });
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error('Open the local Studio review server to find subjects.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not select this subject.');
  if (result.empty) return;
  const subject = parseSubject(result);
  if (subject.label !== label.trim()) throw new Error('The selection belongs to another subject.');
  return { ...subject, label };
}
