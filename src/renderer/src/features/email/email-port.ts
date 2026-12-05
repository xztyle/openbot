import type {
  AttachmentDataInput,
  DraftAttachment,
  EmailAccountInput,
  EmailAccountPatch,
  EmailAccountRef,
  EmailAccountResult,
  EmailApplyResult,
  EmailAttachmentInput,
  EmailChange,
  EmailDetectInput,
  EmailDetectResult,
  EmailDraftInput,
  EmailDraftRef,
  EmailDraftResult,
  EmailEnhanceInput,
  EmailEnhanceResult,
  EmailInlinePicture,
  EmailListInput,
  EmailListPage,
  EmailOverview,
  EmailPictureData,
  EmailPictureResult,
  EmailPictureUpload,
  EmailSaveResult,
  EmailSendInput,
  EmailSendResult,
  EmailSettings,
  EmailSignatureCardInput,
  EmailSignatureCardList,
  EmailSignatureDefault,
  EmailSignatureInput,
  EmailSignatureResult,
  EmailSuggestInput,
  EmailSuggestResult,
  EmailSyncStatus,
  EmailTemplateInput,
  EmailTemplateLibrary,
  EmailTemplateRef,
  EmailTemplateResult,
  EmailThread,
  EmailThreadInput,
} from "@openbot/contracts/ipc";

export type EmailChangeCause = "change" | "templates" | "resync";

export interface EmailFeatures {
  suggest: boolean;
  files: boolean;
  signatureCards: boolean;
  domainRules: boolean;
}

export interface EmailHost {
  settings(): Promise<EmailSettings>;
  setSettings(input: EmailSettings): Promise<EmailSettings>;
  overview(): Promise<EmailOverview>;
  detect(input: EmailDetectInput): Promise<EmailDetectResult>;
  addAccount(input: EmailAccountInput): Promise<EmailAccountResult>;
  updateAccount(input: EmailAccountPatch): Promise<EmailAccountResult>;
  removeAccount(input: EmailAccountRef): Promise<EmailApplyResult>;
  list(input: EmailListInput): Promise<EmailListPage>;
  thread(input: EmailThreadInput): Promise<EmailThread>;
  apply(change: EmailChange): Promise<EmailApplyResult>;
  send(input: EmailSendInput): Promise<EmailSendResult>;
  saveDraft(input: EmailDraftInput): Promise<EmailDraftResult>;
  deleteDraft(input: EmailDraftRef): Promise<EmailSendResult>;
  enhance(input: EmailEnhanceInput): Promise<EmailEnhanceResult>;
  templates(): Promise<EmailTemplateLibrary>;
  saveTemplate(input: EmailTemplateInput): Promise<EmailTemplateResult>;
  removeTemplate(input: EmailTemplateRef): Promise<EmailSaveResult>;
  saveSignature(input: EmailSignatureInput): Promise<EmailSignatureResult>;
  removeSignature(input: EmailTemplateRef): Promise<EmailSaveResult>;
  setDefaultSignature(input: EmailSignatureDefault): Promise<EmailSaveResult>;
  signatureCards(): Promise<EmailSignatureCardList>;
  saveSignatureCard(input: EmailSignatureCardInput): Promise<EmailSignatureResult>;
  addPicture(input: EmailPictureUpload): Promise<EmailPictureResult>;
  picture(input: EmailTemplateRef): Promise<EmailPictureData>;
  suggest(input: EmailSuggestInput): Promise<EmailSuggestResult>;
  saveAttachment(input: EmailAttachmentInput): Promise<boolean>;
  inlinePicture(input: EmailAttachmentInput): Promise<EmailInlinePicture>;
  addFiles(files: readonly File[]): Promise<DraftAttachment[]>;
  discardFiles(ids: readonly string[]): void;
  openUrl(url: string): void;
  onChanged(listener: (cause: EmailChangeCause) => void): () => void;
  onSync(listener: (accounts: EmailSyncStatus[]) => void): () => void;
}

export async function fileData(file: File): Promise<AttachmentDataInput> {
  return { name: file.name, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
}
