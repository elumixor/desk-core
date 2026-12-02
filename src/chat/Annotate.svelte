<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons";

  /**
   * A picture opened from its chip, to mark up before it is sent: arrows (the default), boxes, text and a pen, in a few
   * colours. A mark drawn past an edge grows the picture to hold it, the new margin in the colour of the picture's
   * corner. A mark is picked by clicking it: dragged to move, recoloured by a swatch, gone with Delete. Done (Enter)
   * gives back a PNG; Esc leaves the picture as it was.
   */
  let { src, ondone, oncancel }: { src: string; ondone: (png: string) => void; oncancel: () => void } = $props();

  type Tool = "arrow" | "rect" | "text" | "pen";
  type Point = readonly [number, number];
  type Mark =
    | { readonly kind: "arrow"; readonly color: string; readonly from: Point; readonly to: Point }
    | { readonly kind: "rect"; readonly color: string; readonly from: Point; readonly to: Point }
    | { readonly kind: "text"; readonly color: string; readonly at: Point; readonly text: string }
    | { readonly kind: "pen"; readonly color: string; readonly points: readonly Point[] };
  type Box = readonly [number, number, number, number];

  const COLORS = ["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ffffff", "#111111"];
  const TOOLS: readonly { tool: Tool; icon: IconName; title: string; key: string }[] = [
    { tool: "arrow", icon: "arrowUpRight", title: "arrow (A)", key: "a" },
    { tool: "rect", icon: "square", title: "box (R)", key: "r" },
    { tool: "text", icon: "type", title: "text (T)", key: "t" },
    { tool: "pen", icon: "pencil", title: "pen (P)", key: "p" },
  ];
  const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

  let image = $state<HTMLImageElement>();
  let width = $state(0);
  let height = $state(0);
  /** The colour a grown margin is filled with: the picture's top-left pixel. */
  let edge = $state("#ffffff");
  let marks = $state<readonly Mark[]>([]);
  let past = $state<(readonly Mark[])[]>([]);
  let future = $state<(readonly Mark[])[]>([]);
  let draft = $state<Mark | undefined>();
  let picked = $state<number | undefined>();
  let tool = $state<Tool>("arrow");
  let color = $state(COLORS[0]!);
  /** The text being typed: where, and which mark it replaces. */
  let typing = $state<{ at: Point; text: string; replaces?: number; color: string } | undefined>();
  let svg = $state<SVGSVGElement>();
  let stageWidth = $state(0);
  let stageHeight = $state(0);
  let drag: { start: Point; mark: Mark; index: number; moved: boolean } | undefined;

  /** One stroke's width: a screenshot at 2x gets thicker marks than a small picture, so they read the same. */
  const unit = $derived(Math.max(1.5, Math.max(width, height) / 400));
  const fontSize = $derived(unit * 9);
  const measure = typeof document === "undefined" ? undefined : document.createElement("canvas").getContext("2d");

  onMount(() => {
    const img = new Image();
    img.onload = () => {
      width = img.naturalWidth;
      height = img.naturalHeight;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
      const [r = 255, g = 255, b = 255, a = 255] = ctx?.getImageData(0, 0, 1, 1).data ?? [];
      edge = a < 128 ? "#ffffff" : `rgb(${r}, ${g}, ${b})`;
      image = img;
    };
    img.src = src;
  });

  const textWidth = (text: string) => {
    if (!measure) return text.length * fontSize * 0.6;
    measure.font = `700 ${fontSize}px ${FONT}`;
    return measure.measureText(text).width;
  };

  /** What a mark covers, with room for its stroke. */
  function boxOf(mark: Mark): Box {
    const pad = unit * 3;
    const points = mark.kind === "pen" ? mark.points : mark.kind === "text" ? [mark.at, [mark.at[0] + textWidth(mark.text), mark.at[1] + fontSize * 1.2] as Point] : [mark.from, mark.to];
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
  }

  /** The picture and every mark: the canvas grows past an edge as soon as a mark does. */
  const bounds = $derived.by((): Box => {
    let [x0, y0, x1, y1] = [0, 0, width, height];
    const all = draft ? [...marks, draft] : marks;
    for (const mark of all) {
      const [a, b, c, d] = boxOf(mark);
      [x0, y0, x1, y1] = [Math.min(x0, a), Math.min(y0, b), Math.max(x1, c), Math.max(y1, d)];
    }
    return [Math.floor(x0), Math.floor(y0), Math.ceil(x1), Math.ceil(y1)];
  });
  const viewWidth = $derived(bounds[2] - bounds[0]);
  const viewHeight = $derived(bounds[3] - bounds[1]);
  /** Fits the stage, never larger than the picture itself. */
  const scale = $derived(viewWidth && viewHeight ? Math.min(stageWidth / viewWidth, stageHeight / viewHeight, 1) : 0);

  /** A tapered arrow, thin at the tail and wide at the head, as one shape. */
  function arrowPath(from: Point, to: Point) {
    const [x1, y1] = from;
    const [x2, y2] = to;
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
    const [nx, ny] = [-uy, ux];
    const head = Math.min(length * 0.5, unit * 8);
    const half = head * 0.55;
    const tail = unit * 0.35;
    const neck = unit * 1.25;
    const at = (along: number, side: number): string => `${x1 + ux * along + nx * side},${y1 + uy * along + ny * side}`;
    return [at(0, tail), at(length - head * 0.75, neck), at(length - head, half), `${x2},${y2}`, at(length - head, -half), at(length - head * 0.75, -neck), at(0, -tail)].join(" ");
  }

  const outline = (fill: string) => (fill === "#ffffff" ? "#111111" : "#ffffff");

  function toImage(event: PointerEvent | MouseEvent): Point {
    const matrix = svg?.getScreenCTM()?.inverse();
    if (!svg || !matrix) return [0, 0];
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return [point.x, point.y];
  }

  function toStage(at: Point) {
    const matrix = svg?.getScreenCTM();
    const host = svg?.parentElement?.getBoundingClientRect();
    if (!matrix || !host) return { left: 0, top: 0 };
    const point = new DOMPoint(at[0], at[1]).matrixTransform(matrix);
    return { left: point.x - host.left, top: point.y - host.top };
  }

  const segmentDistance = (p: Point, a: Point, b: Point) => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };

  function hit(p: Point) {
    const near = unit * 4;
    for (let i = marks.length - 1; i >= 0; i--) {
      const mark = marks[i]!;
      if (mark.kind === "arrow" && segmentDistance(p, mark.from, mark.to) < near) return i;
      if (mark.kind === "pen" && mark.points.some((q, j) => j > 0 && segmentDistance(p, mark.points[j - 1]!, q) < near)) return i;
      if (mark.kind === "rect") {
        const [[ax, ay], [bx, by]] = [mark.from, mark.to];
        const corners: Point[] = [[ax, ay], [bx, ay], [bx, by], [ax, by]];
        if (corners.some((q, j) => segmentDistance(p, q, corners[(j + 1) % 4]!) < near)) return i;
      }
      if (mark.kind === "text") {
        const [x0, y0, x1, y1] = boxOf(mark);
        if (p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1) return i;
      }
    }
    return undefined;
  }

  function commit(next: readonly Mark[]) {
    past = [...past, marks];
    future = [];
    marks = next;
  }

  function undo() {
    const last = past.at(-1);
    if (!last) return;
    future = [marks, ...future];
    past = past.slice(0, -1);
    marks = last;
    picked = undefined;
  }

  function redo() {
    const next = future[0];
    if (!next) return;
    past = [...past, marks];
    future = future.slice(1);
    marks = next;
    picked = undefined;
  }

  const moved = (mark: Mark, dx: number, dy: number): Mark => {
    const shift = (p: Point): Point => [p[0] + dx, p[1] + dy];
    if (mark.kind === "pen") return { ...mark, points: mark.points.map(shift) };
    if (mark.kind === "text") return { ...mark, at: shift(mark.at) };
    return { ...mark, from: shift(mark.from), to: shift(mark.to) };
  };

  function finishTyping() {
    if (!typing) return;
    const { at, text, replaces, color: fill } = typing;
    typing = undefined;
    const others = replaces === undefined ? marks : marks.filter((_, i) => i !== replaces);
    if (!text.trim()) return void (replaces !== undefined && commit(others));
    commit([...others, { kind: "text", color: fill, at, text }]);
  }

  function editText(index: number) {
    const mark = marks[index];
    if (mark?.kind !== "text") return;
    picked = undefined;
    typing = { at: mark.at, text: mark.text, replaces: index, color: mark.color };
  }

  function down(event: PointerEvent) {
    if (event.button !== 0) return;
    if (typing) return finishTyping();
    const p = toImage(event);
    const index = hit(p);
    if (index !== undefined) {
      if (tool === "text" && marks[index]!.kind === "text") return editText(index);
      picked = index;
      drag = { start: p, mark: marks[index]!, index, moved: false };
      svg?.setPointerCapture(event.pointerId);
      return;
    }
    picked = undefined;
    if (tool === "text") {
      event.preventDefault();
      typing = { at: [p[0], p[1] - fontSize * 0.6], text: "", color };
      return;
    }
    draft = tool === "pen" ? { kind: "pen", color, points: [p] } : { kind: tool, color, from: p, to: p };
    svg?.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent) {
    if (!drag && !draft) return;
    const p = toImage(event);
    if (drag) {
      const [dx, dy] = [p[0] - drag.start[0], p[1] - drag.start[1]];
      if (!drag.moved && Math.hypot(dx, dy) < unit) return;
      if (!drag.moved) past = [...past, marks];
      drag.moved = true;
      future = [];
      marks = marks.map((m, i) => (i === drag!.index ? moved(drag!.mark, dx, dy) : m));
      return;
    }
    if (draft?.kind === "pen") draft = { ...draft, points: [...draft.points, p] };
    else if (draft && draft.kind !== "text") draft = { ...draft, to: event.shiftKey && draft.kind === "rect" ? square(draft.from, p) : p };
  }

  const square = (from: Point, to: Point): Point => {
    const side = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
    return [from[0] + Math.sign(to[0] - from[0]) * side, from[1] + Math.sign(to[1] - from[1]) * side];
  };

  function up() {
    drag = undefined;
    const made = draft;
    draft = undefined;
    if (!made) return;
    const big =
      made.kind === "pen"
        ? made.points.length > 1
        : made.kind === "text" || (made.kind === "arrow" ? Math.hypot(made.to[0] - made.from[0], made.to[1] - made.from[1]) > unit * 3 : Math.abs(made.to[0] - made.from[0]) > unit * 2 && Math.abs(made.to[1] - made.from[1]) > unit * 2);
    if (big) commit([...marks, made]);
  }

  function dblclick(event: MouseEvent) {
    const index = hit(toImage(event));
    if (index !== undefined) editText(index);
  }

  function pickColor(next: string) {
    color = next;
    if (typing) typing = { ...typing, color: next };
    if (picked !== undefined) commit(marks.map((m, i) => (i === picked ? { ...m, color: next } : m)));
  }

  async function done() {
    finishTyping();
    if (!image || !marks.length) return oncancel();
    const [x0, y0] = bounds;
    const canvas = document.createElement("canvas");
    canvas.width = viewWidth;
    canvas.height = viewHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = edge;
    ctx.fillRect(0, 0, viewWidth, viewHeight);
    ctx.drawImage(image, -x0, -y0);
    const layer = svg?.querySelector(".marks")?.innerHTML ?? "";
    const vector = `<svg xmlns="http://www.w3.org/2000/svg" width="${viewWidth}" height="${viewHeight}" viewBox="${x0} ${y0} ${viewWidth} ${viewHeight}">${layer}</svg>`;
    const drawn = new Image();
    drawn.src = URL.createObjectURL(new Blob([vector], { type: "image/svg+xml" }));
    await drawn.decode();
    ctx.drawImage(drawn, 0, 0);
    URL.revokeObjectURL(drawn.src);
    ondone(canvas.toDataURL("image/png"));
  }

  function key(event: KeyboardEvent) {
    if (typing) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "z") return void (event.preventDefault(), event.shiftKey ? redo() : undo());
    if (mod && event.key.toLowerCase() === "y") return void (event.preventDefault(), redo());
    if (event.key === "Escape") return void (event.preventDefault(), event.stopPropagation(), picked !== undefined ? (picked = undefined) : oncancel());
    if (event.key === "Enter") return void (event.preventDefault(), event.stopPropagation(), done());
    if ((event.key === "Delete" || event.key === "Backspace") && picked !== undefined) {
      event.preventDefault();
      commit(marks.filter((_, i) => i !== picked));
      picked = undefined;
      return;
    }
    if (mod || event.altKey) return;
    const chosen = TOOLS.find((t) => t.key === event.key.toLowerCase());
    if (chosen) tool = chosen.tool;
  }

  const portal = (node: HTMLElement) => {
    document.body.append(node);
    return { destroy: () => node.remove() };
  };
  const focusNow = (node: HTMLInputElement) => {
    requestAnimationFrame(() => node.focus());
  };
</script>

<svelte:window onkeydowncapture={key} />

{#snippet shape(mark: Mark)}
  {#if mark.kind === "arrow"}
    <polygon points={arrowPath(mark.from, mark.to)} fill={mark.color} stroke={mark.color} stroke-width={unit * 0.6} stroke-linejoin="round" />
  {:else if mark.kind === "rect"}
    <rect x={Math.min(mark.from[0], mark.to[0])} y={Math.min(mark.from[1], mark.to[1])} width={Math.abs(mark.to[0] - mark.from[0])} height={Math.abs(mark.to[1] - mark.from[1])} rx={unit * 1.5} fill="none" stroke={mark.color} stroke-width={unit * 1.2} />
  {:else if mark.kind === "pen"}
    <polyline points={mark.points.map((p) => p.join(",")).join(" ")} fill="none" stroke={mark.color} stroke-width={unit * 1.2} stroke-linecap="round" stroke-linejoin="round" />
  {:else}
    <text x={mark.at[0]} y={mark.at[1] + fontSize} font-family={FONT} font-size={fontSize} font-weight="700" fill={mark.color} stroke={outline(mark.color)} stroke-width={fontSize * 0.14} stroke-linejoin="round" paint-order="stroke">{mark.text}</text>
  {/if}
{/snippet}

<div class="annotate" use:portal role="dialog" aria-modal="true" aria-label="Mark up the picture">
  <div class="annotate-bar">
    {#each TOOLS as t (t.tool)}
      <button type="button" class="annotate-tool" class:on={tool === t.tool} title={t.title} aria-label={t.title} onclick={() => (tool = t.tool)}><Icon name={t.icon} size={16} /></button>
    {/each}
    <span class="annotate-sep"></span>
    {#each COLORS as c (c)}
      <button type="button" class="annotate-swatch" class:on={color === c} style:--swatch={c} title="colour" aria-label="colour {c}" onclick={() => pickColor(c)}></button>
    {/each}
    <span class="annotate-sep"></span>
    <button type="button" class="annotate-tool" title="undo (⌘Z)" aria-label="Undo" disabled={!past.length} onclick={undo}><Icon name="undo" size={16} /></button>
    <button type="button" class="annotate-tool" title="redo (⇧⌘Z)" aria-label="Redo" disabled={!future.length} onclick={redo}><Icon name="redo" size={16} /></button>
    <span class="annotate-grow"></span>
    <button type="button" class="annotate-text" onclick={oncancel}>Cancel</button>
    <button type="button" class="annotate-text primary" onclick={() => void done()}>Done</button>
  </div>
  <div class="annotate-stage" bind:clientWidth={stageWidth} bind:clientHeight={stageHeight}>
    {#if image && scale}
      <div class="annotate-canvas" style:width="{viewWidth * scale}px" style:height="{viewHeight * scale}px">
        <svg
          bind:this={svg}
          class="tool-{tool}"
          width={viewWidth * scale}
          height={viewHeight * scale}
          viewBox="{bounds[0]} {bounds[1]} {viewWidth} {viewHeight}"
          role="img"
          aria-label="the picture being marked up"
          onpointerdown={down}
          onpointermove={move}
          onpointerup={up}
          onpointercancel={up}
          ondblclick={dblclick}
        >
          <rect x={bounds[0]} y={bounds[1]} width={viewWidth} height={viewHeight} fill={edge} />
          <image href={src} x="0" y="0" {width} {height} />
          <g class="marks">
            {#each marks as mark, i (i)}
              {#if typing?.replaces !== i}{@render shape(mark)}{/if}
            {/each}
            {#if draft}{@render shape(draft)}{/if}
          </g>
          {#if picked !== undefined && marks[picked]}
            {@const [a, b, c, d] = boxOf(marks[picked]!)}
            <rect class="annotate-picked" x={a} y={b} width={c - a} height={d - b} fill="none" />
          {/if}
        </svg>
        {#if typing}
          {@const place = toStage(typing.at)}
          <input
            class="annotate-input"
            use:focusNow
            style:left="{place.left}px"
            style:top="{place.top}px"
            style:font-size="{fontSize * scale}px"
            style:color={typing.color}
            style:font-family={FONT}
            bind:value={typing.text}
            size={Math.max(4, typing.text.length + 1)}
            onblur={finishTyping}
            onkeydown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") finishTyping();
              if (e.key === "Escape") typing = undefined;
            }}
          />
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .annotate { position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column; gap: 12px; padding: 16px; background: color-mix(in srgb, #000 72%, transparent); backdrop-filter: blur(6px); }
  .annotate-bar { display: flex; align-items: center; gap: 4px; align-self: center; max-width: 100%; padding: 6px; border-radius: 12px; background: var(--surface, #222); box-shadow: var(--float-shadow); color: var(--ink, #eee); }
  .annotate-tool { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border: 0; border-radius: 8px; background: none; color: inherit; opacity: 0.7; }
  .annotate-tool:hover:not(:disabled) { opacity: 1; background: var(--ink-5); }
  .annotate-tool.on { opacity: 1; background: var(--ink-10); }
  .annotate-tool:disabled { opacity: 0.25; }
  .annotate-swatch { width: 20px; height: 20px; margin: 0 2px; padding: 0; border: 2px solid transparent; border-radius: 999px; background: var(--swatch); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink, #fff) 25%, transparent); }
  .annotate-swatch.on { border-color: var(--ink, #fff); }
  .annotate-sep { width: 1px; height: 20px; margin: 0 6px; background: var(--line-2); }
  .annotate-grow { flex: 1; min-width: 16px; }
  .annotate-text { height: 32px; padding: 0 12px; border: 0; border-radius: 8px; background: none; color: inherit; font: 600 var(--ui, 13px) var(--font-ui, inherit); }
  .annotate-text:hover { background: var(--ink-5); }
  .annotate-text.primary { background: var(--accent); color: var(--accent-ink, #fff); }
  .annotate-stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
  .annotate-canvas { position: relative; flex: none; box-shadow: 0 10px 40px rgb(0 0 0 / 0.5); }
  .annotate-canvas svg { display: block; touch-action: none; cursor: crosshair; user-select: none; }
  .annotate-canvas svg.tool-text { cursor: text; }
  .annotate-picked { stroke: #0a84ff; stroke-width: 1.5; stroke-dasharray: 5 4; vector-effect: non-scaling-stroke; pointer-events: none; }
  .annotate-input { position: absolute; margin: 0; padding: 0; border: 0; outline: 1px dashed currentColor; outline-offset: 4px; background: transparent; font-weight: 700; line-height: 1.2; -webkit-text-stroke: 0.5px rgb(0 0 0 / 0.4); }
</style>
