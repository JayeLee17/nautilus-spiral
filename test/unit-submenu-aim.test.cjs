const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { ROOT_DIR } = require("./helpers.cjs");

function makeRect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function makeFakeDomNode({ cls = "", rect = makeRect(0, 0, 100, 30), ownerDocument = null, isConnected = true } = {}) {
  const listeners = new Map();
  const node = {
    cls,
    isConnected,
    ownerDocument,
    parentNode: null,
    children: [],
    rect,
    getBoundingClientRect() { return this.rect; },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode || null;
      }
      return false;
    },
    closest(selector) {
      const wanted = selector.startsWith(".") ? selector.slice(1) : selector;
      let cur = this;
      while (cur) {
        if (String(cur.cls || "").split(/\s+/).includes(wanted)) return cur;
        cur = cur.parentNode || null;
      }
      return null;
    },
    addEventListener(type, fn, opts = {}) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const signal = typeof opts === "object" ? opts?.signal : null;
      if (signal?.aborted) return;
      if (!listeners.has(type)) listeners.set(type, []);
      const entry = { fn, capture };
      listeners.get(type).push(entry);
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", () => {
          const arr = listeners.get(type);
          if (!arr) return;
          const idx = arr.indexOf(entry);
          if (idx >= 0) arr.splice(idx, 1);
        }, { once: true });
      }
    },
    listenerCount(type) {
      return (listeners.get(type) || []).length;
    },
    _listenersFor(type, capture) {
      return (listeners.get(type) || []).filter((x) => x.capture === capture);
    },
    dispatchEvent(rawEv) {
      const ev = rawEv;
      if (!ev.target) {
        try { Object.defineProperty(ev, "target", { value: this, configurable: true }); } catch { ev.target = this; }
      }
      let stopped = false;
      const origStop = typeof ev.stopPropagation === "function" ? ev.stopPropagation.bind(ev) : null;
      ev.stopPropagation = () => {
        stopped = true;
        ev._stopped = true;
        origStop?.();
      };
      const chain = [];
      let cur = this;
      while (cur) {
        chain.unshift(cur);
        cur = cur.parentNode || null;
      }
      for (const el of chain) {
        if (stopped) break;
        const list = el._listenersFor(ev.type, true);
        for (const h of list) {
          h.fn.call(el, ev);
          if (stopped) break;
        }
      }
      if (!stopped) {
        const bubbleChain = ev.bubbles ? [...chain].reverse() : [this];
        for (const el of bubbleChain) {
          if (stopped) break;
          const list = el._listenersFor(ev.type, false);
          for (const h of list) {
            h.fn.call(el, ev);
            if (stopped) break;
          }
        }
      }
      return !ev.defaultPrevented;
    },
  };
  return node;
}

function makePointerEvent(type, clientX, clientY, bubbles = type !== "mouseenter" && type !== "pointerenter") {
  const ev = new Event(type, { bubbles, cancelable: true });
  ev.clientX = clientX;
  ev.clientY = clientY;
  return ev;
}

(async () => {
  const {
    pointInTriangle,
    computeSafeTriangle,
    isPointerMovingTowardSubmenu,
    attachSubmenuSafeTriangle,
  } = await import(pathToFileURL(path.join(ROOT_DIR, "src/ui/spiral/submenu-aim.js")).href);

  // 1. Pure geometry: pointInTriangle
  assert.equal(pointInTriangle({ x: 50, y: 50 }, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }), true);
  assert.equal(pointInTriangle({ x: 10, y: 90 }, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }), false);
  assert.equal(pointInTriangle({ x: 50, y: 50 }, { x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 100 }), false, "degenerate triangle returns false");

  // 2. Right-opening submenu safe triangle
  const parentRect = makeRect(100, 120, 180, 30);
  const rightSubRect = makeRect(284, 120, 180, 220);
  const anchorR = { x: 150, y: 135 };
  const triR = computeSafeTriangle(anchorR, rightSubRect, parentRect, { padY: 8 });
  assert.equal(triR.side, "right");
  assert.equal(triR.edgeX, 284);
  assert.deepEqual(triR.b, { x: 284, y: 112 });
  assert.deepEqual(triR.c, { x: 284, y: 348 });

  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 210, y: 200 },
      prevPoint: { x: 190, y: 180 },
      anchor: anchorR,
      subRect: rightSubRect,
      parentRect,
    }),
    true,
    "diagonal movement toward right-opening submenu stays inside safe triangle",
  );
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 150, y: 175 },
      prevPoint: { x: 150, y: 155 },
      anchor: anchorR,
      subRect: rightSubRect,
      parentRect,
    }),
    false,
    "straight vertical movement downward is outside safe triangle",
  );
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 180, y: 200 },
      prevPoint: { x: 200, y: 195 },
      anchor: anchorR,
      subRect: rightSubRect,
      parentRect,
    }),
    false,
    "reverse leftward motion beyond tolerance unlocks immediately",
  );
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 282, y: 150 },
      prevPoint: { x: 260, y: 145 },
      anchor: anchorR,
      subRect: rightSubRect,
      parentRect,
    }),
    true,
    "gap bridge between parent and submenu remains protected",
  );
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 300, y: 150 },
      prevPoint: { x: 282, y: 150 },
      anchor: anchorR,
      subRect: rightSubRect,
      parentRect,
    }),
    false,
    "pointer already inside submenu rect returns false",
  );

  // 3. Left-opening submenu (mirrored near right viewport edge)
  const rightEdgeParent = makeRect(900, 120, 180, 30);
  const leftSubRect = makeRect(716, 120, 180, 220);
  const anchorL = { x: 960, y: 135 };
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 910, y: 190 },
      prevPoint: { x: 930, y: 170 },
      anchor: anchorL,
      subRect: leftSubRect,
      parentRect: rightEdgeParent,
    }),
    true,
    "diagonal down-left toward left-opening submenu stays inside safe triangle",
  );
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 960, y: 175 },
      prevPoint: { x: 960, y: 155 },
      anchor: anchorL,
      subRect: leftSubRect,
      parentRect: rightEdgeParent,
    }),
    false,
    "straight down on left-opening submenu is not blocked",
  );
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 935, y: 190 },
      prevPoint: { x: 915, y: 185 },
      anchor: anchorL,
      subRect: leftSubRect,
      parentRect: rightEdgeParent,
    }),
    false,
    "moving rightward away from left-opening submenu unlocks",
  );

  // 4. Upward-aligned submenu (near bottom viewport edge)
  const bottomParent = makeRect(100, 600, 180, 30);
  const upSubRect = makeRect(284, 410, 180, 220);
  const anchorUp = { x: 150, y: 615 };
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 210, y: 550 },
      prevPoint: { x: 185, y: 580 },
      anchor: anchorUp,
      subRect: upSubRect,
      parentRect: bottomParent,
    }),
    true,
    "diagonal up-right toward upward-aligned submenu stays protected",
  );
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 150, y: 550 },
      prevPoint: { x: 150, y: 580 },
      anchor: anchorUp,
      subRect: upSubRect,
      parentRect: bottomParent,
    }),
    false,
    "straight upward movement is not trapped",
  );

  // 5. Degenerate / zero-size rects
  assert.equal(
    isPointerMovingTowardSubmenu({
      point: { x: 200, y: 200 },
      prevPoint: { x: 190, y: 190 },
      anchor: anchorR,
      subRect: makeRect(284, 120, 0, 220),
      parentRect,
    }),
    false,
  );

  // 6. Native menu and unmounted DOM menu return no-op and attach zero listeners
  {
    const doc = makeFakeDomNode({ cls: "doc" });
    const menuDom = makeFakeDomNode({ cls: "menu", ownerDocument: doc, isConnected: true });
    const cleanNative = attachSubmenuSafeTriangle({ isNative: true, dom: menuDom }, [{ parentItem: {}, subMenu: {} }]);
    cleanNative();
    assert.equal(menuDom.listenerCount("mousemove"), 0);
    assert.equal(doc.listenerCount("mousemove"), 0);

    const disconnectedDom = makeFakeDomNode({ cls: "menu", ownerDocument: doc, isConnected: false });
    const cleanDisc = attachSubmenuSafeTriangle({ dom: disconnectedDom }, [{ parentItem: {}, subMenu: {} }]);
    cleanDisc();
    assert.equal(disconnectedDom.listenerCount("mousemove"), 0);
  }

  // 7. Full DOM capture-phase interception, replay on exit, idle release, and cleanup on hide()
  {
    const doc = makeFakeDomNode({ cls: "doc" });
    const menuDom = makeFakeDomNode({ cls: "menu", rect: makeRect(100, 90, 180, 180), ownerDocument: doc });
    const parentDom = makeFakeDomNode({ cls: "menu-item has-submenu", rect: makeRect(100, 120, 180, 30), ownerDocument: doc });
    const siblingDom = makeFakeDomNode({ cls: "menu-item", rect: makeRect(100, 150, 180, 30), ownerDocument: doc });
    const sibling2Dom = makeFakeDomNode({ cls: "menu-item", rect: makeRect(100, 180, 180, 30), ownerDocument: doc });
    menuDom.appendChild(parentDom);
    menuDom.appendChild(siblingDom);
    menuDom.appendChild(sibling2Dom);

    const subDom = makeFakeDomNode({ cls: "menu", rect: makeRect(284, 120, 180, 220), ownerDocument: doc });
    let hideCbs = [];
    const menu = {
      dom: menuDom,
      onHide(cb) { hideCbs.push(cb); },
      hide() { for (const cb of hideCbs.splice(0)) cb(); },
    };

    const siblingBubbleEvents = [];
    for (const type of ["pointerover", "mouseover", "mouseenter", "mousemove"]) {
      siblingDom.addEventListener(type, (e) => siblingBubbleEvents.push({ type: e.type, x: e.clientX, y: e.clientY }));
    }
    const sibling2BubbleEvents = [];
    for (const type of ["mouseover", "mouseenter", "mousemove"]) {
      sibling2Dom.addEventListener(type, (e) => sibling2BubbleEvents.push({ type: e.type, x: e.clientX, y: e.clientY }));
    }

    attachSubmenuSafeTriangle(
      menu,
      [{ parentItem: { dom: parentDom }, subMenu: { dom: subDom } }],
      { idleMs: 25, padY: 8 },
    );

    // Activate parent item
    parentDom.dispatchEvent(makePointerEvent("mousemove", 150, 135));
    // Move diagonally across siblingDom toward right-opening subDom -> should be intercepted!
    const evOver = makePointerEvent("mouseover", 190, 160);
    const evEnter = makePointerEvent("mouseenter", 190, 160);
    const evMove = makePointerEvent("mousemove", 205, 165);
    siblingDom.dispatchEvent(evOver);
    siblingDom.dispatchEvent(evEnter);
    siblingDom.dispatchEvent(evMove);
    assert.equal(Boolean(evOver._stopped), true);
    assert.equal(Boolean(evEnter._stopped), true);
    assert.equal(Boolean(evMove._stopped), true);
    assert.equal(siblingBubbleEvents.length, 0, "diagonal crossing over sibling must not activate sibling");

    // Reversing leftward / leaving triangle while still over siblingDom replays hover onto siblingDom
    const evReverse = makePointerEvent("mousemove", 160, 165);
    siblingDom.dispatchEvent(evReverse);
    assert.equal(Boolean(evReverse._stopped), false);
    assert.ok(siblingBubbleEvents.some((e) => e.type === "pointerover"), "exiting safe triangle replays pointerover on suppressed sibling");
    assert.ok(siblingBubbleEvents.some((e) => e.type === "mouseover"), "exiting safe triangle replays mouseover on suppressed sibling");
    assert.ok(siblingBubbleEvents.some((e) => e.type === "mouseenter"), "exiting safe triangle replays mouseenter on suppressed sibling");

    // Straight downward movement from parentDom onto sibling2Dom is NOT suppressed
    parentDom.dispatchEvent(makePointerEvent("mousemove", 140, 135));
    const evDown = makePointerEvent("mouseover", 140, 190);
    sibling2Dom.dispatchEvent(evDown);
    assert.equal(Boolean(evDown._stopped), false, "straight downward motion is never blocked");
    assert.equal(sibling2BubbleEvents.length, 1);

    // Idle timeout inside triangle releases suppressed sibling
    siblingBubbleEvents.length = 0;
    parentDom.dispatchEvent(makePointerEvent("mousemove", 150, 135));
    siblingDom.dispatchEvent(makePointerEvent("mouseover", 200, 165));
    assert.equal(siblingBubbleEvents.length, 0);
    await new Promise((r) => setTimeout(r, 45));
    assert.ok(siblingBubbleEvents.some((e) => e.type === "pointerover"), "idle timeout replays pointerover");
    assert.ok(siblingBubbleEvents.some((e) => e.type === "mouseover"), "idle timeout replays mouseover");
    assert.ok(siblingBubbleEvents.some((e) => e.type === "mousemove"), "idle timeout replays mousemove");

    // menu.hide() aborts all attached listeners
    assert.ok(menuDom.listenerCount("mousemove") > 0);
    assert.ok(doc.listenerCount("mousemove") > 0);
    menu.hide();
    assert.equal(menuDom.listenerCount("mousemove"), 0);
    assert.equal(doc.listenerCount("mousemove"), 0);
  }

  console.log("PASS unit-submenu-aim: safe-triangle geometry, capture interception, replay, idle release, and cleanup verified");
})();
