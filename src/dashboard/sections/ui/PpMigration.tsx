import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ppTitleWithoutCode } from './ppPreviewModel';
import {
  PP_MIGRATION_CODE_START, PP_NOT_READ_YET, ppMigrationSendRows, ppNoCodeReason, ppSendBlock,
  type PpMigrationRow, type PpMigrationSend,
} from './ppMigrationModel';
import { loadPpMigration, readPpMigrationPages, type PpMigrationLoaded, type PpMigrationReadOptions } from './ppMigrationLoad';

type Phase = { kind: 'idle' } | { kind: 'loading'; text: string } | { kind: 'error'; text: string } | { kind: 'done' };

type Loaded = PpMigrationLoaded;

const time = (value: string | number | undefined): string => value === undefined ? '' : new Date(value).toLocaleTimeString();

/**
 * Migration list (part 1). Read only: Notion pages and the Magento Options Grid are read after a
 * click, nothing is written anywhere. Lists the Validado v2 pages, which are ready, the suggested
 * new codes and how each page's New table differs from its Magento record.
 */
/**
 * `onSend`: hands the ticked rows to the copy card. It only fills rows there; the copy card's Check and
 * confirmation start anything. `sendNote`: what the copy card did with the last send, or that it is waiting.
 */
export function PpMigration({ onSend, sendNote = '' }: { onSend?: (rows: PpMigrationSend[]) => void; sendNote?: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set()), [showNote, setShowNote] = useState(false);
  const stop = useRef(false), mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; stop.current = true; }, []);
  const stopped = (): boolean => stop.current || !mounted.current;
  const show = (next: Phase): void => { if (mounted.current) setPhase(next); };

  const read = async (): Promise<void> => {
    stop.current = false;
    setLoaded(null); setPicked(new Set()); setShowNote(false);
    const result = await loadPpMigration(text => show({ kind: 'loading', text }), stopped);
    if (!mounted.current) return;
    if (result.kind === 'done') setLoaded(result.loaded);
    show(result.kind === 'done' ? { kind: 'done' } : result);
  };
  // More page bodies for the list on screen; ticks stay.
  const more = async (options: PpMigrationReadOptions = {}): Promise<void> => {
    if (!loaded) return;
    stop.current = false;
    const result = await readPpMigrationPages(loaded, text => show({ kind: 'loading', text }), stopped, options);
    if (!mounted.current) return;
    if (result.kind === 'done') setLoaded(result.loaded);
    show(result.kind === 'done' ? { kind: 'done' } : result);
  };

  const busy = phase.kind === 'loading';
  return (
    <section class="db-card">
      <div class="db-card-head"><h2>Migration list</h2><span class="db-badge">Read-only</span></div>
      <p class="db-note">{`Ready PPs, their new codes (from ${PP_MIGRATION_CODE_START}) and changes.`}</p>
      <div class="db-actions">
        <button class="db-btn db-btn--primary" type="button" disabled={busy} onClick={() => { void read(); }}>{loaded ? 'Read again' : 'Read list'}</button>
        {loaded?.unread && !busy ? <button class="db-btn" type="button" onClick={() => { void more(); }}>{`Read more (${loaded.unread} not read yet)`}</button> : null}
        {busy ? <button class="db-btn" type="button" onClick={() => { stop.current = true; }}>Stop</button> : null}
      </div>
      {phase.kind === 'loading' ? <p class="db-note" role="status">{phase.text}</p> : null}
      {phase.kind === 'error' ? <p class="db-warn" role="alert">{phase.text}</p> : null}
      {loaded ? <MigrationResult loaded={loaded} busy={busy} readOne={pageId => { void more({ target: 0, pick: row => row.pageId === pageId }); }} send={onSend ? {
        picked, sentNote: showNote ? sendNote : '',
        toggle: (pageId: string) => { setShowNote(false); setPicked(previous => { const next = new Set(previous); if (!next.delete(pageId)) next.add(pageId); return next; }); },
        send: () => {
          const rows = ppMigrationSendRows(loaded.list.rows, picked);
          if (!rows.length) return;
          onSend(rows); setPicked(new Set()); setShowNote(true);
        },
      } : undefined} /> : null}
    </section>
  );
}

interface SendControls { picked: ReadonlySet<string>; sentNote: string; toggle: (pageId: string) => void; send: () => void }

function MigrationResult({ loaded, busy, readOne, send }: { loaded: Loaded; busy: boolean; readOne: (pageId: string) => void; send?: SendControls }) {
  const { list, magento } = loaded;
  if (!list.validado) return <p class="db-empty">No Validado pages.</p>;
  return (
    <>
      <details class="db-disclosure">
        <summary>{`${list.validado} Validado · ${list.ready} ready · ${list.validado - list.ready - list.unread} not ready${list.unread ? ` · ${list.unread} not read yet` : ''}`}</summary>
        {list.notReady.length ? <ul class="db-hint">{list.notReady.map(item => <li key={item.reason}>{`${item.reason}: ${item.count}`}</li>)}</ul> : null}
        <p class="db-hint">{`Notion read at ${time(loaded.notionAt)} (${loaded.read} page(s) read, ${loaded.cached} unchanged)`}{magento ? ` · Magento admin read at ${time(magento.readAt)}${magento.host ? ` (${magento.host})` : ''}` : ''}</p>
        <p class="db-hint">Nothing is written to Magento or Notion. Codes go to ready PPs with one Magento record.</p>
      </details>
      {magento ? null : <p class="db-warn">{`Magento not read: ${loaded.magentoReason}`}</p>}
      {magento?.setsCapped ? <p class="db-warn">Only 5000 attribute sets read; Copy re-checks the set name.</p> : null}
      {magento && !magento.setCodes ? <p class="db-warn">Attribute sets not read; Copy re-checks the set name.</p> : null}
      {send ? <div class="db-actions">
        <button class="db-btn" type="button" disabled={!ppMigrationSendRows(list.rows, send.picked).length} onClick={send.send}>
          {`Send ${ppMigrationSendRows(list.rows, send.picked).length} to Copy`}</button>
        {send.sentNote ? <span class="db-note" role="status">{send.sentNote}</span> : null}
      </div> : null}
      <div class="db-table-wrap">
        <table class="db-table">
          <thead><tr>{send ? <th>Send</th> : null}<th>Old PP</th><th>Notion</th><th>Magento</th><th>New code</th><th>Changes</th></tr></thead>
          <tbody>{list.rows.map(row => <MigrationRow key={row.pageId} row={row} magentoRead={!!magento} labels={!!magento?.labels} send={send}
            read={row.state === 'unread' ? () => readOne(row.pageId) : undefined} busy={busy} />)}</tbody>
        </table>
      </div>
    </>
  );
}

function MigrationRow({ row, magentoRead, labels, send, read, busy }: { row: PpMigrationRow; magentoRead: boolean; labels: boolean; send?: SendControls;
  read?: () => void; busy: boolean }) {
  const title = ppTitleWithoutCode(row.name, row.code), blocked = ppSendBlock(row);
  const label = row.state === 'open' ? `${row.pending.length} open point${row.pending.length === 1 ? '' : 's'}` : row.pending.length ? 'Show' : 'Options';
  const more = row.pending.length || row.shortOptions?.length;
  return (
    <tr>
      {send ? <td>{blocked ? <span class="db-hint">{blocked}</span>
        : <input type="checkbox" aria-label={`Send PP${row.code}`} checked={send.picked.has(row.pageId)} onChange={() => send.toggle(row.pageId)} />}</td> : null}
      <td><strong>{`PP${row.code}`}</strong>{title ? <div class="db-hint">{title}</div> : null}</td>
      <td>
        {row.state === 'ready' ? <span class="db-pill db-pill--ok">Ready</span>
          : row.state === 'unread' ? <><span class="db-pill">{PP_NOT_READ_YET}</span>{' '}
            <button class="db-btn" type="button" disabled={busy} onClick={read} aria-label={`Read PP${row.code}`}>Read</button></>
          : row.state === 'open' ? <span class="db-pill db-pill--bad">Open points</span> : <span class="db-pill db-pill--warn">Check by hand</span>}
        {row.state === 'check' ? <div class="db-hint">{row.reason}</div> : null}
        {more ? (
          <details class="db-disclosure">
            <summary>{label}</summary>
            {row.pending.length ? <ul class="db-hint">{row.pending.map(point => <li key={point}>{point}</li>)}</ul> : null}
            {row.shortOptions?.length ? <div class="db-hint">{row.shortOptions.join(' · ')}</div> : null}
          </details>
        ) : null}
      </td>
      <td>{row.magento.text}</td>
      <td>{row.suggested ? <strong class="db-mono">{row.suggested}</strong> : <span class="db-hint">{ppNoCodeReason(row, magentoRead) || '-'}</span>}</td>
      <td><MigrationDiff row={row} labels={labels} /></td>
    </tr>
  );
}

function MigrationDiff({ row, labels }: { row: PpMigrationRow; labels: boolean }) {
  if (row.newProblem) return <details class="db-disclosure"><summary class="db-warn">Table issue</summary><div class="db-hint">{row.newProblem}</div></details>;
  const diff = row.diff;
  if (!diff) return <span class="db-hint">{row.magento.status !== 'one' ? '-' : labels ? 'Not compared' : 'Not compared (labels not read)'}</span>;
  if (!diff.added && !diff.removed && !diff.review) return <span>{`Same (${diff.same})`}</span>;
  return (
    <details class="db-disclosure">
      <summary title="added · removed · same · to review">{`+${diff.added} -${diff.removed} =${diff.same}${diff.review ? ` ?${diff.review}` : ''}`}</summary>
      {diff.faces.map(face => (
        <div key={face.face + '|' + face.magentoFace} class="db-hint">
          <strong>{face.face === face.magentoFace ? face.face : `${face.face} (Magento: ${face.magentoFace})`}</strong>
          {face.added.length ? <div>{`+ ${face.added.join('; ')}`}</div> : null}
          {face.removed.length ? <div>{`- ${face.removed.join('; ')}`}</div> : null}
          {face.review.length ? <div>{`? ${face.review.join('; ')}`}</div> : null}
          {face.same.length ? <div>{`= ${face.same.join('; ')}`}</div> : null}
        </div>
      ))}
    </details>
  );
}
