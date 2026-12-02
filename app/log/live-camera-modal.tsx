"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  acquireCameraStream,
  applyTorchConstraint,
  applyZoomConstraint,
  classifyCameraError,
  computeCaptureDimensions,
  countVideoInputDevices,
  detectCameraCapabilities,
  stopMediaStream,
  type CameraCapabilities,
  type CameraFacingMode,
  attachStreamToVideo,
} from "@/lib/camera";
import { IconCheck, IconRefresh, IconUpload, IconX, IconZap } from "@/components/icons";

type CapturedPhoto = {
  file: File;
  previewUrl: string;
};

type LiveCameraModalProps = {
  isOpen: boolean;
  isActive?: boolean;
  initialStream: MediaStream | null;
  initialFacingMode?: CameraFacingMode;
  initialError?: string | null;
  isRequestingInitial?: boolean;
  onCaptureConfirm: (file: File) => void;
  onOpenGallery: () => void;
  onOpenNativeCamera: () => void;
  onClose: () => void;
};

function subscribeNoop() {
  return () => {};
}

function getIsClient() {
  return true;
}

function getIsServer() {
  return false;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function buildZoomStops(zoom: CameraCapabilities["zoom"]): number[] {
  if (!zoom || zoom.max < 1.5) return [];
  const candidates = [zoom.min, 1, 2].filter((value) => value >= zoom.min && value <= zoom.max);
  if (zoom.max > 1.5 && zoom.max < 2) {
    candidates.push(Number(zoom.max.toFixed(1)));
  }
  const unique = Array.from(new Set(candidates.map((value) => Number(value.toFixed(1)))));
  return unique.sort((a, b) => a - b);
}

export default function LiveCameraModal({
  isOpen,
  isActive = true,
  initialStream,
  initialFacingMode = "environment",
  initialError = null,
  isRequestingInitial = false,
  onCaptureConfirm,
  onOpenGallery,
  onOpenNativeCamera,
  onClose,
}: LiveCameraModalProps) {
  const isClient = useSyncExternalStore(subscribeNoop, getIsClient, getIsServer);
  const videoRef = useRef<HTMLVideoElement>(null);
  const requestIdRef = useRef(0);

  const [overrideStream, setOverrideStream] = useState<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<CameraFacingMode>(initialFacingMode);
  const [readyStream, setReadyStream] = useState<MediaStream | null>(null);
  const [capabilitiesState, setCapabilitiesState] = useState<{
    stream: MediaStream;
    caps: CameraCapabilities;
  } | null>(null);
  const [localError, setLocalError] = useState<string | null | undefined>(undefined);
  const [isSwitching, setIsSwitching] = useState(false);
  const [videoInputCount, setVideoInputCount] = useState(0);
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [selectedZoom, setSelectedZoom] = useState<number | null>(null);
  const [isFlashing, setIsFlashing] = useState(false);
  const [capturedPhoto, setCapturedPhoto] = useState<CapturedPhoto | null>(null);

  const activeStream = overrideStream ?? initialStream;
  const activeStreamRef = useRef<MediaStream | null>(null);
  const capturedPhotoRef = useRef<CapturedPhoto | null>(null);

  useEffect(() => {
    activeStreamRef.current = activeStream;
  }, [activeStream]);

  useEffect(() => {
    capturedPhotoRef.current = capturedPhoto;
  }, [capturedPhoto]);

  const cameraError = localError !== undefined ? localError : initialError;
  const isLoading = isRequestingInitial || isSwitching;
  const isVideoReady = Boolean(activeStream && readyStream === activeStream && !cameraError && !isLoading);

  const capabilities = useMemo<CameraCapabilities>(() => {
    if (!activeStream || !capabilitiesState || capabilitiesState.stream !== activeStream) {
      return { hasTorch: false, zoom: null };
    }
    return capabilitiesState.caps;
  }, [activeStream, capabilitiesState]);

  const zoomStops = useMemo(() => buildZoomStops(capabilities.zoom), [capabilities.zoom]);

  const cleanupCapturedPhoto = useCallback(() => {
    if (capturedPhotoRef.current) {
      URL.revokeObjectURL(capturedPhotoRef.current.previewUrl);
      capturedPhotoRef.current = null;
    }
    setCapturedPhoto(null);
  }, []);

  const resetCameraSession = useCallback(() => {
    requestIdRef.current++;
    stopMediaStream(activeStreamRef.current);
    stopMediaStream(initialStream);
    setOverrideStream(null);
    setReadyStream(null);
    setCapabilitiesState(null);
    setLocalError(undefined);
    setFacingMode(initialFacingMode);
    setVideoInputCount(0);
    setIsSwitching(false);
    setTorchEnabled(false);
    setSelectedZoom(null);
    cleanupCapturedPhoto();
  }, [cleanupCapturedPhoto, initialFacingMode, initialStream]);

  const handleClose = useCallback(() => {
    resetCameraSession();
    onClose();
  }, [onClose, resetCameraSession]);

  useEffect(() => {
    if (!isOpen || isActive) return;
    const timer = globalThis.setTimeout(() => {
      handleClose();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [handleClose, isActive, isOpen]);

  useEffect(() => {
    if (!isClient || !isOpen || !isActive) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleClose();
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [handleClose, isActive, isClient, isOpen]);

  useEffect(() => {
    return () => {
      stopMediaStream(activeStreamRef.current);
      if (capturedPhotoRef.current) {
        URL.revokeObjectURL(capturedPhotoRef.current.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    if (!isClient || !isOpen || !isActive || !activeStream) return;
    const video = videoRef.current;
    if (!video) return;

    const controller = new AbortController();
    const videoTrack = activeStream.getVideoTracks()[0];

    const handleTrackEnded = () => {
      if (controller.signal.aborted) return;
      setReadyStream(null);
      setTorchEnabled(false);
      setLocalError("Camera connection ended. Tap retry to turn the camera back on.");
    };

    videoTrack?.addEventListener("ended", handleTrackEnded);

    void attachStreamToVideo(video, activeStream, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted || result.status !== "ready") return;
        setLocalError(null);
        setReadyStream(activeStream);
        const caps = detectCameraCapabilities(videoTrack);
        setCapabilitiesState({ stream: activeStream, caps });
        setSelectedZoom(caps.zoom ? caps.zoom.current : null);
        void countVideoInputDevices(navigator.mediaDevices).then((count) => {
          if (!controller.signal.aborted) setVideoInputCount(count);
        });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        const classified = classifyCameraError(reason);
        setLocalError(classified.message);
        setReadyStream(null);
      });

    return () => {
      controller.abort();
      videoTrack?.removeEventListener("ended", handleTrackEnded);
      video.srcObject = null;
    };
  }, [activeStream, isActive, isClient, isOpen]);

  async function switchOrRetryCamera(targetFacingMode: CameraFacingMode) {
    const requestId = ++requestIdRef.current;
    setLocalError(null);
    setIsSwitching(true);
    setTorchEnabled(false);
    setSelectedZoom(null);
    setReadyStream(null);

    // Stop current stream first to prevent Android NotReadableError when switching cameras.
    stopMediaStream(activeStreamRef.current);
    stopMediaStream(initialStream);

    try {
      const stream = await acquireCameraStream(navigator.mediaDevices, targetFacingMode);
      if (requestIdRef.current !== requestId) {
        stopMediaStream(stream);
        return;
      }
      setFacingMode(targetFacingMode);
      setOverrideStream(stream);
    } catch (reason) {
      if (requestIdRef.current !== requestId) return;
      const classified = classifyCameraError(reason);
      setLocalError(classified.message);
      setOverrideStream(null);
    } finally {
      if (requestIdRef.current === requestId) {
        setIsSwitching(false);
      }
    }
  }

  async function handleToggleTorch() {
    const track = activeStream?.getVideoTracks()[0];
    if (!track || !capabilities.hasTorch) return;
    const nextEnabled = !torchEnabled;
    const applied = await applyTorchConstraint(track, nextEnabled);
    if (applied) {
      setTorchEnabled(nextEnabled);
    }
  }

  async function handleSelectZoom(zoomValue: number) {
    const track = activeStream?.getVideoTracks()[0];
    if (!track || !capabilities.zoom) return;
    const applied = await applyZoomConstraint(track, zoomValue);
    if (applied) {
      setSelectedZoom(zoomValue);
    }
  }

  async function handleCapturePhoto() {
    const video = videoRef.current;
    if (!video) return;

    const dimensions = computeCaptureDimensions(video.videoWidth, video.videoHeight, 1600);
    if (!dimensions) {
      setLocalError("The camera is still starting. Please wait a moment and try again.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (!context) {
      setLocalError("Unable to capture an image from the camera.");
      return;
    }

    if (!prefersReducedMotion()) {
      setIsFlashing(true);
      globalThis.setTimeout(() => setIsFlashing(false), 150);
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) {
      setLocalError("Unable to capture an image from the camera.");
      return;
    }

    const file = new File([blob], `bitewise-camera-${Date.now()}.jpg`, { type: "image/jpeg" });
    const previewUrl = URL.createObjectURL(file);
    cleanupCapturedPhoto();
    setCapturedPhoto({ file, previewUrl });
  }

  function handleRetake() {
    cleanupCapturedPhoto();
    const hasLiveTrack = activeStreamRef.current
      ?.getVideoTracks()
      .some((track) => track.readyState === "live");
    if (!hasLiveTrack) {
      void switchOrRetryCamera(facingMode);
    }
  }

  function handleConfirmPhoto() {
    const current = capturedPhotoRef.current;
    if (!current) return;
    const file = current.file;
    resetCameraSession();
    onCaptureConfirm(file);
  }

  function handleGalleryClick() {
    resetCameraSession();
    onOpenGallery();
  }

  function handleNativeCameraClick() {
    resetCameraSession();
    onOpenNativeCamera();
  }

  if (!isClient || !isOpen || !isActive) return null;

  const canSwitchCamera = videoInputCount >= 2;
  const statusTitle = capturedPhoto
    ? "Review photo"
    : isLoading
      ? "Starting camera..."
      : facingMode === "user"
        ? "Front camera"
        : "Rear camera";

  return createPortal(
    <div
      aria-labelledby="live-camera-title"
      aria-modal="true"
      className="fixed inset-0 z-[60] flex h-[100dvh] w-screen select-none flex-col bg-black text-white"
      role="dialog"
    >
      {/* Top Camera HUD */}
      <div className="relative z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-4 pb-4 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <button
          aria-label="Close camera"
          className="active-press grid size-11 shrink-0 place-items-center rounded-full bg-white/12 text-white backdrop-blur-md transition-colors hover:bg-white/22"
          onClick={handleClose}
          type="button"
        >
          <IconX className="size-5" />
        </button>

        <div
          className="inline-flex items-center gap-2 rounded-full bg-black/55 px-3.5 py-1.5 text-xs font-semibold tracking-wide text-white/95 backdrop-blur-md"
          id="live-camera-title"
          role="status"
        >
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${
              capturedPhoto
                ? "bg-[var(--leaf)]"
                : isVideoReady
                  ? "bg-emerald-400"
                  : isLoading
                    ? "animate-pulse bg-amber-300"
                    : "bg-red-400"
            }`}
          />
          <span>{statusTitle}</span>
        </div>

        <div className="flex items-center gap-2">
          {!capturedPhoto && capabilities.hasTorch && (
            <button
              aria-label={torchEnabled ? "Turn flash off" : "Turn flash on"}
              aria-pressed={torchEnabled}
              className={`active-press grid size-11 shrink-0 place-items-center rounded-full backdrop-blur-md transition-colors ${
                torchEnabled
                  ? "bg-amber-400 text-black"
                  : "bg-white/12 text-white hover:bg-white/22"
              }`}
              onClick={() => void handleToggleTorch()}
              type="button"
            >
              <IconZap className="size-5" />
            </button>
          )}
          <button
            className="active-press inline-flex min-h-11 items-center rounded-full bg-white/12 px-3.5 text-xs font-semibold text-white backdrop-blur-md transition-colors hover:bg-white/22"
            onClick={handleNativeCameraClick}
            type="button"
          >
            System app
          </button>
        </div>
      </div>

      {/* Full-Bleed Viewfinder / Review Stage */}
      <div className="relative flex-1 overflow-hidden bg-black">
        <video
          autoPlay
          className={`h-full w-full object-cover ${
            facingMode === "user" && !capturedPhoto ? "scale-x-[-1]" : ""
          } ${capturedPhoto ? "invisible" : "visible"}`}
          muted
          playsInline
          ref={videoRef}
        />

        {capturedPhoto && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            alt="Captured meal preview"
            className="absolute inset-0 h-full w-full object-cover"
            src={capturedPhoto.previewUrl}
          />
        )}

        {/* Plate Framing Guide (live only) */}
        {isVideoReady && !capturedPhoto && !cameraError && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center p-8 sm:p-14"
          >
            <div className="relative aspect-square w-full max-w-xs sm:max-w-sm">
              <span className="absolute left-0 top-0 size-7 rounded-tl-2xl border-l-2 border-t-2 border-white/60" />
              <span className="absolute right-0 top-0 size-7 rounded-tr-2xl border-r-2 border-t-2 border-white/60" />
              <span className="absolute bottom-0 left-0 size-7 rounded-bl-2xl border-b-2 border-l-2 border-white/60" />
              <span className="absolute bottom-0 right-0 size-7 rounded-br-2xl border-b-2 border-r-2 border-white/60" />
            </div>
          </div>
        )}

        {/* Shutter Flash Pulse */}
        {isFlashing && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-white/85" />
        )}

        {/* Zoom Pills */}
        {!capturedPhoto && isVideoReady && zoomStops.length > 1 && (
          <div className="absolute inset-x-0 bottom-4 z-20 flex justify-center">
            <div className="inline-flex items-center gap-1 rounded-full bg-black/60 p-1 backdrop-blur-md">
              {zoomStops.map((stop) => {
                const isSelected =
                  selectedZoom !== null && Math.abs(selectedZoom - stop) < 0.08;
                return (
                  <button
                    key={stop}
                    className={`active-press min-h-9 min-w-10 rounded-full px-2.5 text-xs font-bold transition-colors ${
                      isSelected ? "bg-amber-400 text-black" : "text-white hover:bg-white/15"
                    }`}
                    onClick={() => void handleSelectZoom(stop)}
                    type="button"
                  >
                    {stop}×
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Loading Overlay */}
        {isLoading && !cameraError && !capturedPhoto && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/65 px-6 text-center backdrop-blur-xs">
            <div className="size-10 animate-spin rounded-full border-2 border-white/25 border-t-white" />
            <p className="text-sm font-semibold text-white">Starting camera...</p>
          </div>
        )}

        {/* Camera Error / Permission Recovery Overlay */}
        {cameraError && !capturedPhoto && (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/85 px-6 text-center backdrop-blur-sm"
            role="alert"
          >
            <p className="max-w-sm text-sm font-semibold leading-relaxed text-white">{cameraError}</p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                className="active-press min-h-11 rounded-xl bg-[var(--leaf)] px-4 text-xs font-bold text-[var(--on-leaf)] hover:bg-[var(--leaf-deep)]"
                onClick={() => void switchOrRetryCamera(facingMode)}
                type="button"
              >
                Retry camera
              </button>
              <button
                className="active-press min-h-11 rounded-xl border border-white/25 bg-white/10 px-4 text-xs font-bold text-white hover:bg-white/20"
                onClick={handleNativeCameraClick}
                type="button"
              >
                Use system camera
              </button>
              <button
                className="active-press min-h-11 rounded-xl border border-white/25 bg-white/10 px-4 text-xs font-bold text-white hover:bg-white/20"
                onClick={handleGalleryClick}
                type="button"
              >
                Choose from gallery
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Camera Deck */}
      <div className="relative z-20 bg-gradient-to-t from-black via-black/90 to-black/75 px-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-5">
        {capturedPhoto ? (
          <div className="mx-auto flex max-w-md items-center justify-between gap-3">
            <button
              className="active-press min-h-12 flex-1 rounded-2xl border border-white/25 bg-white/12 px-5 text-sm font-bold text-white transition-colors hover:bg-white/20"
              onClick={handleRetake}
              type="button"
            >
              Retake
            </button>
            <button
              className="active-press inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-[var(--leaf)] px-5 text-sm font-bold text-[var(--on-leaf)] shadow-lg transition-colors hover:bg-[var(--leaf-deep)]"
              onClick={handleConfirmPhoto}
              type="button"
            >
              <IconCheck className="size-4" />
              <span>Use photo</span>
            </button>
          </div>
        ) : (
          <div className="mx-auto flex max-w-md items-center justify-between">
            <button
              aria-label="Choose photo from gallery"
              className="active-press grid size-12 place-items-center rounded-full bg-white/14 text-white transition-colors hover:bg-white/24"
              onClick={handleGalleryClick}
              type="button"
            >
              <IconUpload className="size-5" />
            </button>

            <button
              aria-label="Take photo"
              className="active-press grid size-[74px] place-items-center rounded-full border-4 border-white bg-transparent p-1 transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
              disabled={!isVideoReady}
              onClick={() => void handleCapturePhoto()}
              type="button"
            >
              <span className="size-full rounded-full bg-white transition-transform" />
            </button>

            {canSwitchCamera ? (
              <button
                aria-label={facingMode === "environment" ? "Switch to front camera" : "Switch to rear camera"}
                className="active-press grid size-12 place-items-center rounded-full bg-white/14 text-white transition-colors hover:bg-white/24 disabled:opacity-40"
                disabled={isLoading}
                onClick={() =>
                  void switchOrRetryCamera(facingMode === "environment" ? "user" : "environment")
                }
                type="button"
              >
                <IconRefresh className="size-5" />
              </button>
            ) : (
              <div aria-hidden="true" className="size-12" />
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
