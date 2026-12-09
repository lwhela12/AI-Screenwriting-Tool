import { EditorView } from 'prosemirror-view';
import { pageViewKey } from './components/editor-v2/plugins/pageView';
import { parseFDX } from './utils/fdx';
import { parseFountain } from './utils/fountain';
import { contentToDoc, docToContent, textToDoc } from './components/editor-v2/docConverter';
import { PAGE } from './components/editor-v2/pagination/layout';
import { importPdf } from './utils/pdfImport';
import { captureDraft, initializeDrafts, readDrafts, DraftCollection } from './drafts';

/**
 * The bridge to a native host (the macOS app's WKWebView).
 *
 * When the page runs inside the app, `window.webkit.messageHandlers.host`
 * exists and the app owns the document: it hands us the file's contents,
 * we hand back every change, and it saves. The browser build never sees
 * any of this and keeps talking to the server.
 */

export interface HostDocument {
  title: string;
  author: string;
  contact: string;
  /** Editor document JSON (see docConverter). */
  content: string;
  beats: unknown;
  /** The Writers' Room conversation and proposals. */
  room?: unknown;
  outline?: unknown;
  drafts?: DraftCollection;
}

type HostMessage =
  | { type: 'ready' }
  | { type: 'changed'; text: string }
  | { type: 'save' }
  | { type: 'log'; message: string }
  | { type: 'importError'; message: string }
  | { type: 'wrapCheck'; result: WrapCheckResult }
  /** A file the page produced (export): the host shows a save panel and writes it. */
  | { type: 'export'; filename: string; mime: string; base64: string }
  /** Ask a language model for a completion; the answer comes back through `aiResult`. */
  | { type: 'ai'; id: string; tier: AITier; json: boolean; stream: boolean; instructions: string; prompt: string; messages?: ChatTurn[] }
  /** Cancel an in-flight `ai` request. */
  | { type: 'cancelAI'; id: string }
  /** Open the app's Settings window (to add a cloud key). */
  | { type: 'openSettings' }
  /** Bring a window forward: the script's, or the beat board's own. */
  | { type: 'focus'; target: 'main' | 'board' };

/** `device` runs on the Mac (Apple Intelligence); `cloud` sends the text to the configured provider. */
export type AITier = 'device' | 'cloud';

/** One turn of a conversation with a model. */
export interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

export interface AIAvailability {
  available: boolean;
  /** Why the model cannot be used, in the writer's terms (shown in the UI). */
  reason?: string;
}

export interface CloudAvailability extends AIAvailability {
  provider?: string;
  model?: string;
}

export type AIResult = { ok: true; text: string } | { ok: false; error: string };

export interface HostCapabilities {
  ai?: AIAvailability;
  cloud?: CloudAvailability;
}

export interface WrapCheckResult {
  elements: number;
  mismatches: { index: number; type: string; engine: number; rendered: number; text: string }[];
  lineHeightPx: number;
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { host?: { postMessage: (m: unknown) => void } } };
    __screenplay?: ScreenplayHostApi;
  }
}

export function isHosted(): boolean {
  return typeof window !== 'undefined' && !!window.webkit?.messageHandlers?.host;
}

export function postToHost(message: HostMessage): void {
  window.webkit?.messageHandlers?.host?.postMessage(message);
}

/** Functions the native side calls through evaluateJavaScript. */
export type HostFormat = 'screenplay' | 'fdx' | 'fountain' | 'txt' | 'pdf';

export interface ScreenplayHostApi {
  /** Replace the open document. `format` tells us how to read `text` (base64 for pdf). */
  load: (text: string, format: HostFormat, meta?: Partial<HostDocument>) => void;
  /** Produce an export; the result reaches the host as an `export` message. */
  exportAs: (format: 'pdf' | 'fdx' | 'fountain' | 'txt') => void;
  /** The current document, serialized. */
  document: () => HostDocument | null;
  /** Compare the browser's line wrapping with the pagination engine's, element by element. */
  wrapCheck: () => WrapCheckResult | null;
  setTheme: (name: string) => void;
  /** Switch the main view: 'editor' | 'outline' | 'board' | 'reports'. */
  setView: (name: string) => void;
  /** What the host can do beyond files (on-device AI, for now). */
  setCapabilities: (caps: HostCapabilities) => void;
  /** Deliver the answer to an `ai` request. */
  aiResult: (id: string, result: AIResult) => void;
  /** A piece of a streamed answer, in order. */
  aiChunk: (id: string, text: string) => void;
  /** Edit menu undo/redo, routed to the script's history. */
  undo: () => void;
  redo: () => void;
  /** View menu: focus mode on and off. */
  toggleFocus: () => void;
  /** View menu: open the beat board in its own window, or bring it back. */
  toggleBoardWindow: () => void;
  /** The host closed the board's window. */
  boardClosed: () => void;
}

interface HostBindings {
  getView: () => EditorView | null;
  loadDocument: (doc: HostDocument) => void;
  getDocument: () => HostDocument | null;
  setTheme: (name: string) => void;
  setView: (name: string) => void;
  exportAs: (format: 'pdf' | 'fdx' | 'fountain' | 'txt') => void;
  undo: () => void;
  redo: () => void;
  toggleFocus: () => void;
  toggleBoardWindow: () => void;
  boardClosed: () => void;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Send a produced file to the host. Used by the exporters when running in the app. */
export async function sendFileToHost(filename: string, blob: Blob): Promise<void> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  postToHost({ type: 'export', filename, mime: blob.type || 'application/octet-stream', base64: btoa(binary) });
}

/** Parse a file's text into a host document. Exported for the browser build's importer too. */
export function documentFromText(text: string, format: 'screenplay' | 'fdx' | 'fountain' | 'txt', meta: Partial<HostDocument> = {}): HostDocument {
  let doc;
  let extracted: Partial<HostDocument> = {};
  if (format === 'screenplay') {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      doc = textToDoc(text);
    }
    if (parsed) {
      if (parsed.version !== undefined && parsed.version !== 1 && parsed.version !== 2) {
        throw new Error('This workspace requires a newer version of Pica.');
      }
      const drafts = parsed.version === 2 || parsed.drafts !== undefined ? readDrafts(parsed.drafts) : undefined;
      const result: HostDocument = {
        title: parsed.title || meta.title || '',
        author: parsed.author || '',
        contact: parsed.contact || '',
        content: typeof parsed.content === 'string' ? parsed.content : JSON.stringify(parsed.content || ''),
        beats: parsed.beats ?? null,
        room: parsed.room ?? null,
        outline: parsed.outline ?? null,
        ...(drafts ? { drafts } : {})
      };
      return drafts ? initializeDrafts(result) : result;
    }
  } else if (format === 'fdx') {
    const imported = parseFDX(text);
    doc = imported.doc;
    extracted = { title: imported.title, author: imported.author, contact: imported.contact };
  } else if (format === 'fountain') {
    const imported = parseFountain(text);
    doc = imported.doc;
    extracted = { title: imported.title, author: imported.author, contact: imported.contact };
  } else {
    doc = textToDoc(text);
  }
  return {
    title: extracted.title || meta.title || '',
    author: extracted.author || meta.author || '',
    contact: extracted.contact || meta.contact || '',
    content: docToContent(doc!),
    beats: null
  };
}

/** Serialize a host document to the app's own file format. */
export function serializeDocument(doc: HostDocument): string {
  const current = doc.drafts ? captureDraft(doc) : doc;
  return JSON.stringify({
    format: 'screenplay',
    version: current.drafts ? 2 : 1,
    title: current.title,
    author: current.author,
    contact: current.contact,
    content: current.content || '{"type":"doc","content":[{"type":"action"}]}',
    beats: current.beats ?? null,
    room: current.room ?? null,
    outline: current.outline ?? null,
    ...(current.drafts ? { drafts: current.drafts } : {})
  });
}

/**
 * Count the rendered lines of each element by collecting the distinct line
 * boxes its text occupies, ignoring page-gap widgets inside it.
 */
function renderedLines(view: EditorView, pos: number): number {
  const dom = view.nodeDOM(pos) as HTMLElement | null;
  if (!dom) return 0;
  const tops = new Set<number>();
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT, {
    acceptNode: node => ((node.parentElement && node.parentElement.closest('.page-gap, .auto-contd')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  let text: Node | null;
  while ((text = walker.nextNode())) {
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width === 0 && rect.height === 0) continue;
      tops.add(Math.round(rect.top));
    }
  }
  if (tops.size === 0) return 1; // empty element still occupies a line
  return tops.size;
}

export function wrapCheck(view: EditorView): WrapCheckResult {
  const state = view.state;
  const layout = pageViewKey.getState(state)?.layout;
  const result: WrapCheckResult = { elements: state.doc.childCount, mismatches: [], lineHeightPx: PAGE.linePt * (96 / 72) };
  if (!layout) return result;
  let pos = 0;
  state.doc.forEach((node, _offset, index) => {
    const el = layout.elements[index];
    if (el && el.type !== 'page_break') {
      const engine = el.lines.length;
      const rendered = renderedLines(view, pos);
      if (engine !== rendered) result.mismatches.push({ index, type: el.type, engine, rendered, text: node.textContent.slice(0, 80) });
    }
    pos += node.nodeSize;
  });
  return result;
}

// ---- On-device AI -----------------------------------------------------------
//
// The page never talks to a model directly. It sends an `ai` message with the
// instructions and prompt, and the host answers through `aiResult`. Prompts
// are composed in `ai.ts`; here is only the plumbing.

let capabilities: HostCapabilities = {};
const capabilityListeners = new Set<() => void>();
const pendingAI = new Map<string, { resolve: (text: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; cleanup?: () => void; onChunk?: (delta: string, full: string) => void; full: string }>();
let aiCounter = 0;

export const AI_TIMEOUT_MS = 120_000;
export const CLOUD_TIMEOUT_MS = 300_000;

export interface AIRequestOptions {
  tier?: AITier;
  /** Ask for a JSON object as the whole answer. */
  json?: boolean;
  /** A conversation instead of a single prompt; the last turn is the writer's. */
  messages?: ChatTurn[];
  /** Receive the answer as it streams (cloud only). */
  onChunk?: (delta: string, full: string) => void;
  /** Abort an in-flight completion and notify the host. */
  signal?: AbortSignal;
}

// Fixed objects: React's external-store hooks re-render forever on a fresh object per read.
const NOT_HOSTED: AIAvailability = { available: false, reason: 'Available in the Mac app.' };
const CHECKING_DEVICE: AIAvailability = { available: false, reason: 'Checking Apple Intelligence…' };
const NO_CLOUD_KEY: CloudAvailability = { available: false, reason: 'Set up smart features in Settings.' };

export function aiAvailability(): AIAvailability {
  if (!isHosted()) return NOT_HOSTED;
  return capabilities.ai ?? CHECKING_DEVICE;
}

export function cloudAvailability(): CloudAvailability {
  if (!isHosted()) return NOT_HOSTED;
  return capabilities.cloud ?? NO_CLOUD_KEY;
}

/** Open native smart-feature settings. Returns false in the browser build. */
export function openHostSettings(): boolean {
  if (!isHosted()) return false;
  postToHost({ type: 'openSettings' });
  return true;
}

export function subscribeCapabilities(listener: () => void): () => void {
  capabilityListeners.add(listener);
  return () => capabilityListeners.delete(listener);
}

export function setCapabilities(caps: HostCapabilities): void {
  capabilities = caps;
  capabilityListeners.forEach(l => l());
}

/** Ask the host's model for a completion. Rejects when there is no host or the host reports an error. */
export function requestAI(instructions: string, prompt: string, options: AIRequestOptions = {}): Promise<string> {
  if (options.signal?.aborted) return Promise.reject(new DOMException('Cancelled.', 'AbortError'));
  if (!isHosted()) return Promise.reject(new Error('Available in the Mac app.'));
  const tier = options.tier ?? 'device';
  const id = `ai-${++aiCounter}`;
  return new Promise<string>((resolve, reject) => {
    const signal = options.signal;
    const onAbort = () => {
      const pending = pendingAI.get(id);
      if (!pending) return;
      pendingAI.delete(id);
      clearTimeout(pending.timer);
      postToHost({ type: 'cancelAI', id });
      reject(new DOMException('Cancelled.', 'AbortError'));
    };
    const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
    const timer = setTimeout(() => {
      pendingAI.delete(id);
      cleanup?.();
      reject(new Error('The model did not answer in time.'));
    }, tier === 'cloud' ? CLOUD_TIMEOUT_MS : AI_TIMEOUT_MS);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    pendingAI.set(id, { resolve, reject, timer, cleanup, onChunk: options.onChunk, full: '' });
    postToHost({ type: 'ai', id, tier, json: !!options.json, stream: !!options.onChunk, instructions, prompt, messages: options.messages });
  });
}

export function chunkAI(id: string, text: string): void {
  const pending = pendingAI.get(id);
  if (!pending || !pending.onChunk) return;
  pending.full += text;
  pending.onChunk(text, pending.full);
}

export function resolveAI(id: string, result: AIResult): void {
  const pending = pendingAI.get(id);
  if (!pending) return;
  pendingAI.delete(id);
  clearTimeout(pending.timer);
  pending.cleanup?.();
  if (result.ok) pending.resolve(result.text);
  else pending.reject(new Error(result.error || 'The model could not answer.'));
}

/** Install `window.__screenplay` and tell the host we are ready. */
export function installHostApi(bindings: HostBindings): void {
  // Imports must be ready to save even if the writer has not edited a line yet.
  const loadImportedDocument = (doc: HostDocument) => {
    bindings.loadDocument(doc);
    postToHost({ type: 'changed', text: serializeDocument(doc) });
  };
  const reportPdfImportError = (message: string, detail?: string) => {
    postToHost({ type: 'log', message: `pdf import failed: ${detail || message}` });
    postToHost({ type: 'importError', message });
  };
  const api: ScreenplayHostApi = {
    load: (text, format, meta) => {
      if (format === 'pdf') {
        let bytes: Uint8Array;
        try {
          bytes = base64ToBytes(text);
        } catch (err: any) {
          reportPdfImportError(err?.message || 'Could not decode that PDF file.', `${err?.message || err}\n${err?.stack || ''}`);
          return;
        }
        importPdf(bytes.buffer as ArrayBuffer)
          .then(imported => {
            if (!imported.doc.textContent.trim() && !imported.title?.trim()) {
              reportPdfImportError('No text could be read from that PDF (it may be a scan).');
              return;
            }
            loadImportedDocument({ title: imported.title || meta?.title || '', author: imported.author || '', contact: imported.contact || '', content: docToContent(imported.doc), beats: null });
          })
          .catch(err => reportPdfImportError(err?.message || 'Could not read that PDF.', `${err?.message || err}\n${err?.stack || ''}`));
        return;
      }
      const doc = documentFromText(text, format, meta);
      if (format !== 'screenplay' || !text.trim()) loadImportedDocument(doc);
      else bindings.loadDocument(doc);
    },
    exportAs: format => bindings.exportAs(format),
    document: () => bindings.getDocument(),
    wrapCheck: () => {
      const view = bindings.getView();
      if (!view) return null;
      const result = wrapCheck(view);
      postToHost({ type: 'wrapCheck', result });
      return result;
    },
    setTheme: name => bindings.setTheme(name),
    setView: name => bindings.setView(name),
    setCapabilities: caps => setCapabilities(caps || {}),
    aiResult: (id, result) => resolveAI(id, result),
    aiChunk: (id, text) => chunkAI(id, text),
    undo: () => bindings.undo(),
    redo: () => bindings.redo(),
    toggleFocus: () => bindings.toggleFocus(),
    toggleBoardWindow: () => bindings.toggleBoardWindow(),
    boardClosed: () => bindings.boardClosed()
  };
  window.__screenplay = api;
  postToHost({ type: 'ready' });
}

export { contentToDoc };
