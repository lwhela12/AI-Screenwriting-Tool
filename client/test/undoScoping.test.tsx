import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { serializeDocument, setCapabilities, chunkAI } from '../src/host';
import { b, type } from './helpers';

vi.mock('../src/host', async original => ({ ...await original<typeof import('../src/host')>(), isHosted: () => true }));

let mount: HTMLDivElement;
let root: Root;
const postMessage = vi.fn();

const initialContent = JSON.stringify(b.doc(b.sh('INT. LAB - NIGHT'), b.a('Initial action.')).toJSON());
const initial = {
  title: 'Signal',
  author: 'Writer',
  contact: '',
  content: initialContent,
  beats: { version: 2, beats: [] },
  room: {
    version: 2,
    activeId: 'c1',
    conversations: [
      { id: 'c1', title: 'First thread', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', messages: [{ id: 'm1', role: 'writer', text: 'Hello', at: '2026-01-01T00:00:00Z', mode: 'break' }], proposals: [] },
      { id: 'c2', title: 'Second thread', createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', messages: [{ id: 'm2', role: 'writer', text: 'Act two?', at: '2026-01-02T00:00:00Z', mode: 'break' }], proposals: [] }
    ]
  }
};

function snapshot() {
  return window.__screenplay!.document()!;
}

async function clickTab(label: string) {
  const btn = [...mount.querySelectorAll<HTMLButtonElement>('.tabs button')].find(el => el.textContent?.trim() === label)!;
  expect(btn).toBeTruthy();
  await act(async () => btn.click());
}

async function pressUndo(redo = false, target: EventTarget = window) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: redo, bubbles: true, cancelable: true }));
  });
}

async function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  window.webkit = { messageHandlers: { host: { postMessage } } };
  setCapabilities({ ai: { available: false }, cloud: { available: true, provider: 'gemini', model: 'gemini-test' } });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  root = createRoot(mount);
  await act(async () => root.render(<App />));
  await act(async () => window.__screenplay!.load(serializeDocument(initial), 'screenplay'));
  postMessage.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  delete window.webkit;
  delete window.__screenplay;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('cross-view undo/redo scoping & Beat Board history', () => {
  it('undoes and redoes Beat Board changes without mutating unseen screenplay text', async () => {
    // Make a script edit first so ProseMirror has undo history that could be corrupted if unscoped.
    const pmEl = mount.querySelector<HTMLElement>('.ProseMirror')!;
    const pmView = (pmEl as any).pmViewDesc?.view;
    if (pmView) {
      await act(async () => type(pmView, ' Keep this line.'));
    }
    const scriptBefore = snapshot().content;

    await clickTab('Beats');
    await act(async () => {
      (document.activeElement as HTMLElement)?.blur();
      mount.querySelector<HTMLButtonElement>('.beat-board .view-fab')!.click();
    });
    expect((snapshot().beats as any).beats).toHaveLength(1);

    // Move focus off inputs onto the drag handle, nudge the card, then undo/redo on the Beat Board.
    const handle = mount.querySelector<HTMLButtonElement>('.beat-drag-handle')!;
    await act(async () => {
      handle.focus();
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    const movedX = (snapshot().beats as any).beats[0].x;
    expect(movedX).toBeGreaterThan(24);

    await pressUndo(false);
    expect((snapshot().beats as any).beats[0].x).toBe(24);
    expect(snapshot().content).toBe(scriptBefore);

    await act(async () => window.__screenplay!.undo());
    expect((snapshot().beats as any).beats).toHaveLength(0);
    expect(snapshot().content).toBe(scriptBefore);

    await pressUndo(true);
    expect((snapshot().beats as any).beats).toHaveLength(1);
    expect(snapshot().content).toBe(scriptBefore);
  });

  it('never mutates ProseMirror when pressing ⌘Z in Room or Reports', async () => {
    await act(async () => {
      const inspectorSynopsis = mount.querySelector<HTMLTextAreaElement>('.inspector textarea')!;
      const proto = HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(inspectorSynopsis, 'Scene plan');
      inspectorSynopsis.dispatchEvent(new Event('input', { bubbles: true }));
      inspectorSynopsis.blur();
    });
    const scriptWithSynopsis = snapshot().content;
    expect(scriptWithSynopsis).toContain('Scene plan');

    await clickTab('Room');
    await pressUndo(false);
    await act(async () => window.__screenplay!.undo());
    expect(snapshot().content).toBe(scriptWithSynopsis);

    await clickTab('Reports');
    await pressUndo(false);
    await act(async () => window.__screenplay!.undo());
    expect(snapshot().content).toBe(scriptWithSynopsis);
  });

  it('undoes Outline card heading and synopsis edits via ProseMirror without stealing focus', async () => {
    await clickTab('Outline');
    const synopsisField = mount.querySelector<HTMLTextAreaElement>('.outline-card-synopsis')!;
    await act(async () => synopsisField.focus());
    await setInputValue(synopsisField, 'Outline synopsis edit');
    expect(snapshot().content).toContain('Outline synopsis edit');
    expect(document.activeElement).toBe(synopsisField);

    await pressUndo(false, synopsisField);
    expect(snapshot().content).not.toContain('Outline synopsis edit');
    expect(document.activeElement).toBe(synopsisField);

    await pressUndo(true, synopsisField);
    expect(snapshot().content).toContain('Outline synopsis edit');
    expect(document.activeElement).toBe(synopsisField);

    // Undoing when no input is focused in Outline undoes card operations (e.g. Add scene) while staying in Outline.
    await act(async () => {
      synopsisField.blur();
      mount.querySelector<HTMLButtonElement>('.outline .view-fab')!.click();
    });
    expect(mount.querySelectorAll('.outline-card')).toHaveLength(2);
    await pressUndo(false);
    expect(mount.querySelectorAll('.outline-card')).toHaveLength(1);
    expect(mount.querySelector('.outline')).not.toBeNull();
  });
});

describe('Room & Reports cancellation, accessibility, and hosted CSV export', () => {
  it('supports keyboard conversation switching via native buttons and cancels streaming cleanly without an error banner', async () => {
    await clickTab('Room');
    const convButtons = [...mount.querySelectorAll<HTMLButtonElement>('.conversation-select')];
    expect(convButtons).toHaveLength(2);
    expect(convButtons[0].getAttribute('aria-current')).toBe('true');

    await act(async () => convButtons[1].click());
    expect(mount.querySelector('.room-scroll')?.textContent).toContain('Act two?');

    const composer = mount.querySelector<HTMLTextAreaElement>('.room-composer textarea')!;
    await setInputValue(composer, 'What breaks next?');
    postMessage.mockClear();
    const sendBtn = mount.querySelector<HTMLButtonElement>('.room-send')!;
    await act(async () => sendBtn.click());

    const aiCall = postMessage.mock.calls.map(([m]) => m).find(m => m.type === 'ai')!;
    expect(aiCall).toBeTruthy();
    await act(async () => chunkAI(aiCall.id, 'Thinking through act two…'));
    expect(mount.querySelector('.room-stop')?.textContent).toBe('Stop');

    await act(async () => mount.querySelector<HTMLButtonElement>('.room-stop')!.click());
    expect(postMessage).toHaveBeenCalledWith({ type: 'cancelAI', id: aiCall.id });
    expect(mount.querySelector('.room-stop')).toBeNull();
    expect(mount.querySelector('.room-error')).toBeNull();
  });

  it('sends CSV downloads through the native host bridge and cancels Continuity reads cleanly', async () => {
    await clickTab('Reports');
    postMessage.mockClear();
    const csvBtn = [...mount.querySelectorAll<HTMLButtonElement>('.reports button')].find(b => b.textContent === 'Download CSV')!;
    await act(async () => csvBtn.click());
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'export',
        filename: 'characters.csv',
        mime: 'text/csv'
      }));
    });

    const continuityTab = [...mount.querySelectorAll<HTMLButtonElement>('.reports-nav button')].find(b => b.textContent === 'Continuity')!;
    await act(async () => continuityTab.click());
    postMessage.mockClear();
    const readBtn = [...mount.querySelectorAll<HTMLButtonElement>('.reports button')].find(b => b.textContent?.includes('Read the script'))!;
    await act(async () => readBtn.click());

    const aiCall = postMessage.mock.calls.map(([m]) => m).find(m => m.type === 'ai')!;
    expect(aiCall).toBeTruthy();
    const cancelBtn = [...mount.querySelectorAll<HTMLButtonElement>('.reports button')].find(b => b.textContent === 'Cancel')!;
    expect(cancelBtn).toBeTruthy();

    await act(async () => cancelBtn.click());
    expect(postMessage).toHaveBeenCalledWith({ type: 'cancelAI', id: aiCall.id });
    expect(mount.querySelector('.continuity-error')).toBeNull();
  });
});
