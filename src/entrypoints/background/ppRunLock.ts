// While a Run is going on, the other PP write lanes (Copy PPs, Finish this copy, Apply, Save) refuse,
// so only one writer works in Magento at a time. The Run's own calls carry its request id as a prefix.
let runId = '';

export const PP_RUN_BUSY = 'A Run is going on. Wait for it to finish, or press "Stop after this PP". Nothing was changed.';

export function setPpRunLock(requestId: string): void { runId = requestId; }

/** The refusal for a write lane call, or '' when no Run is going or the call is the Run's own. */
export function ppRunBusy(requestId: unknown): string {
  return runId && !(typeof requestId === 'string' && requestId.startsWith(`${runId}-`)) ? PP_RUN_BUSY : '';
}

// The Run's own window: helper tabs open there as its active tab, so Chrome never treats them as hidden
// background tabs, and the user can see which window not to use.
let windowId: number | undefined;
export function setPpRunWindow(id: number | undefined): void { windowId = id; }
export const ppRunWindow = (): { windowId?: number } => windowId === undefined ? {} : { windowId };
