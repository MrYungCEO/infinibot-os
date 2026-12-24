/**
 * issues-model — the Issues tab's fields, enums and RPC payloads, one to one
 * with the web page (ui/src/ui/views/issues.ts). Pure.
 */
export const ISSUE_TYPES = [
  'Bug', 'Broken Function', 'Automation Failure', 'Agent Failure', 'Data Issue', 'Integration Issue', 'Workflow Inefficiency',
  'Duplicate Work', 'UX/Usability Issue', 'Missing Feature', 'Performance Issue', 'Process Problem', 'Improvement Opportunity',
];
export const LEVELS = ['low', 'medium', 'high', 'critical'];
export const STATUSES = ['open', 'triaged', 'in_progress', 'fixed', 'verified', 'wont_fix'];
export const STATUS_LABEL = { open: 'Open', triaged: 'Triaged', in_progress: 'In progress', fixed: 'Fixed', verified: 'Verified', wont_fix: "Won't fix" };
export const STATUS_TONE = { open: 'warning', triaged: 'info', in_progress: 'primary', fixed: 'success', verified: 'success', wont_fix: 'neutral' };
export const LEVEL_TONE = { low: 'neutral', medium: 'info', high: 'warning', critical: 'danger' };
export const levelLabel = (v) => (v ? v.charAt(0).toUpperCase() + v.slice(1) : '');

const RESOLVED = new Set(['fixed', 'verified', 'wont_fix']);

/** The form, section by section. */
export const ISSUE_FORM = [
  { title: 'What happened', fields: [
    { key: 'title', label: 'Title', placeholder: 'Short summary of the problem', required: true },
    { key: 'issueType', label: 'Type', options: ISSUE_TYPES },
    { key: 'description', label: 'Description', placeholder: 'What is broken or slow?', area: true },
    { key: 'reportedBy', label: 'Reported by' },
    { key: 'dateReported', label: 'Date reported', date: true },
  ] },
  { title: 'Context', fields: [
    { key: 'relatedObject', label: 'Related object' },
    { key: 'relatedProject', label: 'Related project' },
    { key: 'relatedWorkflow', label: 'Related workflow' },
    { key: 'projectId', label: 'Kanban project ID', placeholder: 'Optional link to a project' },
  ] },
  { title: 'Impact', fields: [
    { key: 'frequency', label: 'Frequency', placeholder: 'e.g. daily, every run' },
    { key: 'timeWasted', label: 'Time wasted', placeholder: 'e.g. 30 min a day' },
    { key: 'businessImpact', label: 'Business impact', area: true },
    { key: 'severity', label: 'Severity', levels: true },
    { key: 'priority', label: 'Priority', levels: true },
  ] },
  { title: 'Diagnosis', fields: [
    { key: 'temporaryWorkaround', label: 'Temporary workaround', area: true },
    { key: 'rootCause', label: 'Root cause', area: true },
    { key: 'assignedOwner', label: 'Assigned owner' },
    { key: 'status', label: 'Status', options: STATUSES, labels: STATUS_LABEL },
  ] },
  { title: 'Resolution', fields: [
    { key: 'proposedFix', label: 'Proposed fix', area: true },
    { key: 'targetFixDate', label: 'Target fix date', date: true },
    { key: 'dateFixed', label: 'Date fixed', date: true },
    { key: 'testedBy', label: 'Tested by' },
    { key: 'resolutionNotes', label: 'Resolution notes', area: true },
  ] },
  { title: 'Flags', fields: [
    { key: 'recurring', label: 'Keeps coming back', flag: true },
    { key: 'automationCandidate', label: 'Could be automated', flag: true },
    { key: 'ceoInputRequired', label: 'Needs CEO input', flag: true },
  ] },
];

export function newIssueDraft(now = new Date()) {
  return {
    issueType: 'Bug', severity: 'medium', priority: 'medium', status: 'open',
    dateReported: now.toISOString().slice(0, 10),
    recurring: false, automationCandidate: false, ceoInputRequired: false,
  };
}

export const listParams = ({ query, status, severity }) => ({
  query: query?.trim() || undefined,
  status: status || undefined,
  severity: severity || undefined,
});

export function issueProblem(draft) {
  if (!String(draft?.title || '').trim()) return 'Give the issue a title.';
  for (const k of ['dateReported', 'targetFixDate', 'dateFixed']) {
    if (draft[k] && !/^\d{4}-\d{2}-\d{2}$/.test(draft[k])) return 'Write dates as YYYY-MM-DD.';
  }
  return null;
}

export function saveIssueCall(draft, editingId) {
  if (!editingId) return { method: 'issues.create', params: { ...draft } };
  const { attachments: _a, ...payload } = draft;
  return { method: 'issues.update', params: { ...payload, id: editingId } };
}

export const attachCall = (issueId, up) => ({
  method: 'issues.attach',
  params: { issueId, name: up.name, content: up.base64, mimeType: up.mimeType },
});

export function issueStats(issues) {
  const open = issues.filter((i) => !RESOLVED.has(i.status));
  return {
    active: open.length,
    critical: open.filter((i) => i.severity === 'critical').length,
    resolved: issues.length - open.length,
    ceo: open.filter((i) => i.ceoInputRequired).length,
  };
}
