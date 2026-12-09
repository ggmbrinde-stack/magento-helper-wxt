import { h } from 'preact';
import { useState } from 'preact/hooks';
import type { CopyPpResponse, PpCopyPlan, PpListResponse } from '../../../core/messages';
import { PP_COPY_ENABLED } from '../../../shared/flags';
import { isPpListResponse, ppListMatch } from '../../../entrypoints/background/ppList';
import { PP_COPY_OFF_REASON, ppCopyPlan, ppCopyPrefill } from '../../../entrypoints/background/ppCopyPlan';

/**
 * Copy one PP to a new code: check, one summary screen, then the user's own Copy press. While
 * PP_COPY_ENABLED is off this shows the plan only, with a disabled Copy button.
 */
export function PpCopy({ onPreview }: { onPreview: (code: string) => string }) {
  const [sourceCode, setSourceCode] = useState(''), [targetCode, setTargetCode] = useState('');
  const [title, setTitle] = useState('');
  const [list, setList] = useState<PpListResponse | null>(null);
  const [plan, setPlan] = useState<PpCopyPlan | null>(null), [problems, setProblems] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CopyPpResponse | null>(null), [note, setNote] = useState('');
  const reset = (): void => { setPlan(null); setConfirmed(false); setResult(null); setProblems([]); };
  const readList = async (): Promise<PpListResponse | null> => {
    const response: unknown = await chrome.runtime.sendMessage({ type: 'READ_PP_LIST', catalogue: false });
    const reply = isPpListResponse(response) ? response : null;
    setList(reply);
    return reply;
  };
  const prefill = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); reset(); setNote('Reading the Magento list.');
    try {
      const reply = await readList();
      const match = reply?.status === 'ok' && reply.records ? ppListMatch(reply.records, sourceCode) : null;
      if (match?.status === 'one') { setTitle(ppCopyPrefill(match.records[0]!)); setNote('Title filled from the source. Change it for the new PP.'); }
      else setNote(reply?.status === 'ok' ? `PP${sourceCode} has ${match?.records.length ?? 0} Magento records; enter the title yourself.` : reply?.reason ?? 'The Magento list could not be read.');
    } catch { setNote('The Magento list could not be read.'); }
    finally { setBusy(false); }
  };
  const check = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); reset(); setNote('Checking against a fresh Magento list.');
    try {
      const checked = ppCopyPlan(await readList(), sourceCode, targetCode, title);
      setProblems(checked.problems); setPlan(checked.plan ?? null);
      setNote(checked.plan ? 'Every check passed. Read the plan below.' : 'The copy is blocked.');
    } catch { setNote('The Magento list could not be read.'); }
    finally { setBusy(false); }
  };
  const copy = async (): Promise<void> => {
    if (!plan || !confirmed || busy || !PP_COPY_ENABLED) return;
    setBusy(true); setResult(null); setNote(`Copying PP${plan.sourceCode} to PP${plan.targetCode}. Keep the Options Grid tab open.`);
    try {
      const response = await chrome.runtime.sendMessage({ type: 'COPY_PP', requestId: `copy-${Date.now()}`, plan, confirm: true }) as CopyPpResponse;
      setResult(response && response.source === 'magento-pp-copy' ? response : null);
      setNote(response?.reason ?? 'Invalid copy reply. Check Magento before retrying.');
    } catch { setNote('The copy did not answer. Check Magento before retrying.'); }
    finally { setBusy(false); setConfirmed(false); }
  };
  const edit = (set: (value: string) => void) => (event: Event): void => { reset(); set((event.currentTarget as HTMLInputElement).value); };
  return <details class="db-disclosure">
    <summary>Copy PP to a new code</summary>
    <p class="db-note">One PP at a time. Creates the new attribute set, duplicates the source record, then links the new set, renames the title and saves the copy. Everything else, translations included, is copied as it is.{PP_COPY_ENABLED ? '' : ' ' + PP_COPY_OFF_REASON}</p>
    <label class="db-field"><span>Source PP code</span><input inputMode="numeric" maxLength={6} value={sourceCode} onInput={edit(setSourceCode)} /></label>
    <label class="db-field"><span>New PP code</span><input inputMode="numeric" maxLength={6} value={targetCode} onInput={edit(setTargetCode)} /></label>
    <button type="button" class="db-btn" disabled={busy || !sourceCode} onClick={() => void prefill()}>Fill the title from the source</button>
    <label class="db-field"><span>New title (without PP_)</span><input maxLength={200} value={title} onInput={edit(setTitle)} /></label>
    <button type="button" class="db-btn" disabled={busy} onClick={() => void check()}>Check the copy</button>
    {note ? <p class="db-note" role="status">{note}</p> : null}
    {problems.length ? <ul class="db-warn" role="alert">{problems.map((problem, i) => <li key={i}>{problem}</li>)}</ul> : null}
    {plan ? <div class="db-note">
      <p><strong>Summary</strong> (from the Magento list on {list?.host ?? 'the admin host'}):</p>
      <ol>
        <li>Create attribute set <strong>{plan.setName}</strong>, Based On set {plan.baseSetId} ({plan.sourceLabel}).</li>
        <li>Duplicate record {plan.sourceRecordId} (PP{plan.sourceCode}, "{plan.sourceTitle}") with Magento's Duplicate.</li>
        <li>On the copy: link only the new set, title <strong>{plan.optionTitle}</strong> (translations kept), then press Magento's Save.</li>
      </ol>
      <p>Then the copy is read back from the list. A failure stops the copy; nothing is deleted or undone.</p>
      <label class="db-pair"><input type="checkbox" checked={confirmed} disabled={busy || !PP_COPY_ENABLED} onChange={event => setConfirmed(event.currentTarget.checked)} /> I checked this plan.</label>
      <button type="button" class="db-btn db-btn--primary" disabled={!PP_COPY_ENABLED || !confirmed || busy} onClick={() => void copy()}>Copy</button>
    </div> : null}
    {result ? <div class={result.status === 'done' ? 'db-note' : 'db-warn'} role={result.status === 'done' ? 'status' : 'alert'}>
      <p>Copy {result.status}. {result.status === 'done' ? '' : result.reason}</p>
      <ul>{result.steps.map(step => <li key={step.step}>{step.step}: {step.state}{step.detail ? ' - ' + step.detail : ''}</li>)}</ul>
      {result.readBack ? <ul>{result.readBack.map(check => <li key={check.field}>{check.pass ? 'Pass' : 'Fail'}: {check.field}{check.pass ? '' : ` (expected ${check.expected.slice(0, 80)}, read ${check.actual.slice(0, 80)})`}</li>)}</ul> : null}
      {result.status === 'done' && plan ? <button type="button" class="db-btn" onClick={() => setNote(onPreview(plan.targetCode) || `Previewing PP${plan.targetCode}.`)}>{`Preview PP${plan.targetCode}`}</button> : null}
    </div> : null}
  </details>;
}
