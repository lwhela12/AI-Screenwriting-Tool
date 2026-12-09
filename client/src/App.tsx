import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import BeatBoard from './components/BeatBoard';
import ProseMirrorEditor from './components/editor-v2/ProseMirrorEditor';
import OutlineView from './components/OutlineView';
import ReportsView from './components/ReportsView';
import { jumpToScene, SceneInfo } from './components/editor-v2/scenes';
import { ProjectManager, ScreenplayProject, isLocalProject, saveLocalProject } from './components/ProjectManager';
import { ExportDialog } from './components/ExportDialog';
import { apiFetch } from './api';
import { exportToPDF, exportToFDX, exportToFountain, exportToText } from './utils/exporters';
import type { TitlePageData } from './components/editor-v2/TitleSheet';
import type { BeatBoardData } from './components/beats';
import { RoomView } from './components/RoomView';
import { BoardAway, BoardWindow, notifyBoardClosed, openBoardWindow } from './components/BoardWindow';
import type { RoomData, RoomSession } from './components/room';
import { captureDraft, createDraft, deleteDraft, initializeDrafts, renameDraft, switchDraft } from './drafts';
import { DraftMenu } from './components/DraftMenu';
import { isHosted, installHostApi, postToHost, serializeDocument, HostDocument } from './host';
import { openSearch } from './components/editor-v2/plugins/search';
import { undo, redo, undoNoScroll, redoNoScroll } from 'prosemirror-history';
import { SidebarIcon, InspectorIcon, SearchIcon, FocusIcon, DocIcon, GridIcon, BoardIcon, ReportIcon, ExportIcon, FolderIcon, PaletteIcon, RoomIcon } from './icons';
import './theme.css';
import './App.css';

type ViewType = 'editor' | 'board' | 'outline' | 'room' | 'reports';

const tabs: { id: ViewType; label: string; icon: React.ReactNode }[] = [
  { id: 'editor', label: 'Script', icon: <DocIcon /> },
  { id: 'outline', label: 'Outline', icon: <GridIcon /> },
  { id: 'board', label: 'Beats', icon: <BoardIcon /> },
  { id: 'room', label: 'Room', icon: <RoomIcon /> },
  { id: 'reports', label: 'Reports', icon: <ReportIcon /> }
];

/** ⌥⌘1–4 switch views, in tab order. */
const VIEW_KEYS: ViewType[] = tabs.map(t => t.id);

const THEMES = [
  { id: 'paper', label: 'Paper' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'aurora', label: 'Aurora' },
  { id: 'nord', label: 'Nord' },
  { id: 'rose-pine', label: 'Rose Pine' },
  { id: 'dracula', label: 'Dracula' },
  { id: 'catppuccin', label: 'Catppuccin' },
  { id: 'solarized', label: 'Solarized' },
  { id: 'gruvbox', label: 'Gruvbox' }
];

type SaveState = { kind: 'clean'; at?: Date } | { kind: 'dirty' } | { kind: 'saving' } | { kind: 'local'; at: Date } | { kind: 'error'; message: string };

const HOSTED = isHosted();
const AUTOSAVE_DELAY_MS = 3000;
const HOST_SYNC_THROTTLE_MS = 150;
const BEAT_HISTORY_LIMIT = 50;

function cloneBeatsSnapshot(value: BeatBoardData | null): BeatBoardData | null {
  return value ? (JSON.parse(JSON.stringify(value)) as BeatBoardData) : null;
}

function describeSave(state: SaveState): { text: string; className: string } {
  const time = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  switch (state.kind) {
    case 'clean':
      return { text: HOSTED ? '' : state.at ? `Saved ${time(state.at)}` : 'Saved', className: 'save-clean' };
    case 'dirty':
      return { text: HOSTED ? 'Edited' : 'Unsaved changes', className: 'save-dirty' };
    case 'saving':
      return { text: 'Saving…', className: 'save-saving' };
    case 'local':
      return { text: `Saved locally ${time(state.at)}`, className: 'save-local' };
    case 'error':
      return { text: `Save failed: ${state.message}`, className: 'save-error' };
  }
}

function readPref(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === 'true';
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export const App: React.FC = () => {
  const [activeView, setActiveView] = useState<ViewType>('editor');
  const activeViewRef = useRef<ViewType>(activeView);
  activeViewRef.current = activeView;
  const [currentProject, setCurrentProject] = useState<ScreenplayProject | null>(null);
  const [showProjectManager, setShowProjectManager] = useState(!HOSTED);
  const [hostGeneration, setHostGeneration] = useState(0);
  const sessionRef = useRef(0);
  const [changingDraft, setChangingDraft] = useState(false);
  const changingDraftRef = useRef(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'clean' });
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [beats, setBeats] = useState<BeatBoardData | null>(null);
  const [room, setRoom] = useState<unknown>(null);
  // The beat board's own window, while it is open; the board is drawn there instead of here.
  const [boardWindow, setBoardWindow] = useState<Window | null>(null);
  const boardWindowRef = useRef<Window | null>(null);
  boardWindowRef.current = boardWindow;
  // Cards the room just wrote, lit up wherever the board is drawn.
  const [freshBeats, setFreshBeats] = useState<string[]>([]);
  const roomRef = useRef<unknown>(null);
  // What the Room view was doing when the writer left it; cleared with the views.
  const roomSessionRef = useRef<RoomSession>({});
  const [showScenes, setShowScenes] = useState(() => readPref('ui.scenes', true));
  const [showInspector, setShowInspector] = useState(() => readPref('ui.inspector', true));
  const [focusMode, setFocusMode] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('ui.theme') || 'paper';
    } catch {
      return 'paper';
    }
  });
  const editorViewRef = useRef<EditorView | null>(null);

  // Latest editor state lives in refs so the save routine never closes over stale data.
  const contentRef = useRef<string>('');
  const beatsRef = useRef<BeatBoardData | null>(null);
  const beatsHistoryRef = useRef<{ past: (BeatBoardData | null)[]; future: (BeatBoardData | null)[] }>({ past: [], future: [] });
  const outlineRef = useRef<any>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hostSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hostDirtyRef = useRef(false);
  const lastHostSyncAt = useRef(0);
  const currentProjectRef = useRef<ScreenplayProject | null>(null);
  currentProjectRef.current = currentProject;

  /** Read live refs, including edits that have not reached the autosave timer. */
  const currentSnapshot = (): ScreenplayProject | null => {
    const project = currentProjectRef.current;
    if (!project) return null;
    return captureDraft({ ...project, content: contentRef.current, beats: beatsRef.current, room: roomRef.current, outline: outlineRef.current });
  };

  const clearHostSync = (resetThrottle = true) => {
    if (hostSyncTimer.current) {
      clearTimeout(hostSyncTimer.current);
      hostSyncTimer.current = null;
    }
    hostDirtyRef.current = false;
    if (resetThrottle) lastHostSyncAt.current = 0;
  };

  const resetDraftViews = () => {
    roomSessionRef.current = {};
    beatsHistoryRef.current = { past: [], future: [] };
    sessionRef.current++;
    setHostGeneration(sessionRef.current);
    setEditorState(null);
    editorViewRef.current = null;
  };

  // Theme: the browser build sets it here; the native app sets it through the bridge.
  useEffect(() => {
    if (HOSTED) return;
    document.documentElement.dataset.theme = theme;
    writePref('ui.theme', theme);
  }, [theme]);

  /** In the native app the host owns the file: every change is handed over as the serialized document. */
  const hostDocument = (): HostDocument | null => {
    const project = currentSnapshot();
    if (!project) return null;
    return { title: project.title, author: project.author || '', contact: project.contact || '', content: project.content, beats: project.beats, room: project.room, outline: project.outline, drafts: project.drafts };
  };

  const syncHostSnapshot = useCallback((resetThrottle = false): boolean => {
    clearHostSync(resetThrottle);
    try {
      const doc = hostDocument();
      if (doc) postToHost({ type: 'changed', text: serializeDocument(doc) });
      if (!resetThrottle) lastHostSyncAt.current = Date.now();
      dirtyRef.current = false;
      setSaveState({ kind: 'clean', at: new Date() });
      return true;
    } catch (error) {
      dirtyRef.current = true;
      setSaveState({ kind: 'error', message: (error as Error).message });
      return false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flushHostSync = useCallback(() => {
    if (HOSTED && hostDirtyRef.current && currentProjectRef.current) {
      syncHostSnapshot(true);
    }
  }, [syncHostSnapshot]);

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    setSaveState(prev => (prev.kind === 'saving' ? prev : { kind: 'dirty' }));
    // NSDocument owns disk autosave. Sync immediately on the leading edge and
    // coalesce rapid keystroke bursts onto a short trailing flush.
    if (HOSTED) {
      const now = Date.now();
      const elapsed = now - lastHostSyncAt.current;
      if (elapsed >= HOST_SYNC_THROTTLE_MS && !hostSyncTimer.current) {
        syncHostSnapshot(false);
      } else {
        hostDirtyRef.current = true;
        if (!hostSyncTimer.current) {
          const wait = Math.max(0, HOST_SYNC_THROTTLE_MS - elapsed);
          hostSyncTimer.current = setTimeout(() => {
            hostSyncTimer.current = null;
            if (hostDirtyRef.current && currentProjectRef.current) {
              syncHostSnapshot(false);
            }
          }, wait);
        }
      }
      return;
    }
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      autosaveTimer.current = null;
      void save();
    }, AUTOSAVE_DELAY_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncHostSnapshot]);

  const save = useCallback(async (): Promise<boolean> => {
    const project = currentProjectRef.current;
    if (!project) return true;
    if (HOSTED) {
      return syncHostSnapshot(true);
    }
    if (!dirtyRef.current) return true;
    if (savingRef.current) return false;

    savingRef.current = true;
    dirtyRef.current = false;
    setSaveState({ kind: 'saving' });

    const updated: ScreenplayProject = { ...currentSnapshot()!, updatedAt: new Date().toISOString() };

    let ok = false;
    try {
      if (isLocalProject(project)) {
        saveLocalProject(updated);
        currentProjectRef.current = updated;
        setCurrentProject(updated);
        setSaveState({ kind: 'local', at: new Date() });
        ok = true;
      } else {
        const saved = await apiFetch<ScreenplayProject>(`/screenplays/${project.id}`, { method: 'PUT', body: JSON.stringify(updated) });
        currentProjectRef.current = saved;
        setCurrentProject(saved);
        setSaveState({ kind: 'clean', at: new Date() });
        ok = true;
      }
    } catch (error: any) {
      if (error instanceof TypeError) {
        try {
          saveLocalProject(updated);
          setSaveState({ kind: 'local', at: new Date() });
        } catch (localError) {
          setSaveState({ kind: 'error', message: (localError as Error).message });
        }
        dirtyRef.current = true;
      } else {
        console.error('Failed to save screenplay:', error);
        setSaveState({ kind: 'error', message: error?.message || 'unknown error' });
        dirtyRef.current = true;
      }
    } finally {
      savingRef.current = false;
    }
    if (dirtyRef.current && ok) markDirty();
    return ok;
  }, [markDirty]);

  // Native host: expose the bridge once; the host loads the document through it.
  useEffect(() => {
    if (!HOSTED) return;
    installHostApi({
      getView: () => editorViewRef.current,
      setView: name => {
        if ((VIEW_KEYS as string[]).includes(name)) setActiveView(name as ViewType);
      },
      undo: () => historyCommand('undo'),
      redo: () => historyCommand('redo'),
      toggleFocus: () => {
        setActiveView('editor');
        setFocusMode(f => !f);
      },
      toggleBoardWindow: () => (boardWindowRef.current ? dockBoard() : popOutBoard()),
      boardClosed: () => notifyBoardClosed(),
      getDocument: () => {
        flushHostSync();
        return hostDocument();
      },
      loadDocument: (doc: HostDocument) => {
        clearHostSync(true);
        const now = new Date().toISOString();
        const project: ScreenplayProject = initializeDrafts({ ...doc, id: `host-${Date.now()}`, title: doc.title || 'Untitled', createdAt: now, updatedAt: now });
        currentProjectRef.current = project;
        setCurrentProject(project);
        contentRef.current = project.content;
        beatsRef.current = (project.beats as BeatBoardData | null) ?? null;
        setBeats((project.beats as BeatBoardData | null) ?? null);
        roomRef.current = project.room ?? null;
        setRoom(project.room ?? null);
        outlineRef.current = project.outline ?? null;
        dirtyRef.current = false;
        setSaveState({ kind: 'clean' });
        resetDraftViews();
        setDraftError(null);
        setShowProjectManager(false);
        setActiveView('editor');
      },
      setTheme: (name: string) => {
        document.documentElement.dataset.theme = name;
        setTheme(name);
      },
      exportAs: format => {
        flushHostSync();
        const project = currentProjectRef.current;
        if (!project) return;
        const current = currentSnapshot()!;
        if (format === 'pdf') void exportToPDF(current);
        else if (format === 'fdx') exportToFDX(current);
        else if (format === 'fountain') exportToFountain(current);
        else exportToText(current);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleProjectSelect = (selected: ScreenplayProject) => {
    clearHostSync(true);
    const project = initializeDrafts(selected);
    setCurrentProject(project);
    currentProjectRef.current = project;
    contentRef.current = project.content;
    beatsRef.current = (project.beats as BeatBoardData | null) ?? null;
    setBeats((project.beats as BeatBoardData | null) ?? null);
    roomRef.current = project.room ?? null;
    setRoom(project.room ?? null);
    outlineRef.current = project.outline ?? null;
    resetDraftViews();
    setDraftError(null);
    dirtyRef.current = false;
    setSaveState({ kind: 'clean' });
    setShowProjectManager(false);
    setActiveView('editor');
  };

  /** Save the outgoing version first, then hand the entire updated workspace to NSDocument. */
  const changeDraft = async (transform: (project: ScreenplayProject) => ScreenplayProject, remount = true): Promise<boolean> => {
    if (changingDraftRef.current || savingRef.current) return false;
    changingDraftRef.current = true;
    setChangingDraft(true);
    setDraftError(null);
    try {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
      if (!await save()) return false;
      const snapshot = currentSnapshot();
      if (!snapshot) return false;
      const next = transform(snapshot);
      currentProjectRef.current = next;
      setCurrentProject(next);
      contentRef.current = next.content;
      beatsRef.current = (next.beats as BeatBoardData | null) ?? null;
      setBeats((next.beats as BeatBoardData | null) ?? null);
      roomRef.current = next.room ?? null;
      setRoom(next.room ?? null);
      outlineRef.current = next.outline ?? null;
      if (remount) resetDraftViews();
      setShowExportDialog(false);
      dirtyRef.current = true;
      return await save();
    } catch (error) {
      setDraftError((error as Error).message);
      return false;
    } finally {
      changingDraftRef.current = false;
      setChangingDraft(false);
    }
  };

  const handleContentChange = (content: string) => {
    contentRef.current = content;
    markDirty();
  };

  const handleTitlePageChange = (data: TitlePageData) => {
    setCurrentProject(prev => (prev ? { ...prev, ...data } : prev));
    if (currentProjectRef.current) currentProjectRef.current = { ...currentProjectRef.current, ...data };
    markDirty();
  };

  const handleBeatsChange = (data: BeatBoardData) => {
    if (JSON.stringify(data) === JSON.stringify(beatsRef.current)) return;
    const history = beatsHistoryRef.current;
    history.past.push(cloneBeatsSnapshot(beatsRef.current));
    if (history.past.length > BEAT_HISTORY_LIMIT) history.past.shift();
    history.future = [];
    beatsRef.current = data;
    setBeats(data);
    markDirty();
  };

  const stepBeatsHistory = (which: 'undo' | 'redo') => {
    const history = beatsHistoryRef.current;
    if (which === 'undo') {
      if (history.past.length === 0) return;
      const previous = history.past.pop() ?? null;
      history.future.push(cloneBeatsSnapshot(beatsRef.current));
      if (history.future.length > BEAT_HISTORY_LIMIT) history.future.shift();
      beatsRef.current = previous;
      setBeats(previous);
      markDirty();
    } else {
      if (history.future.length === 0) return;
      const next = history.future.pop() ?? null;
      history.past.push(cloneBeatsSnapshot(beatsRef.current));
      if (history.past.length > BEAT_HISTORY_LIMIT) history.past.shift();
      beatsRef.current = next;
      setBeats(next);
      markDirty();
    }
  };

  const handleRoomChange = (data: RoomData) => {
    roomRef.current = data;
    setRoom(data);
    markDirty();
  };

  /** Switch to the script and put the cursor at a scene. */
  const openScene = (scene: SceneInfo) => {
    setActiveView('editor');
    // From the board's window, the script window comes forward.
    if (boardWindowRef.current?.document.hasFocus()) {
      if (HOSTED) postToHost({ type: 'focus', target: 'main' });
      else window.focus();
    }
    requestAnimationFrame(() => {
      if (editorViewRef.current) jumpToScene(editorViewRef.current, scene);
    });
  };

  const openProjects = async () => {
    if (autosaveTimer.current) {
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }
    await save();
    setShowProjectManager(true);
  };

  /** Open the board in its own window, or bring that window forward. Call from a click. */
  const popOutBoard = () => {
    const open = boardWindowRef.current;
    if (open && !open.closed) {
      showBoardWindow();
      return;
    }
    const win = openBoardWindow();
    if (!win) return;
    boardWindowRef.current = win;
    setBoardWindow(win);
  };

  const showBoardWindow = () => {
    const win = boardWindowRef.current;
    if (!win) return;
    if (HOSTED) postToHost({ type: 'focus', target: 'board' });
    else win.focus();
  };

  /** Close the board's window and show the board here again. */
  const dockBoard = () => {
    boardWindowRef.current = null;
    setBoardWindow(null);
    setActiveView(v => (v === 'room' ? v : 'board'));
    if (HOSTED) postToHost({ type: 'focus', target: 'main' });
  };

  // The room lights cards up; bring the board's window forward so they are seen.
  const handleFreshBeats = (ids: string[]) => {
    setFreshBeats(ids);
    if (ids.length && boardWindowRef.current) showBoardWindow();
  };

  const toggleScenes = () => setShowScenes(v => (writePref('ui.scenes', String(!v)), !v));
  const toggleInspector = () => setShowInspector(v => (writePref('ui.inspector', String(!v)), !v));

  const openFind = () => {
    const view = editorViewRef.current;
    if (!view) return;
    setActiveView('editor');
    openSearch(view.state, view.dispatch);
  };

  /**
   * Undo/redo from the native Edit menu or keyboard shortcuts. Scoped to the
   * active view/window so non-script views never mutate unseen screenplay text.
   */
  const historyCommand = (which: 'undo' | 'redo', fromBoardWindow = false) => {
    const board = boardWindowRef.current;
    const inBoardWindow = fromBoardWindow || Boolean(board && !board.closed && board.document.hasFocus());
    const doc = inBoardWindow && board ? board.document : document;
    const active = doc.activeElement as HTMLElement | null;
    const view = editorViewRef.current;

    if (active?.dataset?.pmHistory === 'true') {
      if (view) (which === 'undo' ? undoNoScroll : redoNoScroll)(view.state, view.dispatch);
      return;
    }
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      doc.execCommand?.(which);
      return;
    }
    const currentView = activeViewRef.current;
    if (inBoardWindow || currentView === 'board' || (currentView === 'room' && Boolean(active?.closest('.beat-board')))) {
      stepBeatsHistory(which);
      return;
    }
    if (currentView === 'outline') {
      if (view) (which === 'undo' ? undoNoScroll : redoNoScroll)(view.state, view.dispatch);
      return;
    }
    if (currentView === 'room' || currentView === 'reports') {
      return;
    }
    if (!view) return;
    (which === 'undo' ? undo : redo)(view.state, view.dispatch);
    view.focus();
  };

  // Global keys: save, undo/redo scoping, focus mode.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (autosaveTimer.current) {
          clearTimeout(autosaveTimer.current);
          autosaveTimer.current = null;
        }
        void save().then(saved => {
          if (HOSTED && saved) postToHost({ type: 'save' });
        });
      } else if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
        const fromBoard = Boolean(boardWindow && event.currentTarget === boardWindow);
        const doc = fromBoard && boardWindow ? boardWindow.document : document;
        const active = doc.activeElement as HTMLElement | null;
        if (activeViewRef.current === 'editor' && active?.closest?.('.ProseMirror')) return;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && active.dataset.pmHistory !== 'true') {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        historyCommand(event.shiftKey ? 'redo' : 'undo', fromBoard);
      } else if (mod && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setFocusMode(f => !f);
      } else if (mod && event.altKey && !event.shiftKey && event.code.startsWith('Digit')) {
        const index = Number(event.code.slice(5)) - 1;
        if (VIEW_KEYS[index]) {
          event.preventDefault();
          setActiveView(VIEW_KEYS[index]);
        }
      } else if (event.key === 'Escape' && focusMode) {
        setFocusMode(false);
      }
    };
    // The board's window answers the same keys.
    const targets = boardWindow ? [window, boardWindow] : [window];
    targets.forEach(t => t.addEventListener('keydown', onKeyDown, true));
    return () => targets.forEach(t => t.removeEventListener('keydown', onKeyDown, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save, focusMode, boardWindow]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      flushHostSync();
      if (dirtyRef.current || savingRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const onBlur = () => flushHostSync();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushHostSync();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushHostSync]);

  useEffect(
    () => () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
      flushHostSync();
    },
    [flushHostSync]
  );

  // The title sits over the page, not in the middle of the toolbar's spare
  // room: measure where the page is and slide the title to its centre, kept
  // within the space the toolbar buttons leave free.
  const titleSlotRef = useRef<HTMLDivElement>(null);
  const titleInnerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = titleSlotRef.current;
    const inner = titleInnerRef.current;
    if (!slot || !inner) return;
    const place = () => {
      const page = document.querySelector('.view.active .prosemirror-editor') || document.querySelector('.view.active');
      if (!page) return;
      const target = page.getBoundingClientRect();
      const slotRect = slot.getBoundingClientRect();
      if (!target.width || !slotRect.width) return;
      const wanted = target.left + target.width / 2 - inner.offsetWidth / 2 - slotRect.left;
      inner.style.marginLeft = `${Math.round(Math.max(0, Math.min(wanted, slotRect.width - inner.offsetWidth)))}px`;
    };
    place();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    observer?.observe(slot);
    window.addEventListener('resize', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [activeView, showScenes, showInspector, focusMode, currentProject?.title, describeSave(saveState).text, editorState === null]);

  // Focus mode is for writing: leaving the Script view leaves it too.
  useEffect(() => {
    if (focusMode && activeView !== 'editor') setFocusMode(false);
  }, [activeView, focusMode]);

  if (showProjectManager) return <ProjectManager onProjectSelect={handleProjectSelect} />;
  if (HOSTED && !currentProject) return <div className="app" />;

  const saveInfo = describeSave(saveState);

  return (
    <div className={`app${HOSTED ? ' hosted' : ''}${focusMode ? ' focus-mode' : ''}`}>
      <header className="toolbar">
        <div className="toolbar-group">
          <button className={`ui-button icon${showScenes ? ' active' : ''}`} onClick={toggleScenes} title="Scenes panel">
            <SidebarIcon />
          </button>
        </div>
        <nav className="toolbar-group tabs" aria-label="Views">
          {tabs.map(tab => (
            <button key={tab.id} className={`ui-button${activeView === tab.id ? ' active' : ''}`} onClick={() => setActiveView(tab.id)} title={`${tab.label}  ⌥⌘${VIEW_KEYS.indexOf(tab.id) + 1}`}>
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </nav>
        <div className="toolbar-title" ref={titleSlotRef}>
          <div className="toolbar-title-inner" ref={titleInnerRef}>
            {currentProject?.drafts ? (
              <DraftMenu
                key={currentProject.drafts.activeId}
                title={currentProject.title || 'Untitled'}
                drafts={currentProject.drafts}
                busy={changingDraft || saveState.kind === 'saving'}
                error={draftError}
                onCreate={() => changeDraft(createDraft)}
                onSelect={id => changeDraft(project => switchDraft(project, id))}
                onRename={name => changeDraft(project => renameDraft(project, name), false)}
                onDelete={id => changeDraft(project => deleteDraft(project, id))}
              />
            ) : (
              <span className="toolbar-title-text">{currentProject?.title || 'Untitled'}</span>
            )}
            <span className={`save-status ${saveInfo.className}`}>{saveInfo.text}</span>
          </div>
        </div>
        <div className="toolbar-group">
          <button className="ui-button icon" onClick={openFind} title="Find (⌘F)">
            <SearchIcon />
          </button>
          <button className={`ui-button icon${focusMode ? ' active' : ''}`} onClick={() => setFocusMode(f => !f)} disabled={activeView !== 'editor'} title="Focus mode: just the page (⇧⌘F, Esc to leave)">
            <FocusIcon />
          </button>
          {!HOSTED && (
            <label className="ui-button icon theme-select" title="Theme">
              <PaletteIcon />
              <select value={theme} onChange={e => setTheme(e.target.value)} aria-label="Theme">
                {THEMES.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="ui-button icon" onClick={() => setShowExportDialog(true)} disabled={!currentProject} title="Export">
            <ExportIcon />
          </button>
          {!HOSTED && (
            <button className="ui-button icon" onClick={() => void openProjects()} title="Scripts">
              <FolderIcon />
            </button>
          )}
          <button className={`ui-button icon${showInspector ? ' active' : ''}`} onClick={toggleInspector} title="Inspector">
            <InspectorIcon />
          </button>
        </div>
      </header>

      <main className="views" key={hostGeneration}>
        {/* The editor stays mounted on every tab so the outline and beat board can act on the live script. */}
        <div className={`view${activeView === 'editor' ? ' active' : ''}`}>
          {currentProject && (
            <ProseMirrorEditor
              key={`${currentProject.id}-${hostGeneration}`}
              initialContent={contentRef.current}
              onContentChange={content => { if (sessionRef.current === hostGeneration) handleContentChange(content); }}
              titlePage={{ title: currentProject.title, author: currentProject.author || '', contact: currentProject.contact || '' }}
              onTitlePageChange={data => { if (sessionRef.current === hostGeneration) handleTitlePageChange(data); }}
              onReady={view => {
                editorViewRef.current = view;
              }}
              onStateChange={state => { if (sessionRef.current === hostGeneration) setEditorState(state); }}
              showScenes={showScenes}
              showInspector={showInspector}
              focusMode={focusMode}
            />
          )}
        </div>
        <div className={`view${activeView === 'board' ? ' active' : ''}`}>
          {activeView === 'board' && currentProject && editorState && (boardWindow ? (
            <BoardAway onShow={showBoardWindow} onDock={dockBoard} />
          ) : (
            <BeatBoard data={beats} onChange={data => { if (sessionRef.current === hostGeneration) handleBeatsChange(data); }} view={editorViewRef.current} state={editorState} onOpenScene={openScene} onPopOut={popOutBoard} />
          ))}
        </div>
        <div className={`view${activeView === 'outline' ? ' active' : ''}`}>
          {activeView === 'outline' && currentProject && editorState && <OutlineView view={editorViewRef.current} state={editorState} onOpenScene={openScene} />}
        </div>
        <div className={`view${activeView === 'room' ? ' active' : ''}`}>
          {activeView === 'room' && currentProject && editorState && (
            <RoomView
              view={editorViewRef.current}
              state={editorState}
              title={currentProject.title}
              data={room}
              onChange={data => { if (sessionRef.current === hostGeneration) handleRoomChange(data); }}
              beats={beats}
              onBeatsChange={data => { if (sessionRef.current === hostGeneration) handleBeatsChange(data); }}
              onOpenScene={openScene}
              session={roomSessionRef.current}
              onSession={patch => Object.assign(roomSessionRef.current, patch)}
              freshBeats={freshBeats}
              onFreshBeats={handleFreshBeats}
              onPopOutBoard={popOutBoard}
              boardInWindow={!!boardWindow}
              onShowBoardWindow={showBoardWindow}
            />
          )}
        </div>
        <div className={`view${activeView === 'reports' ? ' active' : ''}`}>
          {activeView === 'reports' && currentProject && editorState && <ReportsView state={editorState} onOpenScene={openScene} />}
        </div>
      </main>

      {boardWindow && (
        <BoardWindow win={boardWindow} title={currentProject?.title ?? ''} theme={theme} onClosed={() => { boardWindowRef.current = null; setBoardWindow(null); }}>
          {currentProject && editorState ? (
            <BeatBoard key={hostGeneration} data={beats} onChange={data => { if (sessionRef.current === hostGeneration) handleBeatsChange(data); }} view={editorViewRef.current} state={editorState} onOpenScene={openScene} highlightIds={freshBeats} onDock={dockBoard} />
          ) : null}
        </BoardWindow>
      )}
      {focusMode && (
        <button className="focus-exit" onClick={() => setFocusMode(false)} title="Leave focus mode (Esc or ⇧⌘F)">
          <FocusIcon />
          <span>Exit focus</span>
        </button>
      )}
      {showExportDialog && currentProject && (
        <ExportDialog project={currentSnapshot()!} onClose={() => setShowExportDialog(false)} />
      )}
    </div>
  );
};

export default App;
