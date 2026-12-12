import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  type EdgeProps,
} from '@xyflow/react';
import { X } from 'lucide-react';
import { buildRoundedOrthogonalSvgPath } from '../shared/layout';
import { useReconStore } from '../store/useReconStore';

function DeletableEdgeInner({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  selected,
  animated,
}: EdgeProps) {
  const deleteEdge = useReconStore((s) => s.deleteEdge);
  const edgeStyle = useReconStore((s) => s.edgeStyle);
  const edgeRoute = useReconStore((s) => s.edgeRoutes[id]);
  const hoveredNodeId = useReconStore((s) => s.hoveredNodeId);
  const selectedNodeId = useReconStore((s) => s.selectedNodeId);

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

  let edgePath: string;
  let labelX: number;
  let labelY: number;

  if (edgeStyle === 'curved') {
    const [p, lx, ly] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    });
    edgePath = p;
    labelX = lx;
    labelY = ly;
  } else if (edgeRoute && edgeRoute.points.length >= 2) {
    const built = buildRoundedOrthogonalSvgPath(edgeRoute.points, 8);
    edgePath = built.path;
    labelX = built.labelX;
    labelY = built.labelY;
  } else {
    const [p, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 8,
    });
    edgePath = p;
    labelX = lx;
    labelY = ly;
  }

  // Quiet-by-default edge emphasis: highlight edges connected to hovered/selected node in accent, dim rest to 0.15
  const focusNodeId = hoveredNodeId ?? selectedNodeId;
  const isConnectedToFocus = Boolean(focusNodeId && (source === focusNodeId || target === focusNodeId));
  const isHighlighted = Boolean(hovered || selected || animated || isConnectedToFocus);
  const isDimmed = Boolean(focusNodeId && !isHighlighted);

  const strokeColor = isHighlighted
    ? 'var(--rf-accent)'
    : (style?.stroke as string | undefined) ?? 'var(--rf-edge, var(--rf-mut))';
  const strokeWidth = isHighlighted ? 2 : 1.5;
  const opacity = isHighlighted ? 1 : isDimmed ? 0.15 : 0.5;

  const showDelete = hovered || Boolean(selected);

  return (
    <>
      <g
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
        data-edge-style={edgeStyle}
        data-edge-highlighted={isHighlighted ? 'true' : 'false'}
        data-edge-dimmed={isDimmed ? 'true' : 'false'}
      >
        <BaseEdge
          id={id}
          path={edgePath}
          markerEnd={markerEnd}
          style={{
            ...style,
            stroke: strokeColor,
            strokeWidth,
            opacity,
            vectorEffect: 'non-scaling-stroke',
            transition: 'opacity 140ms ease, stroke 140ms ease, stroke-width 140ms ease',
          }}
          interactionWidth={24}
        />
        {edgeStyle === 'straight' && edgeRoute?.trunkJunction && (
          <circle
            cx={edgeRoute.trunkJunction.x}
            cy={edgeRoute.trunkJunction.y}
            r={3}
            fill={strokeColor}
            opacity={opacity}
            style={{ pointerEvents: 'none', transition: 'opacity 140ms ease, fill 140ms ease' }}
          />
        )}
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

export const DeletableEdge = memo(DeletableEdgeInner);
