"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { computeNutrients, getWeightWarning } from "@/lib/food";
import { getBrowserDate, getBrowserTimezone } from "@/lib/date";
import { defaultMealTypeByHour, MEAL_SLOTS, normalizeMealSlot, type MealSlot } from "@/lib/meal-slot";
import { acquireCameraStream, classifyCameraError, stopMediaStream } from "@/lib/camera";
import {
  adjustPhotoItemWeight,
  buildPhotoFoodLogEntries,
  computePhotoMealSummary,
  createManualPhotoItem,
  getPhotoItemsValidationError,
  isPhotoItemWeightValid,
  resetPhotoItemWeight,
  toEditablePhotoItems,
  updateManualPhotoItemCalories,
  updatePhotoItemFoodName,
  updatePhotoItemWeight,
  type EditablePhotoItem,
} from "@/lib/photo-food";
import { IconCamera, IconChevronRight, IconUpload, IconX } from "@/components/icons";
import LiveCameraModal from "./live-camera-modal";

export default function PhotoFoodForm({
  initialMealType,
  isActive = true,
}: {
  initialMealType?: string;
  isActive?: boolean;
}) {
  const [items, setItems] = useState<EditablePhotoItem[]>([]);
  const [provider, setProvider] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [mealType, setMealType] = useState<MealSlot>(() => normalizeMealSlot(initialMealType) ?? "snack");
  const userChangedSlot = useRef(false);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraRequestIdRef = useRef(0);
  const isMountedRef = useRef(true);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isRequestingCamera, setIsRequestingCamera] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraModalError, setCameraModalError] = useState<string | null>(null);

  function closeCamera() {
    cameraRequestIdRef.current++;
    stopMediaStream(cameraStreamRef.current);
    cameraStreamRef.current = null;
    setCameraStream(null);
    setCameraModalError(null);
    setIsRequestingCamera(false);
    setIsCameraOpen(false);
  }

  useEffect(() => {
    cameraStreamRef.current = cameraStream;
  }, [cameraStream]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopMediaStream(cameraStreamRef.current);
    };
  }, []);

  useEffect(() => {
    const normalized = normalizeMealSlot(initialMealType);
    const timer = window.setTimeout(() => {
      if (normalized) {
        setMealType(normalized);
      } else if (!userChangedSlot.current) {
        setMealType(defaultMealTypeByHour());
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialMealType]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const mealSummary = useMemo(() => computePhotoMealSummary(items), [items]);
  const validationError = useMemo(() => getPhotoItemsValidationError(items), [items]);

  function openFilePicker(target: "camera" | "gallery") {
    setError(null);
    setStatus(null);
    if (target === "camera") {
      void requestCameraAccess();
    } else {
      galleryInputRef.current?.click();
    }
  }

  async function requestCameraAccess() {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setStatus("Camera preview is unavailable in this browser. Opening the device camera instead.");
      cameraInputRef.current?.click();
      return;
    }

    const requestId = ++cameraRequestIdRef.current;
    stopMediaStream(cameraStreamRef.current);
    cameraStreamRef.current = null;
    setCameraStream(null);
    setCameraModalError(null);
    setIsRequestingCamera(true);
    setIsCameraOpen(true);

    try {
      const stream = await acquireCameraStream(navigator.mediaDevices, "environment");
      if (!isMountedRef.current || cameraRequestIdRef.current !== requestId) {
        stopMediaStream(stream);
        return;
      }
      cameraStreamRef.current = stream;
      setCameraStream(stream);
    } catch (reason) {
      if (!isMountedRef.current || cameraRequestIdRef.current !== requestId) return;
      const classified = classifyCameraError(reason);
      setCameraModalError(classified.message);
    } finally {
      if (isMountedRef.current && cameraRequestIdRef.current === requestId) {
        setIsRequestingCamera(false);
      }
    }
  }

  async function analyzeFile(file: File) {
    setError(null);
    setAuthRequired(false);
    setStatus(null);
    setItems([]);
    setProvider(null);
    setLastFile(file);

    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    setIsAnalyzing(true);

    const body = new FormData();
    body.set("image", file);
    try {
      const response = await fetch("/api/food/analyze-photo", { method: "POST", body });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 401) {
          setAuthRequired(true);
          setError("Sign in to analyze meal photos.");
          return;
        }
        setError(payload.error?.message ?? "Photo analysis is unavailable. Use Search & Custom instead.");
        return;
      }
      if (!payload.items?.length) {
        setError("No food items were found in this photo. Try another image or enter the meal manually.");
        return;
      }
      setItems(toEditablePhotoItems(payload.items));
      setProvider(payload.providerUsed);
    } catch {
      setError("Unable to complete photo analysis. Check your connection and try again.");
    } finally {
      setIsAnalyzing(false);
    }
  }

  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      void analyzeFile(file);
    }
  }

  function handleFoodNameChange(id: string, foodName: string) {
    setItems((current) => current.map((item) => (item.id === id ? updatePhotoItemFoodName(item, foodName) : item)));
  }

  function handleWeightChange(id: string, rawWeightText: string) {
    setItems((current) => current.map((item) => (item.id === id ? updatePhotoItemWeight(item, rawWeightText) : item)));
  }

  function handleWeightStep(id: string, deltaG: number) {
    setItems((current) => current.map((item) => (item.id === id ? adjustPhotoItemWeight(item, deltaG) : item)));
  }

  function handleWeightReset(id: string) {
    setItems((current) => current.map((item) => (item.id === id ? resetPhotoItemWeight(item) : item)));
  }

  function handleManualCaloriesChange(id: string, rawCaloriesText: string) {
    setItems((current) =>
      current.map((item) => (item.id === id ? updateManualPhotoItemCalories(item, rawCaloriesText) : item)),
    );
  }

  function addIngredient() {
    setItems((current) => [...current, createManualPhotoItem()]);
  }

  function removeIngredient(id: string) {
    setItems((current) => current.filter((item) => item.id !== id));
  }

  async function saveItems(targetItems: EditablePhotoItem[]) {
    const itemError = getPhotoItemsValidationError(targetItems);
    if (itemError) {
      setError(itemError);
      return;
    }
    const savedSummary = computePhotoMealSummary(targetItems);
    setError(null);
    setStatus(null);
    setIsSaving(true);
    const logDate = getBrowserDate();
    try {
      const response = await fetch("/api/food/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildPhotoFoodLogEntries(targetItems, {
            logDate,
            timezone: getBrowserTimezone(),
            mealType,
            provider,
          }),
        ),
      });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 401) {
          setAuthRequired(true);
          setError("Your session expired. Sign in again to save these foods.");
        } else {
          setError(payload.error?.message ?? "Unable to save these food logs.");
        }
        return;
      }

      setItems([]);
      setPreviewUrl(null);
      setLastFile(null);
      setStatus(
        `Saved ${targetItems.length} food ${targetItems.length === 1 ? "item" : "items"} (${Math.round(savedSummary.totalWeightG).toLocaleString()}g · ${Math.round(savedSummary.totalCalories).toLocaleString()} kcal) to today's journal.`,
      );
    } catch {
      setError("Unable to save these food logs. Check your connection and try again.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <input
        ref={cameraInputRef}
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        onChange={handleFileChange}
      />
      <input
        ref={galleryInputRef}
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handleFileChange}
      />

      <LiveCameraModal
        initialError={cameraModalError}
        initialFacingMode="environment"
        initialStream={cameraStream}
        isActive={isActive}
        isOpen={isCameraOpen}
        isRequestingInitial={isRequestingCamera}
        onCaptureConfirm={(file) => {
          closeCamera();
          void analyzeFile(file);
        }}
        onClose={closeCamera}
        onOpenGallery={() => {
          closeCamera();
          galleryInputRef.current?.click();
        }}
        onOpenNativeCamera={() => {
          closeCamera();
          cameraInputRef.current?.click();
        }}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => openFilePicker("camera")}
          disabled={isAnalyzing || isRequestingCamera}
          className="active-press flex min-h-11 flex-col items-center justify-center rounded-2xl border border-[var(--border-control)] bg-[var(--surface)] p-6 text-center shadow-xs transition-colors hover:border-[var(--leaf)] hover:bg-[var(--surface-muted)] disabled:opacity-50"
        >
          <div className="grid size-12 place-items-center rounded-2xl bg-[var(--leaf-light)] text-[var(--leaf-ink)]">
            <IconCamera className="size-6" />
          </div>
          <strong className="mt-3 text-sm font-bold text-[var(--foreground)]">
            {isRequestingCamera ? "Requesting camera access..." : "Take Photo with Camera"}
          </strong>
          <span className="mt-1 text-xs text-[var(--ink-muted)]">Open full-screen camera to snap your meal</span>
        </button>

        <button
          type="button"
          onClick={() => openFilePicker("gallery")}
          disabled={isAnalyzing}
          className="active-press flex min-h-11 flex-col items-center justify-center rounded-2xl border border-[var(--border-control)] bg-[var(--surface)] p-6 text-center shadow-xs transition-colors hover:border-[var(--leaf)] hover:bg-[var(--surface-muted)] disabled:opacity-50"
        >
          <div className="grid size-12 place-items-center rounded-2xl bg-[var(--leaf-light)] text-[var(--leaf-ink)]">
            <IconUpload className="size-6" />
          </div>
          <strong className="mt-3 text-sm font-bold text-[var(--foreground)]">Upload from Gallery</strong>
          <span className="mt-1 text-xs text-[var(--ink-muted)]">Choose JPEG, PNG, or WebP</span>
        </button>
      </div>

      <p className="text-xs leading-5 text-[var(--ink-muted)]">
        Includes up to 2 AI photo analyses per day. Photos are analyzed securely and automatically deleted after 30 days.
      </p>

      {previewUrl && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
          <div className="flex items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previewUrl} alt="Meal preview" className="size-20 rounded-xl border border-[var(--line)] object-cover" />
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[var(--leaf)]">Selected Image</p>
              <p className="text-sm font-semibold text-[var(--foreground)]">
                {isAnalyzing ? "Analyzing meal composition..." : items.length > 0 ? "Photo analyzed — review below" : "Photo ready"}
              </p>
              {isAnalyzing && <p className="mt-1 animate-pulse text-xs text-[var(--ink-muted)]">Running AI vision model...</p>}
            </div>
          </div>
          {!isAnalyzing && lastFile && items.length === 0 && (
            <button
              type="button"
              onClick={() => void analyzeFile(lastFile)}
              className="active-press min-h-11 rounded-xl border border-[var(--border-control)] bg-[var(--surface-muted)] px-4 text-xs font-bold text-[var(--foreground)] hover:border-[var(--leaf)]"
            >
              Retry analysis
            </button>
          )}
        </div>
      )}

      {error && (
        <div aria-live="polite" className="space-y-2 rounded-xl border border-[var(--coral)]/30 bg-[var(--coral-soft)] p-4 text-xs font-bold text-[var(--coral)]" role="alert">
          <p>
            {error}
            {authRequired && (
              <>
                {" "}
                <Link className="underline underline-offset-2" href="/login">Sign in</Link> and reopen Photo AI.
              </>
            )}
          </p>
          {!authRequired && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Link href="/log?tab=search" className="inline-flex min-h-11 items-center rounded-lg border border-[var(--border-control)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--foreground)]">
                Search Database
              </Link>
            </div>
          )}
        </div>
      )}

      {status && (
        <div aria-live="polite" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--leaf)]/30 bg-[var(--leaf-light)] p-4 text-xs font-bold text-[var(--leaf-ink)]" role="status">
          <span>{status}</span>
          <Link href="/dashboard" className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:opacity-80">
            <span>View Dashboard</span>
            <IconChevronRight className="size-3.5" />
          </Link>
        </div>
      )}

      {items.length > 0 && (
        <div className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3.5 shadow-xs sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] pb-3">
            <div>
              <h2 className="text-base font-bold text-[var(--foreground)]">Review Food Estimates</h2>
              <p className="text-xs text-[var(--ink-muted)]">
                Adjust portion weight in grams, edit any food name, or add items the AI missed. Calories and macros recalculate live.
              </p>
            </div>
            {provider && (
              <span className="rounded-full bg-[var(--leaf-light)] px-3 py-1 text-xs font-bold uppercase text-[var(--leaf-ink)]">
                AI Vision · {provider}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-[180px] flex-1">
              <label className="block text-xs font-bold uppercase text-[var(--ink-muted)]" htmlFor="photo-meal-slot">
                Meal
              </label>
              <select
                id="photo-meal-slot"
                className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-control)] bg-[var(--background)] px-3 text-sm font-semibold outline-none focus:border-[var(--leaf)]"
                value={mealType}
                onChange={(event) => {
                  userChangedSlot.current = true;
                  setMealType(event.target.value as MealSlot);
                }}
              >
                {MEAL_SLOTS.map((slot) => (
                  <option key={slot.value} value={slot.value}>{slot.label}</option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={addIngredient}
              disabled={isSaving}
              className="active-press min-h-11 rounded-xl border border-[var(--leaf)]/40 bg-[var(--leaf-light)] px-4 text-xs font-bold text-[var(--leaf-ink)] hover:opacity-90 disabled:opacity-50"
            >
              + Add ingredient
            </button>
          </div>

          <div className="space-y-3">
            {items.map((item, index) => {
              const totals = computeNutrients(item.estimatedWeightG, item.nutrientRate);
              const weightValid = isPhotoItemWeightValid(item);
              const weightWarning = weightValid ? getWeightWarning(item.estimatedWeightG) : null;
              const itemLabel = item.foodName.trim() || `item ${index + 1}`;
              const hasMacros = totals.proteinG > 0 || totals.carbsG > 0 || totals.fatG > 0;
              const isWeightAdjusted =
                item.initialWeightG !== null && (!weightValid || item.estimatedWeightG !== item.initialWeightG);

              return (
                <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-muted)] p-3.5 sm:p-4" key={item.id}>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="tabular-nums text-sm font-extrabold text-[var(--leaf)]">
                        {Math.round(totals.calories).toLocaleString()} kcal
                      </span>
                      <span className="tabular-nums text-xs font-semibold text-[var(--ink-muted)]">
                        · {item.nutrientRate.caloriesPerG.toFixed(2)} cal/g
                      </span>
                      <span className="rounded-md bg-[var(--surface)] px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--ink-muted)]">
                        {item.isManual ? "Manual item" : `Confidence: ${item.confidence}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeIngredient(item.id)}
                      disabled={isSaving}
                      aria-label={`Remove ${itemLabel}`}
                      className="active-press inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--coral)] hover:bg-[var(--coral-soft)] disabled:opacity-50"
                    >
                      <IconX className="size-4" />
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-[var(--ink-muted)]" htmlFor={`photo-name-${item.id}`}>
                        Ingredient
                      </label>
                      <input
                        id={`photo-name-${item.id}`}
                        className="mt-1 h-11 w-full rounded-xl border border-[var(--border-control)] bg-[var(--surface)] px-3 text-sm font-bold text-[var(--foreground)] outline-none focus:border-[var(--leaf)]"
                        disabled={isSaving}
                        maxLength={200}
                        placeholder="e.g. grilled chicken, steamed rice"
                        value={item.foodName}
                        onChange={(event) => handleFoodNameChange(item.id, event.target.value)}
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-xs font-semibold text-[var(--ink-muted)]" htmlFor={`photo-weight-${item.id}`}>
                          Portion Weight (g)
                        </label>
                        {isWeightAdjusted && item.initialWeightG !== null && (
                          <button
                            type="button"
                            onClick={() => handleWeightReset(item.id)}
                            disabled={isSaving}
                            className="tabular-nums text-[11px] font-bold text-[var(--leaf)] underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
                          >
                            AI est: {item.initialWeightG}g · Reset
                          </button>
                        )}
                      </div>
                      <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          id={`photo-weight-${item.id}`}
                          className="tabular-nums h-11 w-full rounded-xl border border-[var(--border-control)] bg-[var(--surface)] px-3 text-sm font-bold text-[var(--foreground)] outline-none focus:border-[var(--leaf)] sm:min-w-[88px] sm:flex-1"
                          disabled={isSaving}
                          enterKeyHint="done"
                          inputMode="numeric"
                          max="100000"
                          min="1"
                          step="1"
                          type="number"
                          value={item.weightText}
                          onChange={(event) => handleWeightChange(item.id, event.target.value)}
                        />
                        <div className="grid grid-cols-4 gap-1.5 sm:flex sm:shrink-0">
                          <button
                            type="button"
                            onClick={() => handleWeightStep(item.id, -50)}
                            disabled={isSaving}
                            aria-label={`Decrease ${itemLabel} weight by 50 grams`}
                            className="tabular-nums active-press grid min-h-11 min-w-10 place-items-center rounded-xl border border-[var(--border-control)] bg-[var(--surface)] px-2 text-xs font-bold text-[var(--foreground)] hover:border-[var(--leaf)] disabled:opacity-50"
                          >
                            -50
                          </button>
                          <button
                            type="button"
                            onClick={() => handleWeightStep(item.id, -10)}
                            disabled={isSaving}
                            aria-label={`Decrease ${itemLabel} weight by 10 grams`}
                            className="tabular-nums active-press grid min-h-11 min-w-10 place-items-center rounded-xl border border-[var(--border-control)] bg-[var(--surface)] px-2 text-xs font-bold text-[var(--foreground)] hover:border-[var(--leaf)] disabled:opacity-50"
                          >
                            -10
                          </button>
                          <button
                            type="button"
                            onClick={() => handleWeightStep(item.id, 10)}
                            disabled={isSaving}
                            aria-label={`Increase ${itemLabel} weight by 10 grams`}
                            className="tabular-nums active-press grid min-h-11 min-w-10 place-items-center rounded-xl border border-[var(--border-control)] bg-[var(--surface)] px-2 text-xs font-bold text-[var(--foreground)] hover:border-[var(--leaf)] disabled:opacity-50"
                          >
                            +10
                          </button>
                          <button
                            type="button"
                            onClick={() => handleWeightStep(item.id, 50)}
                            disabled={isSaving}
                            aria-label={`Increase ${itemLabel} weight by 50 grams`}
                            className="tabular-nums active-press grid min-h-11 min-w-10 place-items-center rounded-xl border border-[var(--border-control)] bg-[var(--surface)] px-2 text-xs font-bold text-[var(--foreground)] hover:border-[var(--leaf)] disabled:opacity-50"
                          >
                            +50
                          </button>
                        </div>
                      </div>
                    </div>

                    {item.isManual && (
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-[var(--ink-muted)]" htmlFor={`photo-kcal-${item.id}`}>
                          Calories at this weight (kcal)
                        </label>
                        <input
                          id={`photo-kcal-${item.id}`}
                          className="tabular-nums mt-1 h-11 w-full rounded-xl border border-[var(--border-control)] bg-[var(--surface)] px-3 text-sm font-bold text-[var(--foreground)] outline-none focus:border-[var(--leaf)] sm:max-w-[240px]"
                          disabled={isSaving}
                          inputMode="numeric"
                          min="0"
                          step="1"
                          type="number"
                          value={item.caloriesText}
                          onChange={(event) => handleManualCaloriesChange(item.id, event.target.value)}
                        />
                        {item.exceedsCalorieDensity ? (
                          <p className="mt-1.5 text-xs font-semibold text-[var(--coral)]" role="alert">
                            Calories exceed physical food density (max 10 kcal/g). Increase portion weight or lower calories.
                          </p>
                        ) : item.foodName.trim() !== "" && item.nutrientRate.caloriesPerG === 0 && !item.hasCustomCalories ? (
                          <p className="mt-1 text-[11px] font-medium text-[var(--warning)]">
                            Enter calories for this custom item (leave 0 for water or unsweetened drinks).
                          </p>
                        ) : (
                          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
                            Sets the per-gram rate ({item.nutrientRate.caloriesPerG.toFixed(2)} cal/g) so future weight adjustments recalculate automatically.
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {!weightValid && (
                    <p className="mt-2 text-xs font-semibold text-[var(--coral)]">
                      Enter a weight between 1g and 100,000g.
                    </p>
                  )}

                  {weightWarning && (
                    <p className="mt-2 text-xs font-semibold text-[var(--warning)]">
                      {weightWarning}
                    </p>
                  )}

                  {hasMacros && (
                    <div className="tabular-nums mt-3 flex flex-wrap gap-2 text-[11px] text-[var(--ink-muted)]">
                      <span className="rounded-lg bg-[var(--surface)] px-2.5 py-1 font-semibold">
                        Protein {Math.round(totals.proteinG)}g
                      </span>
                      <span className="rounded-lg bg-[var(--surface)] px-2.5 py-1 font-semibold">
                        Carbs {Math.round(totals.carbsG)}g
                      </span>
                      <span className="rounded-lg bg-[var(--surface)] px-2.5 py-1 font-semibold">
                        Fat {Math.round(totals.fatG)}g
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-muted)] px-4 py-3 text-sm">
            <div>
              <span className="font-semibold text-[var(--ink-muted)]">
                Estimated meal total ({items.length} {items.length === 1 ? "item" : "items"})
              </span>
              {(mealSummary.totalProteinG > 0 || mealSummary.totalCarbsG > 0 || mealSummary.totalFatG > 0) && (
                <p className="tabular-nums mt-0.5 text-xs text-[var(--ink-muted)]">
                  Protein {Math.round(mealSummary.totalProteinG)}g · Carbs {Math.round(mealSummary.totalCarbsG)}g · Fat {Math.round(mealSummary.totalFatG)}g
                </p>
              )}
            </div>
            <strong className="tabular-nums text-base font-extrabold text-[var(--foreground)]">
              {Math.round(mealSummary.totalWeightG).toLocaleString()}g · {Math.round(mealSummary.totalCalories).toLocaleString()} kcal
            </strong>
          </div>

          <button
            type="button"
            onClick={() => void saveItems(items)}
            disabled={isSaving || Boolean(validationError)}
            className="active-press h-12 w-full rounded-xl bg-[var(--leaf)] text-sm font-bold text-[var(--on-leaf)] shadow-xs hover:bg-[var(--leaf-deep)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSaving ? "Saving..." : `Save all ${items.length} food ${items.length === 1 ? "item" : "items"} to journal`}
          </button>
        </div>
      )}
    </div>
  );
}
