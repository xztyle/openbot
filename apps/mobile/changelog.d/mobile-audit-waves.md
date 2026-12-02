### Fixed

- Stop the message composer from overflowing on long lines and keep typing smooth while streaming replies. Before, long messages could clip the input box and slow down scrolling.
- Allow owners to open and decide large approval requests instead of locking them out with a size limit error. Before, approvals over the threshold could not be answered on mobile.
- Show native back buttons on every Business screen so you can return cleanly to the previous page. Before, several `/business/*` screens had no back action.
- Deliver push notifications, deep links, and Share Extension items directly to the matching server, chat, or approval. Before, links and shared items could open the wrong screen or drop context.
- Keep Vault secrets protected with stronger confirmation, copy-clear, and lock handling. Before, sensitive Vault screens left values exposed too long.
- Improve dark-theme text and icon contrast, add keyboard avoidance and Android top safe-area insets to modal sheets, and hide admin-only history and backup-model controls from non-admin members. Before, modal inputs could sit behind the keyboard or status bar, some white icons on bright fills had low contrast, and backup models did not enforce availability or the eight-model limit.
- Hide technical error codes behind a collapsed "Technical details" toggle by default. Before, raw error codes appeared inline on connection and join errors.

### Added

- Preview artifacts inside the app, including images, documents, and web outputs, without leaving the Artifacts view.
- Edit Trust, Guardrails, Loops, Playbooks, Workflows, and Portfolio settings directly from mobile instead of view-only cards.
- Connect MCP apps with browser OAuth sign-in and manage custom AI providers from server settings.
- Show date and unread dividers in chat, fold long agent work blocks, and search reactions in the emoji picker.
- Set per-agent notification update levels (Everything, Important only, or Digest) directly in Notifications settings.
