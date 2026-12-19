/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * compute next epoch millisecond run timestamp for a scheduled task
 * @param {object} taskObj
 * @param {number} now
 * @returns {number}
 */
export function computeNextRun(taskObj, now) {
  if (taskObj.intervalKey === 'daily' || taskObj.intervalKey === 'weekly') {
    const d = new Date(taskObj.nextRun || now);
    const days = taskObj.intervalKey === 'weekly' ? 7 : 1;
    d.setDate(d.getDate() + days);
    while (d.getTime() <= now) {
      d.setDate(d.getDate() + days);
    }
    return d.getTime();
  }
  // anchored to the scheduled slot grid, missed slots are skipped instead of drifting later every cycle
  const target = (taskObj.nextRun || now) + taskObj.interval;
  if (target > now) return target;
  const missed = Math.floor((now - target) / taskObj.interval) + 1;
  return target + missed * taskObj.interval;
}
