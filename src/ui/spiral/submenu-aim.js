import { clearHostTimeout, setHostTimeout } from "../../host/capabilities.js";

const MOUSE_LOCS_TRACKED = 3;
const HOVER_EVENT_TYPES = [
  "mouseenter",
  "mouseover",
  "mousemove",
  "pointerenter",
  "pointerover",
  "pointermove",
];

function isValidPoint(p) {
  return Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function isValidRect(r) {
  return Boolean(r)
    && Number.isFinite(r.left)
    && Number.isFinite(r.right)
    && Number.isFinite(r.top)
    && Number.isFinite(r.bottom)
    && Number.isFinite(r.width)
    && Number.isFinite(r.height)
    && r.width > 0
    && r.height > 0;
}

function pointInRect(p, r) {
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

/**
 * Return true if 2D point `p` lies inside or on the boundary of triangle `(a, b, c)`.
 * Rejects degenerate (near-zero-area) triangles.
 */
export function pointInTriangle(p, a, b, c) {
  if (!isValidPoint(p) || !isValidPoint(a) || !isValidPoint(b) || !isValidPoint(c)) return false;
  const area2 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (!Number.isFinite(area2) || Math.abs(area2) < 1e-6) return false;
  const eps = 1e-6;
  const s1 = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
  const s2 = (p.x - b.x) * (c.y - b.y) - (p.y - b.y) * (c.x - b.x);
  const s3 = (p.x - c.x) * (a.y - c.y) - (p.y - c.y) * (a.x - c.x);
  const hasNeg = s1 < -eps || s2 < -eps || s3 < -eps;
  const hasPos = s1 > eps || s2 > eps || s3 > eps;
  return !(hasNeg && hasPos);
}

/**
 * Build the safe-triangle vertices from pointer `anchor` to the near vertical edge
 * of `subRect`, handling both right-opening and left-opening submenus.
 */
export function computeSafeTriangle(anchor, subRect, parentRect, { padY = 8 } = {}) {
  const parentCenterX = parentRect.left + parentRect.width / 2;
  const subCenterX = subRect.left + subRect.width / 2;
  const side = subCenterX >= parentCenterX ? "right" : "left";
  const edgeX = side === "right" ? subRect.left : subRect.right;
  return {
    side,
    edgeX,
    a: { x: anchor.x, y: anchor.y },
    b: { x: edgeX, y: subRect.top - padY },
    c: { x: edgeX, y: subRect.bottom + padY },
  };
}

/**
 * Determine whether the pointer is moving within the safe-triangle corridor toward
 * an open submenu rather than vertically or away to another sibling menu item.
 */
export function isPointerMovingTowardSubmenu({
  point,
  prevPoint,
  anchor,
  subRect,
  parentRect,
  padY = 8,
  reverseTolerance = 3,
} = {}) {
  if (!isValidPoint(point) || !isValidPoint(anchor) || !isValidRect(subRect) || !isValidRect(parentRect)) {
    return false;
  }
  if (pointInRect(point, subRect)) return false;

  const tri = computeSafeTriangle(anchor, subRect, parentRect, { padY });
  if (isValidPoint(prevPoint)) {
    const reversed = tri.side === "right"
      ? point.x < prevPoint.x - reverseTolerance
      : point.x > prevPoint.x + reverseTolerance;
    if (reversed) return false;
  }

  const madeProgress = tri.side === "right" ? point.x > anchor.x : point.x < anchor.x;
  if (!madeProgress) return false;

  return pointInTriangle(point, tri.a, tri.b, tri.c);
}

/**
 * Attach a capture-phase safe-triangle (menu-aim) hover guard to a mounted DOM `Menu`.
 * Returns a cleanup callback; immediately returns a no-op for native OS menus or unmounted menus.
 */
export function attachSubmenuSafeTriangle(menu, entries, { idleMs = 260, padY = 8 } = {}) {
  const menuDom = menu?.dom;
  if (
    !menu
    || menu.isNative === true
    || !menuDom
    || !menuDom.isConnected
    || typeof menuDom.addEventListener !== "function"
    || !Array.isArray(entries)
    || !entries.length
  ) {
    return () => {};
  }

  const doc = menuDom.ownerDocument;
  const win = doc?.defaultView;
  const ac = new AbortController();

  let locHistory = [];
  let lastPt = null;
  let activeEntry = null;
  let suppressedTarget = null;
  let suppressedPt = null;
  let idleTimer = null;
  let bypass = false;

  const pushLoc = (pt) => {
    locHistory.push(pt);
    if (locHistory.length > MOUSE_LOCS_TRACKED) locHistory.shift();
    lastPt = pt;
  };

  const clearIdle = () => {
    if (idleTimer != null) {
      clearHostTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const getVisibleRect = (el) => {
    if (!el || !el.isConnected || typeof el.getBoundingClientRect !== "function") return null;
    if (typeof win?.getComputedStyle === "function") {
      const st = win.getComputedStyle(el);
      if (st && (st.display === "none" || st.visibility === "hidden")) return null;
    }
    const rect = el.getBoundingClientRect();
    return isValidRect(rect) ? rect : null;
  };

  const findOpenEntry = () => {
    for (const entry of entries) {
      const subDom = entry?.subMenu?.dom;
      const parentDom = entry?.parentItem?.dom;
      const subRect = getVisibleRect(subDom);
      if (!subRect) continue;
      const parentRect = getVisibleRect(parentDom);
      if (!parentRect) continue;
      return { entry, parentDom, subDom, parentRect, subRect };
    }
    return null;
  };

  const makeHoverEvent = (type, bubbles, pt) => {
    const coords = { bubbles, cancelable: true, clientX: pt?.x ?? 0, clientY: pt?.y ?? 0 };
    if (type.startsWith("pointer") && typeof win?.PointerEvent === "function") {
      return new win.PointerEvent(type, { ...coords, pointerType: "mouse" });
    }
    const MouseEvt = win?.MouseEvent || (typeof MouseEvent === "function" ? MouseEvent : null);
    if (MouseEvt) {
      return new MouseEvt(type, coords);
    }
    if (typeof Event === "function") {
      const ev = new Event(type, { bubbles, cancelable: true });
      ev.clientX = pt?.x ?? 0;
      ev.clientY = pt?.y ?? 0;
      return ev;
    }
    return { type, ...coords };
  };

  const replayHover = (target, pt, includeMove = false) => {
    if (!target || !target.isConnected || typeof target.dispatchEvent !== "function") return;
    bypass = true;
    try {
      target.dispatchEvent(makeHoverEvent("pointerover", true, pt));
      target.dispatchEvent(makeHoverEvent("pointerenter", false, pt));
      target.dispatchEvent(makeHoverEvent("mouseover", true, pt));
      target.dispatchEvent(makeHoverEvent("mouseenter", false, pt));
      if (includeMove) {
        target.dispatchEvent(makeHoverEvent("pointermove", true, pt));
        target.dispatchEvent(makeHoverEvent("mousemove", true, pt));
      }
    } finally {
      bypass = false;
    }
  };

  const cleanup = () => {
    clearIdle();
    suppressedTarget = null;
    suppressedPt = null;
    activeEntry = null;
    ac.abort();
  };

  const onMenuHover = (e) => {
    if (bypass) return;
    const curPt = { x: e.clientX, y: e.clientY };
    if (!isValidPoint(curPt)) return;

    const open = findOpenEntry();
    if (!open) {
      activeEntry = null;
      suppressedTarget = null;
      suppressedPt = null;
      clearIdle();
      pushLoc(curPt);
      return;
    }

    if (activeEntry !== open.entry) {
      activeEntry = open.entry;
      locHistory = [curPt];
      lastPt = curPt;
      suppressedTarget = null;
      suppressedPt = null;
      clearIdle();
      return;
    }

    const tgt = e.target;
    if (
      open.parentDom === tgt
      || open.parentDom.contains?.(tgt)
      || open.subDom === tgt
      || open.subDom.contains?.(tgt)
    ) {
      suppressedTarget = null;
      suppressedPt = null;
      clearIdle();
      pushLoc(curPt);
      return;
    }

    const anchor = locHistory[0] || lastPt;
    const inCorridor = isPointerMovingTowardSubmenu({
      point: curPt,
      prevPoint: lastPt,
      anchor,
      subRect: open.subRect,
      parentRect: open.parentRect,
      padY,
    });

    if (inCorridor) {
      e.stopPropagation?.();
      suppressedTarget = tgt?.closest?.(".menu-item") || tgt;
      suppressedPt = curPt;
      pushLoc(curPt);
      clearIdle();
      idleTimer = setHostTimeout(() => {
        idleTimer = null;
        if (!menuDom.isConnected) {
          cleanup();
          return;
        }
        const tEl = suppressedTarget;
        const pt = suppressedPt;
        suppressedTarget = null;
        suppressedPt = null;
        if (tEl && tEl !== open.parentDom) replayHover(tEl, pt, true);
      }, idleMs);
      return;
    }

    clearIdle();
    const prevSuppressed = suppressedTarget;
    suppressedTarget = null;
    suppressedPt = null;
    pushLoc(curPt);
    if (prevSuppressed && (prevSuppressed === tgt || prevSuppressed.contains?.(tgt))) {
      replayHover(prevSuppressed, curPt, false);
    }
  };

  for (const type of HOVER_EVENT_TYPES) {
    menuDom.addEventListener(type, onMenuHover, { capture: true, signal: ac.signal });
  }

  if (typeof doc?.addEventListener === "function") {
    doc.addEventListener("mousemove", (e) => {
      const pt = { x: e.clientX, y: e.clientY };
      if (!isValidPoint(pt)) return;
      const open = findOpenEntry();
      if (open && pointInRect(pt, open.subRect)) {
        clearIdle();
        suppressedTarget = null;
        suppressedPt = null;
        lastPt = pt;
      }
    }, { passive: true, signal: ac.signal });
  }

  if (typeof menu.onHide === "function") {
    menu.onHide(cleanup);
  }
  return cleanup;
}
