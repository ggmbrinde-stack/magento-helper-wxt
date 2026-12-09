import { h, Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { PP_WRITES_ENABLED } from '../../../shared/flags';
import type { PpCatalogIndexRow } from '../../../shared/ppCatalog';
import { ppReviewLabel, ppTitleWithoutCode } from './ppPreviewModel';

// With Apply and Save switched off, a code is as far as it can go once it is previewed.
const writesOff = !PP_WRITES_ENABLED;

/**
 * Where a queued code stands. Only the Single screen writes these: this screen reads them and
 * never sends a preview, apply, order or save request of its own.
 */
export type PpBatchStatus = 'waiting' | 'previewed' | 'applied' | 'saved' | 'attention' | 'skipped';
export interface PpBatchResult { status: PpBatchStatus; note: string; at: number }
/** One run of "Preview all" is capped, so a long queue cannot keep the page busy for minutes. */
export const PP_BATCH_RUN_CAP = 50;
/** What one previewed code came to: the plan counts and the verdict, never the whole preview. */
export interface PpBatchSummary { missing: number; present: number; review: number; extras: number; verdictOk: boolean; verdictText: string }
export interface PpBatchRun { running: boolean; done: number; total: number; current: string | null; note: string }

const PP_BATCH_LABEL: Record<PpBatchStatus, string> = {
  waiting: 'Waiting',
  previewed: 'Previewed',
  applied: 'Applied, unsaved',
  saved: 'Saved',
  attention: 'Needs attention',
  skipped: 'Skipped',
};

/**
 * What a successful preview records for a queued code, or null to leave it as it is. A preview is
 * recorded only while Apply and Save are switched off: with them on, the queue keeps exactly its
 * earlier behaviour, so "Applied, unsaved" and "Needs attention" are never hidden by a re-read.
 * A saved code is never marked previewed.
 */
export function ppPreviewBatchResult(previous: PpBatchResult | undefined, note: string, at: number,
  writesEnabled: boolean = PP_WRITES_ENABLED): PpBatchResult | null {
  if (writesEnabled || previous?.status === 'saved') return null;
  return { status: 'previewed', note, at };
}

/** A run flags a code only over a waiting or already flagged one, never over a previewed, applied or saved one. */
export function ppAttentionResult(previous: PpBatchResult | undefined, note: string, at: number): PpBatchResult | null {
  return !previous || previous.status === 'waiting' || previous.status === 'attention' ? { status: 'attention', note, at } : null;
}

/**
 * A code the operator is finished with: saved or skipped, or previewed while Apply and Save are
 * switched off, so the queue moves on in preview-only mode too.
 */
const terminal = (status: PpBatchStatus | undefined): boolean => status === 'saved' || status === 'skipped' ||
  (writesOff && status === 'previewed');

const tone = (status: PpBatchStatus): string => status === 'saved' || (writesOff && status === 'previewed') ? ' db-pill--ok'
  : status === 'attention' ? ' db-pill--warn' : '';

/** Codes the operator is finished with, for the counter: saved (previewed while writes are off) or skipped. */
export function ppBatchCounts(statuses: Array<PpBatchStatus | undefined>, writesEnabled: boolean = PP_WRITES_ENABLED):
  { queued: number; skipped: number; done: number; label: string } {
  const skipped = statuses.filter(status => status === 'skipped').length;
  const done = statuses.filter(status => status === (writesEnabled ? 'saved' : 'previewed')).length + skipped;
  return { queued: statuses.length, skipped, done, label: done + ' of ' + statuses.length + ' done' + (skipped ? ' (' + skipped + ' skipped)' : '') };
}

export function PpBatchWork({ rows, results, summaries, run, onPreviewAll, onStop, onOpen, onSkip, onBrowse }: {
  rows: PpCatalogIndexRow[];
  results: Record<string, PpBatchResult>;
  summaries: Record<string, PpBatchSummary>;
  run: PpBatchRun | null;
  onPreviewAll: () => void;
  onStop: () => void;
  onOpen: (row: PpCatalogIndexRow) => void;
  onSkip: (row: PpCatalogIndexRow) => void;
  onBrowse: () => void;
}) {
  // The picked row is kept by its Notion page id, not its position, so ticking or unticking codes
  // never turns the current code into another PP. A picked code that leaves the queue falls back
  // to the first open one.
  const [pickedId, setPickedId] = useState<string | null>(null);
  const resultOf = (row: PpCatalogIndexRow | undefined): PpBatchResult | undefined =>
    row?.pageId ? results[row.pageId] : undefined;
  // The current code is the first one the operator is not finished with, so the queue moves on by
  // itself as codes finish. Selecting a row overrides that until the operator finishes with it.
  const firstOpen = rows.findIndex(row => !terminal(resultOf(row)?.status));
  const pickedAt = pickedId === null ? -1 : rows.findIndex(row => row.pageId === pickedId);
  const position = pickedAt !== -1 ? pickedAt : (firstOpen === -1 ? 0 : firstOpen);
  const current = rows[position];
  const currentResult = resultOf(current);
  const pick = (index: number): void => setPickedId(rows[index]?.pageId ?? null);
  const step = (from: number): void => {
    for (let index = from + 1; index < rows.length; index += 1) {
      if (!terminal(resultOf(rows[index])?.status)) { pick(index); return; }
    }
    pick(from + 1 < rows.length ? from + 1 : from);
  };
  const counts = ppBatchCounts(rows.map(row => resultOf(row)?.status));
  const attention = rows.filter(row => resultOf(row)?.status === 'attention').length;
  const left = rows.filter(row => !terminal(resultOf(row)?.status)).length;
  return <>
    <section class="db-card">
      <div class="db-card-head"><h2>Batch work</h2><span class="db-badge">Batch</span></div>
      <p class="db-note">{writesOff ? 'Preview all reads the Magento list once and previews each queued code in turn. A code is done once previewed. Open shows one in Single.' : 'Preview all reads each queued code in turn. Open a code to work on it in Single.'}</p>
      {rows.length > PP_BATCH_RUN_CAP ? <p class="db-warn">{rows.length} codes are queued; one run previews the first {PP_BATCH_RUN_CAP}.</p> : null}
      <div class="db-pills">
        <span class="db-pill">{rows.length} queued</span>
        <span class="db-pill">{left} left</span>
        <span class={'db-pill' + (counts.done ? ' db-pill--ok' : '')}>{counts.label}</span>
        {attention ? <span class="db-pill db-pill--warn">{attention} need attention</span> : null}
      </div>
      <div class="db-actions">
        <button type="button" class="db-btn db-btn--primary" disabled={!rows.length || !!run?.running} onClick={onPreviewAll}>Preview all</button>
        {run?.running ? <button type="button" class="db-btn" onClick={onStop}>Stop</button> : null}
        <button type="button" class="db-btn" onClick={onBrowse}>Choose codes in Single</button>
      </div>
      {run ? <p class="db-meta" role="status" aria-live="polite">{run.running ? 'Previewing ' + Math.min(run.done + 1, run.total) + ' of ' + run.total + (run.current ? ' · ' + run.current : '') : run.note + ' ' + run.done + ' of ' + run.total + ' checked.'}</p> : null}
    </section>
    <section class="db-card">
      <h2><span class="db-step">1</span>Current code</h2>
      {current ? <>
        <p><strong>{current.code ?? 'Unknown code'} · {current.name ? ppTitleWithoutCode(current.name, current.code) : 'Unknown title'}</strong></p>
        <div class="db-pills">
          <span class="db-pill">PP {current.code ?? 'unknown'}</span>
          <span class={'db-pill' + (ppReviewLabel(current.reviewStatus ?? null).label === 'Needs review' ? ' db-pill--warn' : '')}>{ppReviewLabel(current.reviewStatus ?? null).label}</span>
          <span class="db-pill">Queued {position + 1} of {rows.length}</span>
          <span class={'db-pill' + (currentResult ? tone(currentResult.status) : '')}>{PP_BATCH_LABEL[currentResult?.status ?? 'waiting']}</span>
        </div>
        <p class="db-note">{currentResult?.note ?? 'Not opened yet.'}</p>
        <div class="db-actions">
          <button type="button" class="db-btn db-btn--primary" onClick={() => onOpen(current)}>Open this code in Single</button>
          <button type="button" class="db-btn" onClick={() => { onSkip(current); step(position); }}>Skip this code</button>
          <button type="button" class="db-btn" disabled={rows.length < 2} onClick={() => step(position)}>Next code</button>
        </div>
      </> : <p class="db-empty">No codes queued. Tick PP rows in Single first.</p>}
    </section>
    <section class="db-card">
      <h2>Queue</h2>
      <p class="db-note">Select a row to make it current.</p>
      <div class="db-table-wrap"><table class="db-table db-table--select">
        <thead><tr><th scope="col">Order</th><th scope="col">Code</th><th scope="col">Title</th><th scope="col">Notion review</th><th scope="col">Status</th><th scope="col">Missing</th><th scope="col">Present</th><th scope="col">Needs review</th><th scope="col">Extras</th><th scope="col">Verdict</th><th scope="col"></th></tr></thead>
        <tbody>
          {rows.map((row, index) => {
            const result = resultOf(row);
            const status = result?.status ?? 'waiting';
            return <tr key={row.pageId ?? index} class={index === position ? 'db-row--selected' : undefined}
              onClick={() => pick(index)}>
              <td>{index + 1}</td>
              <td class="db-mono">{row.code ?? 'Unknown'}</td>
              <td>{row.name ? ppTitleWithoutCode(row.name, row.code) : 'Unknown'}</td>
              <td>{ppReviewLabel(row.reviewStatus ?? null).label}</td>
              <td><span class={'db-pill' + tone(status)}>{PP_BATCH_LABEL[status]}</span>
                {result?.note ? <span class="db-meta"> {result.note}</span> : null}</td>
              {(() => { const sum = row.pageId ? summaries[row.pageId] : undefined; return sum ? <>
                <td>{sum.missing}</td><td>{sum.present}</td><td>{sum.review}</td><td>{sum.extras}</td>
                <td><span class={'db-pill' + (sum.verdictOk ? ' db-pill--ok' : ' db-pill--warn')}>{sum.verdictText}</span></td></> : <><td></td><td></td><td></td><td></td><td></td></>; })()}
              <td><button type="button" class="db-btn" onClick={event => { event.stopPropagation(); onOpen(row); }}>Open</button></td>
            </tr>;
          })}
        </tbody>
      </table></div>
      {rows.length ? null : <p class="db-empty">Tick PP rows in Single to fill the queue.</p>}
    </section>
  </>;
}
