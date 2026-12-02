import { describe, expect, it, vi } from "vitest";
import {
  acquireCameraStream,
  applyTorchConstraint,
  applyZoomConstraint,
  attachStreamToVideo,
  computeCaptureDimensions,
  countVideoInputDevices,
  detectCameraCapabilities,
  stopMediaStream,
  type VideoElementLike,
} from "@/lib/camera";

function createFakeStream(stopFns: Array<() => void> = [vi.fn()]): MediaStream {
  const tracks = stopFns.map((stop) => ({
    stop,
    kind: "video",
  }));
  return {
    getTracks: () => tracks,
    getVideoTracks: () => tracks,
  } as unknown as MediaStream;
}

function createMockVideo(overrides: Partial<VideoElementLike> = {}) {
  const listeners = new Map<string, Set<() => void>>();
  const attrs = new Map<string, string>();
  let mutedValue = false;
  let playsInlineValue = false;
  let playCalls = 0;

  const video: VideoElementLike & {
    emit: (event: string) => void;
    getAttr: (name: string) => string | undefined;
    getPlayCalls: () => number;
    setReady: (w: number, h: number) => void;
  } = {
    srcObject: null,
    get muted() {
      return mutedValue;
    },
    set muted(value: boolean) {
      mutedValue = value;
    },
    get playsInline() {
      return playsInlineValue;
    },
    set playsInline(value: boolean) {
      playsInlineValue = value;
    },
    videoWidth: 1280,
    videoHeight: 720,
    readyState: 4,
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    addEventListener(event: string, handler: () => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
    },
    removeEventListener(event: string, handler: () => void) {
      listeners.get(event)?.delete(handler);
    },
    play: async () => {
      playCalls++;
    },
    emit(event: string) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        handler();
      }
    },
    getAttr(name: string) {
      return attrs.get(name);
    },
    getPlayCalls() {
      return playCalls;
    },
    setReady(w: number, h: number) {
      video.videoWidth = w;
      video.videoHeight = h;
      video.readyState = 4;
    },
    ...overrides,
  };

  return video;
}

describe("camera controller", () => {
  describe("attachStreamToVideo", () => {
    it("sets muted and playsInline programmatically before calling play()", async () => {
      let observedMuted = false;
      let observedPlaysInline = false;

      const video = createMockVideo({
        play: async () => {
          observedMuted = video.muted;
          observedPlaysInline = video.playsInline;
        },
      });
      const stream = createFakeStream();

      const result = await attachStreamToVideo(video, stream);

      expect(result).toEqual({ status: "ready" });
      expect(observedMuted).toBe(true);
      expect(observedPlaysInline).toBe(true);
      expect(video.getAttr("playsinline")).toBe("true");
      expect(video.srcObject).toBe(stream);
    });

    it("resolves as aborted without throwing when play() rejects with AbortError after signal aborts", async () => {
      const controller = new AbortController();
      const video = createMockVideo({
        play: async () => {
          controller.abort();
          throw new DOMException("The play() request was interrupted.", "AbortError");
        },
      });

      const result = await attachStreamToVideo(video, createFakeStream(), {
        signal: controller.signal,
      });

      expect(result).toEqual({ status: "aborted" });
    });

    it("retries play() once after metadata loads when play() rejects with AbortError while active", async () => {
      let attempt = 0;
      const video = createMockVideo({
        videoWidth: 0,
        videoHeight: 0,
        readyState: 0,
        play: async () => {
          attempt++;
          if (attempt === 1) {
            setTimeout(() => {
              video.setReady(1920, 1080);
              video.emit("loadedmetadata");
            }, 5);
            throw new DOMException("interrupted by a new load request", "AbortError");
          }
        },
      });

      const result = await attachStreamToVideo(video, createFakeStream(), { timeoutMs: 500 });

      expect(result).toEqual({ status: "ready" });
      expect(attempt).toBe(2);
    });
  });

  describe("acquireCameraStream", () => {
    it("falls back through constraint cascade on OverconstrainedError", async () => {
      const stream = createFakeStream();
      const getUserMedia = vi
        .fn()
        .mockRejectedValueOnce(new DOMException("constraint failed", "OverconstrainedError"))
        .mockRejectedValueOnce(new DOMException("facingMode failed", "OverconstrainedError"))
        .mockResolvedValueOnce(stream);

      const result = await acquireCameraStream({ getUserMedia }, "environment");

      expect(result).toBe(stream);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(getUserMedia.mock.calls[0][0]).toMatchObject({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      expect(getUserMedia.mock.calls[1][0]).toMatchObject({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      expect(getUserMedia.mock.calls[2][0]).toEqual({ video: true, audio: false });
    });

    it("immediately fails with permission_denied on NotAllowedError without retrying constraints", async () => {
      const getUserMedia = vi
        .fn()
        .mockRejectedValueOnce(new DOMException("Permission denied", "NotAllowedError"));

      await expect(acquireCameraStream({ getUserMedia }, "environment")).rejects.toMatchObject({
        kind: "permission_denied",
      });
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    });

    it("classifies NotFoundError, NotReadableError, and missing mediaDevices accurately", async () => {
      await expect(
        acquireCameraStream(
          { getUserMedia: vi.fn().mockRejectedValueOnce(new DOMException("none", "NotFoundError")) },
          "user",
        ),
      ).rejects.toMatchObject({ kind: "not_found" });

      await expect(
        acquireCameraStream(
          { getUserMedia: vi.fn().mockRejectedValueOnce(new DOMException("busy", "NotReadableError")) },
          "user",
        ),
      ).rejects.toMatchObject({ kind: "busy" });

      await expect(acquireCameraStream(undefined, "environment")).rejects.toMatchObject({
        kind: "unsupported",
      });
    });
  });

  describe("capabilities, track controls, and helpers", () => {
    it("reads torch and zoom capabilities safely and degrades when getCapabilities is absent", () => {
      const trackWithCaps = {
        getCapabilities: () => ({ torch: true, zoom: { min: 1, max: 4, step: 0.1 } }),
        getSettings: () => ({ zoom: 1.5 }),
      } as unknown as MediaStreamTrack;

      expect(detectCameraCapabilities(trackWithCaps)).toEqual({
        hasTorch: true,
        zoom: { min: 1, max: 4, step: 0.1, current: 1.5 },
      });

      const trackWithoutCaps = {} as MediaStreamTrack;
      expect(detectCameraCapabilities(trackWithoutCaps)).toEqual({
        hasTorch: false,
        zoom: null,
      });
      expect(detectCameraCapabilities(null)).toEqual({
        hasTorch: false,
        zoom: null,
      });
    });

    it("applies torch and zoom constraints and returns false if unsupported", async () => {
      const applyConstraints = vi.fn().mockResolvedValue(undefined);
      const track = { applyConstraints } as unknown as MediaStreamTrack;

      expect(await applyTorchConstraint(track, true)).toBe(true);
      expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ torch: true }] });

      expect(await applyZoomConstraint(track, 2)).toBe(true);
      expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 2 }] });

      const failingTrack = {
        applyConstraints: vi.fn().mockRejectedValue(new Error("unsupported")),
      } as unknown as MediaStreamTrack;
      expect(await applyTorchConstraint(failingTrack, true)).toBe(false);
      expect(await applyZoomConstraint(failingTrack, 2)).toBe(false);
    });

    it("counts video input devices and stops all stream tracks safely", async () => {
      const count = await countVideoInputDevices({
        enumerateDevices: async () =>
          [
            { kind: "audioinput" },
            { kind: "videoinput" },
            { kind: "videoinput" },
          ] as MediaDeviceInfo[],
      });
      expect(count).toBe(2);

      const throwingStop = vi.fn(() => {
        throw new Error("already stopped");
      });
      const okStop = vi.fn();
      stopMediaStream(createFakeStream([throwingStop, okStop]));
      expect(throwingStop).toHaveBeenCalledTimes(1);
      expect(okStop).toHaveBeenCalledTimes(1);
    });

    it("computes scaled capture dimensions up to max edge 1600px and returns null when unready", () => {
      expect(computeCaptureDimensions(0, 720)).toBeNull();
      expect(computeCaptureDimensions(1280, 0)).toBeNull();
      expect(computeCaptureDimensions(1280, 960)).toEqual({ width: 1280, height: 960 });
      expect(computeCaptureDimensions(3200, 2400)).toEqual({ width: 1600, height: 1200 });
      expect(computeCaptureDimensions(2000, 4000)).toEqual({ width: 800, height: 1600 });
    });
  });
});
