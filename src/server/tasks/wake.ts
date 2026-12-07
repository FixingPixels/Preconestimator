/**
 * Lets enqueue() wake the in-process task loop, so work someone just asked
 * for (an upload, Refresh, Apply) starts right away instead of at the next
 * once-a-minute tick. Kept separate to avoid an import cycle (loop → runner →
 * queue). Without a running loop (tests, cron-only mode) waking does nothing.
 */
let waker: (() => void) | null = null;

export function setTaskLoopWaker(fn: (() => void) | null) {
  waker = fn;
}

export function wakeTaskLoop() {
  waker?.();
}
