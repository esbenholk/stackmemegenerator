import React, { useEffect, useRef, useState } from "react";
import p5 from "p5";
import Matter from "matter-js";

const { Engine, World, Bodies, Body, Query } = Matter;

// --- helper for label wrapping ---
function wrapText(p, text, x, y, maxWidth, lineHeight) {
  const words = (text || "").split(" ");
  let line = "";
  let lineY = y;

  for (let n = 0; n < words.length; n++) {
    const testLine = line ? line + " " + words[n] : words[n];
    const testWidth = p.textWidth(testLine);
    if (testWidth > maxWidth && n > 0) {
      p.text(line, x, lineY);
      line = words[n];
      lineY += lineHeight;
    } else {
      line = testLine;
    }
  }
  if (line) p.text(line, x, lineY);
}

export default function MemeMaker() {
  // refs
  const sketchContainerRef = useRef(null);
  const p5InstanceRef = useRef(null);
  const sketchRef = useRef(null);

  // NEW: file input ref for PNG upload
  const fileInputRef = useRef(null);

  // mode toggling
  const [mode, setMode] = useState("edit"); // "edit" | "play"
  const modeRef = useRef("edit");
  modeRef.current = mode;

  // blocks
  const [boxesState, setBoxesState] = useState([]);
  const boxesRef = useRef([]);
  boxesRef.current = boxesState;

  const [selectedId, setSelectedId] = useState(null);

  // NEW: block menu open/close
  const [isBlockMenuOpen, setIsBlockMenuOpen] = useState(false);

  // physics
  const physicsRef = useRef({
    engine: null,
    ground: null,
    bodyById: new Map(),
    bodies: [],
  });

  // --- cleanup physics entirely ---
  function cleanupPhysics() {
    const { engine } = physicsRef.current;
    if (engine) {
      World.clear(engine.world, false);
      Engine.clear(engine);
    }
    physicsRef.current = {
      engine: null,
      ground: null,
      bodyById: new Map(),
      bodies: [],
    };
  }

  // --- start physics fresh from box state ---
  function startPhysics() {
    const p = sketchRef.current;
    if (!p) return;

    function getCanvasSize() {
      return {
        width: window.innerWidth,
        height: window.innerHeight,
      };
    }

    p.windowResized = () => {
      const { width, height } = getCanvasSize();
      p.resizeCanvas(width, height);

      // save positions & rebuild world
      stopPhysics();
      startPhysics();
    };

    cleanupPhysics();

    const { width, height } = getCanvasSize();

    const engine = Engine.create();
    const world = engine.world;
    const bodyById = new Map();
    const bodies = [];

    const floorY = height - 0;

    const ground = Bodies.rectangle(width / 2, floorY + 40, width * 2, 40, {
      isStatic: true,
      friction: 1,
    });
    World.add(world, ground);

    // create rigid bodies (rect & image both treated as rectangles)
    boxesRef.current.forEach((box) => {
      const body = Bodies.rectangle(box.x, box.y, box.w, box.h, {
        restitution: 0.05,
        friction: 0.8,
        density: 0.002,
      });
      bodyById.set(box.id, body);
      bodies.push(body);
      World.add(world, body);
    });

    physicsRef.current = {
      engine,
      ground,
      bodyById,
      bodies,
    };
  }

  // --- stop physics and save positions back into box state ---
  function stopPhysics() {
    const { bodyById } = physicsRef.current;
    if (bodyById.size > 0) {
      const updated = boxesRef.current.map((b) => {
        const body = bodyById.get(b.id);
        if (body) {
          return {
            ...b,
            x: body.position.x,
            y: body.position.y,
            angle: body.angle,
          };
        }
        return b;
      });
      boxesRef.current = updated;
      setBoxesState(updated);
    }
    cleanupPhysics();
  }

  // --- toggle physics instead of activate + reset ---
  function togglePhysics() {
    if (modeRef.current === "play") {
      // switch → EDIT MODE
      stopPhysics();
      setMode("edit");
    } else {
      // switch → PHYSICS MODE
      startPhysics();
      setMode("play");
    }
  }

  // --- export PNG ---
  function handleExportPng() {
    const p = sketchRef.current;
    if (p && p.canvas) {
      const link = document.createElement("a");
      link.download = "stack-meme.png";
      link.href = p.canvas.toDataURL("image/png");
      link.click();
    }
  }

  // --- PNG UPLOAD: create an image box ---
  function handleUploadPng(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      const src = ev.target.result; // data URL

      const width = window.innerWidth;
      const height = window.innerHeight;

      const newBox = {
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        type: "image",
        x: width / 2,
        y: height / 2,
        w: 100, // default size (can be resized later)
        h: 100,
        angle: 0,
        label: "",
        src,
      };

      const next = [...boxesRef.current, newBox];
      boxesRef.current = next;
      setBoxesState(next);
      setSelectedId(newBox.id);
    };

    reader.readAsDataURL(file);
    e.target.value = ""; // allow re-uploading same file
  }

  // --- update labels ---
  function updateBoxLabel(id, val) {
    const next = boxesRef.current.map((b) =>
      b.id === id ? { ...b, label: val } : b
    );
    boxesRef.current = next;
    setBoxesState(next);
  }

  // -------------------------- p5 setup ------------------------------
  useEffect(() => {
    const sketch = (p) => {
      sketchRef.current = p;

      function getCanvasSize() {
        return {
          width: window.innerWidth,
          height: window.innerHeight,
        };
      }

      let { width, height } = getCanvasSize();

      // --- EDIT MODE interactions ---
      let dragStart = null; // for creating new rect
      let touchRect = null; // for two-finger rect creation

      // NEW: for dragging / resizing existing boxes
      let draggingBox = null;
      let dragOffset = { x: 0, y: 0 };

      let resizingBox = null;
      let resizeStartMouse = null;
      let resizeStartSize = null;

      // for physics drag in PLAY mode
      let grabbed = null;
      let grabOffset = { x: 0, y: 0 };

      // --- sketchy outline ---
      function makeSketchyRectOutline(w, h) {
        const points = [];
        const segmentsPerEdge = 6;
        const jitter = 2.0;

        function edge(x1, y1, x2, y2) {
          for (let i = 0; i <= segmentsPerEdge; i++) {
            const t = i / segmentsPerEdge;
            const x = p.lerp(x1, x2, t) + p.random(-jitter, jitter);
            const y = p.lerp(y1, y2, t) + p.random(-jitter, jitter);
            points.push({ x, y });
          }
        }

        const hw = w / 2;
        const hh = h / 2;

        edge(-hw, -hh, hw, -hh);
        edge(hw, -hh, hw, hh);
        edge(hw, hh, -hw, hh);
        edge(-hw, hh, -hw, -hh);

        return points;
      }

      // --- image cache for PNG boxes ---
      const imageCache = new Map(); // box.id -> p5.Image

      // --- hit tests (axis-aligned for simplicity) ---
      function hitTestBox(mx, my, box) {
        const halfW = box.w / 2;
        const halfH = box.h / 2;
        return (
          mx >= box.x - halfW &&
          mx <= box.x + halfW &&
          my >= box.y - halfH &&
          my <= box.y + halfH
        );
      }

      function isInResizeHandle(mx, my, box) {
        const handleSize = 14;
        const hx = box.x + box.w / 2;
        const hy = box.y + box.h / 2;
        return (
          mx >= hx - handleSize &&
          mx <= hx + handleSize &&
          my >= hy - handleSize &&
          my <= hy + handleSize
        );
      }

      // draw each box
      function drawBox(box) {
        p.push();
        p.translate(box.x, box.y);
        p.rotate(box.angle || 0);

        const w = box.w;
        const h = box.h;

        if (box.type === "image" && box.src) {
          let img = imageCache.get(box.id);
          if (!img) {
            img = p.loadImage(box.src, (loaded) => {
              imageCache.set(box.id, loaded);
            });
          }

          const cached = imageCache.get(box.id);
          if (cached) {
            p.imageMode(p.CENTER);
            p.noStroke();
            p.image(cached, 0, 0, w, h);
          } else {
            // fallback placeholder while loading
            p.noStroke();
            p.fill(230);
            p.rect(0, 0, w, h, 8);
          }

          // border around image
          p.noFill();
          //   p.stroke(0);
          //   p.strokeWeight(selectedId === box.id ? 2.5 : 1.2);
          p.rect(0, 0, w, h, 8);
        } else {
          // default rect type
          p.noStroke();
          p.fill(245);
          p.rect(0, 0, w, h, 8);

          if (box.outline) {
            p.noFill();
            p.stroke(0);
            p.strokeWeight(selectedId === box.id ? 2.5 : 1.7);
            p.beginShape();
            box.outline.forEach((pt) => p.vertex(pt.x, pt.y));
            p.endShape(p.CLOSE);
          } else {
            p.noFill();
            p.stroke(0);
            p.strokeWeight(selectedId === box.id ? 2.5 : 1.7);
            p.rect(0, 0, w, h, 8);
          }
        }

        p.pop();

        // --- resize handle (bottom-right), only for selected in edit mode ---
        if (modeRef.current === "edit" && selectedId === box.id) {
          const hx = box.x + box.w / 2;
          const hy = box.y + box.h / 2;
          p.noStroke();
          p.fill(0);
          p.rectMode(p.CENTER);
          p.rect(hx, hy, 10, 10, 2);
          p.rectMode(p.CENTER);
        }

        // --- Label (not rotated) ---
        if (box.label) {
          p.fill(0);
          p.noStroke();
          p.textAlign(p.CENTER, p.CENTER);
          p.textSize(12);
          wrapText(p, box.label, box.x, box.y, w * 0.8, 14);
        }
      }

      // finalize rectangle creation
      function finalizeBoxFromCorners(x1, y1, x2, y2) {
        let w = Math.abs(x2 - x1);
        let h = Math.abs(y2 - y1);
        if (w < 10 || h < 10) return;

        const cx = (x1 + x2) / 2;
        const cy = (y1 + y2) / 2;
        const label = window.prompt("Label for this block?", "") || "";

        const newBox = {
          id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
          type: "rect",
          x: cx,
          y: cy,
          w,
          h,
          angle: 0,
          label,
          outline: makeSketchyRectOutline(w, h),
        };

        const next = [...boxesRef.current, newBox];
        boxesRef.current = next;
        setBoxesState(next);
        setSelectedId(newBox.id);
      }

      // --- touch events (two-finger rect creation) ---
      p.touchStarted = () => {
        if (modeRef.current !== "edit") return;

        if (p.touches.length === 2) {
          const [t1, t2] = p.touches;
          touchRect = {
            x1: t1.x,
            y1: t1.y,
            x2: t2.x,
            y2: t2.y,
          };
          return false;
        }
      };

      p.touchMoved = () => {
        if (modeRef.current !== "edit") return;

        if (touchRect && p.touches.length === 2) {
          const [t1, t2] = p.touches;
          touchRect = {
            x1: t1.x,
            y1: t1.y,
            x2: t2.x,
            y2: t2.y,
          };
          return false;
        }
      };

      p.touchEnded = () => {
        if (modeRef.current !== "edit") return;

        if (touchRect && p.touches.length < 2) {
          const { x1, y1, x2, y2 } = touchRect;
          touchRect = null;
          finalizeBoxFromCorners(x1, y1, x2, y2);
          return false;
        }
      };

      // --- p5 lifecycle ---
      p.setup = () => {
        const { width: w, height: h } = getCanvasSize();
        width = w;
        height = h;
        p.createCanvas(width, height);
        p.rectMode(p.CENTER);
        p.textFont("Arial");
      };

      p.draw = () => {
        p.background(255, 255, 255);

        // UPDATE PHYSICS if in play mode
        if (modeRef.current === "play" && physicsRef.current.engine) {
          Engine.update(physicsRef.current.engine, 1000 / 60);

          const { bodyById } = physicsRef.current;
          boxesRef.current.forEach((b) => {
            const body = bodyById.get(b.id);
            if (body) {
              b.x = body.position.x;
              b.y = body.position.y;
              b.angle = body.angle;
            }
          });
        }

        // rectangle preview in edit mode
        if (modeRef.current === "edit") {
          // mouse-drag preview
          if (dragStart) {
            p.noFill();
            p.stroke(0, 0, 0);
            p.strokeWeight(2);
            p.rectMode(p.CORNERS);
            p.rect(dragStart.x, dragStart.y, p.mouseX, p.mouseY);
            p.rectMode(p.CENTER);
          }

          // touch two-finger preview
          if (touchRect) {
            p.noFill();
            p.stroke(0, 0, 0);
            p.strokeWeight(2);
            p.rectMode(p.CORNERS);
            p.rect(touchRect.x1, touchRect.y1, touchRect.x2, touchRect.y2);
            p.rectMode(p.CENTER);
          }
        }

        // draw blocks
        boxesRef.current.forEach(drawBox);
      };

      // ---------------- mouse events ----------------

      p.mousePressed = () => {
        const mx = p.mouseX;
        const my = p.mouseY;

        if (modeRef.current === "edit") {
          const boxes = boxesRef.current;

          // check resize handles first (top-most)
          for (let i = boxes.length - 1; i >= 0; i--) {
            const box = boxes[i];
            if (isInResizeHandle(mx, my, box)) {
              resizingBox = box;
              resizeStartMouse = { x: mx, y: my };
              resizeStartSize = { w: box.w, h: box.h };
              setSelectedId(box.id);
              return;
            }
          }

          // then check for dragging existing box
          for (let i = boxes.length - 1; i >= 0; i--) {
            const box = boxes[i];
            if (hitTestBox(mx, my, box)) {
              draggingBox = box;
              dragOffset.x = mx - box.x;
              dragOffset.y = my - box.y;
              setSelectedId(box.id);
              return;
            }
          }

          // else start drawing a new rect
          dragStart = { x: mx, y: my };
          return;
        }

        if (modeRef.current === "play") {
          const { bodies } = physicsRef.current;
          const mouse = { x: mx, y: my };
          const hits = Query.point(bodies, mouse);

          if (hits.length > 0) {
            grabbed = hits[0];
            grabOffset.x = mouse.x - grabbed.position.x;
            grabOffset.y = mouse.y - grabbed.position.y;
            Body.setVelocity(grabbed, { x: 0, y: 0 });
          }
        }
      };

      p.mouseDragged = () => {
        const mx = p.mouseX;
        const my = p.mouseY;

        if (modeRef.current === "edit") {
          if (resizingBox && resizeStartMouse && resizeStartSize) {
            // simple bottom-right resize
            const dx = mx - resizeStartMouse.x;
            const dy = my - resizeStartMouse.y;

            const newW = Math.max(20, resizeStartSize.w + dx);
            const newH = Math.max(20, resizeStartSize.h + dy);

            resizingBox.w = newW;
            resizingBox.h = newH;

            // 🔁 keep sketchy outline in sync for rects
            if (resizingBox.type === "rect") {
              resizingBox.outline = makeSketchyRectOutline(newW, newH);
            }

            const next = boxesRef.current.map((b) =>
              b.id === resizingBox.id ? { ...resizingBox } : b
            );
            boxesRef.current = next;
            setBoxesState(next);
            return;
          }

          if (draggingBox) {
            draggingBox.x = mx - dragOffset.x;
            draggingBox.y = my - dragOffset.y;

            const next = boxesRef.current.map((b) =>
              b.id === draggingBox.id ? { ...draggingBox } : b
            );
            boxesRef.current = next;
            setBoxesState(next);
            return;
          }

          return;
        }

        if (modeRef.current === "play" && grabbed) {
          Body.setPosition(grabbed, {
            x: mx - grabOffset.x,
            y: my - grabOffset.y,
          });
        }
      };

      p.mouseReleased = () => {
        if (modeRef.current === "play") {
          if (grabbed) {
            Body.setVelocity(grabbed, { x: 0, y: 0 });
            grabbed = null;
          }
          return;
        }

        if (modeRef.current === "edit") {
          if (resizingBox) {
            resizingBox = null;
            resizeStartMouse = null;
            resizeStartSize = null;
            return;
          }

          if (draggingBox) {
            draggingBox = null;
            return;
          }

          // finalize rectangle creation
          if (dragStart) {
            const x1 = dragStart.x;
            const y1 = dragStart.y;
            const x2 = p.mouseX;
            const y2 = p.mouseY;
            dragStart = null;

            finalizeBoxFromCorners(x1, y1, x2, y2);
          }
        }
      };
    };

    p5InstanceRef.current = new p5(sketch, sketchContainerRef.current);

    return () => {
      cleanupPhysics();
      if (p5InstanceRef.current) {
        p5InstanceRef.current.remove();
        p5InstanceRef.current = null;
      }
    };
  }, []);

  // -------------------------------------------------------------------------
  // UI RENDERING
  // -------------------------------------------------------------------------
  return (
    <div className="">
      <div className="top-menu">
        <button onClick={togglePhysics}>
          {mode === "edit" ? "play" : "edit"}
        </button>

        {/* PNG UPLOAD BUTTON */}
        <button onClick={() => fileInputRef.current?.click()} className="">
          Upload PNG
        </button>
        <input
          style={{ display: "none" }}
          ref={fileInputRef}
          type="file"
          accept="image/png"
          className="hidden"
          onChange={handleUploadPng}
        />
      </div>

      <div className="bottom-menu">
        <button
          onClick={() => setIsBlockMenuOpen((open) => !open)}
          className=""
        >
          {isBlockMenuOpen ? "Close blocks" : "Blocks"}
        </button>

        <button onClick={handleExportPng} disabled={boxesState.length === 0}>
          Export PNG
        </button>
      </div>

      {/* canvas */}
      <div ref={sketchContainerRef} className="full" />

      {isBlockMenuOpen && (
        <div className="full" onClick={() => setIsBlockMenuOpen(false)} />
      )}

      {/* animated block menu (replaces old <aside> in bottom-menu) */}
      <aside
        className={`fixedblockmenu ${
          isBlockMenuOpen ? "visible" : "invisible"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-2 space-y-2">
          {boxesState
            .slice()
            .reverse()
            .map((box, idx) => {
              const displayIndex = boxesState.length - idx;
              return (
                <div
                  key={box.id}
                  onClick={() => setSelectedId(box.id)}
                  className={`rounded-lg border px-2.5 py-2 cursor-pointer ${
                    selectedId === box.id
                      ? "border-emerald-400 bg-slate-900/80"
                      : "border-slate-800 bg-slate-900/40 hover:bg-slate-900/70"
                  }`}
                >
                  <input
                    className="w-full bg-slate-900/60 border border-slate-700 rounded-md px-2 py-1 text-[11px] text-slate-100 focus:outline-none focus:border-emerald-400"
                    value={box.label}
                    onChange={(e) => updateBoxLabel(box.id, e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              );
            })}
        </div>
      </aside>
    </div>
  );
}
