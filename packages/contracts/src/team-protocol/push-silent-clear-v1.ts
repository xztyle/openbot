// Frozen optional push-silent-clear-v1 wire contract.
//
// What it grants, recorded here because freezing it makes it permanent: a phone that advertises
// this capability accepts silent background push notifications (`kind: "resolved"`, `requestId`,
// `silent: true`) when a Needs you attention item leaves the host's list. The phone opens the seal
// and cancels matching local reminders and notifications without showing an alert. A host sends
// silent clears only to sessions that advertise this capability. Widening any of it needs a second
// capability string.

export const PUSH_SILENT_CLEAR_CAPABILITY = "push-silent-clear-v1";
