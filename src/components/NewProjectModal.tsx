import React, { useEffect, useState } from 'react';
import { FolderPlus, X } from 'lucide-react';
import { PROJECT_TEMPLATES, ProjectTemplate } from '../ide/templates';

interface NewProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (template: ProjectTemplate, projectName: string) => void;
}

export const NewProjectModal: React.FC<NewProjectModalProps> = ({ open, onClose, onCreate }) => {
  const [selected, setSelected] = useState<ProjectTemplate>(PROJECT_TEMPLATES[0]);
  const [projectName, setProjectName] = useState<string>(PROJECT_TEMPLATES[0].defaultProjectName);

  useEffect(() => {
    if (open) {
      setSelected(PROJECT_TEMPLATES[0]);
      setProjectName(PROJECT_TEMPLATES[0].defaultProjectName);
    }
  }, [open]);

  if (!open) return null;

  const handleSelect = (tpl: ProjectTemplate) => {
    setSelected(tpl);
    setProjectName(tpl.defaultProjectName);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onCreate(selected, projectName.trim() || selected.defaultProjectName);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4 text-black">
      <div className="w-full max-w-xl rounded-xl bg-white border border-slate-300 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-300 bg-slate-50">
          <div className="flex items-center gap-2">
            <FolderPlus className="w-4 h-4 text-sky-700" />
            <h2 className="text-sm font-bold text-black">Nuevo Proyecto 8086 (.COM por defecto)</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-black hover:bg-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-bold text-black mb-2">
              Formato y plantilla inicial (.COM recomendado)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {PROJECT_TEMPLATES.map((tpl) => {
                const isSelected = tpl.id === selected.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => handleSelect(tpl)}
                    className={`text-left p-3 rounded-lg border transition-all ${
                      isSelected
                        ? 'border-sky-600 bg-sky-50 ring-2 ring-sky-500/25'
                        : 'border-slate-300 hover:border-slate-400 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-xs font-bold text-black">{tpl.title}</span>
                      <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded bg-slate-100 text-sky-800 border border-slate-300">
                        {tpl.badge}
                      </span>
                    </div>
                    <p className="text-[11px] font-medium text-slate-800 leading-snug">
                      {tpl.subtitle}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label htmlFor="new-proj-name" className="block text-xs font-bold text-black mb-1.5">
              Nombre del proyecto
            </label>
            <input
              id="new-proj-name"
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Ej. MiPrograma8086"
              className="w-full px-3 py-2 text-xs font-medium rounded-lg border border-slate-400 bg-white text-black focus:outline-none focus:ring-2 focus:ring-sky-500"
              required
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-md border border-slate-300 text-black hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-xs font-bold rounded-md bg-sky-600 hover:bg-sky-700 text-white shadow-xs"
            >
              Crear Proyecto
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
