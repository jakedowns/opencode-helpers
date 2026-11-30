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
  readonly createdAt: number;
}

export interface LinkItem {
  readonly key: string;
  readonly kind: "link";
  readonly url: string;
  readonly domain: string;
  /** path + query + hash, for the second line of a row. */
  readonly path: string;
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
  const payload = value.slice(comma + 1);
  const mime = meta.split(";")[0]?.toLowerCase() || undefined;
  const base64 = /;base64/i.test(meta);
  const size = base64
    ? Math.max(0, Math.floor((payload.length * 3) / 4) - (payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0))
    : payload.length;
  return { ...(mime ? { mime } : {}), ...(size > 0 ? { size } : {}) };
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

function addAttachment(raw: unknown, at: number, out: Attachment[]): void {
  const part = obj(raw);
  if (!part) return;

  const source = obj(part.source);
  const sourceUri = source && str(source.type) === "uri" ? str(source.uri) : undefined;
  const rawUri = str(part.uri) ?? str(part.url);
  const data = str(part.data);
  const declaredMime = (str(part.mime) ?? str(part.mediaType) ?? str(part.media_type) ?? "").toLowerCase();
  const explicitName = str(part.name) ?? str(part.filename) ?? str(part.fileName);
  const path = pathOf(sourceUri) ?? pathOf(rawUri);
  const remote = httpUrlOf(sourceUri) ?? httpUrlOf(rawUri);
  const media = mediaRefOf(sourceUri) ?? mediaRefOf(rawUri);
  const uriName = rawUri && !rawUri.startsWith("media:") && !rawUri.startsWith("data:") ? basename(rawUri) : "";
  const earlyName = explicitName || (path ? tail(path) : "") || uriName;
  const hintedMime = declaredMime || MIME_BY_EXT[extension(earlyName)] || "";
  const dataUrl = data
    ? data.startsWith("data:")
      ? data
      : "data:" + (hintedMime || "application/octet-stream") + ";base64," + data
    : rawUri?.startsWith("data:")
      ? rawUri
      : undefined;
  const inline = dataUrlInfo(dataUrl);
  const provisionalMime = declaredMime || inline.mime || hintedMime;
  const name = earlyName || defaultName(provisionalMime);
  const mime = (provisionalMime || "application/octet-stream").toLowerCase();
  const size = num(part.bytes) ?? num(part.size) ?? inline.size;
  const key = path
    ? "path:" + path
    : remote || media
      ? "url:" + (remote ?? media)
      : "inline:" + mime + ":" + name + ":" + fingerprint(dataUrl ?? data ?? "");
  const src = dataUrl ?? remote ?? pathToFileUrl(path);
  const url = remote ?? media ?? pathToFileUrl(path) ?? dataUrl;

  out.push({
    key,
    kind: kindOf(mime, name),
    name,
    mime,
    ...(size && size > 0 ? { size } : {}),
    ...(url ? { url } : {}),
    ...(path ? { path } : {}),
    ...(src ? { src } : {}),
    createdAt: at,
  });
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

function addLink(raw: string, at: number, out: LinkItem[]): void {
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
    createdAt: at,
  });
}

function linksFromText(text: string, at: number, out: LinkItem[]): void {
  for (const match of text.matchAll(URL_PATTERN)) {
    const value = match[0];
    if (value) addLink(value, at, out);
  }
}

function collectPart(raw: unknown, fallbackAt: number, out: Attachment[], links: LinkItem[], depth: number): void {
  const part = obj(raw);
  if (!part || depth > 3) return;

  const at = timeOf(obj(part.time)?.created, part.at) || fallbackAt;
  const type = str(part.type);

  if (type === "reasoning") return;

  if (type === "text" || (!type && str(part.text))) {
    const text = str(part.text);
    if (text) linksFromText(text, at, links);
    return;
  }

  if (type === "file" || type === "image" || type === "video" || type === "audio" || type === "document") {
    addAttachment(part, at, out);
    return;
  }

  if (type === "url" || type === "link") {
    const url = str(part.url) ?? str(part.href);
    if (url) addLink(url, at, links);
    return;
  }

  if (type === "tool") {
    const state = obj(part.state);
    for (const content of arr(state?.content)) {
      const item = obj(content);
      const itemType = str(item?.type);
      if (itemType === "text") {
        const text = str(item?.text);
        if (text) linksFromText(text, at, links);
      } else if (itemType === "file") {
        addAttachment(item, at, out);
      } else {
        collectPart(content, at, out, links, depth + 1);
      }
    }
    return;
  }

  // Unknown part: take whatever looks like a text, an attachment or a nested part.
  const text = str(part.text);
  if (text) linksFromText(text, at, links);
  if (part.data !== undefined || part.uri !== undefined || part.url !== undefined || part.mime !== undefined) {
    addAttachment(part, at, out);
  }
  for (const content of arr(part.content)) collectPart(content, at, out, links, depth + 1);
}

function collectMessage(raw: unknown, out: Attachment[], links: LinkItem[]): void {
  const message = obj(raw);
  if (!message) return;

  const at = timeOf(obj(message.time)?.created, message.created, message.at);
  const text = str(message.text);
  if (text) linksFromText(text, at, links);

  for (const file of arr(message.files)) addAttachment(file, at, out);

  for (const part of arr(message.content)) collectPart(part, at, out, links, 0);
  for (const part of arr(message.parts)) collectPart(part, at, out, links, 0);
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

export function collect(messages: readonly unknown[]): Collected {
  const attachments: Attachment[] = [];
  const links: LinkItem[] = [];
  for (const message of messages) collectMessage(message, attachments, links);
  return {
    media: dedupe(attachments.filter((item) => item.kind !== "file")),
    files: dedupe(attachments.filter((item) => item.kind === "file")),
    links: dedupe(links),
    messages: messages.length,
    truncated: false,
  };
}

/**
 * Read a session's messages newest-first, 200 at a time, and collect what the
 * panel shows. Ten pages (2,000 messages) is the ceiling; beyond it truncated
 * says older messages were not walked. Inline media is read, so a huge session
 * of screenshots is fetched, not skipped.
 */
export async function loadMessages(client: MessageClient, sessionID: string, signal?: AbortSignal): Promise<Collected> {
  const messages: unknown[] = [];
  let cursor: string | undefined;
  let truncated = false;
  const maxPages = 10;

  for (let page = 0; page < maxPages; page += 1) {
    const result = await client.message.list(
      { sessionID, limit: 200, ...(cursor ? { cursor } : { order: "desc" as const }) },
      signal ? { signal } : undefined,
    );
    const batch = Array.isArray(result.data) ? result.data : [];
    messages.push(...batch);
    const next = result.cursor?.next ?? undefined;
    if (!next) break;
    if (page === maxPages - 1) {
      truncated = true;
      break;
    }
    cursor = next;
  }

  return { ...collect(messages), truncated };
}
