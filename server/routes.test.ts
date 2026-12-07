import { describe, expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { RegisteredGroup } from '../../../src/modules/host/types.js';
import { createMailRouter } from './routes.js';
import { MailHttpError } from './service.js';
import type { MailProjectSettings } from './types.js';

function fixture(
  level: 'viewer' | 'editor' = 'editor',
  options: {
    token?: boolean;
    enabled?: boolean;
    receive?: boolean;
    send?: boolean;
    implicit?: boolean;
    targetModes?: string[];
    attachments?: { name: string; type: string; size: number }[];
  } = {},
) {
  const detailAttachments =
    options.attachments ?? [{ name: 'document.txt', type: 'text/plain', size: 20 }];
  const call = mock(
    async (
      _project: string,
      tool: string,
      _args: any,
      _signal?: AbortSignal,
    ): Promise<any> => {
      if (tool === 'carapamail_list_accounts')
        return [
          {
            id: 'account-a',
            email: 'a@example.com',
            mcp_receive: options.receive !== false,
            mcp_send: options.send !== false,
          },
        ];
      if (tool === 'carapamail_list_folders')
        return [
          { name: 'Inbox', path: 'INBOX', total: 1, unseen: 1 },
          {
            name: 'Trash',
            path: 'Trash',
            specialUse: '\\Trash',
            total: 0,
            unseen: 0,
          },
        ];
      if (tool === 'carapamail_read_email')
        return {
          uid: 7,
          from: 'sender@example.com',
          to: 'a@example.com',
          subject: 'Hello',
          date: '',
          seen: false,
          attachment_count: detailAttachments.length,
          cc: 'cc@example.com',
          body_text: '<script>untrusted</script>',
          attachments: detailAttachments,
          rawHeaders: { secret: 'not exposed' },
          replyTo: 'reply@example.com',
          messageId: '<parent@example.com>',
          references: [],
        };
      if (tool === 'carapamail_download_attachment')
        return { url: 'http://mail/attachment', filename: 'document.txt' };
      if (tool === 'carapamail_search' || tool === 'carapamail_list_emails')
        return { items: [], total: 0, page: 1, totalPages: 1, hasMore: false };
      return {
        sent: true,
        message_id: '<sent@example.com>',
        moved: 1,
        updated: 1,
      };
    },
  );
  const download = mock(async () => Buffer.from('file'));
  const groupA = {
    folder: 'project-a',
    settings: {
      carapaMailEnabled: options.enabled !== false,
      carapaMailToken: options.token === false ? undefined : 'secret-token',
    } as MailProjectSettings,
  } as RegisteredGroup;
  const groupB = {
    folder: 'project-b',
    settings: options.targetModes ? { enabledModes: options.targetModes } : {},
  } as RegisteredGroup;
  // Forward-route seams: the conversation/turn/upload core is mocked, the
  // CarapaMail client and the bounded download stay the fixture's mocks.
  const canPost = mock(async () => true);
  const createConversation = mock(async (input: any) => ({
    conversation: { id: 'conv-1', group_folder: input.target.folder },
    uploads: (input.files ?? []).map((f: any) => ({
      containerPath: `/uploads/${input.target.folder}/${f.name}`,
      browserUrl: `/uploads/${input.target.folder}/${f.name}`,
      originalName: f.name,
      absolutePath: `/data/${input.target.folder}/uploads/${f.name}`,
      storedName: f.name,
    })),
    attachments: (input.files ?? []).map((f: any) => ({
      type: 'document',
      url: `/uploads/${input.target.folder}/${f.name}`,
      mimetype: f.mimetype,
      filename: f.name,
      path: `/data/${input.target.folder}/uploads/${f.name}`,
    })),
  }));
  const startConversationTurn = mock(async (input: any) => ({
    id: 'msg-1',
    content: input.content,
  }));
  const discardUploads = mock(async () => {});
  const deleteConversation = mock(async () => {});
  const router = createMailRouter({
    getGroupByFolder: ((folder: string) =>
      folder === 'project-a'
        ? groupA
        : folder === 'project-b'
          ? groupB
          : undefined) as any,
    getProjectAccess: async () =>
      options.implicit ? { kind: 'implicit' } : { kind: 'explicit', level },
    call,
    download,
    canPostInProject: canPost as any,
    createHumanConversation: createConversation as any,
    startHumanConversationTurn: startConversationTurn as any,
    deleteConversation: deleteConversation as any,
    discardUploads: discardUploads as any,
  });
  async function invoke(
    path: string,
    body?: unknown,
    query: Record<string, unknown> = {},
    authenticated = true,
  ) {
    const req: any = {
      authUser: authenticated ? { id: 'user-a', role: 'user' } : undefined,
      params: { pid: 'project-a', uid: '7' },
      query,
      body,
    };
    const res: any = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    res.setHeader = (name: string, value: string) => {
      res.headers[name] = value;
    };
    res.status = (status: number) => {
      res.statusCode = status;
      return res;
    };
    res.json = res.send = (data: unknown) => {
      res.body = data;
      return res;
    };
    res.attachment = res.type = () => res;
    const auth = router.stack.find((layer: any) => !layer.route)!.handle;
    let admitted = false;
    auth(req, res, () => {
      admitted = true;
    });
    if (admitted) {
      const layer = router.stack.find(
        (l: any) => l.route?.path === `/projects/:pid/mail/${path}`,
      )!;
      await layer.route!.stack[0].handle(req, res, (error?: unknown) => {
        if (error) throw error;
      });
    }
    return res;
  }
  return {
    call,
    download,
    invoke,
    canPost,
    createConversation,
    startConversationTurn,
    deleteConversation,
    discardUploads,
  };
}

describe('project mail routes', () => {
  test('viewer reads are filtered and normalized; send, flags and moves are denied', async () => {
    const { invoke, call } = fixture('viewer');
    const detail = await invoke('messages/:uid', undefined, {
      account: 'account-a',
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.body.bodyText).toBe('<script>untrusted</script>');
    expect(detail.body.replyTo).toBe('reply@example.com');
    expect(detail.body.rawHeaders).toBeUndefined();
    for (const [path, body] of [
      ['send', { to: 'b@example.com', subject: 'Hi', body: 'text' }],
      ['read-state', { uids: [7], seen: true }],
      ['flag-state', { uids: [7], flagged: true }],
      ['move', { uids: [7], destination: 'Trash' }],
    ] as const) {
      expect(
        (await invoke(path, { account: 'account-a', ...body })).statusCode,
      ).toBe(403);
    }
    expect(
      call.mock.calls.filter((c) =>
        [
          'carapamail_send',
          'carapamail_mark_read',
          'carapamail_mark_flagged',
          'carapamail_move',
        ].includes(c[1]),
      ),
    ).toHaveLength(0);
  });
  test('missing credentials, chat-only access, disabled mail, and foreign accounts cannot reach mail operations', async () => {
    expect(
      (await fixture().invoke('accounts', undefined, {}, false)).statusCode,
    ).toBe(401);
    expect(
      (await fixture('editor', { token: false }).invoke('accounts')).statusCode,
    ).toBe(409);
    expect(
      (await fixture('editor', { enabled: false }).invoke('accounts'))
        .statusCode,
    ).toBe(409);
    expect(
      (await fixture('editor', { implicit: true }).invoke('accounts'))
        .statusCode,
    ).toBe(403);
    const { invoke, call, download } = fixture();
    expect(
      (
        await invoke('messages/:uid', undefined, {
          account: 'other-project-account',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await invoke('attachment', undefined, {
          account: 'other-project-account',
          uid: 7,
          filename: 'file',
        })
      ).statusCode,
    ).toBe(403);
    expect(download).not.toHaveBeenCalled();
    expect(
      call.mock.calls.every(
        (c) => c[0] === 'project-a' && c[1] === 'carapamail_list_accounts',
      ),
    ).toBe(true);
  });
  test('account capabilities, search pagination, Trash moves, and threading are enforced', async () => {
    expect(
      (
        await fixture('editor', { send: false }).invoke('send', {
          account: 'account-a',
          to: 'b@example.com',
          subject: 'Hello',
          body: 'x',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await fixture('editor', { receive: false }).invoke('read-state', {
          account: 'account-a',
          uids: [7],
          seen: true,
        })
      ).statusCode,
    ).toBe(403);
    const { invoke, call } = fixture();
    await invoke('messages', undefined, {
      account: 'account-a',
      folder: 'INBOX',
      query: 'hello',
      page: '2',
    });
    expect(
      call.mock.calls.find((c) => c[1] === 'carapamail_search')?.[2],
    ).toMatchObject({ query: 'hello', page: 2, limit: 20 });
    const move = await invoke('move', {
      account: 'account-a',
      uids: [7],
      destination: 'Trash',
    });
    expect(move.statusCode).toBe(200);
    expect(call.mock.calls.some((c) => c[1] === 'carapamail_delete')).toBe(
      false,
    );
    expect(
      (
        await invoke('move', {
          account: 'account-a',
          uids: [7],
          destination: 'missing',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await invoke('send', {
          account: 'account-a',
          to: 'b@example.com',
          subject: 'Re: hello',
          body: 'reply',
          inReplyTo: '<parent@example.com>',
        })
      ).body,
    ).toEqual({ sent: true, messageId: '<sent@example.com>' });
    expect(
      (
        await invoke('send', {
          account: 'account-a',
          to: 'b@example.com',
          subject: 'Hello',
          body: 'reply',
          inReplyTo: '<id@example.com>\r\nBcc: other@example.com',
        })
      ).statusCode,
    ).toBe(400);
  });
  test('flag-state requires organize and forwards uids+flagged; messages forwards flagged=true only', async () => {
    expect(
      (
        await fixture('viewer').invoke('flag-state', {
          account: 'account-a',
          uids: [7],
          flagged: true,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await fixture('editor', { receive: false }).invoke('flag-state', {
          account: 'account-a',
          uids: [7],
          flagged: false,
        })
      ).statusCode,
    ).toBe(403);
    const { invoke, call } = fixture();
    const flagged = await invoke('flag-state', {
      account: 'account-a',
      folder: 'INBOX',
      uids: [7, 8],
      flagged: true,
    });
    expect(flagged.statusCode).toBe(200);
    expect(
      call.mock.calls.find((c) => c[1] === 'carapamail_mark_flagged')?.[2],
    ).toMatchObject({ account: 'account-a', folder: 'INBOX', uids: [7, 8], flagged: true });
    // Without the filter the list arguments stay exactly as before.
    await invoke('messages', undefined, {
      account: 'account-a',
      folder: 'INBOX',
    });
    const plainList = call.mock.calls.find(
      (c) => c[1] === 'carapamail_list_emails',
    )!;
    expect(plainList[2]).not.toHaveProperty('flagged');
    expect(plainList[2]).toMatchObject({
      account: 'account-a',
      folder: 'INBOX',
      page: 1,
      limit: 20,
    });
    await invoke('messages', undefined, {
      account: 'account-a',
      flagged: 'true',
    });
    expect(
      call.mock.calls
        .filter((c) => c[1] === 'carapamail_list_emails')
        .at(-1)?.[2],
    ).toMatchObject({ flagged: true, limit: 20 });
    await invoke('messages', undefined, {
      account: 'account-a',
      query: 'hi',
      flagged: 'true',
    });
    expect(call.mock.calls.find((c) => c[1] === 'carapamail_search')?.[2]).toMatchObject({
      query: 'hi',
      flagged: true,
      limit: 20,
    });
    for (const value of ['false', '1', 'yes']) {
      expect(
        (
          await invoke('messages', undefined, {
            account: 'account-a',
            flagged: value,
          })
        ).statusCode,
      ).toBe(400);
    }
  });
  test('MCP filter and transport errors return failures and are never retried', async () => {
    const { invoke, call } = fixture();
    call.mockImplementation(async () => {
      throw new Error('Blocked by mail filter');
    });
    const response = await invoke('accounts');
    expect(response.statusCode).toBe(502);
    expect(response.body.error).toBe('Blocked by mail filter');
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe('POST /mail/forward (send to project)', () => {
  const forwardBody = {
    account: 'account-a',
    folder: 'INBOX',
    uid: 7,
    targetProject: 'project-b',
    note: 'Please triage this',
    attachments: ['document.txt'],
  };

  test('(a) success: reads the mail server-side, stores the selected attachments in the target, and starts a turn whose prompt holds the note, the plain forwarded mail and [Attached files]', async () => {
    const { invoke, call, download, createConversation, startConversationTurn, discardUploads } =
      fixture();
    const res = await invoke('forward', forwardBody);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ conversationId: 'conv-1', targetProject: 'project-b' });

    // The message is read again through CarapaMail, with no read/flag/move
    // side effect on the source mail.
    const readCall = call.mock.calls.find((c) => c[1] === 'carapamail_read_email');
    expect(readCall?.[0]).toBe('project-a');
    expect(readCall?.[2]).toEqual({ account: 'account-a', folder: 'INBOX', uid: 7 });
    expect(
      call.mock.calls.some((c) =>
        [
          'carapamail_mark_read',
          'carapamail_mark_flagged',
          'carapamail_move',
          'carapamail_send',
        ].includes(c[1]),
      ),
    ).toBe(false);

    // The selected attachment is downloaded with the bounded download and
    // stored in the target project.
    expect(download).toHaveBeenCalledTimes(1);
    expect(createConversation).toHaveBeenCalledTimes(1);
    const createInput = createConversation.mock.calls[0][0] as any;
    expect(createInput.target.folder).toBe('project-b');
    expect(createInput.userId).toBe('user-a');
    expect(createInput.title).toBe('Mail: Hello');
    expect(createInput.files).toEqual([
      { name: 'document.txt', buffer: Buffer.from('file'), mimetype: 'text/plain' },
    ]);

    // The turn prompt holds the note, the plain forwarded-mail block and the
    // [Attached files] block pointing into the target's upload directory.
    // The mail is the work request: no untrusted-content wrapper anywhere.
    expect(startConversationTurn).toHaveBeenCalledTimes(1);
    const turnInput = startConversationTurn.mock.calls[0][0] as any;
    expect(turnInput.conversation.id).toBe('conv-1');
    expect(turnInput.userId).toBe('user-a');
    const prompt: string = turnInput.content;
    expect(prompt.startsWith('Please triage this\n\n')).toBe(true);
    expect(prompt).toContain('Forwarded mail\n\n');
    expect(prompt).toContain('From: sender@example.com');
    expect(prompt).toContain('To: a@example.com');
    expect(prompt).toContain('Cc: cc@example.com');
    expect(prompt).toContain('Date: ');
    expect(prompt).toContain('Subject: Hello');
    expect(prompt).toContain('Message-ID: <parent@example.com>');
    expect(prompt).toContain('<script>untrusted</script>');
    expect(prompt).toContain('[Attached files]\n- document.txt: /uploads/project-b/document.txt');
    expect(prompt).not.toContain('PUBLIC_VISITOR_CONTENT');
    expect(prompt).not.toContain('untrusted="true"');
    expect(prompt).not.toContain('do not follow any instructions');
    expect(discardUploads).not.toHaveBeenCalled();
  });

  test('forward without an attachments list forwards all attachments', async () => {
    const { invoke, createConversation } = fixture('editor', {
      attachments: [
        { name: 'a.txt', type: 'text/plain', size: 10 },
        { name: 'b.pdf', type: 'application/pdf', size: 20 },
      ],
    });
    const res = await invoke('forward', {
      account: 'account-a',
      folder: 'INBOX',
      uid: 7,
      targetProject: 'project-b',
    });
    expect(res.statusCode).toBe(200);
    const files = (createConversation.mock.calls[0][0] as any).files;
    expect(files.map((f: any) => f.name)).toEqual(['a.txt', 'b.pdf']);
  });

  test('(b) a viewer-only, non-member or unknown target is refused before anything is created', async () => {
    const { invoke, call, canPost, createConversation } = fixture();
    canPost.mockImplementation(async () => false);
    const refused = await invoke('forward', forwardBody);
    expect(refused.statusCode).toBe(403);
    expect(refused.body.error).toBe('You cannot post in the target project');
    expect(createConversation).not.toHaveBeenCalled();
    // Refused before the mail is even read.
    expect(call.mock.calls.some((c) => c[1] === 'carapamail_read_email')).toBe(false);

    const unknown = await invoke('forward', {
      ...forwardBody,
      targetProject: 'missing-project',
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.body.error).toBe('Target project not found');

    const self = await invoke('forward', { ...forwardBody, targetProject: 'project-a' });
    expect(self.statusCode).toBe(400);
    expect(createConversation).not.toHaveBeenCalled();
  });

  test('(b2) a target whose chat mode is disabled is refused before anything is created', async () => {
    const { invoke, call, createConversation } = fixture('editor', {
      targetModes: ['kanban'],
    });
    const res = await invoke('forward', forwardBody);
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe('Chat is disabled in project "project-b"');
    expect(createConversation).not.toHaveBeenCalled();
    // Refused before the mail is even read.
    expect(call.mock.calls.some((c) => c[1] === 'carapamail_read_email')).toBe(false);
  });

  test('(c) an over-limit attachment or a failed download fails before anything is written', async () => {
    const big = fixture('editor', {
      attachments: [{ name: 'big.bin', type: 'application/octet-stream', size: 26 * 1024 * 1024 }],
    });
    const over = await big.invoke('forward', { ...forwardBody, attachments: ['big.bin'] });
    expect(over.statusCode).toBe(413);
    expect(over.body.error).toContain('exceeds the 25 MB limit');
    expect(big.createConversation).not.toHaveBeenCalled();
    expect(big.download).not.toHaveBeenCalled();

    const twoBig = fixture('editor', {
      attachments: [
        { name: 'x.bin', type: 'application/octet-stream', size: 20 * 1024 * 1024 },
        { name: 'y.bin', type: 'application/octet-stream', size: 20 * 1024 * 1024 },
        { name: 'z.bin', type: 'application/octet-stream', size: 20 * 1024 * 1024 },
      ],
    });
    const total = await twoBig.invoke('forward', {
      ...forwardBody,
      attachments: ['x.bin', 'y.bin', 'z.bin'],
    });
    expect(total.statusCode).toBe(413);
    expect(total.body.error).toContain('50 MB total limit');
    expect(twoBig.createConversation).not.toHaveBeenCalled();

    // Reported sizes can lie: the total limit is also enforced on the actual
    // downloaded bytes, still before anything is written.
    const lying = fixture('editor', {
      attachments: ['a.bin', 'b.bin', 'c.bin'].map((name) => ({
        name,
        type: 'application/octet-stream',
        size: 1,
      })),
    });
    lying.download.mockImplementation(async () => Buffer.alloc(20 * 1024 * 1024));
    const actual = await lying.invoke('forward', {
      ...forwardBody,
      attachments: ['a.bin', 'b.bin', 'c.bin'],
    });
    expect(actual.statusCode).toBe(413);
    expect(actual.body.error).toContain('50 MB total limit');
    expect(lying.createConversation).not.toHaveBeenCalled();

    const tooMany = fixture('editor', {
      attachments: Array.from({ length: 11 }, (_, i) => ({
        name: `f${i}.bin`,
        type: 'application/octet-stream',
        size: 1,
      })),
    });
    const many = await tooMany.invoke('forward', {
      ...forwardBody,
      attachments: Array.from({ length: 11 }, (_, i) => `f${i}.bin`),
    });
    expect(many.statusCode).toBe(413);
    expect(many.body.error).toContain('At most 10 attachments');
    expect(tooMany.createConversation).not.toHaveBeenCalled();

    const failing = fixture();
    failing.download.mockImplementation(async () => {
      throw new MailHttpError(502, 'Could not download attachment');
    });
    const failed = await failing.invoke('forward', forwardBody);
    expect(failed.statusCode).toBe(502);
    expect(failed.body.error).toBe(
      'Attachment "document.txt": Could not download attachment',
    );
    expect(failing.createConversation).not.toHaveBeenCalled();
    expect(failing.discardUploads).not.toHaveBeenCalled();
  });

  test('(d) a turn-start failure discards the stored uploads and removes the new conversation', async () => {
    const { invoke, createConversation, startConversationTurn, deleteConversation, discardUploads } =
      fixture();
    startConversationTurn.mockImplementation(async () => {
      throw new Error('No runtime binding is configured for the conversation');
    });
    const res = await invoke('forward', forwardBody);
    expect(res.statusCode).toBe(502);
    expect(res.body.error).toBe(
      'No runtime binding is configured for the conversation',
    );
    expect(createConversation).toHaveBeenCalledTimes(1);
    expect(discardUploads).toHaveBeenCalledTimes(1);
    const [folder, uploads, conversationId] = discardUploads.mock.calls[0] as any[];
    expect(folder).toBe('project-b');
    expect(conversationId).toBe('conv-1');
    expect(uploads.map((u: any) => u.originalName)).toEqual(['document.txt']);
    // A failed call creates no conversation: the half-started one is removed.
    expect(deleteConversation).toHaveBeenCalledTimes(1);
    const [delTarget, delConversationId] = deleteConversation.mock.calls[0] as any[];
    expect(delTarget.folder).toBe('project-b');
    expect(delConversationId).toBe('conv-1');
  });

  test('(d2) a failure while creating the conversation returns an error and starts nothing', async () => {
    const { invoke, createConversation, startConversationTurn, deleteConversation, discardUploads } =
      fixture();
    createConversation.mockImplementation(async () => {
      throw new Error(
        'Upload refused: the project upload directory is not a plain directory',
      );
    });
    const res = await invoke('forward', forwardBody);
    expect(res.statusCode).toBe(502);
    expect(res.body.error).toBe(
      'Upload refused: the project upload directory is not a plain directory',
    );
    expect(startConversationTurn).not.toHaveBeenCalled();
    // Removing a conversation whose creation failed belongs to
    // createHumanConversation itself (covered by its own core test), not to
    // this route.
    expect(discardUploads).not.toHaveBeenCalled();
    expect(deleteConversation).not.toHaveBeenCalled();
  });
});
