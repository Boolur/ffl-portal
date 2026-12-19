'use client';

import React, { useEffect, useId, useRef, type ReactNode } from 'react';
import { Maximize2, NotebookText, X } from 'lucide-react';
import styles from './PipelinePilot.module.css';

export const noteLabels = {
  missingItemsCurrentStatus: 'Pending Items',
  appraisalNotes: 'Appraisal Notes',
  extraNotes: 'Extra Notes',
  restructureNotes: 'Restructure Notes',
} as const;
export type NoteField = keyof typeof noteLabels;
export type ProcessingNote = {
  field: NoteField;
  borrower: string;
  loanNumber: string;
  text: string;
};

export function ProcessingNotePreview({ note, onRead, children }: {
  note: ProcessingNote;
  onRead: (note: ProcessingNote) => void;
  children?: ReactNode;
}) {
  const label = noteLabels[note.field];
  const read = note.text.trim() ? (
    <button type="button" className={styles.readNote} aria-haspopup="dialog"
      aria-label={'Read ' + label + ' for ' + note.borrower}
      title={'Open full note · ' + label} onClick={() => onRead(note)}>
      {!children && <span>{note.text}</span>}
      <Maximize2 size={14} strokeWidth={1.8} aria-hidden />
    </button>
  ) : null;
  // Keep the existing inline editor mounted, including when the field is blank.
  if (children) return <div className={styles.editNote}>{children}{read}</div>;
  return read ?? <span className={styles.emptyMark}>—</span>;
}

export function ProcessingNoteDialog({ note, onClose }: {
  note: ProcessingNote;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog ref={dialog} aria-labelledby={title} className={styles.noteDialog}
      onClose={event => { if (!event.currentTarget.open) onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <article>
        <header>
          <div className={styles.dialogGlyph}><NotebookText size={21} aria-hidden /></div>
          <div>
            <h2 id={title}>{noteLabels[note.field]}</h2>
            <p>{note.borrower}{note.loanNumber && <> <span>·</span> Arive #{note.loanNumber}</>}</p>
          </div>
          <button type="button" aria-label="Close note" onClick={() => dialog.current?.close()}><X size={19} /></button>
        </header>
        <p className={styles.fullNote} tabIndex={0}>{note.text}</p>
      </article>
    </dialog>
  );
}
