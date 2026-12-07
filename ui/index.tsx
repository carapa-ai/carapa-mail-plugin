import {
  Checkbox,
  Input,
  hasConfigFlag,
  usePluginTranslation,
} from '../../../ui/src/plugin-host';
import type {
  PluginSlotComponentProps,
  PluginUi,
  PluginWorkspaceTab,
} from '../../../ui/src/plugin-host';
import { MailTab } from './mail-tab';
import { canViewProjectMail, useMailState } from './mail-state';
import type { MailProjectSettings } from './types';

const MailWorkspaceTab: PluginWorkspaceTab['Component'] = ({
  projectId,
  project,
  active,
}) => {
  const settings: MailProjectSettings | undefined = project?.settings;
  return (
    <MailTab
      key={projectId}
      projectId={projectId}
      active={active}
      configured={!!settings?.carapaMailTokenSet}
    />
  );
};

function MailSettings({
  form,
  setForm,
}: PluginSlotComponentProps<'project-settings.integrations-fields'>) {
  const { t } = usePluginTranslation('mail');
  const mailForm: MailProjectSettings = form;
  const patch = (value: Partial<MailProjectSettings>) => {
    const next: MailProjectSettings = { ...form, ...value };
    setForm(next);
  };
  return (
    <section
      data-ui="project-settings-section-carapa-mail"
      className="space-y-4 border-t border-border pt-4"
    >
      <div>
        <h3 className="text-sm font-semibold">Carapa-Mail</h3>
      </div>
      <div className="flex items-start space-x-2 pt-1">
        <Checkbox
          id="settings-carapamail-enabled"
          checked={mailForm.carapaMailEnabled ?? false}
          onCheckedChange={(checked) => patch({ carapaMailEnabled: !!checked })}
        />
        <div>
          <label
            htmlFor="settings-carapamail-enabled"
            className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
          >
            Carapa-Mail
          </label>
          <p className="text-xs text-muted-foreground mt-1">
            {t('integrations.hint')}
          </p>
        </div>
      </div>
      {mailForm.carapaMailEnabled && (
        <div className="space-y-2">
          <label
            className="text-sm font-medium"
            htmlFor="settings-carapamail-token"
          >
            {t('integrations.token.label')}
          </label>
          <Input
            id="settings-carapamail-token"
            type="password"
            placeholder={
              mailForm.carapaMailTokenSet
                ? t('integrations.token.configuredPlaceholder')
                : t('integrations.token.placeholder')
            }
            value={mailForm.carapaMailToken ?? ''}
            onChange={(e) => patch({ carapaMailToken: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            {t('integrations.token.hint')}
          </p>
        </div>
      )}
    </section>
  );
}

const ui: PluginUi = {
  name: 'mail',
  isEnabled: (config) => hasConfigFlag(config, 'enableMail'),
  // Logout and every login (session expiry included) drop the chosen accounts
  // and the per-account mailbox view: open message, selection, unsent draft.
  resetSession: () => {
    useMailState.setState({ accounts: {}, navigation: {} });
  },
  workspaceTabs: [
    {
      id: 'mail',
      label: 'tabs.mail',
      isVisible: ({ project, user }) => canViewProjectMail(project, user),
      Component: MailWorkspaceTab,
    },
  ],
  slots: { 'project-settings.integrations-fields': MailSettings },
};

export default ui;
