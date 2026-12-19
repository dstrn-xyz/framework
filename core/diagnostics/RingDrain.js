/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export const IDX_HEAD = 0;
export const IDX_TAIL = 1;
export const IDX_DROPPED = 2;
export const IDX_CLOSED = 3;
export const IDX_WAKE = 4;
export const IDX_DRAIN_LOCK = 5;

export const HEADER_BYTES = 64;
export const SENTINEL_WRAP = 0xFFFFFFFF;

export function readRingFrames(control, dataBuf, dataSize) {
  let tail = Atomics.load(control, IDX_TAIL);
  const head = Atomics.load(control, IDX_HEAD);
  if (tail === head) return { chunks: [], tail, head, advanced: false };
  const chunks = [];
  let advanced = false;
  while (tail !== head) {
    const len = dataBuf.readUInt32LE(tail);
    if (len === SENTINEL_WRAP) {
      advanced = true;
      tail = 0;
      if (tail === head) break;
      continue;
    }
    chunks.push(dataBuf.toString('utf8', tail + 4, tail + 4 + len));
    advanced = true;
    const alignedLen = (4 + len + 3) & ~3;
    tail = (tail + alignedLen) % dataSize;
  }
  return { chunks, tail, head, advanced };
}
