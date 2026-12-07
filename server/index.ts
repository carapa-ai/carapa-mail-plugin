/**
 * Mail module — carapa-mail agent tools.
 *
 * Mail is gated per project (`carapaMailEnabled`), not by an environment flag,
 * so the module itself is always enabled. Its tools are discovered lazily from
 * carapa-mail and land in `TOOLSET_MODULES.mail`. It also serves the project
 * mail HTTP routes (`/api/projects/:pid/mail/...`).
 */

import { Router } from 'express';
import type { CarapaModule } from '../../../src/modules/types.js';
import { enforceProjectAccess } from '../../../src/modules/host/project-access.js';
import mailRoutes from './routes.js';
import {
  ensureMailToolsLoaded,
  ensureMailToolsLoadedForMcp,
  getMcpMailTools,
} from './tools.js';
import { mailSettings } from './types.js';

let mailRouter: Router | undefined;

const mailModule: CarapaModule = {
  name: 'mail',

  projectSettings: ['carapaMailEnabled', 'carapaMailToken'],
  secretProjectSettings: ['carapaMailToken'],

  isEnabled() {
    return true;
  },

  // Gated toolset: present iff the project enabled mail, regardless of which
  // branch produced the active list or whether load_toolset added it. The main
  // agent always gets it so it can act on any mail-enabled project (e.g.
  // mail-gmail, mail-yahoo) via the per-call `project_id` parameter.
  toolsets: [
    {
      name: 'mail',
      activeFor: (group) =>
        !!mailSettings(group)?.carapaMailEnabled || !!group?.is_main,
    },
  ],

  async prepareTools(scope, transport) {
    if (transport === 'mcp') await ensureMailToolsLoadedForMcp(scope);
    else await ensureMailToolsLoaded(scope.group_folder);
  },

  getScopedMcpTools(scope) {
    return getMcpMailTools(scope);
  },

  // Device tokens may call the project mail routes with these scopes
  // (the `mail` scope domain lives in src/lib/device-auth/scopes.ts).
  deviceRoutes: [
    {
      method: 'GET',
      route: '/projects/:pid/mail/accounts',
      scopes: ['mail:read'],
    },
    {
      method: 'GET',
      route: '/projects/:pid/mail/folders',
      scopes: ['mail:read'],
    },
    {
      method: 'GET',
      route: '/projects/:pid/mail/messages',
      scopes: ['mail:read'],
    },
    {
      method: 'GET',
      route: '/projects/:pid/mail/messages/:uid',
      scopes: ['mail:read'],
    },
    {
      method: 'GET',
      route: '/projects/:pid/mail/attachment',
      scopes: ['mail:read'],
    },
    {
      method: 'POST',
      route: '/projects/:pid/mail/read-state',
      scopes: ['mail:organize'],
    },
    {
      method: 'POST',
      route: '/projects/:pid/mail/flag-state',
      scopes: ['mail:organize'],
    },
    {
      method: 'POST',
      route: '/projects/:pid/mail/move',
      scopes: ['mail:organize'],
    },
    {
      method: 'POST',
      route: '/projects/:pid/mail/send',
      scopes: ['mail:send'],
    },
  ],

  // Module routers are not behind the projects router's project guard, so the
  // guard is applied here. getRouter() runs per request: build the router once.
  getRouter() {
    mailRouter ??= Router()
      .use('/projects/:pid/mail', enforceProjectAccess)
      .use(mailRoutes);
    return mailRouter;
  },

  getConfigFlags() {
    return { enableMail: true };
  },
};

export default mailModule;
