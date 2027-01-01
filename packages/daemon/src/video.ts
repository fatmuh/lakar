// Parameter bersama export video (spec-video-export): satu sumber untuk route agen, export viewer, dan tes.
import { z } from 'zod';
import type { VideoFormat } from '@lakar/ports';

export const VIDEO_FORMATS = ['mp4', 'webm'] as const;
export const VIDEO_DEFAULT_FORMAT: VideoFormat = 'mp4';
export const VIDEO_DEFAULT_FPS = 30;
export const VIDEO_FPS_MIN = 1;
export const VIDEO_FPS_MAX = 60;
export const VIDEO_DEFAULT_DURATION_SECONDS = 10;
export const VIDEO_DURATION_MIN_SECONDS = 1;
export const VIDEO_DURATION_MAX_SECONDS = 150;

export const VideoFormatSchema = z.enum(VIDEO_FORMATS);
export const VideoTimingShape = {
  durationSeconds: z.number().finite().min(VIDEO_DURATION_MIN_SECONDS).max(VIDEO_DURATION_MAX_SECONDS).optional(),
  fps: z.number().int().min(VIDEO_FPS_MIN).max(VIDEO_FPS_MAX).optional(),
} as const;

export type VideoSettings = { format: VideoFormat; durationSeconds: number; fps: number; frames: number; codec: 'avc' | 'vp9'; mime: string };

/** Normalisasi default video; frame count memakai grid integer round(duration×fps), minimal 1. */
export function videoSettings(input: { format?: VideoFormat | undefined; durationSeconds?: number | undefined; fps?: number | undefined }): VideoSettings {
  const format = input.format ?? VIDEO_DEFAULT_FORMAT;
  const durationSeconds = input.durationSeconds ?? VIDEO_DEFAULT_DURATION_SECONDS;
  const fps = input.fps ?? VIDEO_DEFAULT_FPS;
  const frames = Math.max(1, Math.round(durationSeconds * fps));
  return { format, durationSeconds, fps, frames, codec: format === 'mp4' ? 'avc' : 'vp9', mime: format === 'mp4' ? 'video/mp4' : 'video/webm' };
}

/** Bitrate kira-kira untuk konten UI raster: proporsional px×fps, dibatasi agar board kecil tetap tajam dan board besar tidak boros. */
export function videoBitrate(width: number, height: number, fps: number): number {
  const raw = width * height * fps * 0.12;
  return Math.round(Math.min(12_000_000, Math.max(800_000, raw)));
}

/** Timeout sewa video: screenshot per frame jauh melampaui timeout screenshot tunggal, tetapi tetap dibatasi 10 menit. */
export function videoLeaseTimeoutMs(baseTimeoutMs: number, frames: number): number {
  return Math.max(baseTimeoutMs, Math.min(600_000, 5_000 + frames * 150));
}
