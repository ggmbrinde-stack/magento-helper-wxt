import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PpApplyPlanRow, PpBatchResponse, PpRunLogResponse } from '../../../core/messages';
import { PP_COPY_ENABLED, PP_WRITES_ENABLED } from '../../../shared/flags';
import { PP_BATCH_CAP, PP_BATCH_OFF_REASON } from '../../../entrypoints/background/ppBatchPlan';
import { ppBusinessCode } from '../../../page/features/pp-scan/protected';
import { loadPpMigration, readPpMigrationPages, type PpMigrationLoaded, type PpMigrationReadOptions } from './ppMigrationLoad';
import { ppRunCounts, ppRunRows, type PpRunRow } from './ppRunModel';
import { PP_NOT_READ_YET } from './ppMigrationModel';

/** The gap between progress reads; tests shorten it. */
export const ppRunTiming = { poll: 1000 };
const isRun = (value: unknown): value is PpBatchResponse =>
  !!value && (value as PpBatchResponse).source === 'pp-batch' && Array.isArray((value as PpBatchResponse).rows);
const pps = (n: number): string => `${n} PP${n === 1 ? '' : 's'}`;
const names = (rows: PpApplyPlanRow[]): string => rows.map(row => `${row.magentoFace}: ${row.technique}`).join(' · ') || 'none';
const STATE: Record<PpBatchResponse['rows'][number]['state'], string> = { ready: 'Waiting', running: 'Running', done: 'Done', skipped: 'Skipped', error: 'Error' };

/**
 * Run: one list of ready PPs and one button. For each ticked PP, after one confirmation of the whole
 * list: copy to its new code, remove and add options on the copy, then one Save. Everything else
 * (the Migration list, Copy PPs, Apply and Save one by one) is in Details below.
 * `enabled`: both PP write flags; tests pass it.
 */
export function PpRun({ enabled = PP_WRITES_ENABLED && PP_COPY_ENABLED }: { enabled?: boolean }) {
  const [phase, setPhase] = useState(''), [error, setError] = useState('');
  const [loaded, setLoaded] = useState<PpMigrationLoaded | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false), [confirmed, setConfirmed] = useState(false);
  const [run, setRun] = useState<PpBatchResponse | null>(null), [note, setNote] = useState('');
  const stop = useRef(false), mounted = useRef(true), polling = useRef(false), shown = useRef(false);
  const stopped = (): boolean => stop.current || !mounted.current;
  // A reopened dashboard shows the Run that is going on (or the last one) and follows it.
  useEffect(() => {
    void (async () => {
      let reply: unknown;
      try { reply = await chrome.runtime.sendMessage({ type: 'READ_PP_BATCH' }); } catch { return; }
      if (!mounted.current || !isRun(reply) || !reply.rows.length) return;
      setRun(previous => previous ?? reply);
      if (reply.status === 'running') void poll(reply.requestId);
    })();
    return () => { mounted.current = false; stop.current = true; };
  }, []);

  const running = run?.status === 'running', reading = !!phase;
  shown.current = !!loaded;
  const list = loaded ? ppRunRows(loaded) : null;
  const chosen = list?.rows.filter(row => picked.has(row.pageId) && row.plan) ?? [];
  const over = chosen.length > PP_BATCH_CAP;

  // `after`: the Run that just ended, whose list on screen is out of date (its done PPs still showed as ready).
  const read = async (after?: PpBatchResponse): Promise<void> => {
    stop.current = false;
    setLoaded(null); setPicked(new Set()); setConfirming(false); setConfirmed(false); setError('');
    if (!after) setNote('');
    const last = after ?? run;
    // After a stopped or interrupted Run, the PPs it left are read first and ticked again (the half one shows as update only).
    const left = new Set(last && (last.status === 'stopped' || last.status === 'interrupted') ? last.rows.filter(row => row.state !== 'done').map(row => row.sourceCode) : []);
    const result = await loadPpMigration(text => { if (mounted.current) setPhase(text); }, stopped,
      left.size ? { pick: row => left.has(ppBusinessCode(row.code ?? '') ?? '') } : {});
    if (!mounted.current) return;
    setPhase('');
    if (result.kind === 'done') {
      setLoaded(result.loaded);
      if (left.size) setPicked(new Set(ppRunRows(result.loaded).rows.filter(row => row.plan && left.has(row.sourceCode)).slice(0, PP_BATCH_CAP).map(row => row.pageId)));
    } else if (result.kind === 'error') setError(result.text);
  };
  // More page bodies for the list on screen; ticks stay, the confirmation is asked again.
  const more = async (options: PpMigrationReadOptions = {}): Promise<void> => {
    if (!loaded) return;
    stop.current = false;
    // Busy from the first moment, even when every page comes from the cache: Run and the confirmation wait.
    setPhase('Reading pages...'); setConfirming(false); setConfirmed(false); setError('');
    const result = await readPpMigrationPages(loaded, text => { if (mounted.current) setPhase(text); }, stopped, options);
    if (!mounted.current) return;
    setPhase('');
    if (result.kind === 'done') { setLoaded(result.loaded); setConfirming(false); setConfirmed(false); }
    else if (result.kind === 'error') setError(result.text);
  };
  const download = async (): Promise<void> => {
    let reply: unknown;
    try { reply = await chrome.runtime.sendMessage({ type: 'READ_PP_RUN_LOG' }); } catch { reply = null; }
    const logs = (reply as PpRunLogResponse | null)?.source === 'pp-run-log' ? (reply as PpRunLogResponse).logs : null;
    if (!logs?.length) { setNote('No Run log is kept in this browser.'); return; }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' }));
    link.download = `pp-run-log-${logs.at(-1)!.runId}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };
  const toggle = (pageId: string): void => {
    setConfirming(false); setConfirmed(false);
    setPicked(previous => { const next = new Set(previous); if (!next.delete(pageId)) next.add(pageId); return next; });
  };
  const poll = async (requestId: string): Promise<void> => {
    if (polling.current) return;
    polling.current = true;
    try {
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, ppRunTiming.poll));
        if (!mounted.current) return;
        let reply: unknown;
        try { reply = await chrome.runtime.sendMessage({ type: 'READ_PP_BATCH' }); } catch { reply = null; }
        if (!mounted.current) return;
        if (!isRun(reply) || reply.requestId !== requestId) { setNote('The Run status was lost (the extension restarted). Check the PPs in Magento, then read the list again.'); return; }
        setRun(reply);
        // The list on screen was read before the Run: read it again, so done PPs show as done.
        if (reply.status !== 'running') { if (shown.current) void read(reply); return; }
      }
    } finally { polling.current = false; }
  };
  const start = async (): Promise<void> => {
    if (!enabled || !confirmed || running || over || !chosen.length) return;
    const requestId = `run-${Date.now()}`;
    setConfirming(false); setConfirmed(false); setNote(`Checking ${pps(chosen.length)} again, then running one after another. Keep a Magento admin tab open.`);
    try {
      const reply: unknown = await chrome.runtime.sendMessage({ type: 'RUN_PP_BATCH', requestId, plans: chosen.map(row => row.plan), confirm: true });
      if (!isRun(reply)) { setNote('The Run gave no valid answer. Check Magento before running again.'); return; }
      setRun(reply); setNote(reply.rows.length ? '' : reply.reason);
      if (reply.status === 'running') { setPicked(new Set()); void poll(requestId); }
      else if (reply.rows.length) void read(reply);
    } catch { setNote('The Run did not answer. Check Magento before running again.'); }
  };
  const askStop = async (): Promise<void> => {
    if (!run) return;
    try { const reply: unknown = await chrome.runtime.sendMessage({ type: 'STOP_PP_BATCH', requestId: run.requestId }); if (isRun(reply)) setRun(reply); } catch { /* the next progress read shows it */ }
  };

  return <section class="db-card">
    <div class="db-card-head"><h2>Run</h2><span class="db-badge">{enabled ? 'Writes to Magento' : 'Off'}</span></div>
    <p class="db-note">{`Tick up to ${PP_BATCH_CAP} PPs. Run copies each to its new code, changes its options to the New table and saves. One confirmation for the whole list.`}</p>
    {enabled ? null : <p class="db-warn">{PP_BATCH_OFF_REASON}</p>}
    <div class="db-actions">
      <button class="db-btn" type="button" disabled={reading || running} onClick={() => { void read(); }}>{loaded ? 'Read again' : 'Read list'}</button>
      {loaded?.unread && !reading ? <button class="db-btn" type="button" disabled={running} onClick={() => { void more(); }}>{`Read more (${loaded.unread} not read yet)`}</button> : null}
      {reading ? <button class="db-btn" type="button" onClick={() => { stop.current = true; }}>Stop reading</button> : null}
      <button class="db-btn db-btn--primary" type="button" disabled={!enabled || running || reading || over || !chosen.length}
        onClick={() => { setConfirming(true); setConfirmed(false); }}>{`Run ${pps(chosen.length)}`}</button>
    </div>
    {phase ? <p class="db-note" role="status">{phase}</p> : null}
    {error ? <p class="db-warn" role="alert">{error}</p> : null}
    {over ? <p class="db-warn" role="alert">{`${chosen.length} PPs are ticked. One Run takes at most ${PP_BATCH_CAP}.`}</p> : null}

    {confirming && chosen.length && !over ? <div class="db-warn" role="alert">
      <h3>Confirm the Run</h3>
      <p>{`In this order, in the Magento admin${loaded?.magento?.host ? ` (${loaded.magento.host})` : ''}:`}</p>
      <ol>{chosen.map(row => <li key={row.pageId}>{row.plan!.checkOnly
        ? <>{`PP${row.sourceCode}: `}<strong>{`check only: PP${row.targetCode}`}</strong>{` (record ${row.plan!.copied!.recordId}) already has the New options. It is read and checked; nothing is written.`}</>
        : row.plan!.copied
        ? <>{`PP${row.sourceCode}: `}<strong>{`update only: PP${row.targetCode} already exists`}</strong>{` (record ${row.plan!.copied.recordId}). No copy. Change its options (${ppRunCounts(row.plan!)}) and save.`}</>
        : <>{`PP${row.sourceCode}: copy to new code `}<strong>{`PP${row.targetCode}`}</strong>{` (set ${row.plan!.copy.setName}, title ${row.plan!.copy.optionTitle}), change its options (${ppRunCounts(row.plan!)}) and save.`}</>}</li>)}</ol>
      <p>{`PP${chosen.map(row => row.sourceCode).join(', PP')} stay as they are. Nothing is undone or deleted. A PP that fails its first check is skipped; any failure after that stops the Run.`}</p>
      <p><strong>{PP_RUN_KEEP_VISIBLE}</strong></p>
      <label class="db-pair"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)} /> I checked this whole list.</label>
      <div class="db-actions">
        <button type="button" class="db-btn db-btn--primary" disabled={!confirmed} onClick={() => { void start(); }}>{`Run ${pps(chosen.length)} now`}</button>
        <button type="button" class="db-btn" onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div> : null}
    {note ? <p class="db-note" role="status">{note}</p> : null}

    {run && run.rows.length ? <div class={run.status === 'done' && run.rows.every(row => row.state === 'done') ? 'db-note' : running ? 'db-note' : 'db-warn'} role={running ? 'status' : 'alert'}>
      <h3>{running ? 'Progress' : 'Result'}</h3>
      {running ? <p><strong>{PP_RUN_KEEP_VISIBLE}</strong></p> : null}
      <p>{run.reason}</p>
      <div class="db-actions">
        {running ? <button type="button" class="db-btn" onClick={() => { void askStop(); }}>Stop after this PP</button>
          : <button type="button" class="db-btn" onClick={() => { void download(); }}>Download run log</button>}
      </div>
      <ul>{run.rows.map((row, i) => <li key={`${i}-${row.sourceCode}`}>
        <strong>{`PP${row.sourceCode} -> PP${row.targetCode}: ${STATE[row.state]}`}</strong>{row.state === 'running' && row.step ? ` (${row.step})` : ''}
        {row.detail ? <>{'. '}{row.detail}</> : null}
        {!running && row.proof?.final && !row.proof.final.ok ? <p><strong>{`Final check: ${row.proof.final.problems.join(' ')}`}</strong></p> : null}
        {!running && row.left && row.state !== 'ready' ? <p>{`Left in Magento: ${row.left}`}</p> : null}
        {row.shopWarning ? <p><strong>{row.shopWarning}</strong></p> : null}
      </li>)}</ul>
    </div> : null}

    {list ? <>
      {!list.rows.length ? <p class="db-empty">No ready PPs.</p> : <ul>{list.rows.map(row =>
        <RunRow key={row.pageId} row={row} picked={picked.has(row.pageId)} locked={running || reading} onToggle={() => toggle(row.pageId)}
          onRead={() => { void more({ target: 0, pick: item => item.pageId === row.pageId }); }} />)}</ul>}
      {list.notReady ? <p class="db-hint">{`${list.notReady} Validado PP(s) not ready: see the Migration list in Details.`}</p> : null}
      {loaded?.magento ? null : <p class="db-warn">{`Magento not read: ${loaded?.magentoReason ?? ''}`}</p>}
    </> : null}
  </section>;
}

/** Chrome slows a hidden page: the Run writes nothing in a hidden helper page and stops instead. */
const PP_RUN_KEEP_VISIBLE = 'Keep the Run window visible while it runs.';

function RunRow({ row, picked, locked, onToggle, onRead }: { row: PpRunRow; picked: boolean; locked: boolean; onToggle: () => void; onRead: () => void }) {
  const head = `PP${row.sourceCode} -> ${row.targetCode ? `PP${row.targetCode}` : '?'}`;
  const status = row.status === 'unread' ? PP_NOT_READ_YET : row.status === 'new' ? 'Ready' : row.status === 'update' ? `Update only: PP${row.targetCode} already exists`
    : row.status === 'done' ? (row.plan ? 'Done (tick to check it again, no write)' : 'Done') : 'Not possible';
  return <li>
    <label class="db-pair"><input type="checkbox" checked={picked} disabled={locked || !row.plan} onChange={onToggle} aria-label={`Run ${head}`} />
      {` ${head}${row.plan && !row.plan.checkOnly ? ` · ${ppRunCounts(row.plan)}` : ''} · ${status}`}</label>
    {row.reason ? <span class="db-hint">{` ${row.reason}`}</span> : null}
    {row.status === 'unread' ? <button class="db-btn" type="button" disabled={locked} onClick={onRead} aria-label={`Read PP${row.sourceCode}`}>Read</button> : null}
    {row.plan ? <details class="db-disclosure"><summary>Options</summary>
      <p class="db-hint">{`Keep: ${names(row.plan.keep)}`}</p>
      <p class="db-hint">{`Add: ${names(row.plan.add)}`}</p>
      <p class="db-hint">{`Remove: ${names(row.plan.remove)}`}</p>
    </details> : null}
  </li>;
}
