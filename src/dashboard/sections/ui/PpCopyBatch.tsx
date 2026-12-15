import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { CopyPpBatchResponse, FinishPpCopyResponse, PpCopyPlan, PpCopyRescue, PpListResponse } from '../../../core/messages';
import { PP_COPY_ENABLED } from '../../../shared/flags';
import { isPpListResponse, ppListMatch } from '../../../entrypoints/background/ppList';
import { ppBusinessCode } from '../../../page/features/pp-scan/protected';
import {
  PP_COPY_BATCH_CAP, PP_COPY_OFF_REASON, PP_TITLE_CODE_PROBLEM, ppCopyBatchCapReason, ppCopyBatchLost, ppCopyBatchPlan, ppCopyPrefill, ppTitleHasCode,
} from '../../../entrypoints/background/ppCopyPlan';

/** `typed`: added by typing its code (it may exist only in Magento); otherwise it comes from a tick. `from`: sent from the Migration list. */
export type PpCopyRow = { sourceCode: string; targetCode: string; title: string; typed?: boolean; from?: 'migration' };
type Row = PpCopyRow;
/** Rows sent from the Migration list; `id` changes on every send. */
export interface PpCopyIncoming { id: number; rows: Array<{ sourceCode: string; targetCode: string; title: string }> }

/**
 * Merges sent rows: a row for the same old code takes the sent code and title, a new code becomes a
 * removable row, and rows over the cap are not added. Nothing is checked or started here.
 */
export function ppCopyMerge(rows: PpCopyRow[], sent: PpCopyIncoming['rows'], cap: number = PP_COPY_BATCH_CAP): { rows: PpCopyRow[]; added: number; updated: number; skipped: number } {
  const next = [...rows];
  let added = 0, updated = 0, skipped = 0;
  for (const item of sent) {
    const at = next.findIndex(row => row.sourceCode === item.sourceCode);
    if (at >= 0) { next[at] = { ...next[at]!, targetCode: item.targetCode, title: item.title, typed: true, from: 'migration' }; updated++; }
    else if (next.length < cap) { next.push({ ...item, typed: true, from: 'migration' }); added++; }
    else skipped++;
  }
  return { rows: next, added, updated, skipped };
}
export const ppCopyMergeNote = (merged: { added: number; updated: number; skipped: number }, cap: number = PP_COPY_BATCH_CAP): string =>
  [merged.added ? `${merged.added} added` : '', merged.updated ? `${merged.updated} updated` : '',
    merged.skipped ? `${merged.skipped} not added: at most ${cap} rows` : ''].filter(Boolean).join('; ') + '.';

/** The ticked rows first (keeping what was typed in them), then typed and sent rows. A code with a sent row gets no second, ticked row. */
export function ppCopyWithTicks(rows: PpCopyRow[], ticked: string[]): PpCopyRow[] {
  const sent = new Set(rows.filter(row => row.from === 'migration').map(row => row.sourceCode));
  return [...ticked.filter(code => !sent.has(code)).map(code => rows.find(row => !row.typed && row.sourceCode === code) ?? { sourceCode: code, targetCode: '', title: '' }),
    ...rows.filter(row => row.typed)];
}

/** The gap between progress reads; tests shorten it. */
export const ppCopyBatchTiming = { poll: 1000 };
const isBatch = (value: unknown): value is CopyPpBatchResponse =>
  !!value && (value as CopyPpBatchResponse).source === 'magento-pp-copy-batch' && Array.isArray((value as CopyPpBatchResponse).rows);
const pps = (n: number): string => `${n} PP${n === 1 ? '' : 's'}`;

/**
 * Copy PPs to new codes, top down: add rows (typed codes, no Notion needed, the PPs ticked in the
 * catalogue list, and rows sent from the Migration list), check every row, one confirmation, then the background runs the single copy for
 * each row in turn and stops at the first failure. One row is a single copy. While PP_COPY_ENABLED is
 * off this shows the plan only, with a disabled Copy button.
 */
/**
 * `onReceived`: called once the sent rows are really in the table, with the note to show where they came from.
 * `enabled`: PP_COPY_ENABLED; tests pass false to cover the switched-off card whatever the flag is.
 */
export function PpCopyBatch({ ticked, onPreview, incoming, onReceived, enabled = PP_COPY_ENABLED }: {
  ticked: string[]; onPreview: (code: string) => string; incoming?: PpCopyIncoming | null; onReceived?: (id: number, note: string) => void; enabled?: boolean;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [list, setList] = useState<PpListResponse | null>(null);
  const [plans, setPlans] = useState<PpCopyPlan[] | null>(null), [problems, setProblems] = useState<string[][]>([]);
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState<CopyPpBatchResponse | null>(null), [note, setNote] = useState('');
  const [addFrom, setAddFrom] = useState(''), [addTo, setAddTo] = useState(''), [addTitle, setAddTitle] = useState('');
  const mounted = useRef(true), polling = useRef(false), applied = useRef<string | null>(null), received = useRef(0);
  // A reopened or reloaded dashboard shows the batch that is running (or the last one) and follows it.
  useEffect(() => {
    void (async () => {
      let reply: unknown;
      try { reply = await chrome.runtime.sendMessage({ type: 'READ_PP_COPY_BATCH' }); } catch { return; }
      if (!mounted.current || !isBatch(reply) || !['running', 'failed', 'done'].includes(reply.status)) return;
      setBatch(previous => previous ?? reply);
      if (reply.status === 'running') void poll(reply.requestId);
    })();
    return () => { mounted.current = false; };
  }, []);
  const running = batch?.status === 'running', over = rows.length > PP_COPY_BATCH_CAP, locked = busy || running;
  const coded = rows.some(row => ppTitleHasCode(row.title, row.sourceCode));
  // The ticks decide the ticked rows (keeping what was typed in them); typed and sent rows stay until removed.
  // A tick changed while a Check or title fill is reading waits until it ends, so its answer never lands on
  // rows that changed under it. Rows sent from the Migration list also wait while a batch runs. Both apply in
  // one functional update, so neither overwrites the other. They only fill rows: the Check and the
  // confirmation below stay the only way to start a copy.
  const tickKey = ticked.join(',');
  useEffect(() => {
    const tick = !busy && tickKey !== applied.current, send = incoming && !locked && incoming.id !== received.current ? incoming : null;
    if (!tick && !send) return;
    if (tick) applied.current = tickKey;
    if (send) received.current = send.id;
    const apply = (previous: Row[]) => { const ticks = tick ? ppCopyWithTicks(previous, ticked) : previous; return send ? ppCopyMerge(ticks, send.rows) : { rows: ticks, added: 0, updated: 0, skipped: 0 }; };
    setRows(previous => apply(previous).rows);
    setPlans(null); setConfirmed(false); setProblems([]); setNote('');
    // The counts for the note come from the committed rows, which only this effect changes here.
    if (send) { const note = ppCopyMergeNote(apply(rows)); setNote(`From the Migration list: ${note}`); onReceived?.(send.id, note); }
  }, [tickKey, busy, locked, incoming?.id]);
  const reset = (): void => { setPlans(null); setConfirmed(false); setProblems([]); };
  const edit = (i: number, key: 'targetCode' | 'title') => (event: Event): void => {
    const value = (event.currentTarget as HTMLInputElement).value;
    reset(); setRows(previous => previous.map((row, j) => j === i ? { ...row, [key]: value } : row));
  };
  const readList = async (sets = false): Promise<PpListResponse | null> => {
    const response: unknown = await chrome.runtime.sendMessage({ type: 'READ_PP_LIST', catalogue: sets });
    const reply = isPpListResponse(response) ? response : null;
    setList(reply);
    return reply;
  };
  // Typed rows go through the same checks as ticked ones when the rows are checked.
  const add = (): void => {
    const code = ppBusinessCode(addFrom);
    if (!code) { setNote('Enter the old PP code as digits.'); return; }
    reset(); setRows(previous => [...previous, { sourceCode: code, targetCode: addTo.trim(), title: addTitle, typed: true }]);
    setAddFrom(''); setAddTo(''); setAddTitle(''); setNote('');
  };
  const remove = (i: number): void => { reset(); setRows(previous => previous.filter((_, j) => j !== i)); };
  const fillTitle = async (i: number): Promise<void> => {
    const row = rows[i];
    if (!row || locked) return;
    setBusy(true); reset(); setNote(`Reading the Magento list for PP${row.sourceCode}.`);
    try {
      const reply = await readList();
      const match = reply?.status === 'ok' && reply.records ? ppListMatch(reply.records, row.sourceCode) : null;
      if (match?.status === 'one') {
        const title = ppCopyPrefill(match.records[0]!);
        setRows(previous => previous.map((item, j) => j === i ? { ...item, title } : item));
        setNote(`Title of PP${row.sourceCode} filled from the source. Change it for the new PP.`);
      } else setNote(reply?.status === 'ok' ? `PP${row.sourceCode} has ${match?.records.length ?? 0} Magento records; enter the title yourself.` : reply?.reason ?? 'The Magento list could not be read.');
    } catch { setNote('The Magento list could not be read.'); }
    finally { setBusy(false); }
  };
  const check = async (): Promise<void> => {
    if (locked || !rows.length || over || coded) return;
    setBusy(true); reset(); setBatch(null); setNote('Checking every row against a fresh Magento list.');
    try {
      const reply = await readList(true);
      // An empty title is filled from the source, shown in the summary before the confirmation.
      const filled = rows.map(row => {
        const match = !row.title.trim() && reply?.status === 'ok' && reply.records ? ppListMatch(reply.records, row.sourceCode) : null;
        return match?.status === 'one' ? { ...row, title: ppCopyPrefill(match.records[0]!) } : row;
      });
      setRows(filled);
      const checked = ppCopyBatchPlan(reply, filled, reply?.catalogue?.copySets ?? null);
      setProblems(checked.problems); setPlans(checked.plans ?? null);
      setNote(checked.plans ? 'Every row passed. Read the summary below.' : 'Blocked: fix the rows marked in the table. Nothing will start until every row passes.');
    } catch { setNote('The Magento list could not be read.'); }
    finally { setBusy(false); }
  };
  const poll = async (requestId: string): Promise<void> => {
    if (polling.current) return;
    polling.current = true;
    try { await follow(requestId); } finally { polling.current = false; }
  };
  const follow = async (requestId: string): Promise<void> => {
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, ppCopyBatchTiming.poll));
      if (!mounted.current) return;
      let reply: unknown;
      try { reply = await chrome.runtime.sendMessage({ type: 'READ_PP_COPY_BATCH' }); } catch { reply = null; }
      if (!mounted.current) return;
      if (!isBatch(reply) || reply.requestId !== requestId) {
        setNote('');
        setBatch(previous => previous ? ppCopyBatchLost(previous) : previous);
        return;
      }
      setBatch(reply);
      if (reply.status !== 'running') { setNote(''); return; }
    }
  };
  const copy = async (): Promise<void> => {
    if (!plans || !confirmed || locked || over || !enabled) return;
    const requestId = `copy-batch-${Date.now()}`;
    setBusy(true); setNote(`Checking ${pps(plans.length)} again, then copying one after another. Keep the Options Grid tab open.`);
    try {
      const reply: unknown = await chrome.runtime.sendMessage({ type: 'COPY_PP_BATCH', requestId, plans, confirm: true });
      if (!isBatch(reply)) { setNote('Invalid copy reply. Check Magento before retrying.'); return; }
      setBatch(reply); setNote(reply.rows.length ? '' : reply.reason);
      if (reply.status === 'running') void poll(requestId);
    } catch { setNote('The copy did not answer. Check Magento before retrying.'); }
    finally { setBusy(false); setConfirmed(false); }
  };
  const done = batch?.rows.filter(row => row.state === 'done').length ?? 0;
  const at = batch?.rows.findIndex(row => row.state === 'running') ?? -1;
  return <section class="db-card">
    <div class="db-card-head"><h2>Copy PPs to new codes</h2><span class="db-badge db-warn">Changes Magento</span></div>
    <p class="db-note">Each row: a new attribute set Based On the source set, Magento's Duplicate of the source record with only the new set and title changed, then Save. Translations are copied. Rows run one by one, each checked first. A failure stops the rest; nothing is undone.{enabled ? '' : ' ' + PP_COPY_OFF_REASON}</p>

    <h3>1. Add a row</h3>
    <label class="db-field mhx-field--code"><span>Old PP code</span><input inputMode="numeric" maxLength={6} value={addFrom} disabled={locked} onInput={event => setAddFrom(event.currentTarget.value)} /></label>
    <label class="db-field mhx-field--code"><span>New PP code</span><input inputMode="numeric" maxLength={6} value={addTo} disabled={locked} onInput={event => setAddTo(event.currentTarget.value)} /></label>
    <label class="db-field"><span>New title</span><em>Without PP_. Leave it empty to use the source title.</em><input maxLength={200} value={addTitle} disabled={locked} onInput={event => setAddTitle(event.currentTarget.value)} /></label>
    <div class="db-actions"><button type="button" class="db-btn" disabled={locked || !addFrom.trim()} onClick={add}>Add row</button></div>
    <p class="db-note">Rows also come from ticks and the Migration list.</p>

    <h3>2. Rows ({rows.length} of at most {PP_COPY_BATCH_CAP})</h3>
    {!rows.length ? <p class="db-note">No rows yet. Add one, tick PPs in the catalogue list, or send from the Migration list.</p> : <div class="db-table-wrap"><table class="db-table">
      <thead><tr><th scope="col">Old PP code</th><th scope="col">New PP code</th><th scope="col">New title</th><th scope="col">Row</th></tr></thead>
      <tbody>{rows.map((row, i) => <tr key={`${i}-${row.sourceCode}`}>
        <td>PP{row.sourceCode}{row.typed ? '' : ' (ticked)'}{row.from === 'migration' ? <div class="db-hint">from Migration list</div> : null}</td>
        <td><label class="db-field mhx-field--code"><input aria-label={`New code for PP${row.sourceCode}`} inputMode="numeric" maxLength={6} value={row.targetCode} disabled={locked} onInput={edit(i, 'targetCode')} /></label></td>
        <td><label class="db-field"><input aria-label={`New title for PP${row.sourceCode}`} maxLength={200} value={row.title} disabled={locked} onInput={edit(i, 'title')} /></label>
          {ppTitleHasCode(row.title, row.sourceCode) ? <p class="db-warn" role="alert">{PP_TITLE_CODE_PROBLEM}</p> : null}
          {problems[i]?.length ? <ul class="db-warn" role="alert">{problems[i]!.map((problem, k) => <li key={k}>{problem}</li>)}</ul> : null}</td>
        <td><div class="db-actions">
          <button type="button" class="db-btn" disabled={locked} onClick={() => void fillTitle(i)}>Fill the title from the source</button>
          {row.typed ? <button type="button" class="db-btn" disabled={locked} onClick={() => remove(i)}>{`Remove PP${row.sourceCode}`}</button> : null}
        </div></td>
      </tr>)}</tbody>
    </table></div>}
    {over ? <p class="db-warn" role="alert">{ppCopyBatchCapReason(rows.length)} Untick some PPs or remove typed rows.</p> : null}

    <h3>3. Check the rows</h3>
    <div class="db-actions"><button type="button" class="db-btn" disabled={locked || !rows.length || over || coded} onClick={() => void check()}>Check the rows</button></div>
    {note ? <p class="db-note" role="status">{note}</p> : null}

    {plans && !batch ? <div>
      <h3>4. Confirm and copy</h3>
      <p class="db-note">From the Magento admin list{list?.host ? ` (${list.host})` : ''}, in this order:</p>
      <ol>{plans.map((plan, i) => <li key={`${i}-${plan.sourceCode}`}>PP{plan.sourceCode} to <strong>PP{plan.targetCode}</strong>: set <strong>{plan.setName}</strong> (Based On {plan.baseSetId}), copy of record {plan.sourceRecordId}, title <strong>{plan.optionTitle}</strong>.</li>)}</ol>
      <label class="db-pair"><input type="checkbox" checked={confirmed} disabled={busy || !enabled} onChange={event => setConfirmed(event.currentTarget.checked)} /> I checked this whole list.</label>
      <div class="db-actions"><button type="button" class="db-btn db-btn--primary" disabled={!enabled || !confirmed || busy} onClick={() => void copy()}>{`Copy ${pps(plans.length)}`}</button></div>
    </div> : null}

    {batch && batch.rows.length ? <div class={batch.status === 'done' || running ? 'db-note' : 'db-warn'} role={batch.status === 'done' || running ? 'status' : 'alert'}>
      <h3>{running ? 'Progress' : 'Result'}</h3>
      <p>{running ? `Copying ${at < 0 ? done : at + 1} of ${batch.rows.length}.` : `${done} of ${batch.rows.length} done. ${batch.reason}`}</p>
      <ul>{batch.rows.map((row, i) => <li key={`${i}-${row.sourceCode}`}>PP{row.sourceCode} to PP{row.targetCode}: {row.state === 'done'
        ? <>{`done, record ${row.created.recordId ?? '?'} on set ${row.created.setId ?? '?'} `}{running ? null
          : <button type="button" class="db-btn" onClick={() => setNote(onPreview(row.targetCode) || `Previewing PP${row.targetCode}.`)}>{`Preview PP${row.targetCode}`}</button>}</>
        : row.state === 'failed' ? `failed. ${row.detail}` : row.state === 'unknown' ? row.detail : row.state === 'running' ? 'copying now' : row.problems?.length ? `blocked: ${row.problems.join(' ')}` : 'not started'}
        {row.rescue && !running ? <PpCopyRescueBox rescue={row.rescue} enabled={enabled} locked={busy} />
          : row.shopWarning && !running ? <p class="db-warn" role="alert"><strong>{row.shopWarning}</strong></p> : null}</li>)}</ul>
    </div> : null}
  </section>;
}

const isFinish = (value: unknown): value is FinishPpCopyResponse =>
  !!value && (value as FinishPpCopyResponse).source === 'magento-pp-copy-finish' && typeof (value as FinishPpCopyResponse).reason === 'string';

/**
 * A copy that stopped after Duplicate is live on the real source set. Says so in red and offers to
 * finish exactly that record (its Save step only), after the user's own tick; the background checks it all again.
 */
function PpCopyRescueBox({ rescue, enabled, locked }: { rescue: PpCopyRescue; enabled: boolean; locked: boolean }) {
  const [ok, setOk] = useState(false), [busy, setBusy] = useState(false), [answer, setAnswer] = useState<FinishPpCopyResponse | null>(null);
  const { plan, recordId, setId } = rescue;
  const finish = async (): Promise<void> => {
    if (!ok || busy || locked || !enabled) return;
    setBusy(true);
    const fail = (reason: string): FinishPpCopyResponse => ({ source: 'magento-pp-copy-finish', requestId: '', status: 'failed', reason });
    try {
      const reply: unknown = await chrome.runtime.sendMessage({ type: 'FINISH_PP_COPY', requestId: `finish-${Date.now()}`, rescue, confirm: true });
      setAnswer(isFinish(reply) ? reply : fail(`Invalid reply. Check record ${recordId} in Magento before retrying.`));
    } catch { setAnswer(fail(`Finishing did not answer. Check record ${recordId} in Magento before retrying.`)); }
    finally { setBusy(false); setOk(false); }
  };
  const done = answer?.status === 'done';
  return <div class={done ? 'db-note' : 'db-warn'} role={done ? 'status' : 'alert'}>
    {done ? null : <>
      <p><strong>{rescue.saved
        ? `Record ${recordId} may still be on the real source set ${plan.baseSetId} (${plan.sourceLabel}): Save was pressed but Magento did not confirm it. If it is, its products show these options twice in the shop.`
        : `Record ${recordId} is live on the real source set ${plan.baseSetId} (${plan.sourceLabel}): its products show these options twice in the shop.`}</strong></p>
      <p>{`Finish this copy: record ${recordId} gets set ${setId} (${plan.setName}) and title ${plan.optionTitle}, then Magento's Save. Or delete record ${recordId} in Magento.`}</p>
      <label class="db-pair"><input type="checkbox" checked={ok} disabled={busy || locked || !enabled} onChange={event => setOk(event.currentTarget.checked)} />{` Finish record ${recordId} as described.`}</label>
      <div class="db-actions"><button type="button" class="db-btn db-btn--primary" disabled={!ok || busy || locked || !enabled} onClick={() => void finish()}>Finish this copy</button></div>
    </>}
    {busy ? <p role="status">{`Finishing record ${recordId}. Keep the Options Grid tab open.`}</p> : null}
    {answer ? <p>{answer.reason}</p> : null}
  </div>;
}
