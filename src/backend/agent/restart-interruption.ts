/**
 * The reason on a delivery that a restart of the server cut off: boot recovery writes it for a turn
 * the old process left unfinished, and a turn that ends while the host shuts down gets it too. The
 * resume route (`POST /v1/resume-interrupted`) finds the deliveries to continue by this reason.
 */
export const RESTART_INTERRUPTION_REASON = "OpenBot restarted before this delivery reached a confirmed terminal state.";
