import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eye, MoreHorizontal, RotateCw } from 'lucide-react';
import type { RunRecord } from '../shared/types';

interface RunActionsMenuProps {
  run: RunRecord;
  onInspect: (run: RunRecord) => void;
  onRerun: (run: RunRecord) => void;
  rerunning?: boolean;
}

/**
 * Accessible three-dot row actions menu for the Runs table (B4).
 * Contains ONLY "Inspect results" and "Re-run".
 * Supports keyboard navigation (ArrowUp/ArrowDown/Home/End/Enter/Space/Escape),
 * returns focus to trigger on close, positions inside viewport without clipping,
 * and stops click propagation so clicking never toggles the parent table row.
 */
export function RunActionsMenu({ run, onInspect, onRerun, rerunning = false }: RunActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; openUp: boolean }>({
    top: 0,
    left: 0,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isRunning = run.status === 'running' || run.status === 'queued';

  const closeMenu = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const menuWidth = 176;
    const menuHeight = 88;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const openUp = rect.bottom + menuHeight + 8 > vh && rect.top > menuHeight + 8;
    const top = openUp ? Math.max(8, rect.top - menuHeight - 4) : Math.min(vh - menuHeight - 8, rect.bottom + 4);
    const left = Math.max(8, Math.min(vw - menuWidth - 8, rect.right - menuWidth));
    setCoords({ top, left, openUp });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = requestAnimationFrame(() => {
      itemRefs.current[0]?.focus();
    });
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        closeMenu(false);
      }
    };
    const onScrollOrResize = () => closeMenu(false);
    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      cancelAnimationFrame(timer);
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el));
    if (items.length === 0) return;
    const activeIdx = items.findIndex((el) => el === document.activeElement);

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
      return;
    }
    if (e.key === 'Tab') {
      closeMenu(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
      items[next]?.focus();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
      items[prev]?.focus();
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  return (
    <div
      className="relative inline-flex justify-end"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for run ${run.id}`}
        data-testid={`run-actions-btn-${run.id}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }
        }}
        className="w-7 h-7 inline-flex items-center justify-center rounded border border-transparent text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-line)] hover:bg-[var(--rf-bg)] focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)]"
      >
        <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Run ${run.id} actions`}
          data-testid={`run-actions-menu-${run.id}`}
          onKeyDown={handleMenuKeyDown}
          style={{ position: 'fixed', top: `${coords.top}px`, left: `${coords.left}px`, width: '176px' }}
          className="z-[90] rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl py-1"
        >
          <button
            ref={(el) => {
              itemRefs.current[0] = el;
            }}
            type="button"
            role="menuitem"
            data-testid={`run-action-inspect-${run.id}`}
            onClick={(e) => {
              e.stopPropagation();
              closeMenu(false);
              onInspect(run);
            }}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] focus:bg-[var(--rf-bg)] focus:outline-none flex items-center gap-2"
          >
            <Eye className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
            <span>Inspect results</span>
          </button>

          <button
            ref={(el) => {
              itemRefs.current[1] = el;
            }}
            type="button"
            role="menuitem"
            aria-disabled={isRunning || rerunning}
            disabled={isRunning || rerunning}
            title={
              isRunning
                ? 'Cannot re-run while this run is still active'
                : run.versionNumber
                  ? `Re-run using v${run.versionNumber} (same version)`
                  : 'Re-run using this run’s exact snapshot'
            }
            data-testid={`run-action-rerun-${run.id}`}
            onClick={(e) => {
              e.stopPropagation();
              if (isRunning || rerunning) return;
              closeMenu(true);
              onRerun(run);
            }}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] focus:bg-[var(--rf-bg)] focus:outline-none flex items-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <RotateCw
              className={`w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0 ${rerunning ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{rerunning ? 'Re-running...' : 'Re-run'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
