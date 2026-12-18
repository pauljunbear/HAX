import type {
  WorkerMessage,
  WorkerResponse,
  EffectParams,
  FrameGenerationParams,
  OffscreenRenderParams,
} from '../../worker/effectsWorker';

type WorkerTaskPayload = EffectParams | FrameGenerationParams | OffscreenRenderParams;

interface WorkerTaskResult {
  imageData: ImageData;
  frameIndex?: number;
}

type WorkerResponsePayload = WorkerResponse['payload'];

export interface WorkerTask {
  id: string;
  type: 'APPLY_EFFECT' | 'GENERATE_FRAME' | 'OFFSCREEN_RENDER';
  payload: WorkerTaskPayload;
  resolve: (result: WorkerTaskResult) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: number) => void;
}

export interface WorkerInstance {
  worker: Worker;
  busy: boolean;
  taskId?: string;
  id: string;
}

export class WorkerManager {
  private workers: WorkerInstance[] = [];
  private taskQueue: WorkerTask[] = [];
  private activeTasks = new Map<string, WorkerTask>();
  private maxWorkers: number;
  private workerCreated: number = 0;
  private idleInterval: NodeJS.Timeout | null = null;
  private lastActivityTime = Date.now();
  private nextTaskId = 1;

  constructor(
    maxWorkers = typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4
  ) {
    this.maxWorkers = Math.max(1, Math.min(Math.floor(maxWorkers) || 1, 8)); // Cap at 8 workers
  }

  /**
   * Initialize the worker pool with pre-warming
   */
  async initialize(): Promise<void> {
    const previousCount = this.workers.length;
    try {
      while (this.workers.length < Math.min(2, this.maxWorkers)) this.createWorker();
      if (!this.idleInterval) this.scheduleIdleCleanup();
    } catch (error) {
      // A browser may allow the first worker and deny the next. Preserve jobs
      // that were already running before this initialization attempt.
      for (const entry of this.workers.splice(previousCount)) entry.worker.terminate();
      throw error;
    }
  }

  private scheduleIdleCleanup(): void {
    this.idleInterval = setInterval(() => {
      if (Date.now() - this.lastActivityTime <= 60000) return;
      while (this.workers.length > 2) {
        const idle = this.getAvailableWorker();
        if (!idle) break;
        this.removeWorker(idle.id);
      }
    }, 30000);
  }

  /**
   * Remove a specific worker
   */
  private removeWorker(workerId: string): void {
    const index = this.workers.findIndex(w => w.id === workerId);
    if (index !== -1) {
      const worker = this.workers[index];
      worker.worker.terminate();
      this.workers.splice(index, 1);
    }
  }

  /**
   * Warm up workers with a test operation
   */
  async warmupWorkers(): Promise<void> {
    const idle = this.workers.filter(worker => !worker.busy);
    if (!idle.length) return;
    const sample = new ImageData(4, 4);
    await Promise.all(idle.map(() => this.applyEffect('blur', { intensity: 1 }, sample)));
  }

  /**
   * Create a new worker instance
   */
  private createWorker(): WorkerInstance {
    const worker = new Worker('/effectsWorker.js');
    const id = `worker-${this.workerCreated++}`;
    const instance = { worker, busy: false, id };
    worker.onmessage = (event: MessageEvent<WorkerResponse>) =>
      this.handleWorkerMessage(id, event.data);
    worker.onerror = event =>
      this.handleWorkerError(id, new Error(event.message || 'Worker error'));
    worker.onmessageerror = () =>
      this.handleWorkerError(id, new Error('Worker response could not be decoded'));
    this.workers.push(instance);
    return instance;
  }

  /**
   * Handle worker messages
   */
  private handleWorkerMessage(workerId: string, response: WorkerResponse): void {
    const owner = this.workers.find(worker => worker.id === workerId);
    if (owner?.taskId !== response.id) return;
    const task = this.activeTasks.get(response.id);
    if (!task) return;

    switch (response.type) {
      case 'PROGRESS':
        if (task.onProgress && WorkerManager.isProgressPayload(response.payload)) {
          task.onProgress(response.payload.progress);
        }
        break;

      case 'SUCCESS':
        this.activeTasks.delete(response.id);
        this.markWorkerAvailable(workerId);
        if (WorkerManager.isSuccessPayload(response.payload)) {
          task.resolve(response.payload);
        } else {
          task.reject(new Error('Worker returned success without payload'));
        }
        this.processQueue();
        break;

      case 'ERROR':
        this.activeTasks.delete(response.id);
        this.markWorkerAvailable(workerId);
        task.reject(new Error(response.error || 'Worker error'));
        this.processQueue();
        break;
    }
  }

  /**
   * Handle worker errors
   */
  private handleWorkerError(workerId: string, error: Error): void {
    const worker = this.workers.find(w => w.id === workerId);
    if (!worker) return;
    if (worker.taskId) {
      this.activeTasks.get(worker.taskId)?.reject(error);
      this.activeTasks.delete(worker.taskId);
    }
    this.removeWorker(workerId);
    this.processQueue();
  }

  /**
   * Mark worker as available
   */
  private markWorkerAvailable(workerId: string): void {
    const worker = this.workers.find(w => w.id === workerId);
    if (worker) {
      worker.busy = false;
      worker.taskId = undefined;
    }
  }

  private static isProgressPayload(
    payload: WorkerResponsePayload
  ): payload is { progress: number } {
    return Boolean(payload && typeof payload === 'object' && 'progress' in payload);
  }

  private static isSuccessPayload(payload: WorkerResponsePayload): payload is WorkerTaskResult {
    return Boolean(payload && typeof payload === 'object' && 'imageData' in payload);
  }

  /**
   * Get an available worker
   */
  private getAvailableWorker(): WorkerInstance | null {
    return this.workers.find(w => !w.busy) || null;
  }

  /**
   * Process the task queue
   */
  private processQueue(): void {
    this.lastActivityTime = Date.now();
    while (this.taskQueue.length) {
      let worker = this.getAvailableWorker();
      if (!worker && this.workers.length >= this.maxWorkers) return;
      const task = this.taskQueue.shift()!;
      try {
        worker ??= this.createWorker();
        worker.busy = true;
        worker.taskId = task.id;
        this.activeTasks.set(task.id, task);
        const message: WorkerMessage = { id: task.id, type: task.type, payload: task.payload };
        worker.worker.postMessage(message);
      } catch (error) {
        this.activeTasks.delete(task.id);
        if (worker) this.markWorkerAvailable(worker.id);
        task.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  /**
   * Apply effect using worker
   */
  async applyEffect(
    effectId: string,
    settings: Record<string, number>,
    imageData: ImageData,
    onProgress?: (progress: number) => void
  ): Promise<ImageData> {
    const taskId = `effect-${this.nextTaskId++}`;
    return new Promise<ImageData>((resolve, reject) => {
      const task: WorkerTask = {
        id: taskId,
        type: 'APPLY_EFFECT',
        payload: {
          effectId,
          settings,
          imageData,
          width: imageData.width,
          height: imageData.height,
        },
        resolve: result => resolve(result.imageData),
        reject,
        onProgress,
      };
      // Each call owns a promise. Even repeated effect IDs must settle.
      this.taskQueue.push(task);
      this.processQueue();
    });
  }

  /**
   * Generate frame using worker
   */
  async generateFrame(
    imageData: ImageData,
    effectId: string,
    settings: Record<string, number>,
    frameIndex: number,
    totalFrames: number
  ): Promise<{ imageData: ImageData; frameIndex: number }> {
    const taskId = `frame-${this.nextTaskId++}`;

    return new Promise<{ imageData: ImageData; frameIndex: number }>((resolve, reject) => {
      const task: WorkerTask = {
        id: taskId,
        type: 'GENERATE_FRAME',
        payload: {
          imageData,
          effectId,
          settings,
          frameIndex,
          totalFrames,
          width: imageData.width,
          height: imageData.height,
        },
        resolve: result => {
          resolve({
            imageData: result.imageData,
            frameIndex: result.frameIndex ?? frameIndex,
          });
        },
        reject,
      };

      this.taskQueue.push(task);
      this.processQueue();
    });
  }

  /**
   * Process multiple frames in parallel
   */
  async generateFrames(
    imageData: ImageData,
    effectId: string,
    settings: Record<string, number>,
    totalFrames: number,
    onProgress?: (progress: number) => void
  ): Promise<ImageData[]> {
    const frames: ImageData[] = new Array(totalFrames);
    let completed = 0;

    const promises = Array.from({ length: totalFrames }, (_, index) =>
      this.generateFrame(imageData, effectId, settings, index, totalFrames).then(result => {
        frames[result.frameIndex] = result.imageData;
        completed++;
        if (onProgress) {
          onProgress(completed / totalFrames);
        }
        return result;
      })
    );

    await Promise.all(promises);
    return frames;
  }

  /**
   * Process multiple operations using OffscreenCanvas optimization
   */
  async processWithOffscreenCanvas(
    imageData: ImageData,
    operations: Array<{ effectId: string; settings: Record<string, number> }>,
    onProgress?: (progress: number) => void
  ): Promise<ImageData> {
    const taskId = `offscreen-${this.nextTaskId++}`;

    return new Promise<ImageData>((resolve, reject) => {
      const task: WorkerTask = {
        id: taskId,
        type: 'OFFSCREEN_RENDER',
        payload: {
          imageData,
          operations,
          width: imageData.width,
          height: imageData.height,
        },
        resolve: result => resolve(result.imageData),
        reject,
        onProgress,
      };

      this.taskQueue.push(task);
      this.processQueue();
    });
  }

  /**
   * Get worker pool status
   */
  getStatus(): {
    totalWorkers: number;
    busyWorkers: number;
    queueSize: number;
    activeTasks: number;
    idleTime: number;
    maxWorkers: number;
    isWarmedUp: boolean;
  } {
    const busyWorkers = this.workers.filter(w => w.busy).length;
    const now = Date.now();

    return {
      totalWorkers: this.workers.length,
      busyWorkers,
      queueSize: this.taskQueue.length,
      activeTasks: this.activeTasks.size,
      idleTime: now - this.lastActivityTime,
      maxWorkers: this.maxWorkers,
      isWarmedUp: this.workers.length >= Math.min(2, this.maxWorkers),
    };
  }

  /**
   * Cleanup and terminate all workers
   */
  async cleanup(): Promise<void> {
    // Stop idle cleanup
    if (this.idleInterval) {
      clearInterval(this.idleInterval);
      this.idleInterval = null;
    }

    // Cancel all pending tasks
    for (const task of this.taskQueue) {
      task.reject(new Error('Worker manager shutting down'));
    }
    this.taskQueue.length = 0;

    // Cancel all active tasks
    for (const task of this.activeTasks.values()) {
      task.reject(new Error('Worker manager shutting down'));
    }
    this.activeTasks.clear();

    // Terminate all workers
    for (const workerInstance of this.workers) {
      workerInstance.worker.terminate();
    }

    this.workers.length = 0;
  }
}

// Share startup as well as the ready pool. Failed startup must be retryable.
let sharedPool: Promise<WorkerManager> | null = null;

export function getWorkerManager(): Promise<WorkerManager> {
  if (sharedPool) return sharedPool;
  const manager = new WorkerManager();
  const pending = manager.initialize().then(() => manager);
  sharedPool = pending;
  pending.catch(() => {
    if (sharedPool === pending) sharedPool = null;
  });
  return pending;
}

export async function cleanupWorkerManager(): Promise<void> {
  const previous = sharedPool;
  sharedPool = null;
  if (!previous) return;
  // Failed initialization already released its workers.
  const manager = await previous.catch(() => null);
  await manager?.cleanup();
}
