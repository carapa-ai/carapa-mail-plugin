import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseOption } from '@/test-utils/select';
import {
  WorkspaceViewHostContext,
  snapshotWorkspaceViewContext,
} from '@/lib/workspace-view-context';
import { MailTab, mailBodySegments } from './mail-tab';
import { mailRequest } from './api';
import { canViewProjectMail, useMailState } from './mail-state';
import type { Project } from '../../../ui/src/plugin-host';
import type { MailProjectSettings } from './types';

vi.mock('../../../ui/src/plugin-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../ui/src/plugin-host')>()),
  useAuthUser: () => ({ id: 'user', role: 'user' }),
  useAppConfig: () => ({
    data: { enableKanban: true, enableChat: true, enableObjectives: true },
  }),
  useProjects: () => ({
    data: [
      {
        id: 'project-a',
        name: 'Project A',
        folder: 'project-a',
        accessLevel: 'owner',
        userId: 'user',
      },
      {
        id: 'project-b',
        name: 'Project B',
        folder: 'project-b',
        accessLevel: 'editor',
      },
      {
        id: 'project-c',
        name: 'Project C',
        folder: 'project-c',
        accessLevel: 'viewer',
      },
      {
        id: 'project-d',
        name: 'Project D',
        folder: 'project-d',
        accessLevel: 'editor',
        settings: { enabledModes: ['kanban'] },
      },
      {
        id: 'main-other',
        name: 'Other main',
        folder: 'main-other',
        isMain: true,
        userId: 'someone-else',
        accessLevel: null,
      },
    ] as Project[],
  }),
}));
vi.mock('./api', () => ({
  mailRequest: vi.fn(),
  mailResponse: vi.fn(),
}));
const request = vi.mocked(mailRequest);
const details = {
  uid: 7,
  from: 'Sender <sender@example.com>',
  to: 'a@example.com',
  subject: 'Project update',
  date: '2026-09-14T10:00:00Z',
  seen: false,
  attachmentCount: 1,
  cc: '',
  bodyText: '<img src=x onerror=alert(1)>\nMessage text',
  replyTo: 'reply@example.com',
  messageId: '<parent@example.com>',
  references: ['<root@example.com>'],
  attachments: [{ name: 'document.txt', size: 20, type: 'text/plain' }],
};
let editable = true;
let trashKnown = true;
let seen = false;
let moved = false;
let failSend = false;
let failForward = false;
let flaggedField: boolean | undefined = false;
let caches: QueryClient[] = [];
function mount(projectId = 'project-a', active = true, configured = true) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  caches.push(cache);
  const tree = (project = projectId, visible = active) => (
    <QueryClientProvider client={cache}>
      <MailTab projectId={project} active={visible} configured={configured} />
    </QueryClientProvider>
  );
  const result = render(tree());
  return {
    ...result,
    cache,
    rerenderTab: (project: string, visible: boolean) =>
      result.rerender(tree(project, visible)),
  };
}
beforeEach(() => {
  editable = true;
  trashKnown = true;
  seen = false;
  moved = false;
  failSend = false;
  failForward = false;
  flaggedField = false;
  useMailState.setState({ accounts: {}, navigation: {} });
  request.mockReset();
  request.mockImplementation(async (project, operation, params, body) => {
    if (operation === 'accounts')
      return {
        accounts: ['a', 'b'].map((id) => ({
          id,
          email: `${id}@example.com`,
          capabilities: { read: true, send: editable, organize: editable },
        })),
      };
    if (operation === 'folders')
      return [
        { name: 'Inbox', path: 'INBOX', total: 21, unseen: seen ? 0 : 1 },
        {
          name: 'Trash',
          path: 'Trash',
          total: 0,
          unseen: 0,
          ...(trashKnown ? { specialUse: '\\Trash' } : {}),
        },
      ];
    if (operation === 'messages')
      return {
        items: moved
          ? []
          : [
              {
                ...details,
                subject: params?.query
                  ? `Search: ${params.query}`
                  : `${project} message`,
                seen,
                ...(flaggedField === undefined ? {} : { flagged: flaggedField }),
              },
            ],
        total: 21,
        page: Number(params?.page || 1),
        totalPages: 2,
        hasMore: params?.page !== 2,
      };
    if (operation === 'messages/7')
      return {
        ...details,
        seen,
        ...(flaggedField === undefined ? {} : { flagged: flaggedField }),
      };
    if (operation === 'read-state') {
      seen = (body as any).seen;
      return { updated: 1 };
    }
    if (operation === 'flag-state') {
      flaggedField = (body as any).flagged;
      return { updated: 1, flagged: flaggedField };
    }
    if (operation === 'move') {
      moved = true;
      return { moved: 1 };
    }
    if (operation === 'send') {
      if (failSend) throw new Error('Connection timed out');
      return { sent: true, messageId: '<sent@example.com>' };
    }
    if (operation === 'forward') {
      if (failForward)
        throw new Error('Attachment "document.txt": Could not download attachment');
      return {
        conversationId: 'conv-9',
        targetProject: (body as any).targetProject,
      };
    }
    throw new Error(`Unexpected ${operation}`);
  });
});
afterEach(() => {
  cleanup();
  for (const cache of caches) cache.clear();
  caches = [];
});

describe('mailBodySegments', () => {
  it('parses bracketed, bare, and markdown links while preserving text', () => {
    const segments = mailBodySegments(
      'A [https://ex.com/x] B https://ex.com/y [C](https://ex.com/z)',
    );
    expect(segments.filter((s) => s.type === 'link')).toEqual([
      { type: 'link', url: 'https://ex.com/x' },
      { type: 'link', url: 'https://ex.com/y' },
      { type: 'link', url: 'https://ex.com/z', label: 'C' },
    ]);
    expect(
      segments
        .filter((s) => s.type === 'text')
        .map((s) => (s as any).text)
        .join(''),
    ).toBe('A  B  ');
  });
});

describe('Mail tab', () => {
  it('reads as text, replies with threading, and retains a failed draft across remounts and accounts', async () => {
    const view = mount();
    fireEvent.click(await screen.findByText('project-a message'));
    expect(
      await screen.findByText('<img src=x onerror=alert(1)> Message text', {
        exact: false,
      }),
    ).toBeTruthy();
    expect(
      view.container.querySelector('[data-ui="mail-message-body"] img'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe(
      'reply@example.com',
    );
    expect(
      (screen.getByLabelText('Message') as HTMLTextAreaElement).value,
    ).toContain('> Message text');
    failSend = true;
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('alert');
    const sends = request.mock.calls.filter((c) => c[1] === 'send');
    expect(sends).toHaveLength(1);
    expect(sends[0][3]).toMatchObject({
      account: 'a',
      inReplyTo: '<parent@example.com>',
      references: ['<root@example.com>', '<parent@example.com>'],
    });
    view.unmount();
    mount();
    await screen.findByLabelText('To');
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe(
      'reply@example.com',
    );
    await chooseOption(screen.getByLabelText('Mail account'), 'b@example.com');
    await screen.findByText('project-a message');
    expect(screen.queryByLabelText('To')).toBeNull();
    await chooseOption(screen.getByLabelText('Mail account'), 'a@example.com');
    await screen.findByLabelText('To');
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Keep draft' }));
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe(
      'reply@example.com',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      [...dialog.querySelectorAll('button')].find(
        (b) => b.textContent === 'Discard draft',
      )!,
    );
    await waitFor(() => expect(screen.queryByLabelText('To')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Resume draft' })).toBeNull();
  });

  it('warns before unload only while an unsent draft has content', async () => {
    mount();
    await screen.findByText('project-a message');
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    await screen.findByLabelText('To');
    expect(unload()).toBe(false);
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'unsent text' },
    });
    expect(unload()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      [...dialog.querySelectorAll('button')].find(
        (b) => b.textContent === 'Discard draft',
      )!,
    );
    await waitFor(() => expect(screen.queryByLabelText('To')).toBeNull());
    expect(unload()).toBe(false);
  });

  it('keeps viewers read-only, supports submitted search and pagination, and pauses while hidden', async () => {
    editable = false;
    const view = mount();
    await screen.findByText('project-a message');
    fireEvent.change(screen.getByLabelText('Search mail'), {
      target: { value: 'budget' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Search: budget');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          (c) =>
            c[1] === 'messages' && c[2]?.page === 2 && c[2]?.query === 'budget',
        ),
      ).toBe(true),
    );
    fireEvent.click(await screen.findByText('Search: budget'));
    await screen.findByText('Project update');
    expect(screen.queryByRole('button', { name: 'Compose' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark unread' })).toBeNull();
    expect(request.mock.calls.some((c) => c[1] === 'read-state')).toBe(false);
    view.rerenderTab('project-a', false);
    request.mockClear();
    await view.cache.invalidateQueries({ queryKey: ['mail'] });
    expect(request).not.toHaveBeenCalled();
  });

  it('publishes the mail view as chat context while active, and nothing while inactive', async () => {
    const cache = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    caches.push(cache);
    const tree = (visible: boolean) => (
      <QueryClientProvider client={cache}>
        <WorkspaceViewHostContext.Provider
          value={{ plugin: 'mail', conversationId: 'conv-1' }}
        >
          <MailTab projectId="project-a" active={visible} configured={true} />
        </WorkspaceViewHostContext.Provider>
      </QueryClientProvider>
    );
    const view = render(tree(true));
    // Open the message: the view is INBOX with message 7 open (and selected).
    fireEvent.click(await screen.findByText('project-a message'));
    await screen.findByText('Project update');
    const context = snapshotWorkspaceViewContext('conv-1');
    expect(context).toEqual({
      plugin: 'mail',
      fields: {
        account: 'a',
        folder: 'INBOX',
        page: 1,
        openUid: 7,
        selectedUids: [7],
        selectedCount: 1,
        composing: false,
      },
    });
    // Identifiers only: no subject, sender, body or attachment names.
    const serialized = JSON.stringify(context);
    expect(serialized).not.toContain('Project update');
    expect(serialized).not.toContain('sender@example.com');
    expect(serialized).not.toContain('Message text');
    expect(serialized).not.toContain('document.txt');
    // Another conversation does not get the context.
    expect(snapshotWorkspaceViewContext('other-conv')).toBeUndefined();
    // An inactive tab publishes nothing.
    view.rerender(tree(false));
    expect(snapshotWorkspaceViewContext('conv-1')).toBeUndefined();
  });

  it('publishes nothing while a mailbox query is failing', async () => {
    const base = request.getMockImplementation();
    request.mockImplementation(async (project, operation, params, body) => {
      if (operation === 'messages') throw new Error('list failed');
      return base!(project, operation, params, body);
    });
    const cache = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    caches.push(cache);
    render(
      <QueryClientProvider client={cache}>
        <WorkspaceViewHostContext.Provider
          value={{ plugin: 'mail', conversationId: 'conv-1' }}
        >
          <MailTab projectId="project-a" active={true} configured={true} />
        </WorkspaceViewHostContext.Provider>
      </QueryClientProvider>,
    );
    // The tab shows the error instead of the message list, so no view context.
    await screen.findByRole('alert');
    await waitFor(() =>
      expect(snapshotWorkspaceViewContext('conv-1')).toBeUndefined(),
    );
  });

  it('publishes the applied search, omitting one longer than the context string bound', async () => {
    const cache = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    caches.push(cache);
    render(
      <QueryClientProvider client={cache}>
        <WorkspaceViewHostContext.Provider
          value={{ plugin: 'mail', conversationId: 'conv-1' }}
        >
          <MailTab projectId="project-a" active={true} configured={true} />
        </WorkspaceViewHostContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByText('project-a message');
    fireEvent.change(screen.getByLabelText('Search mail'), {
      target: { value: 'budget' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Search: budget');
    expect(snapshotWorkspaceViewContext('conv-1')?.fields).toMatchObject({
      folder: 'INBOX',
      search: 'budget',
    });
    // Mail search accepts up to 1000 chars but the context string bound is
    // 256: a longer query is omitted (never truncated), so sending a chat
    // message still succeeds.
    const longQuery = 'q'.repeat(257);
    fireEvent.change(screen.getByLabelText('Search mail'), {
      target: { value: longQuery },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText(`Search: ${longQuery}`);
    const fields = snapshotWorkspaceViewContext('conv-1')?.fields;
    expect(fields).toMatchObject({ folder: 'INBOX', page: 1 });
    expect(fields).not.toHaveProperty('search');
  });

  it('marks read once, allows marking unread, and uses move rather than deletion for Trash', async () => {
    mount();
    fireEvent.click(await screen.findByText('project-a message'));
    await waitFor(() =>
      expect(request.mock.calls.some((c) => c[1] === 'read-state')).toBe(true),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Mark unread' })
          .hasAttribute('disabled'),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mark unread' }));
    await waitFor(() =>
      expect(
        request.mock.calls.filter((c) => c[1] === 'read-state'),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Move to Trash' })
          .hasAttribute('disabled'),
      ).toBe(false),
    );
    expect(seen).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    await screen.findByText('This folder is empty.');
    const mutations = request.mock.calls.filter((c) => c[3] !== undefined);
    expect(mutations.map((c) => c[1])).toEqual([
      'read-state',
      'read-state',
      'move',
    ]);
    expect(mutations.at(-1)?.[3]).toEqual({
      account: 'a',
      folder: 'INBOX',
      uids: [7],
      destination: 'Trash',
    });
  });

  it('supports bulk selection and explicitly choosing a Trash destination when metadata is missing', async () => {
    trashKnown = false;
    mount();
    await screen.findByText('project-a message');
    fireEvent.click(screen.getByLabelText('Select all messages on this page'));
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    await screen.findByRole('dialog');
    expect(request.mock.calls.some((c) => c[1] === 'move')).toBe(false);
    const original = request.getMockImplementation()!;
    request.mockImplementation((...args) =>
      args[1] === 'move'
        ? Promise.reject(new Error('Move failed on server'))
        : original(...args),
    );
    await chooseOption(screen.getByLabelText('Destination folder'), 'Trash');
    fireEvent.click(screen.getByRole('button', { name: 'Move messages' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Move failed on server');
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Move failed on server',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).queryByRole('alert')).toBeNull();
    request.mockImplementation(original);
    await chooseOption(screen.getByLabelText('Destination folder'), 'Trash');
    fireEvent.click(screen.getByRole('button', { name: 'Move messages' }));
    await screen.findByText('This folder is empty.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not expose one project’s late response in another project or duplicate a pending send', async () => {
    const view = mount();
    await screen.findByText('project-a message');
    const original = request.getMockImplementation()!;
    let resolveDetail!: (value: any) => void;
    request.mockImplementation((...args) =>
      args[0] === 'project-a' && args[1] === 'messages/7'
        ? new Promise((resolve) => {
            resolveDetail = resolve;
          })
        : original(...args),
    );
    fireEvent.click(screen.getByText('project-a message'));
    await waitFor(() => expect(resolveDetail).toBeDefined());
    view.rerenderTab('project-b', true);
    await screen.findByText('project-b message');
    resolveDetail(details);
    await waitFor(() =>
      expect(screen.queryByText('Project update')).toBeNull(),
    );
    let resolveSend!: (value: any) => void;
    request.mockImplementation((...args) =>
      args[1] === 'send'
        ? new Promise((resolve) => {
            resolveSend = resolve;
          })
        : original(...args),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    fireEvent.change(screen.getByLabelText('To'), {
      target: { value: 'to@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(resolveSend).toBeDefined());
    view.unmount();
    mount('project-b');
    const send = await screen.findByRole('button', {
      name: 'Send',
    });
    expect(send.hasAttribute('disabled')).toBe(true);
    fireEvent.click(send);
    expect(request.mock.calls.filter((c) => c[1] === 'send')).toHaveLength(1);
    resolveSend({ sent: true });
    await waitFor(() => expect(screen.queryByLabelText('To')).toBeNull());
  });

  it('stars one message from its row without opening it or changing the selection', async () => {
    mount();
    const row = (await screen.findByText('project-a message')).closest(
      '[data-ui="mail-message-row"]',
    ) as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Star' }));
    await waitFor(() =>
      expect(request.mock.calls.some((c) => c[1] === 'flag-state')).toBe(true),
    );
    const starCall = request.mock.calls.find((c) => c[1] === 'flag-state')!;
    expect(starCall[3]).toEqual({
      account: 'a',
      folder: 'INBOX',
      uids: [7],
      flagged: true,
    });
    // The star neither opened the message nor touched the selection.
    expect(request.mock.calls.some((c) => c[1] === 'messages/7')).toBe(false);
    expect(
      useMailState.getState().navigation['["user","project-a","a"]'],
    ).toMatchObject({ uid: null, selected: [] });
  });

  it('filters to starred only, resetting page and selection, and combines with search', async () => {
    mount();
    await screen.findByText('project-a message');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(
        request.mock.calls.some((c) => c[1] === 'messages' && c[2]?.page === 2),
      ).toBe(true),
    );
    fireEvent.click(
      await screen.findByLabelText('Select all messages on this page'),
    );
    const toggle = screen.getByRole('button', { name: 'Starred only' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          (c) =>
            c[1] === 'messages' && c[2]?.flagged === 'true' && c[2]?.page === 1,
        ),
      ).toBe(true),
    );
    expect(
      useMailState.getState().navigation['["user","project-a","a"]'],
    ).toMatchObject({ starred: true, page: 1, selected: [] });
    expect(
      screen.getByRole('button', { name: 'Starred only' }).getAttribute('aria-pressed'),
    ).toBe('true');
    // The filter works together with an applied search.
    fireEvent.change(screen.getByLabelText('Search mail'), {
      target: { value: 'budget' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          (c) =>
            c[1] === 'messages' &&
            c[2]?.query === 'budget' &&
            c[2]?.flagged === 'true',
        ),
      ).toBe(true),
    );
  });

  it('hides stars and the starred filter while CarapaMail reports no flagged field', async () => {
    flaggedField = undefined;
    mount();
    await screen.findByText('project-a message');
    expect(screen.queryByRole('button', { name: 'Star' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unstar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Starred only' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Starred' })).toBeNull();
    // The open message shows no star either.
    fireEvent.click(screen.getByText('project-a message'));
    await screen.findByText('Project update');
    expect(screen.queryByRole('button', { name: 'Star' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unstar' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Starred' })).toBeNull();
  });

  it('shows a viewer a static star on a starred message, without a toggle', async () => {
    editable = false;
    flaggedField = true;
    mount();
    await screen.findByText('project-a message');
    expect(screen.getByRole('img', { name: 'Starred' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Star' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unstar' })).toBeNull();
    // The starred-only filter is a read operation, so viewers get it too.
    expect(screen.getByRole('button', { name: 'Starred only' })).toBeTruthy();
  });

  it('sends the open mail with its attachments to another project and links the new chat', async () => {
    const view = mount();
    fireEvent.click(await screen.findByText('project-a message'));
    await screen.findByText('Project update');
    fireEvent.click(screen.getByRole('button', { name: 'Send to project' }));
    const dialog = await screen.findByRole('dialog');
    // The attachment is listed and checked by default.
    const attachment = within(dialog).getByRole('checkbox', {
      name: 'Forward attachment document.txt',
    });
    expect(attachment.getAttribute('aria-checked')).toBe('true');
    // The current project, viewer-only projects, projects without an
    // available chat mode and another user's main are not offered as targets.
    const target = within(dialog).getByLabelText('Target project');
    fireEvent.keyDown(target, { key: 'Enter' });
    const optionLabels = (await screen.findAllByRole('option')).map((o) =>
      (o.textContent ?? '').trim(),
    );
    expect(optionLabels).toContain('Project B');
    expect(optionLabels).not.toContain('Project A');
    expect(optionLabels).not.toContain('Project C');
    expect(optionLabels).not.toContain('Project D');
    expect(optionLabels).not.toContain('Other main');
    fireEvent.click(await screen.findByRole('option', { name: 'Project B' }));
    fireEvent.change(
      within(dialog).getByLabelText('Note for the agent (optional)'),
      { target: { value: 'Triage this' } },
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Send to project' }),
    );
    await waitFor(() =>
      expect(request.mock.calls.some((c) => c[1] === 'forward')).toBe(true),
    );
    const forward = request.mock.calls.find((c) => c[1] === 'forward')!;
    expect(forward[0]).toBe('project-a');
    expect(forward[3]).toEqual({
      account: 'a',
      folder: 'INBOX',
      uid: 7,
      targetProject: 'project-b',
      attachments: ['document.txt'],
      note: 'Triage this',
    });
    // Success: the dialog closes and the tab shows a confirmation whose
    // Open chat link points at the new conversation of the target project.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirmation = view.container.querySelector(
      '[data-ui="mail-forward-result"]',
    ) as HTMLElement;
    expect(confirmation).toBeTruthy();
    expect(confirmation.textContent).toContain('Sent to project-b.');
    const link = within(confirmation).getByRole('link', { name: 'Open chat' });
    expect(link.getAttribute('href')).toBe(
      '/chat/project-b?conversationId=conv-9',
    );
  });

  it('keeps the forward dialog open and shows the server message on failure', async () => {
    failForward = true;
    mount();
    fireEvent.click(await screen.findByText('project-a message'));
    await screen.findByText('Project update');
    fireEvent.click(screen.getByRole('button', { name: 'Send to project' }));
    const dialog = await screen.findByRole('dialog');
    await chooseOption(within(dialog).getByLabelText('Target project'), 'Project B');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Send to project' }),
    );
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(
      'Attachment "document.txt": Could not download attachment',
    );
    // The dialog stays open so the submission can be retried or cancelled.
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open chat' })).toBeNull();
  });

  it('shows missing-token setup without querying mail and restricts tab visibility to project members', () => {    mount('project-a', true, false);
    expect(screen.getByText(/Add a CarapaMail token/)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    const project = {
      settings: { carapaMailEnabled: true } as MailProjectSettings,
      accessLevel: 'viewer',
      userId: 'owner',
    } as Project;
    expect(canViewProjectMail(project, { id: 'user', role: 'user' })).toBe(
      true,
    );
    expect(
      canViewProjectMail(
        { ...project, accessLevel: null },
        { id: 'user', role: 'user' },
      ),
    ).toBe(false);
    expect(
      canViewProjectMail(
        { ...project, isMain: true },
        { id: 'admin', role: 'admin' },
      ),
    ).toBe(false);
    expect(
      canViewProjectMail(
        {
          ...project,
          settings: { carapaMailEnabled: false } as MailProjectSettings,
        },
        { id: 'user', role: 'user' },
      ),
    ).toBe(false);
  });
});
