export type CameraFacingMode = "environment" | "user";

export type CameraErrorKind =
  | "permission_denied"
  | "not_found"
  | "busy"
  | "overconstrained"
  | "unsupported"
  | "unknown";

export class CameraAccessError extends Error {
  constructor(public readonly kind: CameraErrorKind, message: string) {
    super(message);
  }
}

export type CameraCapabilities = {
  hasTorch: boolean;
  zoom: { min: number; max: number; step: number; current: number } | null;
};

export type AttachStreamResult = { status: "ready" } | { status: "aborted" };

export type VideoElementLike = {
  srcObject: MediaProvider | null;
  muted: boolean;
  playsInline: boolean;
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  setAttribute?: (name: string, value: string) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  play: () => Promise<void>;
};

type ExtendedTrackCapabilities = MediaTrackCapabilities & {
  torch?: boolean;
  zoom?: { min?: number; max?: number; step?: number };
};

type ExtendedTrackSettings = MediaTrackSettings & {
  zoom?: number;
};

type ExtendedConstraintSet = MediaTrackConstraintSet & {
  torch?: boolean;
  zoom?: number;
};

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-ended tracks during cleanup.
    }
  }
}

export function classifyCameraError(reason: unknown): CameraAccessError {
  if (reason instanceof CameraAccessError) return reason;

  const errorName = reason instanceof Error ? reason.name : "";
  if (errorName === "NotAllowedError" || errorName === "PermissionDeniedError") {
    return new CameraAccessError(
      "permission_denied",
      "Camera permission was denied. Allow camera access in your browser settings, or upload from your gallery.",
    );
  }
  if (errorName === "NotFoundError" || errorName === "DevicesNotFoundError") {
    return new CameraAccessError("not_found", "No camera is available on this device.");
  }
  if (errorName === "NotReadableError" || errorName === "TrackStartError") {
    return new CameraAccessError(
      "busy",
      "Your camera is in use by another app or could not start. Close other camera apps and try again.",
    );
  }
  if (errorName === "OverconstrainedError" || errorName === "ConstraintNotSatisfiedError") {
    return new CameraAccessError(
      "overconstrained",
      "Unable to match the requested camera settings on this device.",
    );
  }
  if (errorName === "TypeError" || errorName === "NotSupportedError") {
    return new CameraAccessError(
      "unsupported",
      "Live camera preview is unavailable in this browser. Use the system camera or gallery instead.",
    );
  }

  return new CameraAccessError(
    "unknown",
    "Unable to start the camera preview. Check browser permissions or use the system camera.",
  );
}

export async function acquireCameraStream(
  mediaDevices: Pick<MediaDevices, "getUserMedia"> | undefined,
  facingMode: CameraFacingMode,
): Promise<MediaStream> {
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
    throw new CameraAccessError(
      "unsupported",
      "Live camera preview is unavailable in this browser. Use the system camera or gallery instead.",
    );
  }

  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    },
    {
      video: { facingMode: { ideal: facingMode } },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ];

  let lastError: CameraAccessError | null = null;
  for (const constraints of attempts) {
    try {
      return await mediaDevices.getUserMedia(constraints);
    } catch (reason) {
      const classified = classifyCameraError(reason);
      lastError = classified;
      if (
        classified.kind === "permission_denied" ||
        classified.kind === "not_found" ||
        classified.kind === "busy" ||
        classified.kind === "unsupported"
      ) {
        throw classified;
      }
    }
  }

  throw (
    lastError ??
    new CameraAccessError("unknown", "Unable to start the camera preview.")
  );
}

function waitForVideoReady(
  video: VideoElementLike,
  signal?: AbortSignal,
  timeoutMs = 5_000,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0) {
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      video.removeEventListener("loadedmetadata", onReady);
      video.removeEventListener("canplay", onReady);
      video.removeEventListener("loadeddata", onReady);
      signal?.removeEventListener("abort", onAbort);
      resolve(ready);
    };

    const onReady = () => {
      if (video.videoWidth > 0 || video.readyState >= 1) {
        finish(true);
      }
    };
    const onAbort = () => finish(false);

    const timer = globalThis.setTimeout(() => {
      finish(video.videoWidth > 0 || video.readyState >= 1);
    }, timeoutMs);

    video.addEventListener("loadedmetadata", onReady);
    video.addEventListener("canplay", onReady);
    video.addEventListener("loadeddata", onReady);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function attachStreamToVideo(
  video: VideoElementLike,
  stream: MediaStream,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<AttachStreamResult> {
  const signal = options?.signal;
  const timeoutMs = options?.timeoutMs ?? 5_000;
  if (signal?.aborted) return { status: "aborted" };

  // Programmatic muted + playsInline is required before play() on mobile WebKit/Safari.
  video.muted = true;
  video.playsInline = true;
  video.setAttribute?.("playsinline", "true");
  video.setAttribute?.("muted", "");
  video.srcObject = stream;

  try {
    await video.play();
  } catch (reason) {
    if (signal?.aborted) return { status: "aborted" };

    const errorName = reason instanceof Error ? reason.name : "";
    if (errorName === "AbortError") {
      const ready = await waitForVideoReady(video, signal, timeoutMs);
      if (!ready || signal?.aborted) return { status: "aborted" };
      try {
        await video.play();
      } catch (retryError) {
        if (signal?.aborted) return { status: "aborted" };
        throw retryError;
      }
    } else {
      throw reason;
    }
  }

  if (signal?.aborted) return { status: "aborted" };

  if (video.videoWidth === 0 || video.videoHeight === 0) {
    const ready = await waitForVideoReady(video, signal, timeoutMs);
    if (!ready || signal?.aborted) return { status: "aborted" };
  }

  return { status: "ready" };
}

export function detectCameraCapabilities(
  track: MediaStreamTrack | null | undefined,
): CameraCapabilities {
  if (!track || typeof track.getCapabilities !== "function") {
    return { hasTorch: false, zoom: null };
  }

  try {
    const caps = track.getCapabilities() as ExtendedTrackCapabilities;
    const settings = (typeof track.getSettings === "function" ? track.getSettings() : {}) as ExtendedTrackSettings;
    const hasTorch = caps.torch === true;

    let zoom: CameraCapabilities["zoom"] = null;
    if (
      caps.zoom &&
      typeof caps.zoom.min === "number" &&
      typeof caps.zoom.max === "number" &&
      Number.isFinite(caps.zoom.min) &&
      Number.isFinite(caps.zoom.max) &&
      caps.zoom.max > caps.zoom.min
    ) {
      const step = typeof caps.zoom.step === "number" && caps.zoom.step > 0 ? caps.zoom.step : 0.1;
      const rawCurrent = typeof settings.zoom === "number" ? settings.zoom : caps.zoom.min;
      const current = Math.min(caps.zoom.max, Math.max(caps.zoom.min, rawCurrent));
      zoom = { min: caps.zoom.min, max: caps.zoom.max, step, current };
    }

    return { hasTorch, zoom };
  } catch {
    return { hasTorch: false, zoom: null };
  }
}

export async function applyTorchConstraint(
  track: MediaStreamTrack | null | undefined,
  enabled: boolean,
): Promise<boolean> {
  if (!track || typeof track.applyConstraints !== "function") return false;
  try {
    const constraint: ExtendedConstraintSet = { torch: enabled };
    await track.applyConstraints({ advanced: [constraint] });
    return true;
  } catch {
    return false;
  }
}

export async function applyZoomConstraint(
  track: MediaStreamTrack | null | undefined,
  zoom: number,
): Promise<boolean> {
  if (!track || typeof track.applyConstraints !== "function") return false;
  try {
    const constraint: ExtendedConstraintSet = { zoom };
    await track.applyConstraints({ advanced: [constraint] });
    return true;
  } catch {
    return false;
  }
}

export async function countVideoInputDevices(
  mediaDevices: Pick<MediaDevices, "enumerateDevices"> | undefined,
): Promise<number> {
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== "function") return 0;
  try {
    const devices = await mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === "videoinput").length;
  } catch {
    return 0;
  }
}

export function computeCaptureDimensions(
  videoWidth: number,
  videoHeight: number,
  maxEdge = 1600,
): { width: number; height: number } | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }
  const scale = Math.min(1, maxEdge / Math.max(videoWidth, videoHeight));
  return {
    width: Math.round(videoWidth * scale),
    height: Math.round(videoHeight * scale),
  };
}
