import { useSyncExternalStore } from 'react';
import type { PluginUser, Project } from '../../../ui/src/plugin-host';
import type {
  MailDraft,
  MailMessageDetail,
  MailProjectSettings,
} from './types';

export interface MailNavigation {
  folder: string;
  page: number;
  query: string;
  search: string;
  starred: boolean;
  uid: number | null;
  selected: number[];
  composing: boolean;
  draft: MailDraft | null;
  pending: boolean;
  error: string;
}
export const emptyMailNavigation: MailNavigation = {
  folder: 'INBOX',
  page: 1,
  query: '',
  search: '',
  starred: false,
  uid: null,
  selected: [],
  composing: false,
  draft: null,
  pending: false,
  error: '',
};
interface MailStateValue {
  accounts: Record<string, string>;
  navigation: Record<string, MailNavigation>;
  chooseAccount: (key: string, account: string) => void;
  update: (key: string, patch: Partial<MailNavigation>) => void;
}
let mailState: MailStateValue;
const mailListeners = new Set<() => void>();
function setMailState(patch: Partial<MailStateValue>) {
  mailState = { ...mailState, ...patch };
  mailListeners.forEach((listener) => listener());
}
mailState = {
  accounts: {},
  navigation: {},
  chooseAccount: (key, account) =>
    setMailState({ accounts: { ...mailState.accounts, [key]: account } }),
  update: (key, patch) =>
    setMailState({
      navigation: {
        ...mailState.navigation,
        [key]: {
          ...(mailState.navigation[key] || emptyMailNavigation),
          ...patch,
        },
      },
    }),
};
/**
 * Mail state shared by the mounted tabs (a plugin imports no store library,
 * so this is a minimal store with the `getState` / `setState` / selector-hook
 * shape of one).
 */
export const useMailState = Object.assign(
  function useMailState<T>(selector: (state: MailStateValue) => T): T {
    return useSyncExternalStore(
      (listener) => {
        mailListeners.add(listener);
        return () => mailListeners.delete(listener);
      },
      () => selector(mailState),
    );
  },
  { getState: () => mailState, setState: setMailState },
);
export function canViewProjectMail(
  project: Project | undefined,
  user: PluginUser | null,
): boolean {
  const settings: MailProjectSettings | undefined = project?.settings;
  return !!(
    project &&
    settings?.carapaMailEnabled &&
    user &&
    (!project.isMain || project.userId === user.id) &&
    (project.accessLevel || project.userId === user.id || user.role === 'admin')
  );
}
export function replyDraft(message: MailMessageDetail): MailDraft {
  const validId = (value: string) =>
    value.length <= 998 && /^<[^<>\s]+@[^<>\s]+>$/.test(value);
  const inReplyTo = validId(message.messageId) ? message.messageId : undefined;
  const references = [
    ...message.references.filter(validId),
    ...(inReplyTo ? [inReplyTo] : []),
  ];
  return {
    to:
      message.replyTo || message.from.match(/<([^<>]+)>/)?.[1] || message.from,
    subject: /^re:/i.test(message.subject)
      ? message.subject
      : `Re: ${message.subject}`,
    body: `\n\nOn ${message.date}, ${message.from} wrote:\n${message.bodyText
      .split('\n')
      .map((line) => '> ' + line)
      .join('\n')}`,
    inReplyTo,
    references: [...new Set(references)].slice(-100),
  };
}
