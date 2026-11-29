import { useEffect } from 'react';
import { useReconStore } from '../store/useReconStore';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('.monaco-editor'))
  );
}

/**
 * Global keyboard event listener hook for ReconFlow workspace hotkeys:
 * - Ctrl/Cmd+S       : Prevents browser Save dialog (autosave is automatic)
 * - Ctrl/Cmd+Enter   : Run active workflow
 * - Ctrl/Cmd+K       : Toggle Command Palette
 * - Delete/Backspace : Remove selected node (when not editing text)
 * - Ctrl/Cmd+Z/Y     : Undo / Redo canvas mutations
 * - Ctrl/Cmd+C/V     : Copy / Paste selected node
 * - Escape           : Clear node selection
 */
export function useGlobalHotkeys(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const state = useReconStore.getState();
      if (state.loading) return;

      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      // Ctrl/Cmd+K — Toggle Command Palette
      if (mod && key === 'k') {
        e.preventDefault();
        state.setCommandPaletteOpen(!state.commandPaletteOpen);
        return;
      }

      // Ctrl/Cmd+S — Prevent browser Save dialog (changes autosave continuously to cloud)
      if (mod && key === 's') {
        e.preventDefault();
        if (state.workflow) {
          void state.flushWorkflowAutosaveNow();
        }
        return;
      }

      // Ctrl/Cmd+Enter — Trigger workflow run unless a modal or Monaco editor is focused
      if (mod && e.key === 'Enter') {
        if (
          state.authModalOpen ||
          state.commandPaletteOpen ||
          state.onboardingModalServerId ||
          state.cloudHistoryOpen ||
          state.importWorkflowModalOpen ||
          state.newWorkflowModalOpen ||
          isEditableTarget(e.target)
        ) {
          return;
        }
        e.preventDefault();
        const isRunning = state.activeRun?.status === 'running' || state.activeRun?.status === 'paused';
        if (!isRunning && state.workflow && state.view === 'workflow') {
          void state.runWorkflow({ mode: 'all' });
        }
        return;
      }

      if (
        isEditableTarget(e.target) ||
        state.commandPaletteOpen ||
        state.authModalOpen ||
        state.onboardingModalServerId ||
        state.cloudHistoryOpen ||
        state.importWorkflowModalOpen ||
        state.newWorkflowModalOpen
      ) {
        return;
      }

      if (state.view !== 'workflow') return;

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) state.redo();
        else state.undo();
      } else if (mod && key === 'y') {
        e.preventDefault();
        state.redo();
      } else if (mod && key === 'c' && state.selectedNodeId) {
        e.preventDefault();
        state.copySelectedNode();
      } else if (mod && key === 'v' && state.clipboardNode) {
        e.preventDefault();
        state.pasteNode();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedNodeId) {
        e.preventDefault();
        state.deleteNode(state.selectedNodeId);
      } else if (e.key === 'Escape' && state.selectedNodeId) {
        state.setSelectedNodeId(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
