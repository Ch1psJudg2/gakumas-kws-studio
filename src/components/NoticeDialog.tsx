import React, { useEffect } from 'react';
import { AlertCircle, Settings } from 'lucide-react';

export interface Notice {
  title: string;
  message: string;
  // The settings page that solves the problem, if there is one.
  settings?: { tab: 'tts' | 'translate'; label: string };
}

interface NoticeDialogProps {
  notice: Notice;
  onClose: () => void;
  onOpenSettings: (tab: 'tts' | 'translate') => void;
}

export const NoticeDialog: React.FC<NoticeDialogProps> = ({ notice, onClose, onOpenSettings }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal notice" role="alertdialog" aria-labelledby="notice-title" onClick={e => e.stopPropagation()}>
        <div className="modal-head" id="notice-title"><span><AlertCircle size={16} /> {notice.title}</span></div>
        <div className="modal-body">{notice.message}</div>
        <div className="modal-foot">
          <button className="top-button" onClick={onClose} autoFocus={!notice.settings}>{notice.settings ? '取消' : '知道了'}</button>
          {notice.settings && (
            <button className="top-button primary" autoFocus onClick={() => onOpenSettings(notice.settings!.tab)}>
              <Settings size={13} /> {notice.settings.label}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
