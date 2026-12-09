import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PpListResponse } from '../../../core/messages';
import { PpMigrationDetailSchema, type PpCatalogIndexRow, type PpMigrationDetail } from '../../../shared/ppCatalog';
import { isPpListResponse, ppListSnapshot } from '../../../entrypoints/background/ppList';
import { loadPpIndex, ppTitleWithoutCode } from './ppPreviewModel';
import { PP_MIGRATION_CODE_START, PP_MIGRATION_PAGE_CAP, PP_MIGRATION_READY_STATUS, ppMigrationList, ppNoCodeReason, type PpMigrationList, type PpMigrationRow } from './ppMigrationModel';

type Phase = { kind: 'idle' } | { kind: 'loading'; text: string } | { kind: 'error'; text: string } | { kind: 'done' };

interface Loaded {
  list: PpMigrationList;
  notionAt: string | undefined;
  magento: { readAt: number; host: string | undefined; setCodes: boolean; setsCapped: boolean } | null;
  /** Validado pages left unread by the page cap. */
  unread: number;
  magentoReason: string;
}

const time = (value: string | number | undefined): string => value === undefined ? '' : new Date(value).toLocaleTimeString();

/**
 * Migration list (part 1). Read only: Notion pages and the Magento Options Grid are read after a
 * click, nothing is written anywhere. Lists the Validado v2 pages, which are ready, the suggested
 * new codes and how each page's New table differs from its Magento record.
 */
export function PpMigration() {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const stop = useRef(false), mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; stop.current = true; }, []);
  const stopped = (): boolean => stop.current || !mounted.current;
  const show = (next: Phase): void => { if (mounted.current) setPhase(next); };

  const read = async (): Promise<void> => {
    stop.current = false;
    setLoaded(null);
    show({ kind: 'loading', text: 'Reading the v2 list from Notion...' });
    const index = await loadPpIndex(cursor => chrome.runtime.sendMessage({ type: 'FETCH_PP_CATALOG_INDEX_PAGE', ...(cursor ? { cursor } : {}) }),
      rows => show({ kind: 'loading', text: `Reading the v2 list from Notion... ${rows.length} pages` }), stopped);
    if (stopped()) return show({ kind: 'idle' });
    if (index.coverage !== 'complete') return show({ kind: 'error', text: index.reason });

    show({ kind: 'loading', text: 'Reading the Magento PP list...' });
    let list: PpListResponse | null = null;
    try { const raw: unknown = await chrome.runtime.sendMessage({ type: 'READ_PP_LIST', catalogue: true }); list = isPpListResponse(raw) ? raw : null; } catch { list = null; }
    if (stopped()) return show({ kind: 'idle' });
    const magentoOk = list?.status === 'ok' && list.records ? list : null;

    // Lowest old codes first, so a capped run always reads the same pages.
    const validado = index.rows.filter((row): row is PpCatalogIndexRow & { pageId: string } => row.reviewStatus === PP_MIGRATION_READY_STATUS && !!row.pageId)
      .sort((a, b) => (Number(a.code) || Infinity) - (Number(b.code) || Infinity) || a.pageId.localeCompare(b.pageId));
    const pages = validado.slice(0, PP_MIGRATION_PAGE_CAP);
    const unread = new Set(validado.slice(PP_MIGRATION_PAGE_CAP).map(row => row.pageId));
    const details = new Map<string, PpMigrationDetail>();
    for (const [at, row] of pages.entries()) {
      if (stopped()) return show({ kind: 'idle' });
      show({ kind: 'loading', text: `Reading the New column of each Validado page... ${at + 1} of ${pages.length}` });
      let detail: PpMigrationDetail | null = null;
      try {
        const parsed = PpMigrationDetailSchema.safeParse(await chrome.runtime.sendMessage({ type: 'FETCH_PP_MIGRATION_DETAIL', pageId: row.pageId }));
        detail = parsed.success ? parsed.data : null;
      } catch { detail = null; }
      details.set(row.pageId, detail ?? { status: 'unavailable', pageId: row.pageId, checkedAt: new Date().toISOString(),
        reason: 'The reply could not be read.', newLines: null, pendencias: null, partial: false });
      // Without a token or access every page fails the same way; stop and say so once.
      if (detail && (detail.status === 'auth' || detail.status === 'access')) return show({ kind: 'error', text: detail.reason });
    }
    if (stopped()) return show({ kind: 'idle' });

    const entries = magentoOk?.catalogue?.entries ?? null, readAt = magentoOk?.readAt ?? Date.now();
    const result = ppMigrationList({ index: index.rows, details,
      magento: magentoOk ? { records: magentoOk.records ?? [], setCodes: magentoOk.catalogue?.setCodes ?? null } : null,
      snapshot: record => ppListSnapshot(record, entries, readAt), unread });
    if (!mounted.current) return;
    setLoaded({ list: result, notionAt: index.checkedAt, unread: unread.size,
      magento: magentoOk ? { readAt: magentoOk.readAt ?? readAt, host: magentoOk.host, setCodes: !!magentoOk.catalogue?.setCodes,
        setsCapped: magentoOk.catalogue?.setCodesCapped === true } : null,
      magentoReason: magentoOk ? '' : list?.reason ?? 'The Magento PP list could not be read. Open a Magento admin tab, then read again.' });
    show({ kind: 'done' });
  };

  const busy = phase.kind === 'loading';
  return (
    <section class="db-card">
      <div class="db-card-head"><h2>Migration list</h2><span class="db-badge">Read-only</span></div>
      <p class="db-note">Validado pages of PP Catalog v2 with no open Pendências técnicas are ready. Each ready page with exactly one Magento record gets a suggested new code
        (the lowest free code from {PP_MIGRATION_CODE_START}), and its New table is compared with that record. Nothing is written to Magento or Notion.</p>
      <div class="db-actions">
        <button class="db-btn db-btn--primary" type="button" disabled={busy} onClick={() => { void read(); }}>{loaded ? 'Read again' : 'Read the migration list'}</button>
        {busy ? <button class="db-btn" type="button" onClick={() => { stop.current = true; }}>Stop</button> : null}
      </div>
      {phase.kind === 'loading' ? <p class="db-note" role="status">{phase.text}</p> : null}
      {phase.kind === 'error' ? <p class="db-warn" role="alert">{phase.text}</p> : null}
      {loaded ? <MigrationResult loaded={loaded} /> : null}
    </section>
  );
}

function MigrationResult({ loaded }: { loaded: Loaded }) {
  const { list, magento } = loaded;
  if (!list.validado) return <p class="db-empty">No v2 page is Validado yet.</p>;
  const notReady = list.validado - list.ready;
  return (
    <>
      <p class="db-meta">{`Validado ${list.validado} · ready ${list.ready} · not ready ${notReady}`}
        {list.notReady.length ? ` (${list.notReady.map(item => `${item.reason}: ${item.count}`).join('; ')})` : ''}</p>
      <p class="db-meta">{`Notion read at ${time(loaded.notionAt)}`}{magento ? ` · Magento read at ${time(magento.readAt)}${magento.host ? ` (${magento.host})` : ''}` : ''}</p>
      {magento ? null : <p class="db-warn">{`Magento not read, so no codes are suggested and nothing is compared: ${loaded.magentoReason}`}</p>}
      {loaded.unread ? <p class="db-warn">{`${loaded.unread} Validado page(s) are over the limit of ${PP_MIGRATION_PAGE_CAP} page reads per run and were not read; they show as Check by hand.`}</p> : null}
      {magento?.setsCapped ? <p class="db-warn">Magento lists more than 5000 attribute sets; only the first 5000 names were read, so a code held only by a later set is not excluded. Copy checks the set name again before it creates anything.</p> : null}
      {magento && !magento.setCodes ? <p class="db-warn">Attribute set names were not read, so a code held only by an attribute set is not excluded. Copy checks the set name again before it creates anything.</p> : null}
      <div class="db-table-wrap">
        <table class="db-table">
          <thead><tr><th>Old PP</th><th>Notion</th><th>Magento</th><th>New code</th><th>Differences</th></tr></thead>
          <tbody>{list.rows.map(row => <MigrationRow key={row.pageId} row={row} magentoRead={!!magento} />)}</tbody>
        </table>
      </div>
    </>
  );
}

function MigrationRow({ row, magentoRead }: { row: PpMigrationRow; magentoRead: boolean }) {
  const title = ppTitleWithoutCode(row.name, row.code);
  return (
    <tr>
      <td><strong>{`PP${row.code}`}</strong>{title ? <div class="db-hint">{title}</div> : null}</td>
      <td>
        {row.state === 'ready' ? <span class="db-pill db-pill--ok">Ready</span>
          : row.state === 'open' ? <span class="db-pill db-pill--bad">Not ready</span> : <span class="db-pill db-pill--warn">Check by hand</span>}
        {row.reason ? <div class="db-hint">{row.reason}</div> : null}
        {row.pending.length ? <ul class="db-hint">{row.pending.map(point => <li key={point}>{point}</li>)}</ul> : null}
        {row.shortOptions?.length ? <div class="db-hint">{row.shortOptions.join(' · ')}</div> : null}
      </td>
      <td>{row.magento.text}</td>
      <td>{row.suggested ? <strong class="db-mono">{row.suggested}</strong> : <span class="db-hint">{ppNoCodeReason(row, magentoRead) || '-'}</span>}</td>
      <td><MigrationDiff row={row} /></td>
    </tr>
  );
}

function MigrationDiff({ row }: { row: PpMigrationRow }) {
  if (row.newProblem) return <span class="db-warn">{`New table: ${row.newProblem}`}</span>;
  const diff = row.diff;
  if (!diff) return <span class="db-hint">{row.magento.status === 'one' ? 'Not compared.' : '-'}</span>;
  if (!diff.added && !diff.removed && !diff.review) return <span>{`Same (${diff.same} option${diff.same === 1 ? '' : 's'})`}</span>;
  return (
    <details class="db-disclosure">
      <summary>{`+${diff.added} added · -${diff.removed} removed · ${diff.same} same${diff.review ? ` · ${diff.review} to review` : ''}`}</summary>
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
