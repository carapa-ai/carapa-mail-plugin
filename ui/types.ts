import type { ProjectSettings } from '../../../ui/src/plugin-host';

/** The core settings plus the keys this plugin owns (`projectSettings` in server/index.ts). */
export type MailProjectSettings = ProjectSettings & {
  carapaMailToken?: string; // write-only: set a new carapa-mail MCP token; never returned by the API
  carapaMailTokenSet?: boolean; // read-only: true when a carapa-mail token is currently configured
  carapaMailEnabled?: boolean; // toggle carapa-mail MCP injection for this project
};

interface MailCapabilities {
  read: boolean;
  send: boolean;
  organize: boolean;
}
export interface MailAccount {
  id: string;
  email: string;
  capabilities: MailCapabilities;
}
export interface MailFolder {
  name: string;
  path: string;
  total: number;
  unseen: number;
  specialUse?: string;
}
interface MailMessage {
  uid: number;
  from: string;
  to: string;
  subject: string;
  date: string;
  seen: boolean;
  /** undefined: CarapaMail did not report the flag; false: not starred. */
  flagged?: boolean;
  attachmentCount: number;
}
export interface MailMessageDetail extends MailMessage {
  cc: string;
  bodyText: string;
  replyTo: string;
  messageId: string;
  references: string[];
  attachments: { name: string; type: string; size: number }[];
}
export interface MailPage {
  items: MailMessage[];
  total: number;
  page: number;
  totalPages: number;
  hasMore: boolean;
}
export interface MailDraft {
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string[];
}
