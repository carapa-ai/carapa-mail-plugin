import type { RegisteredGroup } from '../../../src/modules/host/types.js';

export type MailProjectSettings = NonNullable<RegisteredGroup['settings']> & {
  carapaMailEnabled?: boolean;
  carapaMailToken?: string;
};

export function mailSettings(
  group: RegisteredGroup | undefined,
): MailProjectSettings | undefined {
  return group?.settings as MailProjectSettings | undefined;
}

export interface MailCapabilities {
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
export interface MailMessage {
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
