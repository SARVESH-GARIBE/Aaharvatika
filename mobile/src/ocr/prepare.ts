import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

/**
 * A photo taken or chosen on the phone, before it is sent. Phone cameras make 12 to 50 megapixel pictures; reading a
 * receipt needs far fewer, and the server scales anything larger than 2200 pixels down anyway. Sending the original is
 * only slower (a bigger upload on a mobile connection) and, for a 48 MP phone, can exceed the size limit outright.
 */
export interface Shot {
  uri: string;
  width: number;
  height: number;
}

/** The long edge sent to the server. Receipt text stays sharp at this size; the server reads at up to 2200. */
export const MAX_EDGE = 2000;
export const JPEG_QUALITY = 0.8;

/** What to resize to so the long edge is MAX_EDGE, or null when the photo is already that small (never enlarged). */
export function targetSize(width: number, height: number, maxEdge = MAX_EDGE): { width: number } | { height: number } | null {
  if (!(width > 0) || !(height > 0)) return null;
  if (Math.max(width, height) <= maxEdge) return null;
  // One side only: the other keeps the picture's proportions.
  return width >= height ? { width: maxEdge } : { height: maxEdge };
}

export interface Prepared {
  /** JPEG as base64 text. */
  data: string;
  width: number;
  height: number;
  /** How long preparing took, in milliseconds (for measuring on a real phone). */
  ms: number;
}

export async function prepareImage(shot: Shot, now: () => number = Date.now): Promise<Prepared> {
  const started = now();
  let context = ImageManipulator.manipulate(shot.uri);
  const size = targetSize(shot.width, shot.height);
  if (size) context = context.resize(size);
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY, base64: true });
  if (!saved.base64) throw new Error("The photo could not be prepared");
  return { data: saved.base64, width: saved.width, height: saved.height, ms: now() - started };
}
