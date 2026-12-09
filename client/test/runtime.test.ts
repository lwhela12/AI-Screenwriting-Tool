import { describe, it, expect } from 'vitest';
import { b } from './helpers';
import { scenesOf } from '../src/components/editor-v2/scenes';
import { buildReport } from '../src/components/editor-v2/reports';
import { layoutFromDoc } from '../src/components/editor-v2/pagination/fromDoc';
import { PACE, formatClock, formatRuntime, timingRange, totalSeconds } from '../src/components/editor-v2/runtime';

const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');

describe('screen-time estimate', () => {
  it('times dialogue by words spoken and speeches by a gap each', () => {
    const [scene] = scenesOf(b.doc(b.sh('INT. ROOM - DAY'), b.ch('ANA'), b.d(words(180)), b.ch('BO'), b.d(words(90))));
    expect(scene.timing.dialogue).toBeCloseTo(60 + 30 + 2 * PACE.secondsPerSpeech);
    expect(scene.timing.action).toBe(0);
    expect(scene.timing.fixed).toBe(PACE.secondsPerScene);
  });

  it('times action by printed lines, with or without a layout', () => {
    const doc = b.doc(b.sh('EXT. FIELD - DAY'), b.a('x'.repeat(61 * 3)));
    const [withLayout] = scenesOf(doc, layoutFromDoc(doc).layout);
    const [without] = scenesOf(doc);
    expect(withLayout.timing.action).toBeCloseTo(3 * PACE.secondsPerActionLine);
    expect(without.timing.action).toBeCloseTo(3 * PACE.secondsPerActionLine);
  });

  it('adds written pauses, longer for a long one', () => {
    const [scene] = scenesOf(b.doc(b.sh('INT. ROOM - DAY'), b.ch('ANA'), b.p('(beat)'), b.d('Fine.'), b.p('(long pause)'), b.d('No.'), b.p('(quietly)'), b.d('Go.')));
    const speech = PACE.secondsPerSpeech + (3 / PACE.dialogueWordsPerMinute) * 60;
    expect(scene.timing.dialogue).toBeCloseTo(speech + PACE.secondsPerBeat + PACE.secondsPerLongBeat);
  });

  it('counts only the longer half of a dual-dialogue pair', () => {
    const dual = (side: string, name: string, text: string) => [b.ch(name), b.d(text)].map((n: any, i: number) => (i === 0 ? n.type.create({ dual: side }, n.content) : n));
    const doc = b.doc(b.sh('INT. ROOM - DAY'), ...dual('left', 'ANA', words(30)), ...dual('right', 'BO', words(45)));
    const [scene] = scenesOf(doc);
    expect(scene.timing.dialogue).toBeCloseTo(PACE.secondsPerSpeech + (45 / PACE.dialogueWordsPerMinute) * 60);
  });

  it('gives a range that widens with action', () => {
    const talk = scenesOf(b.doc(b.sh('INT. A - DAY'), b.ch('ANA'), b.d(words(180))))[0].timing;
    const action = scenesOf(b.doc(b.sh('INT. A - DAY'), b.a('x'.repeat(61 * 33))))[0].timing;
    const spread = (t: typeof talk) => {
      const [lo, hi] = timingRange(t);
      return (hi - lo) / totalSeconds(t);
    };
    expect(spread(action)).toBeGreaterThan(spread(talk));
    const [lo, hi] = timingRange(action, true);
    expect(lo).toBeLessThan(totalSeconds(action));
    expect(hi).toBeGreaterThan(totalSeconds(action));
  });

  it('keeps a page of dialogue and a page of action near a minute', () => {
    const talk = b.doc(b.sh('INT. A - DAY'), ...Array.from({ length: 11 }, (_, i) => [b.ch(i % 2 ? 'ANA' : 'BO'), b.d(words(15))]).flat());
    const action = b.doc(b.sh('INT. A - DAY'), ...Array.from({ length: 12 }, () => b.a('x '.repeat(90))));
    for (const doc of [talk, action]) {
      const { layout } = layoutFromDoc(doc);
      const [scene] = scenesOf(doc, layout);
      const perPage = totalSeconds(scene.timing) / (scene.eighths / 8);
      expect(perPage).toBeGreaterThan(40);
      expect(perPage).toBeLessThan(80);
    }
  });

  it('totals the script in the report', () => {
    const doc = b.doc(b.sh('INT. A - DAY'), b.ch('ANA'), b.d(words(180)), b.sh('INT. B - DAY'), b.a('Rain.'));
    const report = buildReport(doc);
    expect(totalSeconds(report.timing)).toBeCloseTo(report.scenes.reduce((s, x) => s + totalSeconds(x.scene.timing), 0));
  });

  it('formats clocks and running times', () => {
    expect(formatClock(65)).toBe('1:05');
    expect(formatClock(3730)).toBe('1:02:10');
    expect(formatRuntime(12)).toBe('12 sec');
    expect(formatRuntime(45 * 60)).toBe('45 min');
    expect(formatRuntime(108 * 60)).toBe('1h 48m');
  });
});
