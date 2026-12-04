import { useState } from 'react';
import { TABLE_CHAPTER } from '../content';
import {
  STORY_TABLE_MERGED,
  STORY_TABLE_RAW_DUPLICATES,
  type TableAssetRow,
} from '../lib/demoData';
import { computeTableState } from '../lib/timeline';
import { DataTable } from '../components/DataTable';
import { JsonPanel } from '../components/JsonPanel';
import { StickyStage } from '../components/StickyStage';

export interface TableSceneProps {
  readonly progress: number;
}

export function TableScene({ progress }: TableSceneProps) {
  const state = computeTableState(progress);
  const [inspectedRow, setInspectedRow] = useState<TableAssetRow | null>(null);

  const visibleRows =
    state.stage === 0
      ? STORY_TABLE_RAW_DUPLICATES
      : state.stage === 1
        ? STORY_TABLE_MERGED
        : state.stage === 2
          ? STORY_TABLE_MERGED
          : STORY_TABLE_MERGED.filter((r) => !r.outOfScopeReason);

  const defaultRow = visibleRows.find((r) => r.isFinding) ?? visibleRows[0] ?? null;
  const activeRow =
    inspectedRow && visibleRows.some((r) => r.id === inspectedRow.id) ? inspectedRow : defaultRow;

  return (
    <StickyStage
      id="table"
      ariaLabel="Chapter 4: The table"
      stageTitle="asset-inventory · example.com"
      stageMeta={state.stageLabel}
      height="tall"
      narrative={
        <>
          <div>
            <p className="chapter-kicker">{TABLE_CHAPTER.kicker}</p>
            <h2 className="display-lg">{TABLE_CHAPTER.heading}</h2>
          </div>

          <p className="lead">{TABLE_CHAPTER.body}</p>

          <div className="beat-stack">
            {TABLE_CHAPTER.stages.map((st, idx) => (
              <div
                key={st.title}
                className={`beat-block ${state.stage === idx ? 'beat-block--active' : ''}`}
              >
                <h3>
                  {idx + 1}. {st.title}
                </h3>
                <p>{st.text}</p>
              </div>
            ))}
          </div>

          <p className="open-question">{TABLE_CHAPTER.openQuestion}</p>
        </>
      }
      stage={
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            background: 'var(--panel)',
            overflowY: 'auto',
          }}
        >
          {/* Diff strip appears in stage 3 */}
          <div
            className="mono"
            style={{
              padding: '8px 14px',
              borderBottom: '1px solid var(--line)',
              background: state.showDiffStrip ? 'var(--accent-soft)' : 'var(--panel2)',
              color: state.showDiffStrip ? 'var(--accent)' : 'var(--muted)',
              fontSize: '0.73rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
            }}
          >
            <span>{state.showDiffStrip ? TABLE_CHAPTER.diffStrip : state.stageLabel}</span>
            <span className="tabular">{visibleRows.length} rows</span>
          </div>

          <DataTable
            compact
            rows={visibleRows}
            selectedRowId={activeRow?.id ?? null}
            onInspectRow={(row) => setInspectedRow(row)}
            highlightFinding={state.highlightFinding}
            strikeOutOfScope={state.stage >= 2}
            caption="Four-stage reconnaissance inventory table for example.com"
          />

          <div style={{ padding: '10px 12px', marginTop: 'auto', borderTop: '1px solid var(--line)' }}>
            <JsonPanel row={activeRow} heading="Hovered / focused row JSON" />
          </div>
        </div>
      }
    />
  );
}
