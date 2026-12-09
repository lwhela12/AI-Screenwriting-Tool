import { Node as PMNode } from 'prosemirror-model';
import { COLUMNS } from './pagination/layout';

/**
 * Screen-time estimate. "A page is a minute" averages out over a feature but
 * is poor for a scene: talk runs faster than its page count, action slower.
 * So each element is timed by what it is: dialogue by words spoken, action by
 * printed lines (writers pace action with white space), plus a fixed cost per
 * scene for establishing and transitions, and one per written pause.
 *
 * The constants are starting values chosen so a page of pure action and a
 * page of pure dialogue both land near a minute, with action running a little
 * longer. They are meant to be refitted against produced scripts with known
 * running times; keep them here so that is a one-place change.
 */
export const PACE = {
  /** Screen dialogue runs faster than speech in life: cuts, overlaps. */
  dialogueWordsPerMinute: 180,
  /** Cut and reaction time around each speech. */
  secondsPerSpeech: 0.3,
  /** One printed line of action (61 characters wide). */
  secondsPerActionLine: 1.8,
  /** Establishing shot or transition into a scene. */
  secondsPerScene: 3,
  /** A written pause: (beat), (pause), (a moment). */
  secondsPerBeat: 1.5,
  /** A long pause or a silence. */
  secondsPerLongBeat: 3,
  /**
   * How far off the estimate can be, as factors on each part. Action is the
   * uncertain part: "The battle rages." is one line and could be five
   * minutes. Over a whole script the errors partly cancel, hence the
   * narrower band.
   */
  scene: { dialogue: [0.85, 1.15], action: [0.6, 1.6] },
  script: { dialogue: [0.9, 1.1], action: [0.75, 1.4] }
} as const;

export interface Timing {
  /** Seconds of spoken dialogue, speech gaps and written pauses. */
  dialogue: number;
  /** Seconds of action, shots and centered text. */
  action: number;
  /** Fixed per-scene seconds. */
  fixed: number;
}

export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

export const emptyTiming = (): Timing => ({ dialogue: 0, action: 0, fixed: 0 });

export function totalSeconds(t: Timing): number {
  return t.dialogue + t.action + t.fixed;
}

export function addTiming(into: Timing, t: Timing): Timing {
  into.dialogue += t.dialogue;
  into.action += t.action;
  into.fixed += t.fixed;
  return into;
}

/** Low and high seconds for a scene, or for a whole script when `whole`. */
export function timingRange(t: Timing, whole = false): [number, number] {
  const f = whole ? PACE.script : PACE.scene;
  return [0, 1].map(i => t.dialogue * f.dialogue[i] + t.action * f.action[i] + t.fixed) as [number, number];
}

const LONG_BEAT = /\b(long (beat|pause|silence|moment)|silence)\b/i;
const BEAT = /\b(beat|pause|a moment)\b/i;

/**
 * Times elements one at a time, in document order. A dual-dialogue pair is
 * spoken at once, so the right-hand speech only adds what outlasts the left.
 */
export class SceneTimer {
  timing = emptyTiming();
  private dual: 'left' | 'right' | null = null;
  private leftWords = 0;
  private rightWords = 0;

  /** `lines`: printed lines of the element when a layout is at hand. */
  add(node: PMNode, lines?: number): void {
    const type = node.type.name;
    const text = node.textContent;
    const t = this.timing;
    switch (type) {
      case 'scene_heading':
        t.fixed += PACE.secondsPerScene;
        this.dual = null;
        break;
      case 'character':
        this.dual = node.attrs.dual || null;
        if (this.dual === 'left') this.leftWords = 0;
        if (this.dual === 'right') this.rightWords = 0;
        if (this.dual !== 'right') t.dialogue += PACE.secondsPerSpeech;
        break;
      case 'parenthetical':
        if (LONG_BEAT.test(text)) t.dialogue += PACE.secondsPerLongBeat;
        else if (BEAT.test(text)) t.dialogue += PACE.secondsPerBeat;
        break;
      case 'dialogue': {
        let words = countWords(text);
        if (this.dual === 'left') this.leftWords += words;
        if (this.dual === 'right') {
          const before = Math.max(this.rightWords, this.leftWords);
          this.rightWords += words;
          words = Math.max(this.rightWords, this.leftWords) - before;
        }
        t.dialogue += (words / PACE.dialogueWordsPerMinute) * 60;
        break;
      }
      case 'action':
      case 'shot':
      case 'centered': {
        const n = lines ?? Math.ceil(text.trim().length / COLUMNS.action.width);
        t.action += n * PACE.secondsPerActionLine;
        this.dual = null;
        break;
      }
      default:
        this.dual = null;
    }
  }
}

/** "1:05", "12:40", "1:02:10" (a clock reading, for scenes). */
export function formatClock(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** "45 min", "1h 48m" (a running time, for scripts and stretches). */
export function formatRuntime(seconds: number): string {
  if (seconds < 30) return `${Math.round(seconds)} sec`;
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
