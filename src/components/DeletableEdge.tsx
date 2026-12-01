import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  type EdgeProps,
} from '@xyflow/react';
import { X } from 'lucide-react';
import { useReconStore } from '../store/useReconStore';

export function DeletableEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  selected,
}: EdgeProps) {
  const edgeStyle = useReconStore((s) => s.edgeStyle);
  const deleteEdge = useReconStore((s) => s.deleteEdge);
  const [hovered, setHovered] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  const handleEnter = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setHovered(true);
  }, []);

  const handleLeave = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      hideTimerRef.current = null;
    }, 120);
  }, []);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  const [edgePath, labelX, labelY] =
    edgeStyle === 'curved'
      ? getBezierPath({
          sourceX,
          sourceY,
          sourcePosition,
          targetX,
          targetY,
          targetPosition,
        })
      : getSmoothStepPath({
          sourceX,
          sourceY,
          sourcePosition,
          targetX,
          targetY,
          targetPosition,
          borderRadius: 8,
        });

  const showDelete = hovered || Boolean(selected);

  return (
    <>
      <g onMouseEnter={handleEnter} onMouseLeave={handleLeave}>
        <BaseEdge
          id={id}
          path={edgePath}
          markerEnd={markerEnd}
          style={{
            ...style,
            ...(hovered
              ? { stroke: 'var(--rf-accent)', strokeWidth: 2.2 }
              : undefined),
          }}
          interactionWidth={24}
        />
      </g>
      {showDelete && (
        <EdgeLabelRenderer>
          <div
            onMouseEnter={handleEnter}
            onMouseLeave={handleLeave}
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
            }}
            className="nodrag nopan z-20"
          >
            <button
              type="button"
              data-testid={`delete-edge-${id}`}
              aria-label="Delete connection"
              title="Delete connection (or press Delete)"
              onClick={(e) => {
                e.stopPropagation();
                deleteEdge(id);
              }}
              className="w-6 h-6 rounded-full flex items-center justify-center border border-[var(--rf-bad)]/80 bg-[var(--rf-panel)] text-[var(--rf-bad)] hover:bg-[var(--rf-bad)] hover:text-white shadow-lg transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
