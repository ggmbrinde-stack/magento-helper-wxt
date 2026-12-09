import { h, Fragment } from 'preact';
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
/** One run of "Preview ticked" is capped, so a long queue cannot keep the page busy for minutes. */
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

/**
 * The results of the previewed codes, one row each. A row is the Notion code, its plan counts and
 * its verdict; clicking it (or Open) shows that PP's full preview below. This table sends nothing.
 */
export function PpBatchWork({ rows, results, summaries, openId, onOpen, onSkip }: {
  rows: PpCatalogIndexRow[];
  results: Record<string, PpBatchResult>;
  summaries: Record<string, PpBatchSummary>;
  /** The PP whose full preview is open below, by Notion page id. */
  openId: string;
  onOpen: (row: PpCatalogIndexRow) => void;
  onSkip: (row: PpCatalogIndexRow) => void;
}) {
  const resultOf = (row: PpCatalogIndexRow): PpBatchResult | undefined => row.pageId ? results[row.pageId] : undefined;
  const counts = ppBatchCounts(rows.map(row => resultOf(row)?.status));
  const attention = rows.filter(row => resultOf(row)?.status === 'attention').length;
  const left = rows.filter(row => !terminal(resultOf(row)?.status)).length;
  return <section class="db-card">
    <div class="db-card-head"><h2>Results</h2></div>
    {rows.length ? <>
      <div class="db-pills">
        <span class="db-pill">{rows.length} queued</span>
        <span class="db-pill">{left} left</span>
        <span class={'db-pill' + (counts.done ? ' db-pill--ok' : '')}>{counts.label}</span>
        {attention ? <span class="db-pill db-pill--warn">{attention} need attention</span> : null}
      </div>
      <p class="db-note">Click a row to see its full preview. A code is done once previewed.</p>
      <div class="db-table-wrap"><table class="db-table db-results">
        <thead><tr><th scope="col">Code</th><th scope="col">Title</th><th scope="col">Notion review</th><th scope="col">Status</th><th scope="col">Missing</th><th scope="col">Present</th><th scope="col">Needs review</th><th scope="col">Extras</th><th scope="col">Verdict</th><th scope="col"></th></tr></thead>
        <tbody>
          {rows.map((row, index) => {
            const result = resultOf(row);
            const status = result?.status ?? 'waiting';
            const sum = row.pageId ? summaries[row.pageId] : undefined;
            const open = !!row.pageId && row.pageId === openId;
            return <tr key={row.pageId ?? index} class={open ? 'db-row--selected' : undefined} aria-current={open ? 'true' : undefined} onClick={() => onOpen(row)}>
              <td class="db-mono">{row.code ?? 'Unknown'}</td>
              <td>{row.name ? ppTitleWithoutCode(row.name, row.code) : 'Unknown'}</td>
              <td>{ppReviewLabel(row.reviewStatus ?? null).label}</td>
              <td><span class={'db-pill' + tone(status)}>{PP_BATCH_LABEL[status]}</span>
                {result?.note ? <span class="db-meta">{' · ' + result.note}</span> : null}
                {result && status !== 'waiting' ? <span class="db-meta">{' · read ' + new Date(result.at).toLocaleTimeString()}</span> : null}</td>
              {sum ? <>
                <td>{sum.missing}</td><td>{sum.present}</td><td>{sum.review}</td><td>{sum.extras}</td>
                <td><span class={'db-pill' + (sum.verdictOk ? ' db-pill--ok' : ' db-pill--warn')}>{sum.verdictText}</span></td></> : <><td></td><td></td><td></td><td></td><td></td></>}
              <td>{status === 'attention' ? <button type="button" class="db-btn" onClick={event => { event.stopPropagation(); onSkip(row); }}>Skip</button> : null}
                <button type="button" class="db-btn" onClick={event => { event.stopPropagation(); onOpen(row); }}>Open</button></td>
            </tr>;
          })}
        </tbody>
      </table></div>
    </> : <p class="db-empty">Click a PP, or tick PPs and press Preview ticked. Results appear here.</p>}
  </section>;
}
