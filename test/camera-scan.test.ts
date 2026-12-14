import { describe, expect, it, vi } from 'vitest';
import {
  CAMERA_FORMATS,
  CAMERA_LOOK_EVERY_MS,
  CAMERA_SAME_CODE_AFTER_MS,
  CAMERA_VIDEO,
  CAMERA_WORDS,
  cameraBeep,
  cameraProblem,
  cameraRepeatGuard,
  nativeFrameReader,
  startCameraScan,
  zxingFrameReader,
  type BarcodeDetectorClass,
  type CameraScanState,
  type ZxingLike,
} from '../src/camera-scan.js';
import { code128Modules } from '../src/code128.js';

/**
 * X-20: the camera scanner's engine, with a stand-in camera (and the real ZXing for the decoding
 * itself). The website's staff scanner is the model: rear camera at 1280×720, the browser's own
 * reader first, a look every 180 ms, the same code again only after 2.5 s, plain words when the
 * camera can't open.
 */

type Fake = { tracks: { stop: ReturnType<typeof vi.fn>; applyConstraints: ReturnType<typeof vi.fn>; getCapabilities: () => object }[] };

function fakeVideo(over: Partial<Record<string, unknown>> = {}) {
  return {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 120,
    muted: false,
    srcObject: null as unknown,
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    },
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
    ...over,
  };
}

function fakeStream(torch = true): MediaStream & Fake {
  const track = { stop: vi.fn(), applyConstraints: vi.fn(async () => undefined), getCapabilities: () => (torch ? { torch: true } : {}) };
  return { tracks: [track], getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream & Fake;
}

/** A stand-in BarcodeDetector that "sees" the codes queued for it, one per look. */
function fakeDetector(queue: string[], supported: string[] = [...CAMERA_FORMATS]) {
  const made: { formats: string[] }[] = [];
  class Detector {
    static getSupportedFormats = async () => supported;
    constructor(options?: { formats: string[] }) {
      made.push(options ?? { formats: [] });
    }
    async detect() {
      const code = queue.shift();
      return code === undefined ? [] : [{ rawValue: code, format: 'ean_13' }];
    }
  }
  return { Detector: Detector as unknown as BarcodeDetectorClass, made };
}

/** Runs the session's timers by hand: each look schedules the next one. */
function timers() {
  const pending: { fn: () => void; ms: number }[] = [];
  return {
    pending,
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      pending.push(t);
      return t;
    },
    clearTimer: (h: unknown) => {
      const i = pending.indexOf(h as { fn: () => void; ms: number });
      if (i >= 0) pending.splice(i, 1);
    },
    async next() {
      const t = pending.shift();
      t?.fn();
      await flush();
      return t;
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function session(opts: { getUserMedia?: () => Promise<MediaStream>; Detector?: BarcodeDetectorClass | null; loadZxing?: () => Promise<ZxingLike>; now?: () => number; noMedia?: boolean; video?: ReturnType<typeof fakeVideo> }) {
  const video = opts.video ?? fakeVideo();
  const states: CameraScanState[] = [];
  const codes: string[] = [];
  const t = timers();
  const getUserMedia = vi.fn(opts.getUserMedia ?? (async () => fakeStream()));
  const loadZxing = vi.fn(opts.loadZxing ?? (async () => Promise.reject(new Error('not in this test'))));
  const s = startCameraScan(
    video as unknown as HTMLVideoElement,
    { onCode: (c) => codes.push(c.code), onState: (st) => states.push(st) },
    {
      mediaDevices: opts.noMedia ? null : { getUserMedia },
      BarcodeDetector: opts.Detector ?? null,
      loadZxing,
      makeCanvas: () => ({}) as HTMLCanvasElement,
      now: opts.now ?? (() => 0),
      setTimer: t.setTimer,
      clearTimer: t.clearTimer,
    },
  );
  return { s, video, states, codes, t, getUserMedia, loadZxing };
}

describe('the camera scanner engine (X-20)', () => {
  it('opens the rear camera at 1280×720, without sound', () => {
    expect(CAMERA_VIDEO).toEqual({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    expect(CAMERA_LOOK_EVERY_MS).toBe(180);
    expect(CAMERA_SAME_CODE_AFTER_MS).toBe(2500);
  });

  it('says what went wrong in plain words, always offering to type the code instead', () => {
    expect(cameraProblem({ name: 'NotAllowedError' })).toBe('blocked');
    expect(cameraProblem({ name: 'SecurityError' })).toBe('blocked');
    expect(cameraProblem({ name: 'NotFoundError' })).toBe('missing');
    expect(cameraProblem({ name: 'OverconstrainedError' })).toBe('missing');
    expect(cameraProblem({ name: 'NotReadableError' })).toBe('busy');
    expect(cameraProblem(new Error('odd'))).toBe('missing');
    expect(cameraProblem(undefined)).toBe('missing');
    for (const text of Object.values(CAMERA_WORDS.problems)) expect(text).toMatch(/type the code instead\.$/i);
  });

  it('takes a code once while it stays in view, again after 2.5 s, and a different code at once', () => {
    let now = 0;
    const take = cameraRepeatGuard(2500, () => now);
    expect(take(' 012345678905 ')).toBe('012345678905');
    now = 2499;
    expect(take('012345678905')).toBeNull();
    now = 2500;
    expect(take('012345678905')).toBe('012345678905');
    now = 2600;
    expect(take('SKU-1')).toBe('SKU-1');
    expect(take('012345678905')).toBe('012345678905');
    expect(take('   ')).toBeNull();
    expect(take('x'.repeat(201))).toBeNull();
  });

  it("uses the browser's own reader for the formats it has, and none when it has none of ours", async () => {
    const some = fakeDetector([], ['qr_code', 'ean_13', 'aztec']);
    expect(await nativeFrameReader(some.Detector)).not.toBeNull();
    expect(some.made).toEqual([{ formats: ['ean_13', 'qr_code'] }]);
    expect(await nativeFrameReader(fakeDetector([], ['aztec']).Detector)).toBeNull();
    expect(await nativeFrameReader(null)).toBeNull();
    const broken = class {
      constructor() {
        throw new Error('no');
      }
    } as unknown as BarcodeDetectorClass;
    expect(await nativeFrameReader(broken)).toBeNull();
    // Not ready yet: nothing is read.
    const read = await nativeFrameReader(fakeDetector(['123']).Detector);
    expect(await read!(fakeVideo({ readyState: 1 }) as unknown as HTMLVideoElement)).toBeNull();
    expect(await read!(fakeVideo() as unknown as HTMLVideoElement)).toEqual({ code: '123', format: 'ean_13' });
  });

  it('scans with the native reader every 180 ms, takes each code once, and stops the camera', async () => {
    let now = 0;
    const queue = ['111', '111', '111', '222'];
    const { s, video, states, codes, t, getUserMedia, loadZxing } = session({ Detector: fakeDetector(queue).Detector, now: () => now });
    await flush();
    expect(getUserMedia).toHaveBeenCalledWith(CAMERA_VIDEO);
    expect(video.muted).toBe(true);
    expect(video.attrs.playsinline).toBe('');
    expect(video.srcObject).not.toBeNull();
    expect(states.at(-1)).toEqual({ kind: 'scanning', torch: true, engine: 'native' });
    expect(loadZxing).not.toHaveBeenCalled();
    expect(codes).toEqual(['111']);
    expect(t.pending.map((p) => p.ms)).toEqual([180]);
    await t.next(); // the same code, still in view
    now = 2500;
    await t.next(); // the same code after 2.5 s
    await t.next(); // another code
    expect(codes).toEqual(['111', '111', '222']);
    const stream = video.srcObject as Fake;
    s.stop();
    expect(stream.tracks[0]!.stop).toHaveBeenCalled();
    expect(video.srcObject).toBeNull();
    expect(video.pause).toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ kind: 'stopped' });
    expect(t.pending).toEqual([]);
    s.stop(); // twice is fine
    expect(states.filter((x) => x.kind === 'stopped')).toHaveLength(1);
  });

  it("falls back to ZXing where the browser has no reader, and says so when it can't load", async () => {
    const { states, loadZxing, video } = session({ Detector: null });
    await flush();
    expect(loadZxing).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({ kind: 'problem', problem: 'reader', text: CAMERA_WORDS.problems.reader });
    expect(((video.srcObject as Fake).tracks[0]!.stop as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it('a blocked, missing or busy camera ends in its words, with nothing left running', async () => {
    for (const [name, problem] of [
      ['NotAllowedError', 'blocked'],
      ['NotFoundError', 'missing'],
      ['NotReadableError', 'busy'],
    ] as const) {
      const { states, t } = session({ getUserMedia: () => Promise.reject(Object.assign(new Error(name), { name })) });
      await flush();
      expect(states).toEqual([{ kind: 'starting' }, { kind: 'problem', problem, text: CAMERA_WORDS.problems[problem] }]);
      expect(t.pending).toEqual([]);
    }
    const none = session({ noMedia: true });
    await flush();
    expect(none.states.at(-1)).toMatchObject({ kind: 'problem', problem: 'missing' });
  });

  it('closed while the camera was still opening: the camera is let go of when it arrives', async () => {
    let arrive!: (s: MediaStream) => void;
    const stream = fakeStream();
    const { s, states } = session({ getUserMedia: () => new Promise<MediaStream>((r) => (arrive = r)), Detector: fakeDetector(['1']).Detector });
    s.stop();
    arrive(stream);
    await flush();
    expect(stream.tracks[0]!.stop).toHaveBeenCalled();
    expect(states.map((x) => x.kind)).toEqual(['starting', 'stopped']);
  });

  it('the light: offered only when the camera has one, and switched with the track', async () => {
    const stream = fakeStream(true);
    const lit = session({ getUserMedia: async () => stream, Detector: fakeDetector([]).Detector });
    await flush();
    expect(lit.states.at(-1)).toMatchObject({ torch: true });
    expect(await lit.s.setTorch(true)).toBe(true);
    expect(stream.tracks[0]!.applyConstraints).toHaveBeenCalledWith({ advanced: [{ torch: true }] });
    stream.tracks[0]!.applyConstraints.mockRejectedValueOnce(new Error('no'));
    expect(await lit.s.setTorch(false)).toBe(false);
    lit.s.stop();
    expect(await lit.s.setTorch(true)).toBe(false);
    const dark = session({ getUserMedia: async () => fakeStream(false), Detector: fakeDetector([]).Detector });
    await flush();
    expect(dark.states.at(-1)).toMatchObject({ torch: false });
  });

  it('beeps at 1200 Hz for 120 ms and buzzes 60 ms, and stays quiet where it cannot', () => {
    const osc = { frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
    const gain = { gain: { value: 0 }, connect: vi.fn() };
    const audio = { state: 'suspended', resume: vi.fn(async () => undefined), currentTime: 10, destination: {}, createOscillator: () => osc, createGain: () => gain };
    const vibrate = vi.fn();
    cameraBeep(audio, vibrate);
    expect(audio.resume).toHaveBeenCalled();
    expect(osc.frequency.value).toBe(1200);
    expect(gain.gain.value).toBe(0.25);
    expect(osc.stop).toHaveBeenCalledWith(10.12);
    expect(vibrate).toHaveBeenCalledWith(60);
    expect(() => cameraBeep(null, null)).not.toThrow();
    expect(() => cameraBeep({ ...audio, createOscillator: () => { throw new Error('x'); } }, () => { throw new Error('y'); })).not.toThrow();
  });
});

/** Our own Code 128 label (and a vendor's EAN-13), as the camera would see it, read by the real ZXing. */
describe('ZXing reading a frame (X-20)', () => {
  async function realZxing() {
    const m = (await import('@zxing/library')) as unknown as { default?: unknown };
    return (m.default ?? m) as ZxingLike & {
      RGBLuminanceSource: new (luminances: Uint8ClampedArray, width: number, height: number) => unknown;
    };
  }

  /** A canvas stand-in: drawImage copies the "video's" grey pixels; the luminance source reads them (light and dark swapped when asked). */
  function frameKit(Z: Awaited<ReturnType<typeof realZxing>>) {
    const canvas = { width: 0, height: 0, grey: new Uint8ClampedArray(0), getContext: () => ctx } as unknown as HTMLCanvasElement & { grey: Uint8ClampedArray };
    const ctx = {
      drawImage(video: { grey: Uint8ClampedArray }) {
        canvas.grey = video.grey;
      },
    };
    class FromCanvas {
      constructor(c: HTMLCanvasElement & { grey: Uint8ClampedArray }, swapped?: boolean) {
        const g = swapped ? c.grey.map((v) => 255 - v) : c.grey;
        return new Z.RGBLuminanceSource(g, c.width, c.height) as object;
      }
    }
    return { canvas, Zc: { ...Z, HTMLCanvasElementLuminanceSource: FromCanvas as unknown as ZxingLike['HTMLCanvasElementLuminanceSource'] } };
  }

  /** Grey pixels for bar widths (bar, space, bar…), each module `m` pixels wide, with quiet zones. */
  function barcodeFrame(modules: number[], m = 3, height = 60) {
    const quiet = 12 * m;
    const width = quiet * 2 + modules.reduce((a, b) => a + b, 0) * m;
    const row = new Uint8ClampedArray(width).fill(255);
    let x = quiet;
    modules.forEach((w, i) => {
      if (i % 2 === 0) row.fill(0, x, x + w * m);
      x += w * m;
    });
    const grey = new Uint8ClampedArray(width * height);
    for (let y = 0; y < height; y++) grey.set(row, y * width);
    return { readyState: 4, videoWidth: width, videoHeight: height, grey };
  }

  it('reads a Code 128 label printed by our own encoder', async () => {
    const Z = await realZxing();
    const { canvas, Zc } = frameKit(Z);
    const read = zxingFrameReader(Zc, canvas);
    const video = barcodeFrame(code128Modules('MS-001234'));
    expect(await read(video as unknown as HTMLVideoElement)).toEqual({ code: 'MS-001234', format: 'code_128' });
    // Light and dark swapped (a white-on-black label) still reads, through the second try.
    const swapped = { ...video, grey: video.grey.map((v) => 255 - v) };
    expect(await read(swapped as unknown as HTMLVideoElement)).toEqual({ code: 'MS-001234', format: 'code_128' });
  });

  it("reads a vendor's EAN-13, and finds nothing in a blank frame or before the video has a picture", async () => {
    const Z = await realZxing();
    const { canvas, Zc } = frameKit(Z);
    const read = zxingFrameReader(Zc, canvas);
    const modules = ean13Modules('4006381333931');
    expect(await read(barcodeFrame(modules) as unknown as HTMLVideoElement)).toEqual({ code: '4006381333931', format: 'ean_13' });
    expect(await read(barcodeFrame([]) as unknown as HTMLVideoElement)).toBeNull();
    expect(await read({ ...barcodeFrame(code128Modules('X')), readyState: 1 } as unknown as HTMLVideoElement)).toBeNull();
  });

  it('the real ZXing module fits what the apps pass in', async () => {
    // A type check as much as a test: the apps write exactly this, with no cast.
    const asTheAppsLoadIt: () => Promise<ZxingLike> = () => import('@zxing/library');
    expect(typeof asTheAppsLoadIt).toBe('function');
    const load: () => Promise<ZxingLike> = async () => realZxing();
    const Z = await load();
    for (const f of ['UPC_A', 'UPC_E', 'EAN_13', 'EAN_8', 'CODE_128', 'CODE_39', 'ITF', 'QR_CODE'] as const) expect(typeof Z.BarcodeFormat[f]).toBe('number');
  });
});

/** EAN-13 bar widths for 13 digits, from the standard's tables (independent of ZXing). */
function ean13Modules(digits: string): number[] {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
  const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
  const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const d = [...digits].map(Number);
  const parity = PARITY[d[0]!]!;
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? L : G)[d[i]!]!;
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]!]!;
  bits += '101';
  const widths: number[] = [];
  let n = 1;
  for (let i = 1; i <= bits.length; i++) {
    if (i < bits.length && bits[i] === bits[i - 1]) n++;
    else {
      widths.push(n);
      n = 1;
    }
  }
  return widths;
}
