// @vitest-environment node
import { describe, it, expect } from 'vitest';
import React from 'react';
import { pdf } from '@react-pdf/renderer';
import { ScreenplayDocument } from '../src/utils/screenplayPDF';
import { layoutFromDoc } from '../src/components/editor-v2/pagination/fromDoc';
import { elementsToDoc } from '../src/components/editor-v2/docConverter';
import { screenplaySchema } from '../src/components/editor-v2/schema/screenplaySchema';
import { extractPdfLines, pdfLinesToScript } from '../src/utils/pdfImport';
import type { ScreenplayElement } from '../src/utils/screenplayPDF';

const dialogueOf = (lines: number) => Array.from({ length: lines }, (_, i) => `dialogue line ${String(i + 1).padStart(2, '0')}.`).join('\n');

async function renderPdfBytes(data: React.ComponentProps<typeof ScreenplayDocument>['data']): Promise<{ bytes: Uint8Array; latin1: string }> {
  const doc = React.createElement(ScreenplayDocument, { data });
  const stream: any = await pdf(doc as any).toBuffer();
  return new Promise((resolve, reject) => {
    const chunks: any[] = [];
    stream.on('data', (c: any) => chunks.push(c));
    stream.on('end', () => {
      const buf = (globalThis as any).Buffer.concat(chunks);
      resolve({ bytes: new Uint8Array(buf), latin1: buf.toString('latin1') as string });
    });
    stream.on('error', reject);
  });
}

describe('PDF export', () => {
  it('renders the engine layout to a real PDF with one page per engine page plus the title page', async () => {
    const elements: ScreenplayElement[] = [
      { type: 'scene-heading', text: 'INT. ROOM - DAY' },
      { type: 'action', text: 'Bob paces.' },
      { type: 'character', text: 'BOB' },
      { type: 'dialogue', text: dialogueOf(70) },
      { type: 'transition', text: 'CUT TO:' }
    ];
    const layout = layoutFromDoc(elementsToDoc(elements)).layout;
    expect(layout.pages.length).toBe(2);

    const { latin1: text } = await renderPdfBytes({ title: 'Test', author: 'A. Writer', layout });
    expect(text.startsWith('%PDF')).toBe(true);
    const pageCount = (text.match(/\/Type\s*\/Page[^s]/g) || []).length;
    expect(pageCount).toBe(3);
  }, 30000);

  it('preserves bold, italic, underline and scene numbers in layout rows and exported PDF', async () => {
    const { nodes, marks } = screenplaySchema;
    const pmDoc = nodes.doc.create({}, [
      nodes.scene_heading.create({ number: '12A' }, [screenplaySchema.text('INT. ARCHIVE - NIGHT')]),
      nodes.action.create({}, [
        screenplaySchema.text('Plain, '),
        screenplaySchema.text('bold', [marks.bold.create()]),
        screenplaySchema.text(', '),
        screenplaySchema.text('italic', [marks.italic.create()]),
        screenplaySchema.text(', '),
        screenplaySchema.text('both', [marks.bold.create(), marks.italic.create()]),
        screenplaySchema.text(', and '),
        screenplaySchema.text('underlined', [marks.underline.create()]),
        screenplaySchema.text('.')
      ]),
      nodes.character.create({}, [screenplaySchema.text('MAE', [marks.bold.create()])]),
      nodes.dialogue.create({}, [screenplaySchema.text('First line.')]),
      nodes.action.create({}, [screenplaySchema.text('A beat.')]),
      nodes.character.create({}, [screenplaySchema.text('MAE', [marks.bold.create()])]),
      nodes.dialogue.create({}, [screenplaySchema.text('Second line.')])
    ]);

    const { layout } = layoutFromDoc(pmDoc);
    const textRows = layout.pages[0].rows.filter(r => r.kind === 'text');
    expect(textRows[0].sceneNumber).toBe('12A');
    expect(textRows[1].sceneNumber).toBeUndefined();
    expect(textRows[1].runs).toEqual([
      { text: 'Plain, ' },
      { text: 'bold', bold: true },
      { text: ', ' },
      { text: 'italic', italic: true },
      { text: ', ' },
      { text: 'both', bold: true, italic: true },
      { text: ', and ' },
      { text: 'underlined', underline: true },
      { text: '.' }
    ]);
    // Continued character cue keeps mark on speaker name and appends plain "(CONT'D)".
    const secondCue = textRows.find(r => r.column === 'character' && r.text.includes("CONT'D"))!;
    expect(secondCue.runs).toEqual([{ text: 'MAE', bold: true }, { text: " (CONT'D)" }]);
    // Unmarked rows carry no `runs` overhead.
    expect(textRows.find(r => r.text === 'First line.')?.runs).toBeUndefined();

    const { bytes, latin1: rawPdf } = await renderPdfBytes({ title: 'Formatted', author: 'A. Writer', layout });
    expect(rawPdf).toContain('/Courier-Bold');
    expect(rawPdf).toContain('/Courier-Oblique');
    expect(rawPdf).toContain('/Courier-BoldOblique');

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const lines = await extractPdfLines(bytes, pdfjs);
    const bodyHeading = lines.find(l => l.page === 2 && l.text.includes('INT. ARCHIVE - NIGHT'))!;
    expect(bodyHeading.text).toBe('12A INT. ARCHIVE - NIGHT 12A');

    const imported = pdfLinesToScript(lines);
    expect(imported.doc.child(0).type.name).toBe('scene_heading');
    expect(imported.doc.child(0).attrs.number).toBe('12A');
    expect(imported.doc.child(0).textContent).toBe('INT. ARCHIVE - NIGHT');
  }, 30000);
});
