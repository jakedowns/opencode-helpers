/**
 * What the Media panel shows: attachments and links pulled from a session's
 * messages, deduped and newest first.
 *
 * The shapes below are the ones @opencode/client's SessionMessageInfo uses,
 * plus defensive fallbacks:
 *
 * - user: { type: "user", text, files?: PromptFileAttachment[], time: { created } }
 *   where a file is { mime, name?, data, source: { type: "inline" } | { type: "uri", uri } }.
 *   The experimental media variant also carries uri "media:<sha256>", bytes,
 *   width and height, and omits data.
 * - assistant: { type: "assistant", content: (text | reasoning | tool)[], time }
 *   where a tool's completed state is state.content: (text | { type: "file", uri, mime, name? })[].
 * - older/GUI fallbacks: a parts array, and parts typed file, image, url or link
 *   with url, uri, data, mime and name.
 *
 * No runtime imports: the app provides Solid and @opencode/plugin/gui, and
 * everything here is plain data handling.
 */

export type AttachmentKind = "image" | "video" | "audio" | "file";

export interface Attachment {
  /** Dedupe key: the local path, then the URL, then a fingerprint of inline bytes. */
  readonly key: string;
  readonly kind: AttachmentKind;
  readonly name: string;
  readonly mime: string;
  /** Bytes, when the shape reports them or when they can be derived from base64. */
  readonly size?: number;
  /** Where to open it: http(s), file:, media: or data:. */
  readonly url?: string;
  /** A local absolute path, when the shape gives one (or a file: URL). */
  readonly path?: string;
  /** What to put in an img or video element: a data: URL, http(s), or a file: URL. */
  readonly src?: string;
  /** The message this came from, so an inline item can jump back to it. */
  readonly messageID?: string;
  /**
   * Named by an absolute path in a message, not carried as an attachment: a
   * render's output in a shell listing, a `tabs.open` argument. The file is only
   * listed while it still exists on disk.
   */
  readonly mentioned?: boolean;
  /** The session this came from, when the panel is reading more than one. */
  readonly sessionID?: string;
  readonly createdAt: number;
}

export interface LinkItem {
  readonly key: string;
  readonly kind: "link";
  readonly url: string;
  readonly domain: string;
  /** path + query + hash, for the second line of a row. */
  readonly path: string;
  /** The message this came from, for a jump back to the chat. */
  readonly messageID?: string;
  readonly createdAt: number;
}

export interface Collected {
  readonly media: Attachment[];
  readonly files: Attachment[];
  readonly links: LinkItem[];
  /** How many messages were read, for the report and for debugging. */
  readonly messages: number;
  /** True when the page walk stopped before the session's oldest message. */
  readonly truncated: boolean;
}

/** The part of the server client this panel calls. Structural, so no @opencode import is needed. */
export interface MessageClient {
  readonly message: {
    list(
      input: { sessionID: string; limit?: number; order?: "asc" | "desc"; cursor?: string },
      options?: { readonly signal?: AbortSignal },
    ): Promise<{
      readonly data: readonly unknown[];
      readonly cursor?: { readonly next?: string | null };
    }>;
  };
}

type Obj = Record<string, unknown>;

const MEDIA_REF = /^media:[0-9a-f]{64}$/;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'\`]+/gi;
/**
 * Video and audio paths named in a message: a tool that writes an mp4 returns
 * text naming it, not a file part, so the panel only sees them by path. Images
 * are left out on purpose: tools already return those as parts, and a frame
 * sequence would flood the grid. The character class keeps quotes, brackets and
 * shell punctuation out, so prose about a `clip.mp4` stays prose.
 */
const MENTIONED_PATH =
  /(?<![:/\w])(?:file:\/\/)?(?:\/[^\s"'\`()<>\[\]{}|,;*?]+|[A-Za-z]:\\[^\s"'\`()<>\[\]{}|,;*?]+)\.(?:mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac|opus)(?![A-Za-z0-9])/gi;
/**
 * A path held in a string: JSON arguments and printed code keep their spaces, so
 * `/Users/…/JUNK DRAWER/…mp4` survives where the token scan above would stop at
 * the space. The closing quote may be escaped, as it is inside JSON.
 */
const QUOTED_PATH =
  /["']((?:file:\/\/)?(?:\/|[A-Za-z]:[\\/])[^"'\r\n]+?\.(?:mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac|opus))\\?["']/gi;
/** A listing can name hundreds of renders; the newest are the ones worth a tile. */
const MENTIONED_LIMIT = 60;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  m4v: "video/x-m4v",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  flac: "audio/flac",
  opus: "audio/opus",
  pdf: "application/pdf",
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
  md: "text/markdown",
  txt: "text/plain",
  json: "application/json",
  csv: "text/csv",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  jsx: "text/javascript",
  py: "text/x-python",
  rb: "text/x-ruby",
  go: "text/x-go",
  rs: "text/x-rust",
  sh: "text/x-shellscript",
  html: "text/html",
  css: "text/css",
  xml: "application/xml",
  yml: "text/yaml",
  yaml: "text/yaml",
};

function obj(value: unknown): Obj | undefined {
  return typeof value === "object" && value !== null ? (value as Obj) : undefined;
}

function arr(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function timeOf(...values: readonly unknown[]): number {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    if (value instanceof Date) {
      const parsed = value.getTime();
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return 0;
}

function tail(value: string): string {
  const cut = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  return value.slice(cut + 1);
}

function extension(value: string): string {
  const clean = value.split(/[?#]/)[0] ?? "";
  const base = tail(clean);
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

function basename(value: string): string {
  if (/^(https?|file):/i.test(value)) {
    try {
      const path = new URL(value).pathname;
      const name = tail(path);
      try {
        return decodeURIComponent(name);
      } catch {
        return name;
      }
    } catch {
      // Fall through to the plain string below.
    }
  }
  const clean = value.split(/[?#]/)[0] ?? "";
  const name = tail(clean);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function pathOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(value).pathname);
    } catch {
      return undefined;
    }
  }
  if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) return value;
  return undefined;
}

function httpUrlOf(value: string | undefined): string | undefined {
  if (!value || !/^https?:\/\//i.test(value)) return undefined;
  try {
    return new URL(value).href;
  } catch {
    return undefined;
  }
}

function mediaRefOf(value: string | undefined): string | undefined {
  return value && MEDIA_REF.test(value) ? value : undefined;
}

export function mediaHash(value: string | undefined): string | undefined {
  return value ? MEDIA_REF.exec(value)?.[1] : undefined;
}

function pathToFileUrl(path: string | undefined): string | undefined {
  if (!path) return undefined;
  if (path.startsWith("file:")) return path;
  const normalized = path.replace(/\\/g, "/");
  try {
    return new URL(normalized.startsWith("/") ? "file://" + normalized : "file:///" + normalized).href;
  } catch {
    return undefined;
  }
}

function dataUrlInfo(value: string | undefined): { mime?: string; size?: number } {
  if (!value || !value.startsWith("data:")) return {};
  const comma = value.indexOf(",");
  if (comma < 0) return {};
  const meta = value.slice(5, comma);
  const mime = meta.split(";")[0]?.toLowerCase() || undefined;
  const base64 = /;base64/i.test(meta);
  // Length only: slicing the payload just to measure it copies the whole image.
  const length = value.length - comma - 1;
  const pad = base64 ? (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0) : 0;
  const size = base64 ? Math.max(0, Math.floor((length * 3) / 4) - pad) : length;
  return { ...(mime ? { mime } : {}), ...(size > 0 ? { size } : {}) };
}

/** A raw base64 payload (no `data:` prefix), sized without decoding it. */
function base64Info(value: string): { size?: number } {
  const pad = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const size = Math.max(0, Math.floor((value.length * 3) / 4) - pad);
  return size > 0 ? { size } : {};
}

function fingerprint(value: string): string {
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(value.length / 2048));
  for (let index = 0; index < value.length; index += step) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36) + ":" + value.length;
}

function defaultName(mime: string): string {
  if (mime.startsWith("image/")) return "Image";
  if (mime.startsWith("video/")) return "Video";
  if (mime.startsWith("audio/")) return "Audio";
  return "Attachment";
}

function kindOf(mime: string, name: string): AttachmentKind {
  const guessed = MIME_BY_EXT[extension(name)] ?? "";
  const effective = (mime && mime !== "application/octet-stream" ? mime : guessed).toLowerCase();
  if (effective.startsWith("image/")) return "image";
  if (effective.startsWith("video/")) return "video";
  if (effective.startsWith("audio/")) return "audio";
  return "file";
}

function addAttachment(raw: unknown, at: number, messageID: string | undefined, out: Attachment[]): void {
  const part = obj(raw);
  if (!part) return;

  const source = obj(part.source);
  const sourceUri = source && str(source.type) === "uri" ? str(source.uri) : undefined;
  const rawUri = str(part.uri) ?? str(part.url);
  const data = str(part.data);
  const declaredMime = (str(part.mime) ?? str(part.mediaType) ?? str(part.media_type) ?? "").toLowerCase();
  const explicitName = str(part.name) ?? str(part.filename) ?? str(part.fileName);
  // A tool file can carry an absolute name with a data: or media: uri. That name is the file on disk.
  const namePath =
    explicitName && (explicitName.startsWith("/") || /^[A-Za-z]:[\\/]/.test(explicitName)) ? explicitName : undefined;
  const path = pathOf(sourceUri) ?? pathOf(rawUri) ?? namePath;
  const remote = httpUrlOf(sourceUri) ?? httpUrlOf(rawUri);
  const media = mediaRefOf(sourceUri) ?? mediaRefOf(rawUri);
  const uriName = rawUri && !rawUri.startsWith("media:") && !rawUri.startsWith("data:") ? basename(rawUri) : "";
  // With a path, the file's own basename is the display name; otherwise keep whatever the part called it.
  const earlyName = (path ? tail(path) : "") || explicitName || uriName;
  const hintedMime = declaredMime || MIME_BY_EXT[extension(earlyName)] || "";
  // Keep the source string; only build the full data: URL when the tile needs it.
  const inlineData = data ?? (rawUri?.startsWith("data:") ? rawUri : undefined);
  const inline: { mime?: string; size?: number } = inlineData?.startsWith("data:")
    ? dataUrlInfo(inlineData)
    : inlineData
      ? base64Info(inlineData)
      : {};
  const provisionalMime = declaredMime || inline.mime || hintedMime;
  const name = earlyName || defaultName(provisionalMime);
  const mime = (provisionalMime || "application/octet-stream").toLowerCase();
  const size = num(part.bytes) ?? num(part.size) ?? inline.size;
  const key = path
    ? "path:" + path
    : remote || media
      ? "url:" + (remote ?? media)
      : "inline:" + mime + ":" + name + ":" + fingerprint(inlineData ?? "");
  const kind = kindOf(mime, name);
  const dataUrl = inlineData
    ? inlineData.startsWith("data:")
      ? inlineData
      : "data:" + (declaredMime || hintedMime || "application/octet-stream") + ";base64," + inlineData
    : undefined;
  // Files never render in the grid, so they don't carry a copy of their bytes.
  // A media: ref prefers the server's bytes for the thumbnail; the path is for reveal.
  const src = kind === "file" ? remote ?? pathToFileUrl(path) : dataUrl ?? remote ?? (media ? undefined : pathToFileUrl(path));
  const url = remote ?? media ?? pathToFileUrl(path) ?? dataUrl;

  out.push({
    key,
    kind,
    name,
    mime,
    ...(size && size > 0 ? { size } : {}),
    ...(url ? { url } : {}),
    ...(path ? { path } : {}),
    ...(src ? { src } : {}),
    ...(messageID ? { messageID } : {}),
    createdAt: at,
  });
}

/** One path found in prose: only a video or audio file, and only an absolute one. */
function addMentioned(raw: string, at: number, messageID: string | undefined, out: Attachment[]): void {
  const path = pathOf(raw);
  if (!path) return;
  const name = tail(path);
  const mime = MIME_BY_EXT[extension(name)] ?? "";
  const kind = kindOf(mime, name);
  if (kind !== "video" && kind !== "audio") return;
  const url = pathToFileUrl(path);
  out.push({
    key: "path:" + path,
    kind,
    name,
    mime,
    path,
    ...(url ? { url, src: url } : {}),
    ...(messageID ? { messageID } : {}),
    createdAt: at,
    mentioned: true,
  });
}

/** The paths a message names, for media that never arrived as an attachment. */
function harvestMentions(value: string | undefined, at: number, messageID: string | undefined, out: Attachment[]): void {
  if (!value || value.length < 12) return;
  for (const match of value.matchAll(MENTIONED_PATH)) addMentioned(match[0], at, messageID, out);
  for (const match of value.matchAll(QUOTED_PATH)) {
    const quoted = match[1];
    if (quoted) addMentioned(quoted.trim(), at, messageID, out);
  }
}

function occurrences(value: string, character: string): number {
  let count = 0;
  for (const current of value) if (current === character) count += 1;
  return count;
}

/** Drop sentence punctuation the URL ran into, but keep balanced brackets that belong to it. */
function trimUrl(value: string): string {
  let trimmed = value;
  for (;;) {
    const last = trimmed.at(-1);
    if (!last) return trimmed;
    if (".,;:!?'\"".includes(last)) {
      trimmed = trimmed.slice(0, -1);
      continue;
    }
    if (last === ")" || last === "]" || last === "}") {
      const open = last === ")" ? "(" : last === "]" ? "[" : "{";
      if (occurrences(trimmed, open) < occurrences(trimmed, last)) {
        trimmed = trimmed.slice(0, -1);
        continue;
      }
    }
    return trimmed;
  }
}

function addLink(raw: string, at: number, messageID: string | undefined, out: LinkItem[]): void {
  const trimmed = trimUrl(raw);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return;
  out.push({
    key: url.href,
    kind: "link",
    url: url.href,
    domain: url.host,
    path: (url.pathname || "/") + url.search + url.hash,
    ...(messageID ? { messageID } : {}),
    createdAt: at,
  });
}

function linksFromText(text: string, at: number, messageID: string | undefined, out: LinkItem[]): void {
  for (const match of text.matchAll(URL_PATTERN)) {
    const value = match[0];
    if (value) addLink(value, at, messageID, out);
  }
}

function collectPart(raw: unknown, fallbackAt: number, messageID: string | undefined, out: Attachment[], links: LinkItem[], depth: number): void {
  const part = obj(raw);
  if (!part || depth > 3) return;

  const at = timeOf(obj(part.time)?.created, part.at) || fallbackAt;
  const type = str(part.type);

  if (type === "reasoning") return;

  if (type === "text" || (!type && str(part.text))) {
    const text = str(part.text);
    if (text) {
      linksFromText(text, at, messageID, links);
      harvestMentions(text, at, messageID, out);
    }
    return;
  }

  if (type === "file" || type === "image" || type === "video" || type === "audio" || type === "document") {
    addAttachment(part, at, messageID, out);
    return;
  }

  if (type === "url" || type === "link") {
    const url = str(part.url) ?? str(part.href);
    if (url) addLink(url, at, messageID, links);
    return;
  }

  if (type === "tool") {
    const state = obj(part.state);
    // The call's arguments name the file a tool worked on ("open this render"),
    // often the only place an output path appears.
    if (state?.input !== undefined) {
      try {
        harvestMentions(JSON.stringify(state.input), at, messageID, out);
      } catch {
        // A shape JSON cannot express just skips the harvest.
      }
    }
    for (const content of arr(state?.content)) {
      const item = obj(content);
      const itemType = str(item?.type);
      if (itemType === "text") {
        const text = str(item?.text);
        if (text) {
          linksFromText(text, at, messageID, links);
          harvestMentions(text, at, messageID, out);
        }
      } else if (itemType === "file") {
        addAttachment(item, at, messageID, out);
      } else {
        collectPart(content, at, messageID, out, links, depth + 1);
      }
    }
    return;
  }

  // Unknown part: take whatever looks like a text, an attachment or a nested part.
  const text = str(part.text);
  if (text) {
    linksFromText(text, at, messageID, links);
    harvestMentions(text, at, messageID, out);
  }
  if (part.data !== undefined || part.uri !== undefined || part.url !== undefined || part.mime !== undefined) {
    addAttachment(part, at, messageID, out);
  }
  for (const content of arr(part.content)) collectPart(content, at, messageID, out, links, depth + 1);
}

function collectMessage(raw: unknown, out: Attachment[], links: LinkItem[]): void {
  const message = obj(raw);
  if (!message) return;

  const messageID = str(message.id);
  const at = timeOf(obj(message.time)?.created, message.created, message.at);
  const text = str(message.text);
  if (text) {
    linksFromText(text, at, messageID, links);
    harvestMentions(text, at, messageID, out);
  }

  for (const file of arr(message.files)) addAttachment(file, at, messageID, out);

  for (const part of arr(message.content)) collectPart(part, at, messageID, out, links, 0);
  for (const part of arr(message.parts)) collectPart(part, at, messageID, out, links, 0);
}

function newestFirst<T extends { readonly createdAt: number }>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => right.createdAt - left.createdAt);
}

function dedupe<T extends { readonly key: string; readonly createdAt: number }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of newestFirst(items)) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    result.push(item);
  }
  return result;
}

/**
 * The collected lists, with the two rules the harvest needs: a real attachment
 * always beats a path a message merely named, and only the newest mentions are
 * kept so a directory listing cannot flood the grid.
 */
function finish(attachments: readonly Attachment[], links: readonly LinkItem[], messages: number, truncated: boolean): Collected {
  const attached = new Set(attachments.filter((item) => !item.mentioned && item.path).map((item) => item.path));
  const kept = attachments.filter((item) => !(item.mentioned && item.path && attached.has(item.path)));
  const media = dedupe(kept.filter((item) => item.kind !== "file"));
  const mentioned = new Set(
    media
      .filter((item) => item.mentioned)
      .slice(MENTIONED_LIMIT)
      .map((item) => item.key),
  );
  return {
    media: mentioned.size ? media.filter((item) => !mentioned.has(item.key)) : media,
    files: dedupe(kept.filter((item) => item.kind === "file")),
    links: dedupe(links),
    messages,
    truncated,
  };
}

export function collect(messages: readonly unknown[]): Collected {
  const attachments: Attachment[] = [];
  const links: LinkItem[] = [];
  for (const message of messages) collectMessage(message, attachments, links);
  return finish(attachments, links, messages.length, false);
}

/* ---------- cache and incremental scans ---------- */

interface CacheEntry {
  /** The session's `time.updated` when it was scanned, the cheap last-modified stamp. */
  readonly updated: number | undefined;
  /** The caller's other stamp, when it has one; equal updateds are not enough. */
  readonly revision: number | undefined;
  /** The newest message id, so a one-page check can skip the parse entirely. */
  readonly head: string;
  /** Every message id already seen, the boundary an incremental walk stops at. */
  readonly ids: Set<string>;
  readonly data: Collected;
  at: number;
}

/** The last scan per session, keyed by `MountedSession.key` (server id + session id). */
const CACHE = new Map<string, CacheEntry>();
const CACHE_MAX = 2;

function pruneCache(): void {
  if (CACHE.size <= CACHE_MAX) return;
  const entries = [...CACHE.entries()].sort((left, right) => left[1].at - right[1].at);
  for (const [key] of entries.slice(0, CACHE.size - CACHE_MAX)) CACHE.delete(key);
}

export interface LoadOptions {
  readonly signal?: AbortSignal;
  /** `MountedSession.key`, so a switch back to the same session is free. */
  readonly cacheKey?: string;
  /** The session's `time.updated`, read from the app's synced session list. */
  readonly updated?: number;
  /** Ignore the cache and walk the whole session again. */
  readonly force?: boolean;
  /** Messages per idle tick while parsing. Defaults to 100. */
  readonly chunk?: number;
  /**
   * How many pages of 200 messages to read. Defaults to 10 (the full walk); a
   * scan across many sessions asks for fewer, where old messages cost more than
   * they are worth.
   */
  readonly pages?: number;
  /**
   * A second stamp for the same session, cheap and reactive: the number of
   * messages the app has loaded. `updated` alone can lag an attachment that has
   * already arrived, and the cache would answer with the older scan.
   */
  readonly revision?: number;
  /**
   * Called as the walk advances, once per page of messages. A long session is
   * read over several round trips; this is what lets the panel show where it is
   * instead of a still frame that looks frozen.
   */
  readonly onProgress?: (progress: { page: number; messages: number; done: boolean }) => void;
}

function idOf(value: unknown): string | undefined {
  return str(obj(value)?.id);
}

function aborted(): never {
  throw new DOMException("The panel closed before the scan finished", "AbortError");
}

/** Hand the frame back between chunks, so a large session never blocks a switch. */
function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    // An idle callback is polite, but a background window can throttle it to
    // once a second; the timer keeps a long scan moving at a steady pace.
    const timer = setTimeout(finish, 8);
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => {
        clearTimeout(timer);
        finish();
      }, { timeout: 50 });
    }
  });
}

/**
 * The same collection as `collect`, in chunks: the panel stays responsive and
 * an abort from a session switch is noticed between chunks.
 */
export async function collectAsync(
  messages: readonly unknown[],
  options: { readonly signal?: AbortSignal; readonly chunk?: number } = {},
): Promise<Collected> {
  const attachments: Attachment[] = [];
  const links: LinkItem[] = [];
  const chunk = Math.max(1, options.chunk ?? 100);
  for (let index = 0; index < messages.length; index += 1) {
    if (options.signal?.aborted) aborted();
    collectMessage(messages[index], attachments, links);
    if ((index + 1) % chunk === 0) await nextTick();
  }
  return finish(attachments, links, messages.length, false);
}

function mergeItems<T extends { readonly key: string; readonly createdAt: number }>(older: readonly T[], newer: readonly T[]): T[] {
  return dedupe([...newer, ...older]);
}

/** A scan of the newest messages laid over the last complete one: deduped, newest first. */
export function mergeCollected(older: Collected, newer: Collected, messages: number, truncated: boolean): Collected {
  return {
    media: mergeItems(older.media, newer.media),
    files: mergeItems(older.files, newer.files),
    links: mergeItems(older.links, newer.links),
    messages,
    truncated: truncated || older.truncated,
  };
}

/** A scan from an earlier visit, while the session's `time.updated` still matches. */
export function cachedCollection(cacheKey: string, updated?: number): Collected | undefined {
  const hit = CACHE.get(cacheKey);
  if (!hit) return undefined;
  if (updated !== undefined && hit.updated !== undefined && updated === hit.updated) {
    hit.at = Date.now();
    return hit.data;
  }
  return undefined;
}

/**
 * Read a session's messages newest-first, 200 at a time, and collect what the
 * panel shows. Ten pages (2,000 messages) is the ceiling; beyond it truncated
 * says older messages were not walked.
 *
 * A scan is cached by session. When `updated` still matches, no request is
 * made. When it moved, the walk stops at the newest message id it already saw,
 * so only the new messages are parsed; the older collection is merged in. The
 * parse yields between chunks, and the signal aborts a scan from an abandoned
 * panel switch.
 */
export async function loadMessages(client: MessageClient, sessionID: string, options: LoadOptions = {}): Promise<Collected> {
  const key = options.cacheKey;
  const stored = key ? CACHE.get(key) : undefined;
  const force = options.force === true;
  // A revert or a rewrite can move `updated` backwards: that is not something
  // an incremental merge can trust, so it starts over.
  const reverted =
    stored !== undefined &&
    options.updated !== undefined &&
    stored.updated !== undefined &&
    options.updated < stored.updated;
  const cached = force || reverted ? undefined : stored;

  if (
    cached &&
    cached.revision === options.revision &&
    options.updated !== undefined &&
    cached.updated !== undefined &&
    options.updated === cached.updated
  ) {
    cached.at = Date.now();
    return cached.data;
  }

  const known = cached?.ids;
  const fresh: unknown[] = [];
  let head = "";
  let cursor: string | undefined;
  let truncated = false;
  let reached = false;
  const maxPages = Math.max(1, Math.min(10, options.pages ?? 10));

  for (let page = 0; page < maxPages; page += 1) {
    if (options.signal?.aborted) aborted();
    const result = await client.message.list(
      { sessionID, limit: 200, ...(cursor ? { cursor } : { order: "desc" as const }) },
      options.signal ? { signal: options.signal } : undefined,
    );
    const batch = Array.isArray(result.data) ? result.data : [];
    for (const message of batch) {
      const id = idOf(message);
      if (!head) head = id ?? "";
      if (known && id && known.has(id)) {
        reached = true;
        break;
      }
      fresh.push(message);
    }
    options.onProgress?.({ page: page + 1, messages: fresh.length, done: false });
    if (reached) break;
    const next = result.cursor?.next ?? undefined;
    if (!next) break;
    if (page === maxPages - 1) {
      truncated = true;
      break;
    }
    cursor = next;
  }

  // Nothing new above the cached head: the one-page check was enough.
  if (cached && !fresh.length && head && head === cached.head) {
    cached.at = Date.now();
    return cached.data;
  }

  options.onProgress?.({ page: maxPages, messages: fresh.length, done: true });
  const parsed = await collectAsync(fresh, { signal: options.signal, chunk: options.chunk });
  const result: Collected =
    cached && cached.ids.size
      ? mergeCollected(cached.data, parsed, cached.data.messages + parsed.messages, truncated)
      : { ...parsed, truncated };

  if (key) {
    const ids = new Set<string>(cached?.ids ?? []);
    for (const message of fresh) {
      const id = idOf(message);
      if (id) ids.add(id);
    }
    CACHE.set(key, {
      updated: options.updated,
      revision: options.revision,
      head: head || cached?.head || "",
      ids,
      data: result,
      at: Date.now(),
    });
    pruneCache();
  }

  return result;
}
