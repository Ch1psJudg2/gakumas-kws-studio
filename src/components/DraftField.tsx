import React, { useCallback, useEffect, useRef, useState } from 'react';

const FLUSH_EVENT = 'kws-flush-drafts';

// Writes text that is still being typed into the project, before it is saved,
// played or exported.
export function flushDrafts() {
  window.dispatchEvent(new Event(FLUSH_EVENT));
}

interface DraftFieldProps {
  value: string;
  onCommit: (value: string) => void;
  multiline?: boolean;
  placeholder?: string;
  className?: string;
}

// A text field that keeps what is typed to itself and hands it over when the
// typing pauses: changing the project redraws the 3D stage and the timeline,
// which is too much for every single key. Give it a key per edited item.
export const DraftField: React.FC<DraftFieldProps> = ({ value, onCommit, multiline = false, placeholder, className }) => {
  const [draft, setDraft] = useState(value);
  const pending = useRef<string | null>(null);
  const timer = useRef(0);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    if (pending.current === null) return;
    const next = pending.current;
    pending.current = null;
    commitRef.current(next);
  }, []);

  useEffect(() => {
    if (pending.current === null) setDraft(value);
  }, [value]);

  useEffect(() => {
    window.addEventListener(FLUSH_EVENT, flush);
    return () => {
      window.removeEventListener(FLUSH_EVENT, flush);
      flush();
    };
  }, [flush]);

  const props = {
    className: className || (multiline ? 'textarea' : 'input'),
    value: draft,
    placeholder,
    onBlur: flush,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      pending.current = e.target.value;
      setDraft(e.target.value);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, 300);
    },
  };
  return multiline ? <textarea {...props} /> : <input {...props} />;
};
