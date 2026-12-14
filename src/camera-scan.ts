/**
 * Camera barcode scanning (plan X-20, owner D90 and D94), for the back office and the register on
 * phones and tablets. Modelled on the website's staff scanner:
 * - the browser's own BarcodeDetector where it has one (Android Chrome, Zebra devices), otherwise
 *   ZXing (Apache-2.0), which each app bundles itself and loads only when a camera opens (no CDN);
 * - the rear camera at 1280×720, a look every 180 ms, and the same code again only after 2.5 s;
 * - a light (torch) when the camera has one, and a beep and a short buzz for each code;
 * - plain words when the camera is blocked, missing or busy, always with "type it instead".
 * This module is the engine and its words; each app draws the dialog around the video. A
 * keyboard-style scanner (USB, Zebra) types into the same box as before and never comes here.
 *
 * Imported from `@boutique/shared/camera-scan` (browser code: not in the main index).
 */

/** How often a frame is looked at. */
export const CAMERA_LOOK_EVERY_MS = 180;
/**
 * The same code is taken again only this long after it was last taken: two of the same item scanned
 * one after the other both count, and an item held in view counts again only after this long.
 */
export const CAMERA_SAME_CODE_AFTER_MS = 2500;
/** A code longer than this (a QR code holding a whole page) is ignored. */
export const CAMERA_CODE_MAX_LENGTH = 200;

/** The rear camera, at 1280×720 where it can. */
export const CAMERA_VIDEO: MediaStreamConstraints = {
  video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  audio: false,
};

/** The barcode kinds asked for, as BarcodeDetector names them. */
export const CAMERA_FORMATS = ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128', 'code_39', 'itf', 'qr_code'] as const;
export type CameraFormat = (typeof CAMERA_FORMATS)[number];

export type CameraProblem = 'blocked' | 'missing' | 'busy' | 'reader';

/** Every word the camera dialog shows, so both apps say the same. */
export const CAMERA_WORDS = {
  button: 'Scan with camera',
  title: 'Scan with camera',
  hint: 'Point the camera at a barcode.',
  starting: 'Opening the camera…',
  /** The light's button: its words stay the same, aria-pressed says whether it is on. */
  light: 'Light',
  close: 'Close',
  typeInstead: 'Type it instead',
  problems: {
    blocked: 'The camera is blocked for this site. Allow the camera in the browser settings, or type the code instead.',
    missing: "This device or browser can't open a camera here. Type the code instead.",
    busy: 'Another app is using the camera. Close it there and try again, or type the code instead.',
    reader: "The barcode reader couldn't load. Reload the page, or type the code instead.",
  } satisfies Record<CameraProblem, string>,
} as const;

/** What getUserMedia's error means for the person holding the device. */
export function cameraProblem(err: unknown): CameraProblem {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'blocked';
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'busy';
  return 'missing';
}

/** A code read from a frame. `format` is a CAMERA_FORMATS name ('' when the reader didn't say). */
export interface CameraCode {
  code: string;
  format: string;
}

/** Looks at one frame of the video: the code in it, or null. */
export type FrameReader = (video: HTMLVideoElement) => Promise<CameraCode | null> | CameraCode | null;

/**
 * True when `code` should be taken now: a new code, or the same one again after `afterMs`. A code
 * that is only spaces, or longer than CAMERA_CODE_MAX_LENGTH, never is.
 */
export function cameraRepeatGuard(afterMs = CAMERA_SAME_CODE_AFTER_MS, now: () => number = Date.now) {
  let last = '';
  let lastAt = 0;
  return (raw: string): string | null => {
    const code = raw.trim();
    if (!code || code.length > CAMERA_CODE_MAX_LENGTH) return null;
    const t = now();
    if (code === last && t - lastAt < afterMs) return null;
    last = code;
    lastAt = t;
    return code;
  };
}

// ---- The browser's own reader ----------------------------------------------------------------

export interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string; format: string }[]>;
}
export interface BarcodeDetectorClass {
  new (options?: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats?(): Promise<string[]>;
}

/** The browser's BarcodeDetector for our formats, or null (none, or none of our formats). */
export async function nativeFrameReader(Detector: BarcodeDetectorClass | undefined | null): Promise<FrameReader | null> {
  if (!Detector) return null;
  let formats: string[] = [...CAMERA_FORMATS];
  if (typeof Detector.getSupportedFormats === 'function') {
    try {
      const supported = await Detector.getSupportedFormats();
      formats = formats.filter((f) => supported.includes(f));
    } catch {
      return null;
    }
    if (!formats.length) return null;
  }
  let detector: BarcodeDetectorLike;
  try {
    detector = new Detector({ formats });
  } catch {
    return null;
  }
  return async (video) => {
    if (video.readyState < 2) return null;
    const found = await detector.detect(video);
    const first = found.find((f) => typeof f.rawValue === 'string' && f.rawValue.trim());
    return first ? { code: first.rawValue, format: String(first.format ?? '') } : null;
  };
}

// ---- ZXing, for browsers without one (iPhone and iPad, Firefox, Windows) ----------------------

/** The parts of `@zxing/library` used here (each app passes `() => import('@zxing/library')`). */
export interface ZxingLike {
  BarcodeFormat: { UPC_A: number; UPC_E: number; EAN_13: number; EAN_8: number; CODE_128: number; CODE_39: number; ITF: number; QR_CODE: number };
  DecodeHintType: { POSSIBLE_FORMATS: number; TRY_HARDER: number };
  MultiFormatReader: new () => {
    setHints(hints: Map<never, unknown> | null): void;
    decodeWithState(image: never): { getText(): string; getBarcodeFormat(): number };
  };
  HTMLCanvasElementLuminanceSource: new (canvas: HTMLCanvasElement, doAutoInvert?: boolean) => unknown;
  HybridBinarizer: new (source: never) => unknown;
  GlobalHistogramBinarizer: new (source: never) => unknown;
  BinaryBitmap: new (binarizer: never) => unknown;
}

/** ZXing's number for each of our formats, both ways. */
function zxingFormats(Z: ZxingLike): Map<number, CameraFormat> {
  const F = Z.BarcodeFormat;
  return new Map<number, CameraFormat>([
    [F.UPC_A, 'upc_a'],
    [F.UPC_E, 'upc_e'],
    [F.EAN_13, 'ean_13'],
    [F.EAN_8, 'ean_8'],
    [F.CODE_128, 'code_128'],
    [F.CODE_39, 'code_39'],
    [F.ITF, 'itf'],
    [F.QR_CODE, 'qr_code'],
  ]);
}

/**
 * ZXing reading the video through a canvas: each frame is tried as it is (HybridBinarizer), then
 * with light and dark swapped (GlobalHistogramBinarizer), as the website's scanner does.
 */
export function zxingFrameReader(Z: ZxingLike, canvas: HTMLCanvasElement): FrameReader {
  const names = zxingFormats(Z);
  const reader = new Z.MultiFormatReader();
  const hints = new Map<number, unknown>([
    [Z.DecodeHintType.POSSIBLE_FORMATS, [...names.keys()]],
    [Z.DecodeHintType.TRY_HARDER, true],
  ]);
  reader.setHints(hints as Map<never, unknown>);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return (video) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!ctx || !w || !h || video.readyState < 2) return null;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.drawImage(video, 0, 0, w, h);
    for (const swapped of [false, true]) {
      try {
        const source = new Z.HTMLCanvasElementLuminanceSource(canvas, swapped) as never;
        const binarizer = (swapped ? new Z.GlobalHistogramBinarizer(source) : new Z.HybridBinarizer(source)) as never;
        const result = reader.decodeWithState(new Z.BinaryBitmap(binarizer) as never);
        return { code: result.getText(), format: names.get(result.getBarcodeFormat()) ?? '' };
      } catch {
        // No code in this frame.
      }
    }
    return null;
  };
}

// ---- A camera session ------------------------------------------------------------------------

export type CameraScanState =
  | { kind: 'starting' }
  | { kind: 'scanning'; torch: boolean; engine: 'native' | 'zxing' }
  | { kind: 'problem'; problem: CameraProblem; text: string }
  | { kind: 'stopped' };

export interface CameraScanDeps {
  /** navigator.mediaDevices (missing on a page that isn't https, and in old browsers). */
  mediaDevices?: { getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream> } | null;
  /** window.BarcodeDetector, where the browser has one. */
  BarcodeDetector?: BarcodeDetectorClass | null;
  /** `() => import('@zxing/library')`: loaded only when the browser has no reader of its own. */
  loadZxing: () => Promise<ZxingLike>;
  /** A canvas for ZXing (document.createElement('canvas')). */
  makeCanvas: () => HTMLCanvasElement;
  /** For tests. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface CameraScanSession {
  /** Stops the camera (its light goes off with it). Safe to call more than once. */
  stop(): void;
  /** Turns the light on or off; false when the camera refused. */
  setTorch(on: boolean): Promise<boolean>;
}

/** Whether the camera's track can light a torch. */
function torchOf(track: MediaStreamTrack | null): boolean {
  try {
    const caps = track && typeof track.getCapabilities === 'function' ? (track.getCapabilities() as { torch?: unknown }) : null;
    return !!caps?.torch;
  } catch {
    return false;
  }
}

/**
 * Opens the rear camera into `video` and reads codes until stop(). `onCode` gets each code that
 * passes the repeat guard (trimmed); the app decides whether to stop after it (one code) or keep
 * going (a count, a sale). `onState` follows the session: starting, scanning (with whether there
 * is a light), a problem (with its words), stopped.
 */
export function startCameraScan(
  video: HTMLVideoElement,
  handlers: { onCode(code: CameraCode): void; onState(state: CameraScanState): void },
  deps: CameraScanDeps,
): CameraScanSession {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const fresh = cameraRepeatGuard(CAMERA_SAME_CODE_AFTER_MS, deps.now ?? Date.now);
  let stopped = false;
  let stream: MediaStream | null = null;
  let track: MediaStreamTrack | null = null;
  let timer: unknown = null;

  const stopTracks = (s: MediaStream | null) => {
    for (const t of s?.getTracks() ?? []) {
      try {
        t.stop();
      } catch {
        // already stopped
      }
    }
  };

  const fail = (problem: CameraProblem) => {
    if (stopped) return;
    stopTracks(stream);
    stream = null;
    track = null;
    handlers.onState({ kind: 'problem', problem, text: CAMERA_WORDS.problems[problem] });
  };

  const look = (read: FrameReader) => {
    if (stopped) return;
    Promise.resolve()
      .then(() => read(video))
      .then((hit) => {
        if (!hit || stopped) return;
        const code = fresh(hit.code);
        if (code) handlers.onCode({ code, format: hit.format });
      })
      .catch(() => undefined)
      .then(() => {
        if (!stopped) timer = setTimer(() => look(read), CAMERA_LOOK_EVERY_MS);
      });
  };

  handlers.onState({ kind: 'starting' });
  void (async () => {
    if (!deps.mediaDevices || typeof deps.mediaDevices.getUserMedia !== 'function') return fail('missing');
    let s: MediaStream;
    try {
      s = await deps.mediaDevices.getUserMedia(CAMERA_VIDEO);
    } catch (err) {
      return fail(cameraProblem(err));
    }
    if (stopped) return stopTracks(s);
    stream = s;
    track = s.getVideoTracks()[0] ?? null;
    video.muted = true;
    video.setAttribute('playsinline', '');
    video.srcObject = s;
    try {
      await video.play();
    } catch {
      // Some browsers refuse play() until the frame shows; the frames still arrive.
    }
    if (stopped) return;
    let engine: 'native' | 'zxing' = 'native';
    let read = await nativeFrameReader(deps.BarcodeDetector);
    if (!read) {
      engine = 'zxing';
      try {
        read = zxingFrameReader(await deps.loadZxing(), deps.makeCanvas());
      } catch {
        return fail('reader');
      }
    }
    if (stopped) return;
    handlers.onState({ kind: 'scanning', torch: torchOf(track), engine });
    look(read);
  })();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      stopTracks(stream);
      stream = null;
      track = null;
      try {
        video.pause();
      } catch {
        // not playing
      }
      video.srcObject = null;
      handlers.onState({ kind: 'stopped' });
    },
    async setTorch(on: boolean) {
      if (!track || stopped) return false;
      try {
        await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
        return true;
      } catch {
        return false;
      }
    },
  };
}

// ---- The beep and the buzz -------------------------------------------------------------------

/** The parts of an AudioContext the beep uses. */
export interface BeepAudio {
  state?: string;
  resume?(): Promise<void>;
  currentTime: number;
  destination: unknown;
  createOscillator(): { frequency: { value: number }; connect(node: unknown): unknown; start(when?: number): void; stop(when?: number): void };
  createGain(): { gain: { value: number }; connect(node: unknown): unknown };
}

/**
 * A short beep (1200 Hz, 120 ms) and a 60 ms buzz where the device can, for each code taken.
 * `audio` is made on the click that opened the camera (browsers allow sound after a tap).
 */
export function cameraBeep(audio: BeepAudio | null, vibrate?: ((ms: number) => unknown) | null): void {
  if (audio) {
    try {
      if (audio.state === 'suspended') void audio.resume?.();
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = 1200;
      gain.gain.value = 0.25;
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + 0.12);
    } catch {
      // no sound
    }
  }
  try {
    vibrate?.(60);
  } catch {
    // no buzz
  }
}
