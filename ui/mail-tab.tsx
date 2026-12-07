import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Download,
  FieldRow,
  Forward,
  Input,
  Link as LinkIcon,
  Mail,
  Paperclip,
  RefreshCw,
  SearchInput,
  Select,
  SelectItem,
  Send,
  SquarePen,
  Star,
  Textarea,
  WorkspaceToolbar,
  WorkspaceToolbarRow,
  availableProjectModes,
  conversationRoute,
  isNativePlatform,
  openNativeFile,
  saveBlobAsFile,
  uiLocale,
  useActiveConversationId,
  useAppConfig,
  useAuthUser,
  usePluginTranslation,
  useProjects,
  usePublishWorkspaceViewContext,
  useQuery,
  useQueryClient,
  type Project,
  type WorkspaceViewContextFields,
} from '../../../ui/src/plugin-host';
import { mailRequest, mailResponse } from './api';
import { emptyMailNavigation, replyDraft, useMailState } from './mail-state';
import type {
  MailAccount,
  MailDraft,
  MailFolder,
  MailMessageDetail,
  MailPage,
} from './types';

const selectClass = 'min-w-0 max-w-full';
const queryOptions = { retry: false, refetchOnWindowFocus: false } as const;
const blankDraft: MailDraft = { to: '', subject: '', body: '' };

/**
 * A message's star. `flagged` must be a boolean — undefined means the
 * CarapaMail version does not report the flag, and no star renders at all.
 * With `canToggle` (organize permission) it is a Star/Unstar button; viewers
 * only ever see a static star on a starred message.
 */
function MailStar({
  flagged,
  canToggle,
  disabled,
  onToggle,
  t,
}: {
  flagged: boolean;
  canToggle: boolean;
  disabled: boolean;
  onToggle: () => void;
  t: ReturnType<typeof usePluginTranslation>['t'];
}) {
  const icon = (
    <Star
      className={
        flagged ? 'size-4 shrink-0 fill-current text-amber-500' : 'size-4 shrink-0'
      }
    />
  );
  if (!canToggle)
    return flagged ? (
      <span role="img" aria-label={t('mail.starred')}>
        {icon}
      </span>
    ) : null;
  return (
    <button
      type="button"
      aria-label={flagged ? t('mail.unstar') : t('mail.star')}
      aria-pressed={flagged}
      disabled={disabled}
      className="shrink-0 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
      onClick={(e) => {
        // Never let the star open the message or change the selection.
        e.stopPropagation();
        e.preventDefault();
        onToggle();
      }}
    >
      {icon}
    </button>
  );
}

// Matches markdown-style [label](url), bracketed [url], and bare urls.
type MailBodySegment =
  | { type: 'text'; text: string }
  | { type: 'link'; url: string; label?: string };
const MAIL_BODY_LINK_RE =
  /\[([^\]\n]+)\]\((https?:[^)\s]+)\)|\[?(https?:\/\/[^\s\[\]<>"']+)(?:\]?!?)/g;

// Drops trailing punctuation and unbalanced closing parentheses from a bare url.
function trimBareUrl(url: string): string {
  let end = url.length;
  while (end > 0) {
    const last = url[end - 1];
    if (/[.,;:!?]/.test(last)) end--;
    else if (last === ')') {
      const head = url.slice(0, end);
      const opens = head.split('(').length - 1;
      const closes = head.split(')').length - 1;
      if (closes > opens) end--;
      else break;
    } else break;
  }
  return url.slice(0, end);
}

export function mailBodySegments(body: string): MailBodySegment[] {
  const segments: MailBodySegment[] = [];
  let cursor = 0;
  for (const match of body.matchAll(MAIL_BODY_LINK_RE)) {
    const index = match.index ?? 0;
    if (index > cursor)
      segments.push({ type: 'text', text: body.slice(cursor, index) });
    if (match[1])
      segments.push({ type: 'link', url: match[2], label: match[1] });
    else {
      const url = trimBareUrl(match[3]);
      segments.push({ type: 'link', url });
      // Trimmed trailing characters stay in the following text segment.
      cursor =
        url.length < match[3].length
          ? index + match[0].indexOf(match[3]) + url.length
          : index + match[0].length;
      continue;
    }
    cursor = index + match[0].length;
  }
  if (cursor < body.length)
    segments.push({ type: 'text', text: body.slice(cursor) });
  return segments;
}

export function MailTab({
  projectId,
  active,
  configured,
}: {
  projectId: string;
  active: boolean;
  configured: boolean;
}) {
  const { t } = usePluginTranslation('mail');
  const userId = useAuthUser()?.id || '';
  const projectKey = JSON.stringify([userId, projectId]);
  const selectedAccount = useMailState((s) => s.accounts[projectKey]);
  const chooseAccount = useMailState((s) => s.chooseAccount);
  const cache = useQueryClient();
  useEffect(() => {
    if (!active)
      void cache.cancelQueries({ queryKey: ['mail', userId, projectId] });
  }, [active, cache, userId, projectId]);
  const accounts = useQuery({
    ...queryOptions,
    queryKey: ['mail', userId, projectId, 'accounts'],
    enabled: active && configured,
    queryFn: ({ signal }) =>
      mailRequest<{ accounts: MailAccount[] }>(
        projectId,
        'accounts',
        {},
        undefined,
        signal,
      ),
  });
  const account =
    accounts.data?.accounts.find((a) => a.id === selectedAccount) ||
    accounts.data?.accounts[0];
  if (!configured)
    return (
      <p data-ui="mail-setup" className="p-4 text-sm text-muted-foreground">
        {t('mail.setup')}
      </p>
    );
  return (
    <section
      data-ui="project-mail"
      data-project-id={projectId}
      className="flex h-full min-w-0 flex-col"
    >
      {accounts.isError ? (
        <div role="alert" className="p-3 text-sm break-words">
          {accounts.error.message}
          <Button variant="ghost" size="sm" onClick={() => accounts.refetch()}>
            {t('common:retry')}
          </Button>
        </div>
      ) : null}
      {accounts.isPending ? (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          {t('mail.connecting')}
        </p>
      ) : null}
      {accounts.data?.accounts.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">
          {t('mail.noAccounts')}
        </p>
      ) : null}
      {account && !accounts.isError && (
        <>
          <Mailbox
            accountRow={
              <WorkspaceToolbarRow>
                <Mail className="size-4 shrink-0 text-muted-foreground" />
                {accounts.data!.accounts.length > 1 ? (
                  <Select
                    compact
                    aria-label={t('mail.account')}
                    className="min-w-0 flex-1"
                    value={account.id}
                    onValueChange={(nextValue) =>
                      chooseAccount(projectKey, nextValue)
                    }
                  >
                    {accounts.data!.accounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.email}
                      </SelectItem>
                    ))}
                  </Select>
                ) : (
                  <span className="truncate text-xs" title={account.email}>
                    {account.email}
                  </span>
                )}
              </WorkspaceToolbarRow>
            }
            key={JSON.stringify([projectKey, account.id])}
            projectId={projectId}
            userId={userId}
            account={account}
            active={active}
          />
        </>
      )}
    </section>
  );
}

function Mailbox({
  projectId,
  userId,
  account,
  active,
  accountRow,
}: {
  projectId: string;
  userId: string;
  account: MailAccount;
  active: boolean;
  /** The account line, rendered as the first row of the mailbox toolbar. */
  accountRow: ReactNode;
}) {
  const { t } = usePluginTranslation('mail');
  const authUser = useAuthUser();
  const stateKey = JSON.stringify([userId, projectId, account.id]);
  const nav = useMailState(
    (s) => s.navigation[stateKey] || emptyMailNavigation,
  );
  const update = useMailState((s) => s.update);
  const patch = (value: Partial<typeof nav>) => update(stateKey, value);
  const cache = useQueryClient();
  const scope = ['mail', userId, projectId, account.id];
  const [replacement, setReplacement] = useState<{
    draft: MailDraft | null;
  } | null>(null);
  const [moveMode, setMoveMode] = useState<'move' | 'trash' | null>(null);
  const [destination, setDestination] = useState('');
  const [downloading, setDownloading] = useState<string | null>(null);
  const [forward, setForward] = useState<{
    target: string;
    note: string;
    /** One entry per attachment of the open message, all checked by default. */
    checked: boolean[];
    sending: boolean;
    error: string;
  } | null>(null);
  const [forwarded, setForwarded] = useState<{
    conversationId: string;
    targetProject: string;
  } | null>(null);
  const projects = useProjects({ enabled: forward !== null });
  const splitRef = useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = useState(45);
  const clampHeight = (value: number) => Math.min(75, Math.max(25, value));
  const params = { account: account.id, folder: nav.folder };
  const folders = useQuery({
    ...queryOptions,
    queryKey: [...scope, 'folders'],
    enabled: active && account.capabilities.read,
    queryFn: ({ signal }) =>
      mailRequest<MailFolder[]>(
        projectId,
        'folders',
        { account: account.id },
        undefined,
        signal,
      ),
  });
  const messages = useQuery({
    ...queryOptions,
    queryKey: [...scope, 'messages', nav.folder, nav.query, nav.page, nav.starred],
    enabled: active && account.capabilities.read && !nav.composing,
    queryFn: ({ signal }) =>
      mailRequest<MailPage>(
        projectId,
        'messages',
        {
          ...params,
          page: nav.page,
          ...(nav.query ? { query: nav.query } : {}),
          ...(nav.starred ? { flagged: 'true' } : {}),
        },
        undefined,
        signal,
      ),
  });
  // The query key includes folder, query, page and starred, so data always
  // belongs to the current view; a same-key background refetch keeps it rendered.
  const visiblePage = messages.data;
  // An older CarapaMail reports no `flagged` field: stars and the filter then
  // stay hidden instead of showing every mail as unstarred.
  const pageReportsFlagged = !!visiblePage?.items.some(
    (m) => typeof m.flagged === 'boolean',
  );
  const showStarredFilter = nav.starred || pageReportsFlagged;
  const sortedMessages = [...(visiblePage?.items || [])].sort(
    (a, b) =>
      (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0) || b.uid - a.uid,
  );
  const detail = useQuery({
    ...queryOptions,
    queryKey: [...scope, 'detail', nav.folder, nav.uid],
    enabled:
      active && account.capabilities.read && nav.uid !== null && !nav.composing,
    queryFn: ({ signal }) =>
      mailRequest<MailMessageDetail>(
        projectId,
        `messages/${nav.uid}`,
        params,
        undefined,
        signal,
      ),
  });
  const refresh = () => cache.invalidateQueries({ queryKey: scope });
  // Drafts live only in memory: warn before a reload or tab close drops one.
  const draftHasContent = [
    nav.draft?.to,
    nav.draft?.subject,
    nav.draft?.body,
  ].some((value) => value?.trim());
  useEffect(() => {
    if (!draftHasContent) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draftHasContent]);
  useEffect(() => {
    if (!active) void cache.cancelQueries({ queryKey: scope });
  }, [active, cache, stateKey]);
  useEffect(() => {
    if (messages.data && nav.page > messages.data.totalPages)
      patch({ page: Math.max(1, messages.data.totalPages) });
  }, [messages.data, nav.page]);
  async function mutate(
    operation: string,
    body: unknown,
    onSuccess?: () => void,
  ) {
    // This guard survives a route remount while a submission is in flight.
    if (useMailState.getState().navigation[stateKey]?.pending) return;
    patch({ pending: true, error: '' });
    try {
      await mailRequest(projectId, operation, {}, body);
      if (!useMailState.getState().navigation[stateKey]) return;
      onSuccess?.();
      void refresh();
    } catch (error) {
      if (!useMailState.getState().navigation[stateKey]) return;
      patch({
        error: `${error instanceof Error ? error.message : t('mail.requestFailed')}${operation === 'send' ? ` ${t('mail.sendFailedHint')}` : ''}`,
      });
    } finally {
      if (useMailState.getState().navigation[stateKey])
        patch({ pending: false });
    }
  }
  const readAttempt = useRef<string | null>(null);
  useEffect(() => {
    const key = nav.uid === null ? null : `${nav.folder}:${nav.uid}`;
    if (
      key !== readAttempt.current &&
      active &&
      detail.data &&
      detail.isSuccess &&
      !detail.isFetching &&
      !nav.composing &&
      account.capabilities.organize &&
      !nav.pending
    ) {
      readAttempt.current = key;
      if (!detail.data.seen)
        void mutate('read-state', {
          ...params,
          uids: [detail.data.uid],
          seen: true,
        });
    }
    if (key === null) readAttempt.current = null;
  }, [
    active,
    detail.data,
    detail.isSuccess,
    detail.isFetching,
    nav.uid,
    nav.folder,
    nav.composing,
    nav.pending,
    account.capabilities.organize,
  ]);
  const startDraft = (draft: MailDraft) => {
    if (nav.draft) setReplacement({ draft });
    else patch({ draft, composing: true, error: '' });
  };
  const selected = nav.uid === null ? nav.selected : [nav.uid];
  // Publish what the chat agent may treat as the user's current mail view:
  // identifiers only, never message content (the agent reads mail through the
  // carapamail tools).
  const conversationId = useActiveConversationId();
  // A failed folders/messages/detail request shows an error instead of the
  // view, so nothing is published (criterion: loading error → no context).
  const loadingFailed =
    folders.isError || messages.isError || detail.isError;
  const viewFields: WorkspaceViewContextFields = {
    account: account.id,
    folder: nav.folder,
    page: nav.page,
    // The workspace view context bounds strings at 256 chars while mail search
    // accepts up to 1000, so a longer query is omitted rather than truncated
    // (truncation would silently change the identifier and could 400 the
    // whole chat message).
    ...(nav.query && nav.query.length <= 256 ? { search: nav.query } : {}),
    ...(nav.starred ? { starredOnly: true } : {}),
    ...(nav.uid !== null ? { openUid: nav.uid } : {}),
    ...(selected.length > 0
      ? { selectedUids: selected.slice(0, 50), selectedCount: selected.length }
      : {}),
    composing: nav.composing,
  };
  const viewLabel =
    nav.uid !== null
      ? t('mail.viewContext.open', { folder: nav.folder, uid: nav.uid })
      : selected.length > 0
        ? t('mail.viewContext.selected', {
            folder: nav.folder,
            count: selected.length,
          })
        : t('mail.viewContext.folder', { folder: nav.folder });
  usePublishWorkspaceViewContext(
    active && !loadingFailed
      ? { conversationId, label: viewLabel, fields: viewFields }
      : null,
  );
  const trash = folders.data?.find((folder) => folder.specialUse === '\\Trash');
  const inTrash = trash?.path === nav.folder;
  const canAct =
    account.capabilities.organize && selected.length > 0 && !nav.pending;
  function moveTo(folder: string) {
    void mutate(
      'move',
      { ...params, uids: selected, destination: folder },
      () => {
        patch({ uid: null, selected: [] });
        setMoveMode(null);
      },
    );
  }
  async function download(name: string, type: string) {
    setDownloading(name);
    patch({ error: '' });
    try {
      const response = await mailResponse(projectId, 'attachment', {
        ...params,
        uid: nav.uid!,
        filename: name,
      });
      if (isNativePlatform()) {
        await openNativeFile(response, name, type);
      } else {
        saveBlobAsFile(await response.blob(), name);
      }
    } catch (error) {
      patch({
        error:
          error instanceof Error
            ? error.message
            : t('mail.attachmentDownloadFailed'),
      });
    } finally {
      setDownloading(null);
    }
  }
  const error =
    nav.error || (folders.error || messages.error || detail.error)?.message;
  // Projects the user may post in: explicit owner/editor membership, or the
  // admin bypass for any project not owned by another user. The current
  // project is never a target, and neither is a project whose chat mode is
  // unavailable — the Open chat link must open the new conversation.
  const { data: appConfig } = useAppConfig();
  const postableProjects = (projects.data ?? []).filter((p: Project) => {
    if (p.id === projectId) return false;
    if (!availableProjectModes(p, appConfig).includes('chat')) return false;
    if (p.accessLevel === 'owner' || p.accessLevel === 'editor') return true;
    return (
      authUser?.role === 'admin' &&
      !(p.userId && p.userId !== authUser.id)
    );
  });
  function openForwardDialog() {
    if (!detail.data) return;
    setForward({
      target: '',
      note: '',
      checked: detail.data.attachments.map(() => true),
      sending: false,
      error: '',
    });
  }
  async function submitForward() {
    if (!forward || !detail.data || nav.uid === null) return;
    const selected = detail.data.attachments
      .filter((_, i) => forward.checked[i])
      .map((a) => a.name);
    setForward({ ...forward, sending: true, error: '' });
    try {
      const result = await mailRequest<{
        conversationId: string;
        targetProject: string;
      }>(projectId, 'forward', {}, {
        account: account.id,
        folder: nav.folder,
        uid: nav.uid,
        targetProject: forward.target,
        attachments: selected,
        ...(forward.note.trim() ? { note: forward.note.trim() } : {}),
      });
      setForward(null);
      setForwarded(result);
    } catch (forwardError) {
      setForward({
        ...forward,
        sending: false,
        error:
          forwardError instanceof Error
            ? forwardError.message
            : t('mail.requestFailed'),
      });
    }
  }
  return (
    <div
      data-ui="mailbox"
      data-account-id={account.id}
      className="flex min-h-0 min-w-0 flex-1 flex-col text-sm"
    >
      <WorkspaceToolbar data-ui="mail-toolbar" className="pr-2">
        {accountRow}
        <FieldRow compact>
          {(nav.uid !== null || nav.composing) && (
            <Button
              aria-label={t('mail.backToMessages')}
              size="icon-sm"
              variant="ghost"
              onClick={() => patch({ uid: null, composing: false, error: '' })}
            >
              <ArrowLeft />
            </Button>
          )}
          {account.capabilities.read && (
            <Select
              compact
              aria-label={t('mail.folder')}
              className="min-w-0 flex-1"
              value={nav.folder}
              onValueChange={(nextValue) =>
                patch({
                  folder: nextValue,
                  page: 1,
                  uid: null,
                  selected: [],
                  query: '',
                  search: '',
                  starred: false,
                  composing: false,
                  error: '',
                })
              }
            >
              {!folders.data?.some((f) => f.path === nav.folder) && (
                <SelectItem value={nav.folder}>{nav.folder}</SelectItem>
              )}
              {folders.data?.map((f) => (
                <SelectItem key={f.path} value={f.path}>
                  {f.name}
                  {f.unseen ? ` (${f.unseen})` : ''}
                </SelectItem>
              ))}
            </Select>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('mail.refresh')}
            title={t('mail.refresh')}
            disabled={nav.pending}
            onClick={() => {
              patch({ error: '' });
              void refresh();
            }}
          >
            <RefreshCw
              className={
                folders.isFetching ||
                messages.isFetching ||
                detail.isFetching ||
                nav.pending
                  ? 'animate-spin'
                  : ''
              }
            />
          </Button>
          {account.capabilities.send && (
            <Button
              size="sm"
              variant="outline"
              disabled={nav.pending}
              onClick={() => startDraft({ ...blankDraft })}
            >
              <SquarePen />
              {t('mail.composeButton')}
            </Button>
          )}
        </FieldRow>
        {!(nav.composing && nav.draft) && (
          <>
            {account.capabilities.read && (
              <FieldRow
                as="form"
                compact
                onSubmit={(e) => {
                  e.preventDefault();
                  patch({
                    query: nav.search.trim(),
                    uid: null,
                    page: 1,
                    selected: [],
                    error: '',
                  });
                }}
              >
                <SearchInput
                  compact
                  aria-label={t('mail.search.label')}
                  placeholder={t('mail.search.placeholder')}
                  value={nav.search}
                  onChange={(e) => patch({ search: e.target.value })}
                  wrapperClassName="flex-1"
                />
                <Button size="sm" type="submit" variant="outline">
                  {t('workspace:files.search')}
                </Button>
                {showStarredFilter && (
                  <Button
                    size="sm"
                    type="button"
                    variant={nav.starred ? 'secondary' : 'outline'}
                    aria-pressed={nav.starred}
                    onClick={() =>
                      patch({
                        starred: !nav.starred,
                        page: 1,
                        selected: [],
                        error: '',
                      })
                    }
                  >
                    <Star
                      className={nav.starred ? 'fill-current text-amber-500' : ''}
                    />
                    {t('mail.starredOnly')}
                  </Button>
                )}
              </FieldRow>
            )}
            {account.capabilities.organize && (
              <WorkspaceToolbarRow data-ui="mail-actions" className="gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canAct}
                  onClick={() =>
                    void mutate('read-state', {
                      ...params,
                      uids: selected,
                      seen: true,
                    })
                  }
                >
                  {t('mail.markRead')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canAct}
                  onClick={() =>
                    void mutate('read-state', {
                      ...params,
                      uids: selected,
                      seen: false,
                    })
                  }
                >
                  {t('mail.markUnread')}
                </Button>
                {pageReportsFlagged && (
                  <>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canAct}
                      onClick={() =>
                        void mutate('flag-state', {
                          ...params,
                          uids: selected,
                          flagged: true,
                        })
                      }
                    >
                      {t('mail.star')}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canAct}
                      onClick={() =>
                        void mutate('flag-state', {
                          ...params,
                          uids: selected,
                          flagged: false,
                        })
                      }
                    >
                      {t('mail.unstar')}
                    </Button>
                  </>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canAct}
                  onClick={() => {
                    setMoveMode('move');
                    setDestination('');
                  }}
                >
                  {t('workspace:files.move')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canAct || inTrash}
                  onClick={() => {
                    if (trash) moveTo(trash.path);
                    else {
                      setMoveMode('trash');
                      setDestination('');
                    }
                  }}
                >
                  {t('mail.moveToTrash')}
                </Button>
              </WorkspaceToolbarRow>
            )}
          </>
        )}
      </WorkspaceToolbar>
      {nav.draft && !nav.composing && (
        <Button
          className="mb-2 justify-start"
          size="sm"
          variant="secondary"
          onClick={() => patch({ composing: true })}
        >
          {t('mail.resumeDraft')}
        </Button>
      )}
      {error && (nav.uid === null || nav.composing) && (
        <div
          role="alert"
          data-ui="mail-error"
          className="mr-2 mb-2 rounded border border-border/50 p-2 break-words text-destructive"
        >
          {error}
        </div>
      )}
      {nav.composing && nav.draft ? (
        <form
          data-ui="mail-composer"
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto pr-2 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (account.capabilities.send)
              void mutate('send', { account: account.id, ...nav.draft }, () =>
                patch({ draft: null, composing: false, uid: null }),
              );
          }}
        >
          <label className="space-y-1">
            {t('mail.compose.to')}
            <Input
              aria-label={t('mail.compose.to')}
              type="email"
              required
              value={nav.draft.to}
              disabled={nav.pending}
              onChange={(e) =>
                patch({ draft: { ...nav.draft!, to: e.target.value } })
              }
            />
          </label>
          <label className="space-y-1">
            {t('mail.compose.subject')}
            <Input
              aria-label={t('mail.compose.subject')}
              value={nav.draft.subject}
              disabled={nav.pending}
              onChange={(e) =>
                patch({ draft: { ...nav.draft!, subject: e.target.value } })
              }
            />
          </label>
          <label className="flex min-h-40 flex-1 flex-col gap-1">
            {t('mail.compose.message')}
            <Textarea
              aria-label={t('mail.compose.message')}
              className="min-h-40 flex-1 resize-none"
              value={nav.draft.body}
              disabled={nav.pending}
              onChange={(e) =>
                patch({ draft: { ...nav.draft!, body: e.target.value } })
              }
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              type="submit"
              disabled={nav.pending || !account.capabilities.send}
            >
              <Send />
              {t('mail.compose.send')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              disabled={nav.pending}
              onClick={() => setReplacement({ draft: null })}
            >
              {t('mail.discardDraft')}
            </Button>
          </div>
        </form>
      ) : (
        <>
          {!account.capabilities.read ? (
            <p className="p-3 text-muted-foreground">
              {t('mail.receivingDisabled')}
            </p>
          ) : (
            <div
              ref={splitRef}
              data-ui="mail-split-view"
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <div
                data-ui="mail-list-pane"
                className="flex min-h-0 flex-col"
                style={{
                  flex: nav.uid === null ? '1 1 0%' : `0 0 ${listHeight}%`,
                }}
              >
                <div
                  data-ui="mail-message-list"
                  className="min-h-0 flex-1 overflow-auto pr-2"
                >
                  {messages.isFetching && !visiblePage && (
                    <p role="status" className="py-3 text-muted-foreground">
                      {t('mail.list.loading')}
                    </p>
                  )}
                  {visiblePage?.items.length === 0 && (
                    <p className="py-4 text-muted-foreground">
                      {nav.starred
                        ? t('mail.list.noStarred')
                        : nav.query
                          ? t('mail.list.noMatches')
                          : t('mail.list.empty')}
                    </p>
                  )}
                  {!!visiblePage?.items.length &&
                    account.capabilities.organize && (
                      <label className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                        <Checkbox
                          aria-label={t('mail.list.selectAll')}
                          checked={visiblePage.items.every((m) =>
                            nav.selected.includes(m.uid),
                          )}
                          onCheckedChange={(checked) =>
                            patch({
                              uid: null,
                              selected:
                                checked === true
                                  ? visiblePage!.items.map((m) => m.uid)
                                  : [],
                            })
                          }
                        />
                        {t('mail.list.selectPage')}
                        {nav.selected.length
                          ? ` · ${t('workspace:files.selectedCount', { count: nav.selected.length })}`
                          : ''}
                      </label>
                    )}
                  {sortedMessages.map((m) => (
                    <div
                      data-ui="mail-message-row"
                      data-message-id={m.uid}
                      key={m.uid}
                      aria-selected={nav.uid === m.uid}
                      className={`flex items-center gap-2 rounded-md px-2 py-2 transition-colors hover:bg-accent/50 ${nav.uid === m.uid ? 'bg-accent' : ''}`}
                    >
                      {account.capabilities.organize && (
                        <Checkbox
                          aria-label={t('mail.list.selectMessage', {
                            subject: m.subject || t('mail.list.message'),
                          })}
                          checked={nav.selected.includes(m.uid)}
                          onCheckedChange={(checked) =>
                            patch({
                              uid: null,
                              selected:
                                checked === true
                                  ? [...nav.selected, m.uid]
                                  : nav.selected.filter((uid) => uid !== m.uid),
                            })
                          }
                        />
                      )}
                      {typeof m.flagged === 'boolean' && (
                        <MailStar
                          flagged={m.flagged}
                          canToggle={account.capabilities.organize}
                          disabled={nav.pending}
                          t={t}
                          onToggle={() =>
                            void mutate('flag-state', {
                              ...params,
                              uids: [m.uid],
                              flagged: !m.flagged,
                            })
                          }
                        />
                      )}
                      <button
                        aria-pressed={nav.uid === m.uid}
                        className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-left md:grid-cols-[minmax(100px,1fr)_minmax(0,3fr)_auto_auto]"
                        onClick={() =>
                          patch({ uid: m.uid, selected: [], error: '' })
                        }
                      >
                        <span
                          className={`truncate ${!m.seen ? 'font-semibold' : 'text-muted-foreground'}`}
                        >
                          {m.from || t('mail.list.unknownSender')}
                        </span>
                        <span
                          className={`col-span-2 row-start-2 truncate md:col-span-1 md:row-start-auto ${!m.seen ? 'font-medium' : ''}`}
                        >
                          {!m.seen && (
                            <span
                              aria-label={t('mail.list.unread')}
                              className="mr-1 text-primary"
                            >
                              ●
                            </span>
                          )}
                          {m.subject || t('mail.noSubject')}
                        </span>
                        <span className="hidden w-8 items-center gap-1 text-xs text-muted-foreground md:flex">
                          {m.attachmentCount > 0 && (
                            <>
                              <Paperclip className="size-3 shrink-0" />
                              <span>{m.attachmentCount}</span>
                            </>
                          )}
                        </span>
                        <span className="col-start-2 row-start-1 shrink-0 text-xs text-muted-foreground md:col-start-auto md:row-start-auto">
                          {m.date
                            ? new Date(m.date).toLocaleDateString(uiLocale())
                            : ''}
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
                {visiblePage && (
                  <div className="flex items-center justify-between gap-2 border-t border-border/50 py-2 pr-2 text-xs text-muted-foreground">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={nav.page <= 1}
                      onClick={() =>
                        patch({ page: nav.page - 1, selected: [], uid: null })
                      }
                    >
                      {t('mail.list.previous')}
                    </Button>
                    <span>
                      {nav.page} / {visiblePage.totalPages} ·{' '}
                      {visiblePage.total}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!visiblePage.hasMore}
                      onClick={() =>
                        patch({ page: nav.page + 1, selected: [], uid: null })
                      }
                    >
                      {t('mail.list.next')}
                    </Button>
                  </div>
                )}
              </div>
              {nav.uid !== null && (
                <>
                  <div
                    data-ui="mail-reader-divider"
                    role="separator"
                    aria-label={t('mail.resize')}
                    aria-orientation="horizontal"
                    aria-valuemin={25}
                    aria-valuemax={75}
                    aria-valuenow={Math.round(listHeight)}
                    tabIndex={0}
                    className="group flex h-3 shrink-0 touch-none cursor-row-resize items-center justify-center outline-none focus-visible:bg-accent hover:bg-accent/50"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.currentTarget.focus();
                      e.currentTarget.setPointerCapture(e.pointerId);
                    }}
                    onPointerMove={(e) => {
                      if (!e.currentTarget.hasPointerCapture(e.pointerId))
                        return;
                      const bounds = splitRef.current?.getBoundingClientRect();
                      if (bounds?.height)
                        setListHeight(
                          clampHeight(
                            ((e.clientY - bounds.top) / bounds.height) * 100,
                          ),
                        );
                    }}
                    onPointerUp={(e) => {
                      if (e.currentTarget.hasPointerCapture(e.pointerId))
                        e.currentTarget.releasePointerCapture(e.pointerId);
                    }}
                    onKeyDown={(e) => {
                      if (
                        !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)
                      )
                        return;
                      e.preventDefault();
                      setListHeight((value) =>
                        e.key === 'Home'
                          ? 25
                          : e.key === 'End'
                            ? 75
                            : clampHeight(
                                value + (e.key === 'ArrowUp' ? -5 : 5),
                              ),
                      );
                    }}
                  >
                    <span className="h-1 w-10 rounded-full bg-border group-hover:bg-muted-foreground/50" />
                  </div>
                  <div
                    data-ui="mail-message-detail"
                    data-message-id={nav.uid}
                    className="min-h-0 flex-1 overflow-auto py-3 pr-2"
                  >
                    {detail.isFetching && !detail.data && (
                      <p role="status" className="text-muted-foreground">
                        {t('mail.detail.loading')}
                      </p>
                    )}
                    {error && !nav.composing && (
                      <div
                        role="alert"
                        data-ui="mail-error"
                        className="mb-3 rounded border border-border/50 p-2 break-words text-destructive"
                      >
                        {error}
                      </div>
                    )}
                    {detail.data && !detail.isError && (
                      <>
                        <div className="mb-3 flex items-center gap-2">
                          {typeof detail.data.flagged === 'boolean' && (
                            <MailStar
                              flagged={detail.data.flagged}
                              canToggle={account.capabilities.organize}
                              disabled={nav.pending}
                              t={t}
                              onToggle={() =>
                                void mutate('flag-state', {
                                  ...params,
                                  uids: [detail.data!.uid],
                                  flagged: !detail.data!.flagged,
                                })
                              }
                            />
                          )}
                          <h3 className="break-words text-base font-medium">
                            {detail.data.subject || t('mail.noSubject')}
                          </h3>
                        </div>
                        <dl className="space-y-1 break-words text-xs text-muted-foreground">
                          <div>
                            <dt className="inline">{t('mail.detail.from')} </dt>
                            <dd className="inline">{detail.data.from}</dd>
                          </div>
                          <div>
                            <dt className="inline">{t('mail.detail.to')} </dt>
                            <dd className="inline">{detail.data.to}</dd>
                          </div>
                          {detail.data.cc && (
                            <div>
                              <dt className="inline">{t('mail.detail.cc')} </dt>
                              <dd className="inline">{detail.data.cc}</dd>
                            </div>
                          )}
                          <div>
                            <dt className="inline">{t('mail.detail.date')} </dt>
                            <dd className="inline">
                              {detail.data.date
                                ? new Date(detail.data.date).toLocaleString(
                                    uiLocale(),
                                  )
                                : t('mail.detail.unknownDate')}
                            </dd>
                          </div>
                        </dl>
                        {forwarded && (
                          <div
                            role="status"
                            data-ui="mail-forward-result"
                            className="mb-3 flex flex-wrap items-center gap-2 rounded border border-border/50 p-2 text-sm"
                          >
                            <span>
                              {t('mail.forward.sent', {
                                project: forwarded.targetProject,
                              })}
                            </span>
                            <a
                              className="font-medium text-primary underline"
                              href={conversationRoute(
                                forwarded.targetProject,
                                forwarded.conversationId,
                              )}
                            >
                              {t('mail.forward.openChat')}
                            </a>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setForwarded(null)}
                            >
                              {t('mail.forward.dismiss')}
                            </Button>
                          </div>
                        )}
                        <div className="my-3 flex flex-wrap items-center gap-2">
                          {account.capabilities.send && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={nav.pending}
                              onClick={() => startDraft(replyDraft(detail.data))}
                            >
                              {t('mail.detail.reply')}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            data-ui="mail-send-to-project"
                            disabled={nav.pending}
                            onClick={openForwardDialog}
                          >
                            <Forward />
                            {t('mail.detail.sendToProject')}
                          </Button>
                        </div>
                        <div
                          data-ui="mail-message-body"
                          className="my-3 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                        >
                          {detail.data.bodyText
                            ? mailBodySegments(detail.data.bodyText).map(
                                (segment, i) =>
                                  segment.type === 'text' ? (
                                    <Fragment key={i}>{segment.text}</Fragment>
                                  ) : (
                                    <a
                                      key={i}
                                      data-ui={
                                        segment.label
                                          ? 'mail-body-link'
                                          : 'mail-body-link-icon'
                                      }
                                      href={segment.url}
                                      target="_blank"
                                      rel="noreferrer noopener"
                                      title={segment.url}
                                      aria-label={
                                        segment.label ??
                                        t('mail.detail.openLink', {
                                          url: segment.url,
                                        })
                                      }
                                      className="mx-0.5 inline-flex items-center gap-1 rounded bg-primary/10 px-1 py-0.5 align-baseline no-underline hover:bg-primary/20"
                                    >
                                      {segment.label ? (
                                        <span className="text-xs text-primary">
                                          {segment.label}
                                        </span>
                                      ) : (
                                        <LinkIcon className="size-3.5 text-primary" />
                                      )}
                                    </a>
                                  ),
                              )
                            : t('mail.detail.noBody')}
                        </div>
                        {detail.data.attachments.map((a, i) => (
                          <Button
                            data-ui="mail-attachment"
                            key={`${a.name}:${i}`}
                            className="mb-1 h-auto max-w-full justify-start py-2"
                            size="sm"
                            variant="outline"
                            disabled={downloading !== null}
                            onClick={() => void download(a.name, a.type)}
                          >
                            <Download />
                            <span className="min-w-0 whitespace-normal break-all">
                              {a.name} · {Math.ceil(a.size / 1024)} KB
                            </span>
                          </Button>
                        ))}
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
      <Dialog
        open={replacement !== null}
        onOpenChange={(open) => {
          if (!open) setReplacement(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('mail.discardDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('mail.discardDialog.description')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReplacement(null)}>
              {t('mail.discardDialog.keep')}
            </Button>
            <Button
              variant="destructive"
              disabled={nav.pending}
              onClick={() => {
                patch({
                  draft: replacement?.draft ?? null,
                  composing: !!replacement?.draft,
                });
                setReplacement(null);
              }}
            >
              {t('mail.discardDraft')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={forward !== null}
        onOpenChange={(open) => {
          if (!open && !forward?.sending) setForward(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('mail.forward.title')}</DialogTitle>
            <DialogDescription>
              {t('mail.forward.description')}
            </DialogDescription>
          </DialogHeader>
          <Select
            aria-label={t('mail.forward.targetProject')}
            className={selectClass}
            value={forward?.target ?? ''}
            onValueChange={(nextValue) =>
              setForward((f) => (f ? { ...f, target: nextValue } : f))
            }
          >
            <SelectItem value="">{t('mail.forward.chooseProject')}</SelectItem>
            {postableProjects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name || p.id}
              </SelectItem>
            ))}
          </Select>
          <Textarea
            aria-label={t('mail.forward.note')}
            placeholder={t('mail.forward.notePlaceholder')}
            value={forward?.note ?? ''}
            disabled={forward?.sending}
            onChange={(e) =>
              setForward((f) => (f ? { ...f, note: e.target.value } : f))
            }
          />
          {detail.data?.attachments.map((a, i) => (
            <label
              key={`${a.name}:${i}`}
              className="flex items-center gap-2 text-sm"
            >
              <Checkbox
                aria-label={t('mail.forward.attachment', { name: a.name })}
                checked={forward?.checked[i] ?? true}
                disabled={forward?.sending}
                onCheckedChange={(checked) =>
                  setForward((f) =>
                    f
                      ? {
                          ...f,
                          checked: f.checked.map((v, j) =>
                            j === i ? checked === true : v,
                          ),
                        }
                      : f,
                  )
                }
              />
              <span className="min-w-0 break-all">
                {a.name} · {Math.ceil(a.size / 1024)} KB
              </span>
            </label>
          ))}
          {forward?.error && (
            <p
              role="alert"
              data-ui="mail-forward-error"
              className="text-sm break-words text-destructive"
            >
              {forward.error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={forward?.sending}
              onClick={() => setForward(null)}
            >
              {t('common:cancel')}
            </Button>
            <Button
              disabled={
                !forward?.target ||
                forward.sending ||
                postableProjects.length === 0
              }
              onClick={() => void submitForward()}
            >
              {t('mail.forward.submit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={moveMode !== null}
        onOpenChange={(open) => {
          if (!open) {
            setMoveMode(null);
            patch({ error: '' });
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {moveMode === 'trash'
                ? t('mail.moveDialog.trashTitle')
                : t('mail.moveDialog.title')}
            </DialogTitle>
            <DialogDescription>
              {moveMode === 'trash'
                ? t('mail.moveDialog.trashDescription')
                : t('mail.moveDialog.description', { count: selected.length })}
            </DialogDescription>
          </DialogHeader>
          <Select
            aria-label={t('mail.moveDialog.destinationFolder')}
            className={selectClass}
            value={destination}
            onValueChange={(nextValue) => setDestination(nextValue)}
          >
            <SelectItem value="">
              {t('mail.moveDialog.chooseFolder')}
            </SelectItem>
            {folders.data
              ?.filter((f) => f.path !== nav.folder)
              .map((f) => (
                <SelectItem key={f.path} value={f.path}>
                  {f.name}
                </SelectItem>
              ))}
          </Select>
          {moveMode !== null && error && (
            <p
              role="alert"
              data-ui="mail-move-error"
              className="text-sm text-destructive break-words"
            >
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setMoveMode(null);
                patch({ error: '' });
              }}
            >
              {t('common:cancel')}
            </Button>
            <Button
              disabled={!destination || nav.pending}
              onClick={() => moveTo(destination)}
            >
              {t('mail.moveDialog.title')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
