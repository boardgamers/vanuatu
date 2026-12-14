// BGS sends the boolean protocol callback and the deadline postMessage in either order.
export const EMPTY_PLATFORM_UNDO = { available: false, expiresAt: null };

export function mergePlatformUndo(current, available, expiresAt) {
  if (!available) return EMPTY_PLATFORM_UNDO;
  return {
    available: true,
    expiresAt:
      typeof expiresAt === "number" && Number.isFinite(expiresAt)
        ? expiresAt
        : expiresAt === null
          ? null
          : current?.available
            ? current.expiresAt
            : null,
  };
}

export function isPlatformUndoActive(undo, now = Date.now()) {
  return !!undo?.available && (undo.expiresAt === null || undo.expiresAt > now);
}

export function remainingUndoSeconds(undo, now = Date.now()) {
  if (!undo?.available) return 0;
  if (undo.expiresAt === null) return null;
  return Math.max(0, Math.ceil((undo.expiresAt - now) / 1000));
}

export function nextCountdownTickMs(expiresAt, now = Date.now()) {
  const left = expiresAt - now;
  if (left <= 0) return null;
  return (left % 1000 || 1000) + 20;
}

export function parsePlatformUndoMessage(data) {
  if (
    !data ||
    !["undo:available", "undo:state"].includes(data.type) ||
    typeof data.available !== "boolean"
  )
    return null;
  if (!data.available) return EMPTY_PLATFORM_UNDO;
  return {
    available: true,
    expiresAt:
      typeof data.expiresAt === "number" && Number.isFinite(data.expiresAt)
        ? data.expiresAt
        : data.expiresAt === null
          ? null
          : undefined,
  };
}

export function listenPlatformUndoMessages(win, onUpdate) {
  const listener = (event) => {
    // Ignore messages from arbitrary frames; only the embedding BGS parent is trusted.
    if (event.source !== win.parent) return;
    const undo = parsePlatformUndoMessage(event.data);
    if (undo) onUpdate(undo.available, undo.expiresAt);
  };
  win.addEventListener("message", listener);
  return () => win.removeEventListener("message", listener);
}
