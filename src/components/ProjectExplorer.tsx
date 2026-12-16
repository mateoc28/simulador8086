import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Trash2,
} from 'lucide-react';
import { AsmProject } from '../ide/types';

interface ProjectExplorerProps {
  width: number;
  projects: AsmProject[];
  activeProjectId: string | null;
  activeFileId: string | null;
  onSelectFile: (projectId: string, fileId: string) => void;
  onNewProject: () => void;
  onImportAsm: () => void;
  onCreateFile: (projectId: string, fileName: string) => void;
  onDeleteFile: (projectId: string, fileId: string) => void;
  onDeleteProject: (projectId: string) => void;
}

export const ProjectExplorer: React.FC<ProjectExplorerProps> = ({
  width,
  projects,
  activeProjectId,
  activeFileId,
  onSelectFile,
  onNewProject,
  onImportAsm,
  onCreateFile,
  onDeleteFile,
  onDeleteProject,
}) => {
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const p of projects) init[p.id] = p.id === activeProjectId;
    return init;
  });
  const [creatingInProj, setCreatingInProj] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState('');

  const toggleProject = (projId: string) => {
    setExpanded((prev) => ({ ...prev, [projId]: !(prev[projId] ?? projId === activeProjectId) }));
  };

  const handleCreateSubmit = (projId: string, e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFileName.trim();
    if (trimmed) {
      const hasExt = /\.(com|asm)$/i.test(trimmed);
      const finalName = hasExt ? trimmed : `${trimmed}.com`;
      onCreateFile(projId, finalName);
    }
    setCreatingInProj(null);
    setNewFileName('');
  };

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 flex flex-col bg-slate-50 border-r border-slate-300 select-none overflow-hidden text-black"
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-300 bg-white">
        <span className="text-xs font-bold uppercase tracking-wider text-black">
          Proyectos
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onNewProject}
            title="Nuevo Proyecto"
            className="p-1 rounded hover:bg-slate-200 text-black"
          >
            <FolderPlus className="w-4 h-4 text-sky-700" />
          </button>
          <button
            type="button"
            onClick={onImportAsm}
            title="Abrir / Importar archivo .asm"
            className="p-1 rounded hover:bg-slate-200 text-black"
          >
            <FolderUp className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {projects.length === 0 ? (
          <div className="p-3 rounded-lg border border-dashed border-slate-300 bg-white text-center space-y-2.5">
            <p className="text-xs font-semibold text-slate-800">
              No hay proyectos abiertos.
            </p>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Crea un nuevo proyecto <span className="font-mono font-bold">.COM</span> o abre un archivo <span className="font-mono font-bold">.com / .asm</span>.
            </p>
            <div className="flex flex-col gap-1.5 pt-1">
              <button
                type="button"
                onClick={onNewProject}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>Nuevo Proyecto</span>
              </button>
              <button
                type="button"
                onClick={onImportAsm}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 bg-slate-50 hover:bg-slate-100 text-black text-xs font-semibold transition-colors"
              >
                <FolderUp className="w-3.5 h-3.5" />
                <span>Abrir (.com / .asm)</span>
              </button>
            </div>
          </div>
        ) : (
          projects.map((proj) => {
            const isOpen = expanded[proj.id] ?? proj.id === activeProjectId;
            const isActiveProj = proj.id === activeProjectId;

            return (
              <div key={proj.id} className="rounded-md">
                <div
                  className={`group flex items-center justify-between px-2 py-1.5 rounded-md cursor-pointer transition-colors ${
                    isActiveProj
                      ? 'bg-sky-100/80 text-black font-bold'
                      : 'hover:bg-slate-200/70 text-black font-medium'
                  }`}
                  onClick={() => toggleProject(proj.id)}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isOpen ? (
                      <ChevronDown className="w-4 h-4 shrink-0 text-black" />
                    ) : (
                      <ChevronRight className="w-4 h-4 shrink-0 text-black" />
                    )}
                    {isOpen ? (
                      <FolderOpen className="w-4 h-4 shrink-0 text-sky-700" />
                    ) : (
                      <Folder className="w-4 h-4 shrink-0 text-sky-700" />
                    )}
                    <span className="text-[13px] truncate">{proj.name}</span>
                  </div>

                  <div
                    className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      title="Nuevo archivo .asm en este proyecto"
                      onClick={() => {
                        setExpanded((prev) => ({ ...prev, [proj.id]: true }));
                        setCreatingInProj(proj.id);
                        setNewFileName('');
                      }}
                      className="p-1 rounded hover:bg-slate-200 text-black"
                    >
                      <FilePlus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Eliminar proyecto"
                      onClick={() => onDeleteProject(proj.id)}
                      className="p-1 rounded hover:bg-red-100 text-black hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="mt-1 pl-4 space-y-0.5">
                    {proj.files.map((file) => {
                      const isFileActive = isActiveProj && file.id === activeFileId;
                      return (
                        <div
                          key={file.id}
                          onClick={() => onSelectFile(proj.id, file.id)}
                          className={`group flex items-center justify-between px-2 py-1.5 rounded-md cursor-pointer text-xs transition-colors ${
                            isFileActive
                              ? 'bg-sky-600 text-white font-semibold shadow-2xs'
                              : 'text-black hover:bg-slate-200/70'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <FileCode2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                isFileActive ? 'text-white' : 'text-sky-700'
                              }`}
                            />
                            <span className="truncate font-mono text-[12.5px]">{file.name}</span>
                          </div>
                          {proj.files.length > 1 && (
                            <button
                              type="button"
                              title="Eliminar archivo"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteFile(proj.id, file.id);
                              }}
                              className={`p-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity ${
                                isFileActive
                                  ? 'hover:bg-sky-700 text-white'
                                  : 'hover:bg-red-100 text-black hover:text-red-700'
                              }`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {creatingInProj === proj.id && (
                      <form onSubmit={(e) => handleCreateSubmit(proj.id, e)} className="px-1 py-1">
                        <input
                          autoFocus
                          type="text"
                          value={newFileName}
                          onChange={(e) => setNewFileName(e.target.value)}
                          onBlur={() => setCreatingInProj(null)}
                          placeholder="modulo.com"
                          className="w-full px-2 py-1 text-xs font-mono rounded border border-sky-500 bg-white text-black focus:outline-none"
                        />
                      </form>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="px-3 py-2 border-t border-slate-300 text-[11px] font-medium text-slate-700">
        Guardado automático en navegador
      </div>
    </aside>
  );
};
