import type { WorkflowRepositories } from './handlers/workflows.js';
import type { ReportRow } from '../intelligence.js';
import { requireFeature } from './features.js';
import { interactionUuid, replyText, requireTier, textModal } from './interactions.js';
import { nativeCall } from './nativeWorkflows.js';
import { DiscordIntelligence } from './intelligenceDiscord.js';

/** Report capture for servers that deliberately do not use location access. */
export async function handleDirectIntelligence(i: any, store: WorkflowRepositories): Promise<boolean> {
    const parts = i.customId?.split(':') ?? [];
    const submission = parts[0] === 'native' && parts[1] === 'intel-report';
    const command = i.commandName === 'intel' && i.options?.getSubcommand?.() === 'report';
    if (!submission && !command) return false;
    if (!i.guildId || i.guild?.id !== i.guildId || !i.channelId)
        throw new Error('Use /intel report in its original Discord server and channel.');
    if (submission) {
        if (!i.isModalSubmit() || parts.length !== 3)
            throw new Error('Open /intel report again to submit a new report.');
        // Acknowledge the submitted form before database and Discord authorization lookups.
        await i.deferReply({ ephemeral: true });
    }
    await requireFeature(store, i.guildId, 'intel');
    await requireTier(i, store, 'BASELINE');
    const config = await store.load(i.guildId);
    if (!config) throw new Error('Ask an administrator to finish /server setup first.');
    if (config.modules.trailmarks !== false)
        throw new Error('Use /trailmark report in your active Trailmark channel while Trailmarks are enabled.');
    const member = await store.member(i.guildId, i.user.id);
    if (member?.status !== 'ACTIVE')
        throw new Error('Your organization membership must be active before you submit a report. Ask Advisors to review your roster status.');

    if (!submission) {
        const id = interactionUuid(i.id);
        await nativeCall(store, i.guildId, 'form-create', i.user.id, id, {
            system: 'intel-report', input: { channel: i.channelId }
        });
        await i.showModal(textModal(`native:intel-report:${id}`, 'Intelligence report', [
            { id: 'subject', label: 'Report title', max: 100 },
            { id: 'location', label: 'Location or area (optional)', max: 150, optional: true },
            { id: 'summary', label: 'Summary', max: 700, paragraph: true },
            { id: 'details', label: 'Details and observations', max: 2000, paragraph: true, optional: true },
            { id: 'follow_up', label: 'Follow-up or request', max: 700, paragraph: true, optional: true }
        ]));
        return true;
    }

    const form = await nativeCall(store, i.guildId, 'form-get', i.user.id, parts[2]);
    if (form.system !== 'intel-report' || form.input.channel !== i.channelId)
        throw new Error('Use the original report form and channel.');
    let report: ReportRow;
    if (form.result) {
        report = await store.intelligence<ReportRow>(i.guildId, 'report-get', i.user.id, form.result.id);
    } else {
        const fields = Object.fromEntries(['subject', 'location', 'summary', 'details', 'follow_up']
            .map(key => [key, i.fields.getTextInputValue(key).trim()]));
        if (!fields.subject || !fields.summary)
            throw new Error('Enter a report title and summary.');
        const body = [fields.subject, fields.location ? `Location: ${fields.location}` : '',
            `Summary: ${fields.summary}`, fields.details ? `Details: ${fields.details}` : '',
            fields.follow_up ? `Follow-up: ${fields.follow_up}` : ''].filter(Boolean).join('\n');
        if (body.length > 4000) throw new Error('Combined report length must stay within 4,000 characters.');
        report = await store.intelligence<ReportRow>(i.guildId, 'report-create', i.user.id, form.id, {
            body, channel: i.channelId, report_type: 'General', metadata: fields
        });
        await nativeCall(store, i.guildId, 'form-complete', i.user.id, form.id, { id: report.id });
    }
    try {
        await new DiscordIntelligence(i.guild, store).pipeline.process(i.guildId, report.id);
    } catch {
        await i.editReply(replyText(`Report ${report.id} is saved. Publication needs recovery and will be retried by Codex. Do not submit a duplicate; Advisors can inspect /intel reports and the delivery receipt.`));
        return true;
    }
    await i.editReply(replyText(`Report ${report.id} ${form.result ? 'was already saved and is' : 'saved and'} published to Intelligence. No Trailmark or HQ visit is required.${report.confidential ? ' This report is private to your organization and will not be shared with other servers.' : ''}`));
    return true;
}
