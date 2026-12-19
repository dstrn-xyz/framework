/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { workerData } from 'worker_threads';
import fs from 'fs';
import path from 'path';
import { getLogDate } from './Logger.js';
import { IDX_HEAD, IDX_TAIL, IDX_DROPPED, IDX_CLOSED, IDX_WAKE, IDX_DRAIN_LOCK, HEADER_BYTES, readRingFrames } from './RingDrain.js';

const { sab, basePath } = workerData;
const control = new Int32Array(sab, 0, 16);
const dataSize = sab.byteLength - HEADER_BYTES;
const dataBuf = Buffer.from(sab, HEADER_BYTES, dataSize);

let activeDateStr = null;
let activePath = null;
let activeFd = null;
let activeIno = null;
let activeDev = null;

function closeActiveFd() {
  if (activeFd !== null) {
    try { fs.closeSync(activeFd); } catch { }
    activeFd = null;
  }
  activeIno = null;
  activeDev = null;
}

function isActiveFdValid() {
  if (activeFd === null || activePath === null) return false;
  try {
    const st = fs.statSync(activePath);
    return st.ino === activeIno && st.dev === activeDev;
  } catch {
    return false;
  }
}

function getFd() {
  const today = getLogDate();
  if (today === activeDateStr && isActiveFdValid()) {
    return activeFd;
  }
  closeActiveFd();
  activeDateStr = today;
  activePath = path.join(basePath, `dframework_${activeDateStr}.log`);
  try {
    if (!fs.existsSync(basePath)) {
      fs.mkdirSync(basePath, { recursive: true });
    }
    activeFd = fs.openSync(activePath, 'a');
    const st = fs.fstatSync(activeFd);
    activeIno = st.ino;
    activeDev = st.dev;
    return activeFd;
  } catch {
    closeActiveFd();
    return null;
  }
}

function drainQueue() {
  while (Atomics.compareExchange(control, IDX_DRAIN_LOCK, 0, 1) !== 0) { }
  try {
    const { chunks, tail, head, advanced } = readRingFrames(control, dataBuf, dataSize);
    if (tail === head && chunks.length === 0 && !advanced) return;

    const dropped = Atomics.exchange(control, IDX_DROPPED, 0);
    if (dropped > 0) {
      chunks.unshift(`[WARN] logger dropped ${dropped} messages due to ring buffer overflow\n`);
    }

    let writeSuccess = false;
    if (chunks.length > 0) {
      const fd = getFd();
      if (fd !== null) {
        try {
          fs.writeSync(fd, chunks.join(''));
          writeSuccess = true;
        } catch {
          closeActiveFd();
        }
      }
    } else {
      writeSuccess = true;
    }

    if (!writeSuccess) {
      Atomics.add(control, IDX_DROPPED, chunks.length);
    }
    Atomics.store(control, IDX_TAIL, tail);
  } finally {
    Atomics.store(control, IDX_DRAIN_LOCK, 0);
  }
}

while (true) {
  try {
    drainQueue();
  } catch { }

  const closed = Atomics.load(control, IDX_CLOSED);
  if (closed === 1) {
    const head = Atomics.load(control, IDX_HEAD);
    const tail = Atomics.load(control, IDX_TAIL);
    if (tail === head) {
      closeActiveFd();
      break;
    }
  }

  Atomics.wait(control, IDX_WAKE, 0, 500);
  Atomics.store(control, IDX_WAKE, 0);
}