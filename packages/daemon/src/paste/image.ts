// Raster paste importer (spec-paste-raster-image): the viewer's JSON envelope with base64 → a rect with an image fill.
// The client's MIME is only metadata; bytes are sniffed with rasterType/imageSize and stored as content-addressed assets.
import { createHash } from 'node:crypto';
import { imageSize, rasterType } from '../assets.js';
import type { ImportedNode, PendingAsset } from './html.js';
import { PASTE_NAME_MAX } from './svg.js';

export const IMAGE_PASTE_BYTES_MAX = 20 * 1024 * 1024;
export const IMAGE_PASTE_ITEMS_MAX = 32;
export const IMAGE_PASTE_OFFSET = 16;
export const IMAGE_PASTE_MAX_WIDTH = 400;

export type ImageDropped = { kind: 'element'; name: string; count: number; reason: string };
export type ImageReport = { kind: 'image'; layers: number; images: number; dropped: ImageDropped[] };
export type ImageImport = { nodes: ImportedNode[]; report: ImageReport; assets: PendingAsset[]; size: { width: number; height: number } };

export class ImageImportError extends Error {}

const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const fail = (message: string): never => {
  throw new ImageImportError(message);
};

const cleanName = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') fail('name image must be a string');
  const s = (value as string).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, PASTE_NAME_MAX) : undefined;
};

const layerName = (name: string | undefined, index: number, count: number, override: string | undefined): string => {
  if (override && count === 1) return override;
  const base = name?.replace(/\.[a-z0-9]{1,8}$/i, '').trim();
  if (base) return base.slice(0, PASTE_NAME_MAX);
  return count === 1 ? 'Pasted image' : `Pasted image ${index + 1}`;
};

const box = (width: number, height: number): { width: number; height: number } => {
  const w = Math.max(1, Math.min(IMAGE_PASTE_MAX_WIDTH, Math.round(width)));
  return { width: w, height: Math.max(1, Math.round((height * w) / Math.max(1, width))) };
};

export function importImages(content: string, opts: { name?: string } = {}): ImageImport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    fail('image envelope is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('image envelope must be an object {images:[…]}');
  const images = (parsed as { images?: unknown }).images;
  if (!Array.isArray(images) || images.length === 0) fail('image envelope must contain a non-empty images array');
  if ((images as unknown[]).length > IMAGE_PASTE_ITEMS_MAX) fail(`image clipboard has ${(images as unknown[]).length} files; max ${IMAGE_PASTE_ITEMS_MAX} per paste`);
  const list = images as unknown[];

  const nodes: ImportedNode[] = [];
  const dropped: ImageDropped[] = [];
  const assets = new Map<string, Buffer>();
  let total = 0;
  for (const [index, raw] of list.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`images[${index}] must be an object`);
    const item = raw as Record<string, unknown>;
    const name = cleanName(item.name) ?? 'Pasted image';
    if (item.type !== undefined && typeof item.type !== 'string') fail(`images[${index}].type must be a string`);
    if (typeof item.dataBase64 !== 'string' || !item.dataBase64 || !B64.test(item.dataBase64)) fail(`images[${index}].dataBase64 must be valid base64`);
    const bytes = Buffer.from(item.dataBase64 as string, 'base64');
    if (total + bytes.byteLength > IMAGE_PASTE_BYTES_MAX) {
      dropped.push({ kind: 'element', name, count: 1, reason: 'image data exceeds 20 MB' });
      continue;
    }
    total += bytes.byteLength;
    const mime = rasterType(bytes);
    const size = imageSize(bytes);
    if (!mime || !size) {
      dropped.push({ kind: 'element', name, count: 1, reason: 'unsupported image format' });
      continue;
    }
    const sha = createHash('sha256').update(bytes).digest('hex');
    assets.set(sha, bytes);
    const scaled = box(size.width, size.height);
    nodes.push({
      type: 'rect',
      name: layerName(cleanName(item.name), index, list.length, opts.name),
      width: scaled.width,
      height: scaled.height,
      fills: [{ type: 'image', assetId: sha, fit: 'cover' }],
    });
  }
  if (!nodes.length) fail('image clipboard has no PNG/JPEG/WebP/GIF raster that can be imported');
  const width = Math.max(...nodes.map((n, i) => (typeof n.width === 'number' ? n.width : 0) + i * IMAGE_PASTE_OFFSET));
  const height = Math.max(...nodes.map((n, i) => (typeof n.height === 'number' ? n.height : 0) + i * IMAGE_PASTE_OFFSET));
  const report: ImageReport = { kind: 'image', layers: nodes.length, images: nodes.length, dropped };
  return { nodes, report, assets: [...assets].map(([sha, bytes]) => ({ sha, bytes })), size: { width, height } };
}
