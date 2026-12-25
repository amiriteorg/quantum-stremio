import tls from "node:tls";
import { XMLParser } from "fast-xml-parser";
import { parseReleaseTiming, timingMatches } from "../core/arabic.js";
import { open, seal } from "../core/tokens.js";
import { decodeHtmlEntities, isVideoFile, pickVideoFile } from "../core/util.js";
import type { Candidate, Config, EasynewsConfig, Logger, SearchQuery } from "../core/types.js";
import type { HttpClient } from "../core/http.js";

/**
 * Easynews NNTP fallback for NZB releases that are not present in Easynews' own web search index.
 *
 * The visitor's Easynews account has NNTP access to Usenet articles. For an NZB Atlas/Newznab
 * result, we read the NZB, select the matching video file, and relay its yEnc-encoded segments
 * directly from news.easynews.com as a bounded, on-demand HTTP Range stream. Nothing is written to
 * disk and no background download continues after the player disconnects, so a small addon server
 * is not used to store the video. This keeps playback on the visitor's Easynews account even on
 * debrid plans that do not include Usenet.
 */

const NNTP_HOST = "news.easynews.com";
const NNTP_PORT = 563;
const NNTP_CONNECTIONS = 4;
const BODY_END = Buffer.from("\r\n.\r\n");
const CRLF = Buffer.from("\r\n");

export interface NntpSegment {
  number: number;
  bytes?: number;
  messageId: string;
}

export interface NzbFileEntry {
  name: string;
  subject: string;
  segments: NntpSegment[];
}

interface ParsedXmlNode {
  [key: string]: unknown;
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const text = (value as ParsedXmlNode)["#text"];
    if (typeof text === "string" || typeof text === "number") return String(text).trim();
  }
  return "";
}

function filenameFromSubject(subject: string): string {
  const decoded = decodeHtmlEntities(subject).replace(/\s+/g, " ").trim();
  const quoted = decoded.match(/"([^"]+)"/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const yenc = decoded.search(/\s+yEnc\b/i);
  return decoded
    .slice(0, yenc >= 0 ? yenc : undefined)
    .replace(/^\[[^\]]+\]\s*-\s*/, "")
    .trim();
}

/** Parse an NZB document into files with ordered segment message-ids. */
export function parseNzb(xml: string): NzbFileEntry[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    trimValues: true,
    parseTagValue: false,
    parseAttributeValue: false,
    isArray: (name) => name === "file" || name === "segment",
  });
  const parsed = parser.parse(xml) as ParsedXmlNode;
  const root = parsed.nzb as ParsedXmlNode | undefined;
  const files = asArray(root?.file as ParsedXmlNode[] | ParsedXmlNode | undefined);
  const out: NzbFileEntry[] = [];
  for (const file of files) {
    const subject = decodeHtmlEntities(String(file["@_subject"] ?? ""));
    const name = filenameFromSubject(subject);
    if (!name) continue;
    const segmentsRoot = file.segments as ParsedXmlNode | undefined;
    const segments = asArray(segmentsRoot?.segment as ParsedXmlNode[] | ParsedXmlNode | undefined)
      .map((segment) => {
        const messageId = textOf(segment);
        const number = Number(segment["@_number"] ?? 0);
        const bytes = Number(segment["@_bytes"]);
        if (!messageId || !Number.isFinite(number)) return undefined;
        return {
          number,
          ...(Number.isFinite(bytes) && bytes > 0 ? { bytes } : {}),
          messageId,
        } satisfies NntpSegment;
      })
      .filter((segment): segment is NntpSegment => Boolean(segment))
      .sort((a, b) => a.number - b.number);
    if (segments.length) out.push({ name, subject, segments });
  }
  return out;
}

/** Pick the video file in an NZB that matches the requested movie/episode. */
export function selectNzbFile(files: NzbFileEntry[], query: SearchQuery): NzbFileEntry | undefined {
  const videos = files.filter((file) => isVideoFile(file.name));
  if (!videos.length) return undefined;
  const matching =
    query.type === "series" && query.episode !== undefined
      ? videos.filter((file) => timingMatches(parseReleaseTiming(file.name), query.season, query.episode))
      : [];
  const pool = matching.length ? matching : videos;
  const picked = pickVideoFile(
    pool.map((file, index) => ({
      id: index,
      name: file.name,
      size: file.segments.reduce((sum, segment) => sum + (segment.bytes ?? 0), 0),
    })),
    query,
  );
  if (!picked) return pool[0];
  return pool[picked.index] ?? pool[0];
}

export interface DecodedYenc {
  data: Buffer;
  begin?: number;
  end?: number;
  size?: number;
  part?: number;
  total?: number;
}

function yencMeta(line: string): Record<string, string> {
  const meta: Record<string, string> = {};
  for (const match of line.matchAll(/([A-Za-z]+)=([^ ]+)/g)) {
    if (match[1] && match[2]) meta[match[1].toLowerCase()] = match[2];
  }
  return meta;
}

/** Decode one yEnc segment (including NNTP dot-unstuffing). */
export function decodeYenc(raw: Buffer): DecodedYenc {
  const text = raw.toString("latin1").replace(/(^|\r\n)\./g, "$1");
  const lines = text.split("\r\n");
  let index = 0;
  while (index < lines.length && !lines[index]?.startsWith("=ybegin")) index++;
  if (index >= lines.length) throw new Error("Easynews segment is not yEnc");
  const meta: Record<string, string> = { ...yencMeta(lines[index] ?? "") };
  index++;
  if (lines[index]?.startsWith("=ypart")) {
    Object.assign(meta, yencMeta(lines[index] ?? ""));
    index++;
  }
  const out = Buffer.allocUnsafe(raw.length);
  let offset = 0;
  for (; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.startsWith("=yend")) break;
    for (let i = 0; i < line.length; i++) {
      let byte = line.charCodeAt(i) & 0xff;
      if (byte === 0x3d) {
        i++;
        const next = i < line.length ? line.charCodeAt(i) & 0xff : 0;
        byte = (next - 42 - 64) & 0xff;
      } else {
        byte = (byte - 42) & 0xff;
      }
      out[offset++] = byte;
    }
  }
  const number = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    data: out.subarray(0, offset),
    ...(number(meta.begin) !== undefined ? { begin: number(meta.begin) } : {}),
    ...(number(meta.end) !== undefined ? { end: number(meta.end) } : {}),
    ...(number(meta.size) !== undefined ? { size: number(meta.size) } : {}),
    ...(number(meta.part) !== undefined ? { part: number(meta.part) } : {}),
    ...(number(meta.total) !== undefined ? { total: number(meta.total) } : {}),
  };
}

/** A binary-safe buffer queue for one NNTP connection. */
class ByteQueue {
  private chunks: Buffer[] = [];
  private waiting?: () => void;
  private failure?: Error;
  private closed = false;

  push(chunk: Buffer): void {
    if (!chunk.length) return;
    this.chunks.push(chunk);
    this.wake();
  }

  fail(error: Error): void {
    this.failure = error;
    this.wake();
  }

  end(): void {
    this.closed = true;
    this.wake();
  }

  private wake(): void {
    const waiter = this.waiting;
    this.waiting = undefined;
    waiter?.();
  }

  indexOf(term: Buffer): number {
    let absolute = 0;
    let tail: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    for (const chunk of this.chunks) {
      const haystack = tail.length ? Buffer.concat([tail, chunk]) : chunk;
      const found = haystack.indexOf(term);
      if (found >= 0) return absolute - tail.length + found;
      absolute += chunk.length;
      tail = chunk.subarray(Math.max(0, chunk.length - term.length + 1));
    }
    return -1;
  }

  take(count: number): Buffer {
    if (count <= 0) return Buffer.alloc(0);
    let left = count;
    const parts: Buffer[] = [];
    while (left > 0 && this.chunks.length) {
      const chunk = this.chunks[0]!;
      if (chunk.length <= left) {
        parts.push(chunk);
        this.chunks.shift();
        left -= chunk.length;
      } else {
        parts.push(chunk.subarray(0, left));
        this.chunks[0] = chunk.subarray(left);
        left = 0;
      }
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }

  async waitFor(predicate: () => boolean, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (this.failure) throw this.failure;
      if (this.closed) throw new Error("Easynews NNTP connection closed");
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Easynews NNTP timed out");
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("Easynews NNTP aborted"));
          return;
        }
        const timer = setTimeout(() => {
          this.waiting = undefined;
          reject(new Error("Easynews NNTP timed out"));
        }, remaining);
        timer.unref?.();
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
          cleanup();
          reject(new Error("Easynews NNTP aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiting = () => {
          cleanup();
          resolve();
        };
      });
    }
  }
}

class NntpConnection {
  private socket?: tls.TLSSocket;
  private readonly queue = new ByteQueue();

  private waitTimeout(socket: tls.TLSSocket, timeoutMs: number): void {
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("Easynews NNTP timed out")));
  }

  async connect(account: EasynewsConfig, signal?: AbortSignal): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const socket = tls.connect({ host: NNTP_HOST, port: NNTP_PORT, servername: NNTP_HOST });
      this.socket = socket;
      let settled = false;
      const done = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      socket.once("secureConnect", () => done());
      socket.on("data", (chunk: Buffer) => this.queue.push(chunk));
      socket.on("error", (error) => {
        this.queue.fail(error);
        done(error);
      });
      socket.on("close", () => this.queue.end());
      this.waitTimeout(socket, 20_000);
      if (signal) {
        if (signal.aborted) {
          socket.destroy();
          done(new Error("Easynews NNTP aborted"));
        } else {
          signal.addEventListener(
            "abort",
            () => {
              socket.destroy();
              done(new Error("Easynews NNTP aborted"));
            },
            { once: true },
          );
        }
      }
    });
    const banner = await this.readLine(signal);
    if (!/^20[01]\b/.test(banner)) throw new Error("Easynews NNTP refused the connection");
    let response = await this.command(`AUTHINFO USER ${account.username}`, signal);
    if (/^381\b/.test(response)) response = await this.command(`AUTHINFO PASS ${account.password}`, signal);
    if (!/^281\b/.test(response)) throw new Error("Easynews NNTP authentication failed");
  }

  private async command(line: string, signal?: AbortSignal): Promise<string> {
    if (!this.socket) throw new Error("Easynews NNTP is not connected");
    this.socket.write(`${line}\r\n`);
    return this.readLine(signal);
  }

  private async readLine(signal?: AbortSignal): Promise<string> {
    await this.queue.waitFor(() => this.queue.indexOf(CRLF) >= 0, 20_000, signal);
    const index = this.queue.indexOf(CRLF);
    const line = this.queue.take(index).toString("latin1");
    this.queue.take(CRLF.length);
    return line;
  }

  async body(messageId: string, signal?: AbortSignal): Promise<Buffer> {
    const response = await this.command(`BODY <${messageId}>`, signal);
    if (/^430\b|^423\b/.test(response)) throw new Error(`Easynews article not found: ${messageId}`);
    if (!/^222\b/.test(response)) throw new Error(`Easynews NNTP rejected article: ${response.slice(0, 80)}`);
    await this.queue.waitFor(() => this.queue.indexOf(BODY_END) >= 0, 30_000, signal);
    const index = this.queue.indexOf(BODY_END);
    const raw = this.queue.take(index);
    this.queue.take(BODY_END.length);
    return raw;
  }

  close(): void {
    this.socket?.destroy();
    this.socket = undefined;
  }
}

export interface EasynewsNntpStream {
  filename: string;
  totalSize: number;
  contentType: string;
  read(start: number, end: number, signal?: AbortSignal): AsyncGenerator<Buffer>;
  close(): void;
}

export interface EasynewsNntpPayload {
  p: "en";
  c: Config;
  k: Candidate;
  q: SearchQuery;
}

/** Sealed URL for the server-side Easynews NNTP Range stream. */
export function easynewsNntpUrl(baseUrl: string, config: Config, candidate: Candidate, query: SearchQuery): string {
  const payload: EasynewsNntpPayload = { p: "en", c: config, k: candidate, q: query };
  return `${baseUrl.replace(/\/+$/, "")}/n/${seal(payload)}`;
}

export function openEasynewsNntpToken(token: string): EasynewsNntpPayload {
  const payload = open<EasynewsNntpPayload>(token);
  if (payload?.p !== "en" || !payload.c || !payload.k || !payload.q) {
    throw new Error("Invalid Easynews stream token");
  }
  return payload;
}

function contentTypeFor(filename: string): string {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "mp4" || ext === "m4v") return "video/mp4";
  if (ext === "mkv") return "video/x-matroska";
  if (ext === "webm") return "video/webm";
  if (ext === "avi") return "video/x-msvideo";
  if (ext === "mov") return "video/quicktime";
  return "application/octet-stream";
}

/**
 * Start an on-demand NNTP stream: only the first segment is decoded up front to learn the total
 * size; all later segments are fetched one at a time while the player reads and the connection is
 * closed as soon as the response ends or the client disconnects.
 */
export async function startEasynewsNntpStream(
  config: Config,
  candidate: Candidate,
  query: SearchQuery,
  ctx: { http: HttpClient; logger: Logger },
): Promise<EasynewsNntpStream> {
  const account = config.easynews;
  if (!account) throw new Error("Easynews is not configured for this account");
  if (!candidate.nzbUrl) throw new Error("NZB candidate has no URL");
  const response = await ctx.http.text(candidate.nzbUrl, {
    headers: { ...(candidate.nzbHeaders ?? {}), accept: "application/x-nzb, application/xml, */*" },
    timeoutMs: 25_000,
    publicOnly: true,
  });
  const files = parseNzb(response.body);
  const file = selectNzbFile(files, query);
  if (!file) throw new Error("No video file found inside the NZB");
  const segments = file.segments;
  if (!segments.length) throw new Error("NZB video has no segments");

  const connection = new NntpConnection();
  let firstDecoded: DecodedYenc;
  try {
    await connection.connect(account);
    const firstRaw = await connection.body(segments[0]!.messageId);
    firstDecoded = decodeYenc(firstRaw);
  } catch (error) {
    connection.close();
    throw error;
  }
  const totalSize = firstDecoded.size;
  if (!totalSize || totalSize <= 0) {
    connection.close();
    throw new Error("Easynews did not report the video size");
  }
  const firstSize = Math.max(1, firstDecoded.data.length);
  const firstOffset = firstDecoded.begin !== undefined ? firstDecoded.begin - 1 : 0;
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      connection.close();
    }
  };

  const read = async function* (start: number, end: number, signal?: AbortSignal): AsyncGenerator<Buffer> {
    let position = Math.max(0, start);
    const limit = Math.min(end, totalSize - 1);
    if (position > limit) {
      close();
      return;
    }
    let index = Math.max(0, Math.min(segments.length - 1, Math.floor(position / firstSize)));
    let cached: DecodedYenc | undefined = index === 0 ? firstDecoded : undefined;
    try {
      while (position <= limit) {
        if (signal?.aborted) return;
        let decoded = cached;
        cached = undefined;
        if (!decoded) {
          const segment = segments[index];
          if (!segment) break;
          const raw = await connection.body(segment.messageId, signal);
          decoded = decodeYenc(raw);
        }
        const offset = decoded.begin !== undefined ? decoded.begin - 1 : firstOffset + index * firstSize;
        const segEnd = offset + decoded.data.length - 1;
        if (position < offset) {
          if (index === 0) break;
          index--;
          continue;
        }
        if (position <= segEnd) {
          const from = position - offset;
          const to = Math.min(decoded.data.length, limit - offset + 1);
          if (to > from) yield decoded.data.subarray(from, to);
          position = offset + to;
        }
        index++;
      }
    } finally {
      close();
    }
  };

  return {
    filename: file.name,
    totalSize,
    contentType: contentTypeFor(file.name),
    read,
    close,
  };
}
