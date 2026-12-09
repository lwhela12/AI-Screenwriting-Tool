import React, { useEffect, useState } from 'react';
import { ScreenplayProject } from './ProjectManager';
import { exportToPDF, exportToFDX, exportToText, exportToFountain } from '../utils/exporters';
import './ExportDialog.css';
import { activeDraftName } from '../drafts';

interface ExportDialogProps {
  project: ScreenplayProject;
  onClose: () => void;
}

type Format = 'pdf' | 'fdx' | 'fountain' | 'txt';

const FORMATS: { id: Format; badge: string; name: string; note: string }[] = [
  { id: 'pdf', badge: 'PDF', name: 'PDF', note: 'Paginated exactly as on screen. For sharing and printing.' },
  { id: 'fdx', badge: 'FDX', name: 'Final Draft', note: 'Script, scene colours and synopses for Final Draft. Your Pica beat board and Writers’ Room stay in the workspace.' },
  { id: 'fountain', badge: 'FTN', name: 'Fountain', note: 'Plain-text screenplay read by Highland, Slugline, Beat and others.' },
  { id: 'txt', badge: 'TXT', name: 'Plain text', note: 'The script as text, one element per paragraph.' }
];

export const ExportDialog: React.FC<ExportDialogProps> = ({ project, onClose }) => {
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !exporting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, exporting]);

  const handleExport = async (format: Format) => {
    if (exporting) return;
    setExporting(true);
    try {
      if (format === 'pdf') await exportToPDF(project);
      else if (format === 'fdx') exportToFDX(project);
      else if (format === 'fountain') exportToFountain(project);
      else exportToText(project);
      onClose();
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="ui-overlay" onClick={() => { if (!exporting) onClose(); }}>
      <div className="ui-sheet export-dialog" role="dialog" aria-label="Export" onClick={e => e.stopPropagation()}>
        <div className="export-head">
          <h2>Export</h2>
          <p>{project.title}{activeDraftName(project) ? ` · ${activeDraftName(project)}` : ''}</p>
        </div>
        <div className="export-options">
          {FORMATS.map(f => (
            <button key={f.id} type="button" className="export-option" disabled={exporting} onClick={() => void handleExport(f.id)} autoFocus={f.id === 'pdf'}>
              <span className="export-badge">{f.badge}</span>
              <span className="export-info">
                <span className="export-name">{f.id === 'pdf' && exporting ? 'Generating PDF…' : f.name}</span>
                <span className="export-note">{f.note}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="export-actions">
          <button type="button" className="ui-button outlined" disabled={exporting} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
