import { Node as PMNode } from 'prosemirror-model';
import { layoutElements, Layout, LayoutElementType, wrapElement } from './layout';
import { WrappedLine, StyledRun, sliceRuns } from './wrap';
import { continuedCues, cueDisplayText } from '../continued';

/**
 * Lay out an editor document. Pure (no DOM), so the PDF exporter and the
 * editor share it. Wrapped lines are cached per document node; ProseMirror
 * nodes are immutable, so an unchanged node keeps its lines across edits.
 */

const wrapCache = new WeakMap<PMNode, WrappedLine[]>();

function runsFromNode(node: PMNode, displayText: string): StyledRun[] | undefined {
  let hasMarks = false;
  const runs: StyledRun[] = [];
  node.forEach(child => {
    if (!child.isText || !child.text) return;
    let bold = false;
    let italic = false;
    let underline = false;
    for (const mark of child.marks) {
      if (mark.type.name === 'bold') bold = true;
      else if (mark.type.name === 'italic') italic = true;
      else if (mark.type.name === 'underline') underline = true;
    }
    if (bold || italic || underline) hasMarks = true;
    const run: StyledRun = { text: child.text };
    if (bold) run.bold = true;
    if (italic) run.italic = true;
    if (underline) run.underline = true;
    runs.push(run);
  });
  if (!hasMarks) return undefined;
  if (displayText === node.textContent) return runs;
  const trimmedLen = node.textContent.trimEnd().length;
  const base = sliceRuns(runs, 0, trimmedLen);
  if (displayText.length > trimmedLen) base.push({ text: displayText.slice(trimmedLen) });
  return base;
}

export interface DocLayout {
  layout: Layout;
  /** Document position of each top-level element. */
  positions: number[];
  /** Indices of character cues that get an automatic "(CONT'D)". */
  continued: Set<number>;
}

export function layoutFromDoc(doc: PMNode): DocLayout {
  const nodes: PMNode[] = [];
  const positions: number[] = [];
  doc.forEach((node, offset) => {
    nodes.push(node);
    positions.push(offset);
  });
  const continued = continuedCues(doc);
  const layout = layoutElements(
    nodes.map((node, index) => {
      const text = node.type.name === 'character' ? cueDisplayText(node.textContent, continued.has(index)) : node.textContent;
      const runs = runsFromNode(node, text);
      const rawNum = node.type.name === 'scene_heading' && typeof node.attrs.number === 'string' ? node.attrs.number.trim() : '';
      return {
        type: node.type.name as LayoutElementType,
        text,
        dual: node.type.name === 'character' ? node.attrs.dual || null : null,
        ...(runs ? { runs } : {}),
        ...(rawNum ? { sceneNumber: rawNum } : {})
      };
    }),
    {
      wrap: (el, index) => {
        const node = nodes[index];
        if (continued.has(index)) return wrapElement(el); // text differs from the node's; skip the cache
        let lines = wrapCache.get(node);
        if (!lines) {
          lines = wrapElement(el);
          wrapCache.set(node, lines);
        }
        return lines;
      }
    }
  );
  return { layout, positions, continued };
}
