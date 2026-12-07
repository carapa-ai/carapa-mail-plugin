import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { getProjectAccess } from '../../../src/modules/host/users.js';
import { getGroupByFolder } from '../../../src/modules/host/state.js';
import { requireAuth } from '../../../src/modules/host/auth.js';
import {
  canAccessProject,
  chatModeEnabled,
} from '../../../src/modules/host/project-access.js';
import {
  createHumanConversation,
  deleteHumanConversation,
  startHumanConversationTurn,
  type StartConversationTurnInput,
} from '../../../src/modules/host/conversations.js';
import {
  attachedFilesBlock,
  discardStoredUploads,
} from '../../../src/modules/host/uploads.js';
import {
  HANDOFF_MAX_FILE_BYTES,
  HANDOFF_MAX_TOTAL_FILE_BYTES,
  MAX_HANDOFF_FILES,
} from '../../../src/modules/host/handoff.js';
import { callCarapaMailJson } from './client.js';
import {
  downloadMailAttachment,
  MailHttpError,
  mailAccounts,
  mailRole,
  normalizeMailDetail,
  normalizeMailFolders,
  normalizeMailSent,
  normalizeMailPage,
  requireMailAccount,
} from './service.js';
import { mailSettings, type MailFolder } from './types.js';

const targetSchema = z.object({
  account: z.string().min(1),
  folder: z.string().min(1).default('INBOX'),
});
const uidsSchema = z.array(z.number().int().positive()).min(1).max(100);
const messageId = z
  .string()
  .max(998)
  .regex(/^<[^<>\s]+@[^<>\s]+>$/);
const draftSchema = targetSchema.omit({ folder: true }).extend({
  to: z.email(),
  subject: z
    .string()
    .max(998)
    .regex(/^[^\r\n]*$/),
  body: z.string().max(1_000_000),
  inReplyTo: messageId.optional(),
  references: z.array(messageId).max(100).optional(),
});
const forwardSchema = targetSchema.extend({
  uid: z.number().int().positive(),
  targetProject: z.string().min(1).max(200),
  note: z.string().max(10_000).optional(),
  /** Attachment names to forward; omitted means all of them. */
  attachments: z.array(z.string().min(1).max(998)).max(100).optional(),
});
/** Body text cap of a forwarded mail; beyond it the text is cut with a marker. */
const MAX_FORWARD_BODY_CHARS = 100_000;

export interface MailRouterDeps {
  getGroupByFolder: typeof getGroupByFolder;
  getProjectAccess: typeof getProjectAccess;
  call: typeof callCarapaMailJson;
  download: typeof downloadMailAttachment;
  canPostInProject: typeof canAccessProject;
  chatModeEnabled: typeof chatModeEnabled;
  createHumanConversation: typeof createHumanConversation;
  startHumanConversationTurn: typeof startHumanConversationTurn;
  deleteConversation: typeof deleteHumanConversation;
  discardUploads: typeof discardStoredUploads;
  startTurn?: (
    input: StartConversationTurnInput,
  ) => Promise<'started' | 'queued'>;
}
export function createMailRouter(overrides: Partial<MailRouterDeps> = {}) {
  const deps: MailRouterDeps = {
    getGroupByFolder,
    getProjectAccess,
    call: callCarapaMailJson,
    download: downloadMailAttachment,
    canPostInProject: canAccessProject,
    chatModeEnabled,
    createHumanConversation,
    startHumanConversationTurn,
    deleteConversation: deleteHumanConversation,
    discardUploads: discardStoredUploads,
    ...overrides,
  };
  const router = Router();
  type Handler = (
    req: Request,
    res: Response,
    context: {
      projectId: string;
      editable: boolean;
      signal: AbortSignal;
      call: typeof callCarapaMailJson;
    },
  ) => Promise<unknown>;
  function route(handler: Handler) {
    return async (req: any, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      const abort = new AbortController();
      const disconnect = () => {
        if (!res.writableEnded) abort.abort();
      };
      res.on('close', disconnect);
      const timeout = setTimeout(() => abort.abort(), 125_000);
      try {
        const projectId = req.params.pid;
        const group = deps.getGroupByFolder(projectId);
        if (!group) throw new MailHttpError(404, 'Project not found');
        const role = mailRole(
          req.authUser,
          group,
          await deps.getProjectAccess(req.authUser.id, projectId),
        );
        const settings = mailSettings(group);
        if (!settings?.carapaMailEnabled)
          throw new MailHttpError(409, 'Mail is disabled for this project');
        if (!settings.carapaMailToken)
          throw new MailHttpError(
            409,
            'Add a CarapaMail token in project settings',
          );
        return await handler(req, res, {
          projectId,
          editable: role === 'editor',
          signal: abort.signal,
          call: (project, name, args) =>
            deps.call(project, name, args, abort.signal),
        });
      } catch (error) {
        if (res.headersSent || res.destroyed) return;
        const status =
          error instanceof MailHttpError
            ? error.status
            : error instanceof z.ZodError
              ? 400
              : abort.signal.aborted
                ? 504
                : 502;
        res.status(status).json({
          error:
            error instanceof z.ZodError
              ? 'Invalid mail request or response'
              : error instanceof Error
                ? error.message
                : 'Mail request failed',
        });
      } finally {
        clearTimeout(timeout);
        res.off('close', disconnect);
      }
    };
  }
  router.use('/projects/:pid/mail', requireAuth);
  router.get(
    '/projects/:pid/mail/accounts',
    route(async (_req, res, ctx) => {
      res.json({
        accounts: await mailAccounts(ctx.projectId, ctx.editable, ctx.call),
      });
    }),
  );
  router.get(
    '/projects/:pid/mail/folders',
    route(async (req, res, ctx) => {
      const { account } = targetSchema.parse(req.query);
      await requireMailAccount(
        ctx.projectId,
        account,
        ctx.editable,
        'read',
        ctx.call,
      );
      res.json(
        normalizeMailFolders(
          await ctx.call(
            ctx.projectId,
            'carapamail_list_folders',
            { account },
            ctx.signal,
          ),
        ),
      );
    }),
  );
  router.get(
    '/projects/:pid/mail/messages',
    route(async (req, res, ctx) => {
      const args = targetSchema
        .extend({
          page: z.coerce.number().int().positive().default(1),
          query: z.string().max(1000).optional(),
          // Only the literal "true" is accepted; anything else is a 400.
          flagged: z.literal('true').optional(),
        })
        .parse(req.query);
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'read',
        ctx.call,
      );
      const { flagged, ...listArgs } = args;
      res.json(
        normalizeMailPage(
          await ctx.call(
            ctx.projectId,
            args.query ? 'carapamail_search' : 'carapamail_list_emails',
            { ...listArgs, ...(flagged ? { flagged: true } : {}), limit: 20 },
            ctx.signal,
          ),
        ),
      );
    }),
  );
  router.get(
    '/projects/:pid/mail/messages/:uid',
    route(async (req, res, ctx) => {
      const args = {
        ...targetSchema.parse(req.query),
        uid: z.coerce.number().int().positive().parse(req.params.uid),
      };
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'read',
        ctx.call,
      );
      res.json(
        normalizeMailDetail(
          await ctx.call(
            ctx.projectId,
            'carapamail_read_email',
            args,
            ctx.signal,
          ),
        ),
      );
    }),
  );
  router.get(
    '/projects/:pid/mail/attachment',
    route(async (req, res, ctx) => {
      const args = targetSchema
        .extend({
          uid: z.coerce.number().int().positive(),
          filename: z.string().min(1),
        })
        .parse(req.query);
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'read',
        ctx.call,
      );
      const meta = await ctx.call<{ url: string; filename: string }>(
        ctx.projectId,
        'carapamail_download_attachment',
        args,
        ctx.signal,
      );
      const bytes = await deps.download(meta.url, ctx.signal);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res
        .attachment(meta.filename || args.filename)
        .type('application/octet-stream')
        .send(bytes);
    }),
  );
  router.post(
    '/projects/:pid/mail/send',
    route(async (req, res, ctx) => {
      const args = draftSchema.parse(req.body);
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'send',
        ctx.call,
      );
      const sent = await ctx.call<{ sent: boolean; message_id: string }>(
        ctx.projectId,
        'carapamail_send',
        args,
        ctx.signal,
      );
      res.json(normalizeMailSent(sent));
    }),
  );
  router.post(
    '/projects/:pid/mail/forward',
    route(async (req, res, ctx) => {
      const args = forwardSchema.parse(req.body);
      const authUser = (req as any).authUser as {
        id: string;
        role?: string;
        displayName?: string;
        username?: string;
      };
      // Same mail read access as opening the message; the message itself is
      // always read again through CarapaMail, never trusted from the client.
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'read',
        ctx.call,
      );
      if (args.targetProject === ctx.projectId)
        throw new MailHttpError(400, 'Choose a different target project');
      const target = deps.getGroupByFolder(args.targetProject);
      if (!target) throw new MailHttpError(404, 'Target project not found');
      if (
        !(await deps.canPostInProject(authUser, args.targetProject, {
          min: 'editor',
        }))
      )
        throw new MailHttpError(403, 'You cannot post in the target project');
      // The Open chat link must lead to the new conversation, so only targets
      // whose chat mode is available can be chosen.
      if (!deps.chatModeEnabled(target))
        throw new MailHttpError(
          409,
          `Chat is disabled in project "${args.targetProject}"`,
        );
      const detail = normalizeMailDetail(
        await ctx.call(
          ctx.projectId,
          'carapamail_read_email',
          { account: args.account, folder: args.folder, uid: args.uid },
          ctx.signal,
        ),
      );
      let selected = detail.attachments;
      if (args.attachments) {
        const names = new Set(args.attachments);
        for (const name of names)
          if (!detail.attachments.some((a) => a.name === name))
            throw new MailHttpError(400, `Unknown attachment "${name}"`);
        selected = detail.attachments.filter((a) => names.has(a.name));
      }
      // Handoff limits, checked on the reported sizes before anything is
      // written: at most 10 attachments, 25 MB each, 50 MB in total.
      if (selected.length > MAX_HANDOFF_FILES)
        throw new MailHttpError(
          413,
          `At most ${MAX_HANDOFF_FILES} attachments can be forwarded at once`,
        );
      const oversized = selected.find((a) => a.size > HANDOFF_MAX_FILE_BYTES);
      if (oversized)
        throw new MailHttpError(
          413,
          `Attachment "${oversized.name}" exceeds the 25 MB limit`,
        );
      if (
        selected.reduce((total, a) => total + a.size, 0) >
        HANDOFF_MAX_TOTAL_FILE_BYTES
      )
        throw new MailHttpError(
          413,
          'The selected attachments exceed the 50 MB total limit',
        );
      // Download every selected attachment before anything is written, so a
      // failed download leaves no conversation and no stored upload. The
      // 50 MB total limit is enforced on the actual downloaded bytes (the
      // reported sizes above can lie), still before anything is written.
      const files: { name: string; buffer: Buffer; mimetype: string }[] = [];
      let totalBytes = 0;
      for (const attachment of selected) {
        const meta = await ctx.call<{ url: string; filename: string }>(
          ctx.projectId,
          'carapamail_download_attachment',
          {
            account: args.account,
            folder: args.folder,
            uid: args.uid,
            filename: attachment.name,
          },
          ctx.signal,
        );
        let buffer: Buffer;
        try {
          buffer = await deps.download(meta.url, ctx.signal);
        } catch (err) {
          if (err instanceof MailHttpError)
            throw new MailHttpError(
              err.status,
              `Attachment "${attachment.name}": ${err.message}`,
            );
          throw err;
        }
        totalBytes += buffer.length;
        if (totalBytes > HANDOFF_MAX_TOTAL_FILE_BYTES)
          throw new MailHttpError(
            413,
            'The selected attachments exceed the 50 MB total limit',
          );
        files.push({ name: attachment.name, buffer, mimetype: attachment.type });
      }
      // The forwarded mail IS the work request: it goes into the message as a
      // plain "Forwarded mail" block, the way a message the user wrote himself
      // would be.
      const bodyText =
        detail.bodyText.length > MAX_FORWARD_BODY_CHARS
          ? `${detail.bodyText.slice(0, MAX_FORWARD_BODY_CHARS)}\n[truncated]`
          : detail.bodyText;
      const mailBlock = [
        'Forwarded mail',
        '',
        `From: ${detail.from}`,
        `To: ${detail.to}`,
        ...(detail.cc ? [`Cc: ${detail.cc}`] : []),
        `Date: ${detail.date}`,
        `Subject: ${detail.subject}`,
        ...(detail.messageId ? [`Message-ID: ${detail.messageId}`] : []),
        '',
        bodyText,
      ].join('\n');
      const note = args.note?.trim() ?? '';
      const message = note ? `${note}\n\n${mailBlock}` : mailBlock;
      const userName =
        (typeof authUser.displayName === 'string' && authUser.displayName.trim()) ||
        (typeof authUser.username === 'string' && authUser.username.trim()) ||
        'Human';
      const prepared = await deps.createHumanConversation({
        target,
        userId: authUser.id,
        userName,
        title: `Mail: ${detail.subject}`,
        files,
      });
      try {
        const content = prepared.uploads.length
          ? `${message}\n\n${attachedFilesBlock(prepared.uploads)}`
          : message;
        await deps.startHumanConversationTurn({
          target,
          conversation: prepared.conversation,
          userId: authUser.id,
          userName,
          content,
          attachments: prepared.attachments,
          leaseOwnerId: `mail-forward:${randomUUID()}`,
          ...(deps.startTurn ? { startTurn: deps.startTurn } : {}),
        });
      } catch (err) {
        // The turn never started: remove the stored uploads and the new
        // conversation itself, so a failed forward leaves nothing behind.
        await deps.discardUploads(
          target.folder,
          prepared.uploads,
          prepared.conversation.id,
        );
        await deps.deleteConversation(target, prepared.conversation.id);
        throw err;
      }
      res.json({
        conversationId: prepared.conversation.id,
        targetProject: target.folder,
      });
    }),
  );
  router.post(
    '/projects/:pid/mail/read-state',
    route(async (req, res, ctx) => {
      const args = targetSchema
        .extend({ uids: uidsSchema, seen: z.boolean() })
        .parse(req.body);
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'organize',
        ctx.call,
      );
      res.json(
        await ctx.call(ctx.projectId, 'carapamail_mark_read', args, ctx.signal),
      );
    }),
  );
  router.post(
    '/projects/:pid/mail/flag-state',
    route(async (req, res, ctx) => {
      const args = targetSchema
        .extend({ uids: uidsSchema, flagged: z.boolean() })
        .parse(req.body);
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'organize',
        ctx.call,
      );
      res.json(
        await ctx.call(
          ctx.projectId,
          'carapamail_mark_flagged',
          args,
          ctx.signal,
        ),
      );
    }),
  );
  router.post(
    '/projects/:pid/mail/move',
    route(async (req, res, ctx) => {
      const args = targetSchema
        .extend({ uids: uidsSchema, destination: z.string().min(1) })
        .parse(req.body);
      await requireMailAccount(
        ctx.projectId,
        args.account,
        ctx.editable,
        'organize',
        ctx.call,
      );
      if (args.folder === args.destination)
        throw new MailHttpError(400, 'Choose a different destination folder');
      const folders = normalizeMailFolders(
        await ctx.call<MailFolder[]>(
          ctx.projectId,
          'carapamail_list_folders',
          { account: args.account },
          ctx.signal,
        ),
      );
      if (!folders.some((f) => f.path === args.destination))
        throw new MailHttpError(400, 'Destination folder not found');
      res.json(
        await ctx.call(ctx.projectId, 'carapamail_move', args, ctx.signal),
      );
    }),
  );
  return router;
}
export default createMailRouter();
