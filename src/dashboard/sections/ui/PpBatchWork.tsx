import { h, Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { PP_WRITES_ENABLED } from '../../../shared/flags';
import type { PpCatalogIndexRow } from '../../../shared/ppCatalog';
import { ppReviewLabel } from './ppPreviewModel';

// With Apply and Save switched off, a code is as far as it can go once it is previewed.
const writesOff = !PP_WRITES_ENABLED;

/**
 * Where a queued code stands. Only the single-PP lane writes these: this screen reads them and
 * never sends a preview, apply, order or save request of its own.
 */
export type PpBatchStatus = 'waiting' | 'previewed' | 'applied' | 'saved' | 'attention' | 'skipped';
export interface PpBatchResult { status: PpBatchStatus; note: string; at: number }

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

/**
 * A code the operator is finished with: saved or skipped, or previewed while Apply and Save are
 * switched off, so the queue moves on in preview-only mode too.
 */
const terminal = (status: PpBatchStatus | undefined): boolean => status === 'saved' || status === 'skipped' ||
  (writesOff && status === 'previewed');

const tone = (status: PpBatchStatus): string => status === 'saved' || (writesOff && status === 'previewed') ? ' db-pill--ok'
  : status === 'attention' ? ' db-pill--warn' : '';

export function PpBatchWork({ rows, results, onOpen, onSkip, onBrowse }: {
  rows: PpCatalogIndexRow[];
  results: Record<string, PpBatchResult>;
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
  const done = rows.filter(row => resultOf(row)?.status === (writesOff ? 'previewed' : 'saved')).length;
  const attention = rows.filter(row => resultOf(row)?.status === 'attention').length;
  const left = rows.filter(row => !terminal(resultOf(row)?.status)).length;
  return <>
    <section class="db-card">
      <div class="db-card-head"><h2>Batch work</h2><span class="db-badge">One code at a time</span></div>
      <p class="db-note">{writesOff
        ? 'Work through the ticked codes in order. Opening a code hands it to One PP at a time, where you preview it. Apply and Save are switched off in this version, so a code is done once it is previewed. This screen sends no Magento or Notion request and saves nothing.'
        : 'Work through the ticked codes in order. Opening a code hands it to One PP at a time, where preview, apply, order and save stay the same single-PP steps with their own confirmations. This screen sends no Magento or Notion request and saves nothing.'}</p>
      <div class="db-pills">
        <span class="db-pill">{rows.length} queued</span>
        <span class="db-pill">{left} left</span>
        <span class={'db-pill' + (done ? ' db-pill--ok' : '')}>{done} {writesOff ? 'previewed' : 'saved'}</span>
        {attention ? <span class="db-pill db-pill--warn">{attention} need attention</span> : null}
      </div>
      <div class="db-actions">
        <button type="button" class="db-btn" onClick={onBrowse}>Choose codes in One PP at a time</button>
      </div>
    </section>
    <section class="db-card">
      <h2><span class="db-step">1</span>Current code</h2>
      {current ? <>
        <p><strong>{current.code ?? 'Unknown code'} · {current.name ?? 'Unknown title'}</strong></p>
        <div class="db-pills">
          <span class="db-pill">PP {current.code ?? 'unknown'}</span>
          <span class={'db-pill' + (ppReviewLabel(current.reviewStatus ?? null).label === 'Needs review' ? ' db-pill--warn' : '')}>{ppReviewLabel(current.reviewStatus ?? null).label}</span>
          <span class="db-pill">Queued {position + 1} of {rows.length}</span>
          <span class={'db-pill' + (currentResult ? tone(currentResult.status) : '')}>{PP_BATCH_LABEL[currentResult?.status ?? 'waiting']}</span>
        </div>
        <p class="db-note">{currentResult?.note ?? 'Not opened yet. The other queued codes are untouched while this one is worked on.'}</p>
        <div class="db-actions">
          <button type="button" class="db-btn db-btn--primary" onClick={() => onOpen(current)}>Open this code in Single progress</button>
          <button type="button" class="db-btn" onClick={() => { onSkip(current); step(position); }}>Skip this code</button>
          <button type="button" class="db-btn" disabled={rows.length < 2} onClick={() => step(position)}>Next code</button>
        </div>
        <p class="db-hint">{writesOff
          ? 'Opening a code only selects it in the single-PP flow. The pairing and the connection check there are still yours; previewing changes no Magento or Notion data.'
          : 'Opening a code only selects it in the single-PP flow. The pairing, the connection check and every confirmation there are still yours.'}</p>
      </> : <p class="db-empty">No codes queued. Tick PP records in the catalogue first.</p>}
    </section>
    <section class="db-card">
      <h2>Queue</h2>
      <p class="db-note">Read-only order. Select a row to make it the current code.</p>
      <div class="db-table-wrap"><table class="db-table db-table--select">
        <thead><tr><th scope="col">Order</th><th scope="col">Code</th><th scope="col">Title</th><th scope="col">Review</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {rows.map((row, index) => {
            const result = resultOf(row);
            const status = result?.status ?? 'waiting';
            return <tr key={row.pageId ?? index} class={index === position ? 'db-row--selected' : undefined}
              onClick={() => pick(index)}>
              <td>{index + 1}</td>
              <td class="db-mono">{row.code ?? 'Unknown'}</td>
              <td>{row.name ?? 'Unknown'}</td>
              <td>{ppReviewLabel(row.reviewStatus ?? null).label}</td>
              <td><span class={'db-pill' + tone(status)}>{PP_BATCH_LABEL[status]}</span>
                {result?.note ? <span class="db-meta"> {result.note}</span> : null}</td>
            </tr>;
          })}
        </tbody>
      </table></div>
      {rows.length ? null : <p class="db-empty">The queue fills from the catalogue selection.</p>}
    </section>
  </>;
}
