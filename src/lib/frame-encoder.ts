// Turns the composed canvas into something the server can store. H.264 made by the
// browser is by far the fastest: the picture stays on the graphics card and about 15 KB
// per frame are sent. Without such an encoder every frame is sent as a JPEG.

export interface FrameSink {
  /** Takes the picture that is on the canvas now. Waits while too much is on its way. */
  add: (canvas: HTMLCanvasElement, frame: number) => Promise<void>;
  /** Sends the rest. */
  finish: () => Promise<void>;
  close: () => void;
}

type Send = (data: Blob, frames: number) => Promise<unknown>;

const SEND_BYTES = 1024 * 1024;
const MAX_WAITING_BYTES = 8 * 1024 * 1024;
const MAX_ENCODING = 6;
const MAX_JPEGS = 4;
const JPEG_WORKERS = 3;
const KEY_EVERY_SEC = 2;

/** Sends one piece after the other, and remembers the first failure. */
function createQueue(send: Send) {
  let tail = Promise.resolve();
  let error: unknown = null;
  const queue = {
    count: 0,
    bytes: 0,
    push(data: Blob, frames: number) {
      queue.count += 1;
      queue.bytes += data.size;
      tail = tail
        .then(() => (error ? undefined : send(data, frames)))
        .then(() => {}, e => { error ??= e; })
        .then(() => { queue.count -= 1; queue.bytes -= data.size; });
    },
    fail(e: unknown) { error ??= e; },
    check() { if (error) throw error; },
    settled: () => tail,
  };
  return queue;
}

export async function h264Config(width: number, height: number, fps: number, bitrate: number): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const hardwareAcceleration of ['prefer-hardware', 'prefer-software'] as const) {
    const config: VideoEncoderConfig = {
      codec: 'avc1.64002a', width, height, framerate: fps, bitrate,
      bitrateMode: 'variable', latencyMode: 'quality', hardwareAcceleration, avc: { format: 'annexb' },
    };
    if (await VideoEncoder.isConfigSupported(config).then(r => r.supported, () => false)) return config;
  }
  return null;
}

export function createH264Sink(config: VideoEncoderConfig, fps: number, send: Send): FrameSink {
  const queue = createQueue(send);
  let parts: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  const flush = () => {
    if (!parts.length) return;
    queue.push(new Blob(parts), parts.length);
    parts = [];
    bytes = 0;
  };
  const encoder = new VideoEncoder({
    output: chunk => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      parts.push(data);
      bytes += data.length;
      if (bytes >= SEND_BYTES) flush();
    },
    error: e => queue.fail(e),
  });
  encoder.configure(config);

  return {
    async add(canvas, frame) {
      queue.check();
      const picture = new VideoFrame(canvas, { timestamp: Math.round((frame * 1e6) / fps), duration: Math.round(1e6 / fps) });
      try {
        encoder.encode(picture, { keyFrame: frame % Math.round(fps * KEY_EVERY_SEC) === 0 });
      } finally {
        picture.close();
      }
      while (encoder.state === 'configured' && encoder.encodeQueueSize > MAX_ENCODING) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 200);
          encoder.addEventListener('dequeue', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
      if (queue.bytes > MAX_WAITING_BYTES) await queue.settled();
      queue.check();
    },
    async finish() {
      await encoder.flush();
      flush();
      await queue.settled();
      queue.check();
    },
    close() {
      if (encoder.state !== 'closed') encoder.close();
      parts = [];
    },
  };
}

// canvas.toBlob waits for an idle moment of the page, up to a second per frame when the
// window is in the background. A worker encodes at once, and several do so side by side.
const JPEG_WORKER = `onmessage = async ({ data: picture }) => {
  try {
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    canvas.getContext('2d').drawImage(picture, 0, 0);
    picture.close();
    postMessage({ blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.94 }) });
  } catch (e) { postMessage({ error: String(e) }); }
};`;

export function createJpegSink(send: Send): FrameSink {
  const queue = createQueue(send);
  const url = URL.createObjectURL(new Blob([JPEG_WORKER], { type: 'text/javascript' }));
  const workers = Array.from({ length: JPEG_WORKERS }, () => ({ worker: new Worker(url), job: Promise.resolve() }));
  let last = Promise.resolve();

  const encode = (worker: Worker, picture: ImageBitmap) => new Promise<Blob>((resolve, reject) => {
    worker.onmessage = ({ data }) => (data.blob ? resolve(data.blob) : reject(new Error(`帧编码失败：${data.error}`)));
    worker.onerror = () => reject(new Error('帧编码失败'));
    worker.postMessage(picture, [picture]);
  });

  return {
    async add(canvas, frame) {
      const slot = workers[frame % workers.length];
      await slot.job;
      if (queue.count > MAX_JPEGS) await queue.settled();
      queue.check();
      const encoded = encode(slot.worker, await createImageBitmap(canvas));
      slot.job = encoded.then(() => {}, () => {});
      // Workers may finish in another order than the frames have.
      const before = last;
      last = before.then(() => encoded).then(blob => queue.push(blob, 1), e => queue.fail(e));
    },
    async finish() {
      await last;
      await queue.settled();
      queue.check();
    },
    close() {
      for (const { worker } of workers) worker.terminate();
      URL.revokeObjectURL(url);
    },
  };
}
