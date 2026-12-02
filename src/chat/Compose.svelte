<script lang="ts" module>
  import { isBlank } from "./blank";
  import type { Effort, Upload } from "./host";

  /** The model and effort a conversation runs with: what was asked for, else what it runs with anyway. */
  export interface Prefs {
    readonly model?: string | null;
    readonly effort?: Effort | null;
  }

  /** What sits pinned above the box until the next message is sent or it is dismissed: a reply's quote, a question. */
  export interface Pin {
    readonly icon: "reply" | "help" | "pencil";
    readonly from?: string;
    readonly text: string;
    readonly onDismiss?: () => void;
  }

  export type Submit = (text: string, images: readonly Upload[]) => Promise<void> | void;
</script>

<script lang="ts">
  import { type Snippet, untrack } from "svelte";
  import { loadEmoji, shortcodeEmoji } from "../emoji/emoji";
  import { type EmojiItem, emojiItems } from "../emoji/menu";
  import { emojiTone, rememberEmoji } from "../emoji/used";
  import { chip as refChip } from "../mention/chip";
  import "../mention/refs.css";
  import type { MentionItem, MentionSource, RefResolver } from "../mention/types";
  import ItemList from "../palette/ItemList.svelte";
  import { menuKey } from "../keys";
  import { formatRef, type Ref } from "../refs";
  import { clearDraft, type DraftPart, loadDraft, saveDraft } from "./drafts";
  import { capital, modelName, sizeOf } from "./format";
  import { chatHost, type SlashCommand } from "./host";
  import Annotate from "./Annotate.svelte";
  import Icon from "./Icon.svelte";
  import { el, iconNode } from "./icons";
  import Rings, { type RingMenu } from "./Rings.svelte";
  import { attach as attachVim, type CaretBox, type VimLayer, type VimMode } from "./vim";

  /**
   * The message box every conversation shares: `/` at the start offers the session's slash commands, a pasted image
   * or a long paste becomes a chip right where it was dropped — one message can interleave text and attachments, in
   * order. `@` offers the records `mention` finds (people, pages, chats); the one picked goes in as its pill and is
   * sent as a reference, `[Name](https link)`. A `:` at a word's start offers emoji at once (the recent and popular ones,
   * then by shortcode as letters follow; Enter on a bare `:` still sends), and a known code closed by its colon
   * (`:smile:`) turns into its emoji. Enter sends, shift+enter
   * breaks the line. What he typed and did not send survives a reload, pictures too.
   */
  let {
    placeholder,
    ontext,
    submit,
    draftKey,
    session,
    prefs,
    setPrefs,
    extra,
    mono = false,
    foot = "",
    disabled = "",
    busy = false,
    onstop,
    alert = "",
    ringMenu,
    mention,
    resolve,
  }: {
    placeholder: string;
    /** What is in the box, on every change. */
    ontext?: (text: string, attached: boolean) => void;
    submit: Submit;
    draftKey?: string;
    /** The session whose slash commands `/` offers. */
    session?: () => string | undefined;
    prefs?: () => Prefs | undefined;
    setPrefs?: (changes: Prefs) => Promise<{ error?: string }>;
    /** A control of the host's in the foot, after the effort (pai's "new thread" switch). */
    extra?: Snippet;
    /** The terminal look: `❯`, monospace, a dim foot. */
    mono?: boolean;
    foot?: string;
    /** Why the box takes nothing now, shown in its place. */
    disabled?: string;
    /** A turn is running: an empty box offers to stop it. */
    busy?: boolean;
    onstop?: () => void;
    /** Something that holds what is sent (the account's limit): a red frame round the box, this line in its top edge. */
    alert?: string;
    /** The context ring as a button: pointed at, it turns into one; a click opens these rows. */
    ringMenu?: RingMenu;
    /** What `@` offers: none, and `@` is only an at. */
    mention?: MentionSource;
    /** A picked reference's current look (icon, name), for its pill. */
    resolve?: RefResolver;
  } = $props();

  /** An `@` at a word's start, and what follows it up to the caret. */
  const MENTION = /(?:^|[\s([{"'])@([^\s@][^@\n]{0,40})?$/;
  /** A `:` at a word's start, and the shortcode typed after it up to the caret. */
  const SHORTCODE = /(?:^|[\s([{"']):([\w+-]{0,40})$/;
  /** A shortcode closed by its second colon right before the caret. */
  const CLOSED = /(?:^|[\s([{"']):([\w+-]{1,40}):$/;

  const FAMILIES = ["fable", "opus", "sonnet", "haiku"] as const;
  const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
  const MAX_BYTES = 25 * 1024 * 1024;
  const UNREADABLE = /\.(zip|rar|7z|tar|gz|tgz|bz2|exe|dmg|pkg|app|iso|bin|so|dylib|dll|xls|xlsx|doc|docx|ppt|pptx|key|numbers|pages|mp4|mov|avi|mkv|mp3|wav|m4a)$/i;
  // A paste longer than this collapses into a chip instead of filling the box with raw text.
  const CHUNK_CHARS = 400;
  const CHUNK_LINES = 8;
  const PLAINTEXT = (() => {
    const probe = document.createElement("div");
    probe.contentEditable = "plaintext-only";
    return probe.contentEditable === "plaintext-only";
  })();
  const TOUCH = matchMedia("(pointer: coarse)").matches;

  interface Attachment extends Upload {
    /** A data URL for a picture's thumbnail; a document has none. */
    readonly preview: string;
    readonly size?: number;
  }
  type Chip = { kind: "image" | "file"; attachment: Attachment } | { kind: "text"; text: string } | { kind: "ref"; ref: Ref };

  let input = $state<HTMLDivElement>();
  let picker = $state<HTMLInputElement>();
  let note = $state("");
  let pin = $state<Pin | null>(null);
  let shownPlaceholder = $state<string | undefined>();
  let suggestions = $state<{ label: string; hint?: string; insert: string }[]>([]);
  let active = $state(0);
  /** The `@` or `:` menu while one is open: what was typed after it, and what answers to it. */
  let lookup = $state<{ kind: "mention" | "emoji"; query: string } | null>(null);
  let found = $state<readonly (MentionItem | EmojiItem)[]>([]);
  let foundLit = $state(0);
  /** The arrows moved through the menu since it opened. */
  let browsed = false;
  let finding = $state(false);
  let modelButton = $state<HTMLButtonElement>();
  let effortButton = $state<HTMLButtonElement>();
  let prefsShown = $state<Prefs | undefined>();
  const chips = new WeakMap<HTMLElement, Chip>();
  let slash: SlashCommand[] | undefined;
  let menuNode: Text | undefined;
  let menuStart = -1;
  let saving: ReturnType<typeof setTimeout> | undefined;
  const storeKey = $derived(draftKey ? `pai.draft:${draftKey}` : undefined);
  let vimLayer: VimLayer | undefined;
  let vimMode = $state<VimMode>("insert");
  let vimCaret = $state<CaretBox | null>(null);
  let empty = $state(true);
  let dropping = $state(false);
  /** The picture chip pointed at, for its larger look, and the one opened to mark up. */
  let peek = $state<{ src: string; rect: DOMRect } | undefined>();
  let marking = $state<{ span: HTMLElement; src: string } | undefined>();

  $effect(() => {
    const box = input;
    if (!box || !chatHost().vim() || TOUCH) return;
    const layer = attachVim(box, {
      // The layer reports from DOM events, and a blur can fire while Svelte removes the box inside a block
      // effect (its chat swapped or faded out): written untracked, those writes are not mutations of the block.
      onmode: (mode) =>
        untrack(() => {
          vimMode = mode;
          if (mode !== "insert") closeMenu();
        }),
      oncaret: (caret) => untrack(() => (vimCaret = caret)),
      onchange: () =>
        untrack(() => {
          closeMenu();
          keepDraft();
        }),
      cloneChip: (chip) => chipNode(chips.get(chip)!),
    });
    vimLayer = layer;
    return () => {
      layer.detach();
      vimLayer = undefined;
      vimMode = "insert";
      vimCaret = null;
    };
  });

  $effect(() => {
    void chatHost().usage();
    prefsShown = prefs?.();
  });

  /** Says something else in the empty box for a while; none puts the usual words back. */
  export const setPlaceholder = (text?: string) => (shownPlaceholder = text);
  const toBody = (node: HTMLElement) => {
    document.body.append(node);
    return { destroy: () => node.remove() };
  };
  export const setNote = (text: string) => (note = text);
  export const focus = () => input?.focus();
  export const refreshPrefs = () => (prefsShown = prefs?.());

  /** An alias (`opus`, `opus[1m]`) reads as the model it stands for, "Opus 5.5"; a full id as itself. */
  let aliasNames = $state<Readonly<Record<string, string>>>({});
  const modelLabel = $derived.by(() => {
    const model = prefsShown?.model;
    if (!model) return "";
    const alias = /^(fable|opus|sonnet|haiku)(\[1m\])?$/i.exec(model);
    const name = alias && aliasNames[alias[1]!.toLowerCase()];
    return name ? `${name}${alias[2] ? " 1M" : ""}` : capital(modelName(model));
  });
  $effect(() => {
    if (!prefsShown?.model || Object.keys(aliasNames).length) return;
    void models().then((list) => (aliasNames = Object.fromEntries(list.map((m) => [m.value, m.label]))));
  });
  export function setPin(next: Pin | null) {
    pin = next;
    if (next) input?.focus();
  }
  const dismissPin = () => {
    const was = pin;
    pin = null;
    was?.onDismiss?.();
  };

  /** Nothing typed: blank lines he typed count as typed, the browser's lone placeholder break does not. */
  const blank = (box: HTMLElement) => isBlank(box.textContent ?? "", box.querySelectorAll("br").length, Boolean(box.querySelector(".inline-chip")));
  /** A true-empty element is what the CSS placeholder hooks on; a stray trailing `<br>` would hide it. */
  const settle = () => {
    if (input && blank(input)) input.replaceChildren();
  };
  const selectionRange = () => {
    const sel = window.getSelection();
    return sel?.rangeCount && input?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : undefined;
  };
  const endRange = () => {
    const r = document.createRange();
    r.selectNodeContents(input!);
    r.collapse(false);
    return r;
  };

  function chipNode(chip: Chip) {
    if (chip.kind === "ref") {
      const made = refChip(chip.ref, resolve?.(chip.ref.urn), true);
      made.el.classList.add("inline-chip", "ref-chip");
      chips.set(made.el, chip);
      return made.el;
    }
    const body =
      chip.kind === "text"
        ? [iconNode("file", 11), el("span", {}, `Pasted text · ${chip.text.length.toLocaleString()} chars`)]
        : chip.kind === "image"
          ? [el("img", { src: chip.attachment.preview, alt: "" }), el("span.chip-label", {}, imageLabel(chip.attachment))]
          : [iconNode("file", 11), el("span", {}, `${chip.attachment.name ?? "file"} · ${sizeOf(chip.attachment.size ?? 0)}`)];
    const span = el("span", { class: `chip inline-chip ${chip.kind}`, contenteditable: "false" }, ...body);
    if (chip.kind === "image") {
      span.title = "click to mark up";
      span.addEventListener("mouseenter", () => (peek = { src: currentPreview(span), rect: span.getBoundingClientRect() }));
      span.addEventListener("mouseleave", () => (peek = undefined));
      span.addEventListener("click", (event) => {
        if ((event.target as HTMLElement).closest(".chip-remove")) return;
        peek = undefined;
        marking = { span, src: currentPreview(span) };
      });
    }
    const remove = el("button.chip-remove", { type: "button", tabindex: -1, title: "remove", onmousedown: (e: Event) => e.preventDefault() }, iconNode("x", 10));
    remove.addEventListener("click", () => {
      span.remove();
      settle();
      input?.focus();
    });
    span.append(remove);
    chips.set(span, chip);
    return span;
  }

  /** A pasted screenshot is "image.png" to the browser: it reads as "Image", a named file as its name. */
  const imageLabel = (attachment: Attachment) => {
    const name = attachment.name && !/^image\.\w+$/i.test(attachment.name) ? attachment.name : "Image";
    return attachment.size ? `${name} · ${sizeOf(attachment.size)}` : name;
  };
  const currentPreview = (span: HTMLElement) => {
    const chip = chips.get(span);
    return chip?.kind === "image" ? chip.attachment.preview : "";
  };

  /** The marked-up picture takes the chip's place, same spot in the message. */
  function marked(png: string) {
    const target = marking;
    marking = undefined;
    const chip = target && chips.get(target.span);
    if (!target || chip?.kind !== "image") return;
    const data = png.slice(png.indexOf(",") + 1);
    const name = chip.attachment.name?.replace(/\.\w+$/, ".png");
    const attachment: Attachment = { media_type: "image/png", data, preview: png, name, size: Math.floor((data.length * 3) / 4) };
    chips.set(target.span, { kind: "image", attachment });
    target.span.querySelector("img")?.setAttribute("src", png);
    const label = target.span.querySelector(".chip-label");
    if (label) label.textContent = imageLabel(attachment);
    keepDraft();
    input?.focus();
  }

  /** Drops a chip at the caret (or the end), with room for the caret right after it. */
  function insertChip(chip: Chip) {
    const range = selectionRange() ?? endRange();
    range.deleteContents();
    const spacer = document.createTextNode(" ");
    range.insertNode(spacer);
    const before = document.createRange();
    before.setStartBefore(spacer);
    before.collapse(true);
    before.insertNode(chipNode(chip));
    const after = document.createRange();
    after.setStart(spacer, 1);
    after.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(after);
    settle();
    input?.focus();
    keepDraft();
  }

  const refuse = (file: File) =>
    file.size > MAX_BYTES ? `${file.name} is ${sizeOf(file.size)} — the limit is ${sizeOf(MAX_BYTES)}` : !file.size ? `${file.name} is empty` : UNREADABLE.test(file.name) ? `${file.name} is a kind the model cannot read — put it in a repo and say where` : undefined;
  const readFile = (file: File) =>
    new Promise<Attachment>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => {
        const url = String(reader.result);
        resolve({ media_type: file.type, data: url.slice(url.indexOf(",") + 1), preview: file.type.startsWith("image/") ? url : "", name: file.name, size: file.size });
      };
      reader.readAsDataURL(file);
    });
  async function offer(file: File) {
    const why = refuse(file);
    if (why) return void (note = why);
    note = "";
    insertChip({ kind: file.type.startsWith("image/") ? "image" : "file", attachment: await readFile(file) });
  }

  async function paste(event: ClipboardEvent) {
    const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) {
      event.preventDefault();
      for (const file of files) await offer(file);
      return;
    }
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (text.length > CHUNK_CHARS || text.split("\n").length > CHUNK_LINES) {
      event.preventDefault();
      insertChip({ kind: "text", text });
    }
  }

  const closeMenu = () => {
    suggestions = [];
    menuNode = undefined;
    menuStart = -1;
    lookup = null;
    found = [];
  };

  $effect(() => {
    const current = lookup;
    const source = current?.kind === "emoji" ? emojiItems : mention;
    if (!current || !source) return;
    let live = true;
    finding = true;
    Promise.resolve(source(current.query)).then(
      (items) => {
        if (!live) return;
        found = items;
        foundLit = 0;
        finding = false;
        // A shortcode nothing answers to is just text; so is an `@` when a space follows a word nothing answers to.
        if (!items.length && (current.kind === "emoji" || /\s$/.test(current.query))) closeMenu();
      },
      () => {
        if (live) finding = false;
      },
    );
    return () => {
      live = false;
    };
  });

  function pickFound(item: MentionItem | EmojiItem | undefined) {
    if (!item) return closeMenu();
    if ("urn" in item) pickMention(item);
    else pickEmoji(item.glyph);
  }

  /** The `:query` before the caret becomes the emoji, with a space after it to type on. */
  function pickEmoji(emoji: string) {
    rememberEmoji(emoji);
    pick({ insert: `${emoji} ` });
  }

  /** The `@query` before the caret becomes the picked record's pill, with a space after it to type on. */
  function pickMention(item: MentionItem | undefined) {
    const node = menuNode;
    const start = menuStart;
    closeMenu();
    if (!item || !node?.isConnected || start < 0) return;
    const caret = selectionRange();
    const end = caret?.collapsed && caret.startContainer === node ? caret.startOffset : node.length;
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    range.deleteContents();
    const spacer = document.createTextNode(" ");
    range.insertNode(spacer);
    range.insertNode(chipNode({ kind: "ref", ref: { urn: item.urn, label: item.label } }));
    const after = document.createRange();
    after.setStart(spacer, 1);
    after.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(after);
    input?.focus();
    settle();
    keepDraft();
  }
  function pick(item: { insert: string }) {
    const node = menuNode;
    if (!node?.isConnected) return closeMenu();
    const caret = selectionRange();
    const end = caret?.collapsed && caret.startContainer === node ? caret.startOffset : node.length;
    node.textContent = `${node.textContent!.slice(0, menuStart)}${item.insert}${node.textContent!.slice(end)}`;
    const at = menuStart + item.insert.length;
    closeMenu();
    input?.focus();
    const range = document.createRange();
    range.setStart(node, at);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    keepDraft();
  }
  // The commands are the process's own: skills, plugins, and Claude Code's built-ins that make sense off a terminal.
  async function showCommands(query: string) {
    const id = session?.();
    if (!id) return closeMenu();
    slash ??= [...(await chatHost().commands(id).catch(() => []))];
    const q = query.toLowerCase();
    suggestions = slash
      .filter((c) => c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name))
      .slice(0, 10)
      .map((c) => ({ label: `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}`, hint: c.description, insert: `/${c.name} ` }));
    active = 0;
  }

  // Never `normalize()` the box: Chrome keeps the placeholder after a final line break as its own text node, and
  // merged into the text it reads as a typed line (an extra blank line, and the next Shift+Enter does nothing).
  function typed() {
    settle();
    keepDraft();
    if (vimLayer && vimLayer.mode !== "insert") return closeMenu();
    const range = selectionRange();
    const node = range?.collapsed ? range.startContainer : undefined;
    if (!node || node.nodeType !== Node.TEXT_NODE) return closeMenu();
    const text = node as Text;
    const before = text.textContent!.slice(0, range!.startOffset);
    // A command only reads as one at the very start of the message.
    if (!text.previousSibling && before.startsWith("/") && !/\s/.test(before)) {
      menuNode = text;
      menuStart = 0;
      return void showCommands(before.slice(1));
    }
    const code = CLOSED.exec(before)?.[1];
    const emoji = code && shortcodeEmoji(code.toLowerCase(), emojiTone());
    if (code && emoji) {
      menuNode = text;
      menuStart = before.length - code.length - 2;
      rememberEmoji(emoji);
      return pick({ insert: emoji });
    }
    const colon = SHORTCODE.exec(before);
    // The emoji load as soon as a `:` starts a word, so the colon that closes a code finds its emoji.
    if (colon) void loadEmoji().catch(() => undefined);
    if (colon) return openLookup("emoji", colon[1] ?? "", text, before.length - (colon[1] ?? "").length - 1);
    const at = mention ? MENTION.exec(before) : null;
    if (at) return openLookup("mention", at[1] ?? "", text, before.length - (at[1] ?? "").length - 1);
    closeMenu();
  }

  /** The `@` or `:` menu for what follows the sign at `start` in `node`; rows of the other menu never linger in it. */
  function openLookup(kind: "mention" | "emoji", query: string, node: Text, start: number) {
    if (lookup?.kind !== kind) found = [];
    if (!lookup) browsed = false;
    menuNode = node;
    menuStart = start;
    suggestions = [];
    lookup = { kind, query };
  }

  /** What is in the box: the text with its pasted chunks in place, and the attachments. */
  function contents() {
    let text = "";
    const images: Upload[] = [];
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) return void (text += node.textContent ?? "");
      if (node.nodeName === "BR") return void (text += "\n");
      const chip = node instanceof HTMLElement ? chips.get(node) : undefined;
      if (chip?.kind === "image" || chip?.kind === "file") return void images.push({ media_type: chip.attachment.media_type, data: chip.attachment.data, name: chip.attachment.name });
      if (chip?.kind === "text") return void (text += `\n<pasted_content>\n${chip.text}\n</pasted_content>\n`);
      if (chip?.kind === "ref") return void (text += formatRef(chip.ref));
      node.childNodes.forEach(walk);
    };
    input?.childNodes.forEach(walk);
    return { text: text.replace(/ /g, " ").trim(), images };
  }

  /** The box as draft parts, in the order he typed them, so a reload puts the chips back where they were. */
  function parts(): DraftPart[] {
    const out: DraftPart[] = [];
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) return void out.push({ kind: "text", text: node.textContent ?? "" });
      if (node.nodeName === "BR") return void out.push({ kind: "text", text: "\n" });
      const chip = node instanceof HTMLElement ? chips.get(node) : undefined;
      if (chip?.kind === "image" || chip?.kind === "file") return void out.push({ kind: "image", ...chip.attachment });
      if (chip?.kind === "text") return void out.push({ kind: "paste", text: chip.text });
      if (chip?.kind === "ref") return void out.push({ kind: "ref", ...chip.ref });
      node.childNodes.forEach(walk);
    };
    input?.childNodes.forEach(walk);
    return out.filter((p) => p.kind !== "text" || p.text);
  }
  function keepDraft() {
    empty = !input?.textContent?.trim() && !input?.querySelector(".inline-chip");
    if (ontext) {
      const { text, images } = contents();
      ontext(text, images.length > 0);
    }
    const key = storeKey;
    if (!key) return;
    clearTimeout(saving);
    saving = setTimeout(() => void saveDraft(key, parts()), 300);
  }

  // What he typed last time and never sent, chips and all, put back in order.
  $effect(() => {
    const key = storeKey;
    const box = input;
    if (!key || !box) return;
    void loadDraft(key).then((stored) => {
      if (!stored.length || !blank(box)) return;
      put(box, stored);
      empty = false;
      settle();
      vimLayer?.load();
    });
  });

  function put(box: HTMLElement, stored: readonly DraftPart[]) {
      for (const part of stored) {
        if (part.kind === "image") box.append(chipNode({ kind: part.preview ? "image" : "file", attachment: { media_type: part.media_type, data: part.data, preview: part.preview, name: part.name, size: part.size } }));
        else if (part.kind === "paste") box.append(chipNode({ kind: "text", text: part.text }));
        else if (part.kind === "ref") box.append(chipNode({ kind: "ref", ref: { urn: part.urn, label: part.label } }));
        else
          for (const [i, line] of part.text.split("\n").entries()) {
            if (i) box.append(document.createElement("br"));
            if (line) box.append(document.createTextNode(line));
          }
      }
  }

  /** Into the box at the caret, unsent, so he goes on writing: words from elsewhere (a log line, an error). */
  export function insertText(text: string) {
    const range = selectionRange() ?? endRange();
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    input?.focus();
    typed();
  }
  /** A file for the message, as if pasted (a capture of the page). */
  export const attachFile = offer;

  function dragOver(event: DragEvent) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dropping = true;
  }
  async function drop(event: DragEvent) {
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!files.length) return;
    event.preventDefault();
    dropping = false;
    for (const file of files) await offer(file);
  }

  /** Replaces what is in the box (a message taken back to rewrite). */
  export function fill(next: readonly DraftPart[]) {
    if (!input) return;
    clearTimeout(saving);
    input.replaceChildren();
    put(input, next);
    settle();
    vimLayer?.load();
    empty = false;
    input.focus();
  }

  async function send() {
    if (disabled) return;
    const { text, images } = contents();
    if (!text && !images.length) return;
    input?.replaceChildren();
    settle();
    closeMenu();
    vimLayer?.load();
    empty = true;
    clearTimeout(saving);
    if (storeKey) void clearDraft(storeKey);
    await submit(text, images);
  }

  function keydown(event: KeyboardEvent) {
    if (lookup) {
      const key = menuKey(event);
      if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        if (found.length) foundLit = (foundLit + (key === "ArrowDown" ? 1 : found.length - 1)) % found.length;
        browsed = true;
        return;
      }
      // A bare `:` offers emoji before anything is typed: Enter there still sends, unless the arrows chose one.
      const bare = lookup.kind === "emoji" && !lookup.query && !browsed;
      if ((key === "Enter" || key === "Tab") && found.length && !bare) {
        event.preventDefault();
        return pickFound(found[foundLit]);
      }
      if (key === "Escape") {
        event.preventDefault();
        return closeMenu();
      }
    }
    if (suggestions.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        active = (active + (event.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length;
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const chosen = suggestions[active];
        if (chosen) pick(chosen);
        return;
      }
      if (event.key === "Escape") return closeMenu();
    }
    if (vimLayer?.keydown(event)) return;
    if (event.key === "Escape" && pin) return dismissPin();
    if (event.key === "Escape" && busy) return onstop?.();
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  async function models() {
    const latest = await chatHost().models().catch(() => ({}) as Readonly<Record<string, { readonly id: string; readonly name: string }>>);
    return FAMILIES.filter((f) => latest[f] || f !== "fable").map((f) => ({ value: f, label: latest[f]?.name.replace(/^Claude /, "") ?? capital(f) }));
  }
  async function choose(changes: Prefs) {
    const result = (await setPrefs?.(changes)) ?? {};
    note = result.error ?? "";
    refreshPrefs();
  }
  async function openModels() {
    const current = prefsShown?.model;
    const list = await models();
    if (modelButton) chatHost().menu(modelButton, list.map((m) => ({ label: m.label, on: Boolean(current) && modelName(current).split(" ")[0] === m.value, pick: () => void choose({ model: m.value }) })));
  }
  function openEfforts() {
    const current = prefsShown?.effort;
    if (effortButton) chatHost().menu(effortButton, EFFORTS.map((e) => ({ label: e, on: current === e, pick: () => void choose({ effort: e }) })));
  }
</script>


<footer class="compose {mono ? 'tui-compose' : 'chat-compose'}" class:dropping class:alerted={Boolean(alert)} ondragover={dragOver} ondragleave={() => (dropping = false)} ondrop={drop}>
  {#if alert}<span class="compose-alert" role="status">{alert}</span>{/if}
  {#if pin}
    <div class="compose-pin">
      <span class="ellipsis quote-pin"><Icon name={pin.icon} size={10} />{#if pin.from}<b>{pin.from}</b>:{/if} {pin.text}</span>
      <button class="iconbtn slim" title="not answering this (esc)" aria-label="Dismiss" onclick={dismissPin}><Icon name="x" size={11} /></button>
    </div>
  {/if}
  {#if lookup}
    <div class="compose-mention-menu">
      <ItemList items={found} bind:selected={foundLit} onpick={pickFound} loading={finding} dense empty={lookup.query ? "Nothing by that name" : "Type a name"} />
    </div>
  {/if}
  {#if suggestions.length}
    <div class="mentions">
      {#each suggestions as item, i (item.insert)}
        <button class="mention" class:active={i === active} onmousedown={(e) => (e.preventDefault(), pick(item))}><span class="label">{item.label}</span>{#if item.hint}<span class="dim ellipsis">{item.hint}</span>{/if}</button>
      {/each}
    </div>
  {/if}
  <input type="file" multiple hidden bind:this={picker} onchange={async () => {
    for (const file of picker?.files ?? []) await offer(file);
    if (picker) picker.value = "";
  }} />
  <div class="compose-row" class:vim-row={chatHost().vim() && !TOUCH}>
    {#if mono}<span class="prompt-char">❯</span>{/if}
    <div
      class="input"
      class:disabled={Boolean(disabled)}
      class:vim-block={vimMode !== "insert"}
      bind:this={input}
      contenteditable={disabled ? "false" : PLAINTEXT ? "plaintext-only" : "true"}
      role="textbox"
      tabindex="0"
      aria-multiline="true"
      aria-label="Message"
      data-placeholder={disabled || shownPlaceholder || placeholder}
      oninput={typed}
      onpaste={paste}
      onkeydown={keydown}
    ></div>
    {#if vimMode !== "insert"}
      {#if vimCaret}<span class="vim-caret" aria-hidden="true" style:left="{vimCaret.left}px" style:top="{vimCaret.top}px" style:width="{vimCaret.width}px" style:height="{vimCaret.height}px"></span>{/if}
      <span class="vim-badge">{vimMode === "normal" ? "NORMAL" : "VISUAL"}</span>
    {/if}
  </div>
  {#if mono}
    <div class="compose-foot"><span class="dim">{foot}</span><span class="grow"></span><span class="note">{note}</span><span class="dim">enter to send · shift+enter newline</span></div>
  {:else}
    <div class="compose-foot">
      <button class="compose-tool" title="attach a file (or paste an image)" aria-label="Attach" onclick={() => picker?.click()}><Icon name="paperclip" size={15} /></button>
      {#if prefsShown?.model}<button class="compose-tool model" title="the model this conversation runs with" bind:this={modelButton} disabled={!setPrefs} onclick={openModels}>{modelLabel}</button>{/if}
      {#if prefsShown?.effort}<button class="compose-tool effort" title="how hard it thinks" bind:this={effortButton} disabled={!setPrefs} onclick={openEfforts}>{prefsShown.effort}</button>{/if}
      {@render extra?.()}
      <Rings model={prefsShown?.model} session={session?.()} menu={ringMenu} />
      <span class="grow"></span>
      <span class="note">{note}</span>
      {#if busy && onstop && empty}<button class="iconbtn compose-send stop" title="stop (esc)" aria-label="Stop" onclick={onstop}><Icon name="stop" size={15} /></button>{:else}<button class="iconbtn compose-send" title="send (enter)" aria-label="Send" onclick={() => void send()}><Icon name="enter" size={15} /></button>{/if}
    </div>
  {/if}
</footer>

{#if peek && !marking}
  {@const below = peek.rect.top < 320}
  <div class="chip-peek" use:toBody class:below style:left="{Math.min(Math.max(peek.rect.left + peek.rect.width / 2, 220), innerWidth - 220)}px" style:top="{below ? peek.rect.bottom + 8 : peek.rect.top - 8}px">
    <img src={peek.src} alt="" />
  </div>
{/if}
{#if marking}
  <Annotate src={marking.src} ondone={marked} oncancel={() => ((marking = undefined), input?.focus())} />
{/if}

<style>
  .chip-peek { position: fixed; z-index: 1000; transform: translate(-50%, -100%); padding: 4px; border-radius: 10px; background: var(--surface); box-shadow: var(--float-shadow); pointer-events: none; }
  .chip-peek.below { transform: translate(-50%, 0); }
  .chip-peek img { display: block; max-width: min(420px, 90vw); max-height: 300px; border-radius: 6px; }
  .vim-row { position: relative; }
  .vim-block { caret-color: transparent; }
  .vim-caret { position: absolute; border-radius: 2px; background: var(--ink-30); pointer-events: none; }
  .vim-badge { display: none; position: absolute; top: 0; right: 0; padding: 1px 5px; border-radius: 4px; background: var(--code-bg); color: var(--ink-45); font: 600 10px/1.4 var(--mono); letter-spacing: 0.04em; pointer-events: none; }
  .input:focus ~ .vim-badge { display: block; }
  .compose { position: relative; }
  .compose-mention-menu { position: absolute; bottom: 100%; left: 0; z-index: 30; width: min(340px, 100%); max-height: min(20rem, 50dvh); margin-bottom: 6px; padding: 4px; overflow-y: auto; border-radius: var(--r, 10px); background: var(--surface); box-shadow: var(--float-shadow); color: var(--ink); font-size: var(--ui); text-align: left; }
  .input :global(.ref-chip) { vertical-align: baseline; user-select: none; }
</style>
