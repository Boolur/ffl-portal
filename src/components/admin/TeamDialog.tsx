'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import './teamDirectory.css';

export function TeamDialog({ children, title, onClose, wide = false }: {
  children: ReactNode;
  title: string;
  onClose: () => void;
  wide?: boolean;
}) {
  const label = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={dialogRef} aria-labelledby={label} className={'team-dialog' + (wide ? ' team-wide' : '')}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <div>
        <header className="team-dialog-head">
          <h2 id={label}>{title}</h2>
          <button type="button" className="team-icon" aria-label="Close" onClick={onClose}><X size={19}/></button>
        </header>
        <div className="team-dialog-content">{children}</div>
      </div>
    </dialog>
  );
}
