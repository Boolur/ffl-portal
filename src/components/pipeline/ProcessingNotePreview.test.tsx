import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { noteLabels, ProcessingNoteDialog, ProcessingNotePreview, type ProcessingNote } from './ProcessingNotePreview';

const note: ProcessingNote = {
  field: 'missingItemsCurrentStatus', borrower: 'Sample Borrower', loanNumber: '312345',
  text: 'First line\n\nReview <documents> & confirm\nFinal line',
};

describe('Processing notes', () => {
  it.each(Object.entries(noteLabels))('keeps all of %s selectable with an accessible opener', (field, label) => {
    const item = { ...note, field: field as ProcessingNote['field'] };
    const html = renderToStaticMarkup(<ProcessingNotePreview note={item} onRead={() => {}} />);
    expect(html).toContain('Read ' + label + ' for Sample Borrower');
    expect(html).toContain('aria-haspopup="dialog"');
    const dialog = renderToStaticMarkup(<ProcessingNoteDialog note={item} onClose={() => {}} />);
    expect(dialog).toContain('312345');
    expect(dialog).toContain('First line\n\nReview &lt;documents&gt; &amp; confirm\nFinal line');
    expect(dialog).toContain('Close note');
  });

  it('retains editable controls alongside the reader, even with no saved note', () => {
    for (const text of ['', note.text]) {
      const html = renderToStaticMarkup(<ProcessingNotePreview note={{ ...note, text }} onRead={() => {}}>
        <input aria-label="missingItemsCurrentStatus" defaultValue={text} />
      </ProcessingNotePreview>);
      expect(html).toContain('aria-label="missingItemsCurrentStatus"');
      expect(html.includes('aria-haspopup="dialog"')).toBe(Boolean(text));
    }
  });

  it('shows no empty action on a blank read-only field', () => {
    const html = renderToStaticMarkup(<ProcessingNotePreview note={{ ...note, text: '  ' }} onRead={() => {}} />);
    expect(html).toContain('—');
    expect(html).not.toContain('button');
  });
});
