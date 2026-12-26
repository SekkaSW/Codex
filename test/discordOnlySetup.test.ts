import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyOrganization } from '../src/administration.js';
import type { ServerConfig } from '../src/domain.js';
import { configuredResources, repairResources, type ManagedResource, type ResourceSpec } from '../src/resources.js';
import { beginSetup, normalizeSetupDraft, resumeSetupDraft, type StoredSetupDraft } from '../src/setup.js';
import { answerRefinement, beginRefinement, refinementSummary, refinementView } from '../src/runtime/setupRefinement.js';
import { SetupWizard } from '../src/runtime/setupWizard.js';

function draft(existing?: ServerConfig): StoredSetupDraft {
    const d: StoredSetupDraft = {
        ...beginSetup(existing), guildId: 'g', ownerId: 'owner',
        updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
        featureChoices: existing ? { intelligence: true, trailmarks: true } : {},
        organization: emptyOrganization(), refinedSetup: true,
    };
    d.config.guildId = 'g';
    d.config.organizationName ??= 'Example';
    d.config.commandNamespace ??= 'example';
    d.config.confidentialityMarker ??= '[CONFIDENTIAL]';
    beginRefinement(d, !!existing);
    return d;
}

function config(): ServerConfig {
    return { guildId: 'g', organizationName: 'Example', commandNamespace: 'example', confidentialityMarker: '[CONFIDENTIAL]', modules: { briefings: true, supply: true, patrols: true } };
}

const input = (values: string[] = []) => ({ values, isModalSubmit: () => false });
const answer = (text: string) => ({ isModalSubmit: () => true, fields: { getTextInputValue: () => text } });

test('fresh setup starts with Trailmarks off and requires an explicit answer', async () => {
    const d = draft();
    assert.equal(d.config.modules!.trailmarks, false);
    assert.notEqual(d.featureChoices!.trailmarks, true);
    assert.match(refinementSummary(d), /Choose Yes or No for Trailmarks/);
    d.editor!.refinement!.step = 'features';
    const menu = refinementView(d);
    assert.doesNotMatch(JSON.stringify(menu), /atlas/i);
    const features = menu.components.flatMap((r: any) => r.components).find((c: any) => c.options);
    assert.deepEqual(features.options.map((o: any) => o.value), ['briefings', 'patrols', 'supply']);
    const resources = configuredResources(d.config.modules!);
    assert.ok(resources.every(r => !r.key.startsWith('TRAILMARK') && String(r.key) !== 'ATLAS'));
    assert.ok(resources.some(r => r.key === 'FUNDS'));
});

test('declining Trailmarks turns Patrol off and keeps direct Intelligence plus unrelated choices', async () => {
    const d = draft();
    d.config.modules = { briefings: true, supply: true, patrols: true, intelligence: true, trailmarks: false };
    d.editor!.refinement!.step = 'trailmarks';
    await answerRefinement(d, 'no', input());
    assert.equal(d.featureChoices!.trailmarks, true);
    assert.deepEqual(d.config.modules, { briefings: true, supply: true, patrols: false, intelligence: true, trailmarks: false });
    assert.equal(d.editor!.refinement!.step, 'marker');
    await answerRefinement(d, 'answer', answer('[PRIVATE]'));
    assert.equal(d.editor!.refinement!.step, 'review');
    assert.equal(d.stage, 'preview');
    assert.match(refinementSummary(d), /\/intel report/);
    assert.match(refinementSummary(d), /Patrol — requires Trailmarks/);
    assert.doesNotMatch(refinementSummary(d), /Atlas/);
    assert.ok(configuredResources(d.config.modules!).some(r => r.key === 'CONTACTS'));
});

test('existing implicit Trailmarks stay enabled and disabling changes only the draft after review', async () => {
    const saved = config(), d = draft(saved);
    assert.equal(d.config.modules!.trailmarks, true);
    d.organization!.resources.push({ guildId: 'g', key: 'TRAILMARK:old', discordId: 'old-channel', kind: 'CHANNEL' });
    const organization = structuredClone(d.organization);
    d.editor!.refinement!.step = 'trailmarks';
    await answerRefinement(d, 'no', input());
    assert.equal(d.editor!.refinement!.step, 'disable');
    assert.equal(d.config.modules!.trailmarks, true);
    await answerRefinement(d, 'disable-confirm', input());
    assert.equal(d.config.modules!.trailmarks, false);
    assert.equal(d.config.modules!.patrols, false);
    assert.equal(d.config.modules!.supply, true);
    assert.deepEqual(d.organization, organization);
    assert.equal(saved.modules.trailmarks, undefined);
});

test('old Atlas drafts resume at review with their organization data and unrelated choices intact', async () => {
    const d = draft(config());
    delete d.featureChoices;
    (d.config.modules as any).atlas = true;
    d.organization!.ranks.push({ guildId: 'g', id: 'rank', name: 'Member', tier: 'LEVEL_1', roleId: 'role' });
    d.organization!.additionalResources.push(
        { key: 'ATLAS', kind: 'CHANNEL', name: 'old-map' } as any,
        { key: 'EXTRA:map', kind: 'CHANNEL', name: 'map-child', parent: 'ATLAS' } as any,
        { key: 'EXTRA:chat', kind: 'CHANNEL', name: 'group-chat', parent: 'ORGANIZATION_CATEGORY' },
    );
    d.organization!.resources.push(
        { guildId: 'g', key: 'ATLAS', discordId: 'atlas-channel', kind: 'CHANNEL' } as any,
        { guildId: 'g', key: 'EXTRA:map', discordId: 'map-child-channel', kind: 'CHANNEL' },
        { guildId: 'g', key: 'EXTRA:chat', discordId: 'chat-channel', kind: 'CHANNEL' },
        { guildId: 'g', key: 'TRAILMARK:old', discordId: 'location-channel', kind: 'CHANNEL' },
    );
    d.resourceSelections = ['ATLAS', 'EXTRA:map', 'EXTRA:chat'];
    d.editor!.refinement!.step = 'atlas';
    d.editor!.refinement!.pending = { scope: 'features/0//', kind: 'features', features: ['atlas', 'supply'], review: true };
    d.editor!.refinement!.history.push({ step: 'atlas', page: 0, index: 0, queue: [], visited: [] });
    d.messageConversation = { channelId: 'conversation', privateThread: true, threadAttempted: true, promptId: 'old-prompt', answerAction: 'atlas-answer', question: 'atlas', textPrompt: { action: 'atlas-answer', content: 'Old map question' } };
    let persisted = structuredClone(d), saves = 0;
    const store = {
        async loadSetupDraft() { return structuredClone(persisted); },
        async saveSetupDraft(next: StoredSetupDraft) { persisted = structuredClone(next); saves++; },
        async deleteSetupDraft() { throw new Error('Existing draft must not be deleted'); },
    };
    const resumed = await resumeSetupDraft(store, 'g', 'owner', config());
    assert.equal(resumed.editor!.refinement!.step, 'review');
    assert.equal(resumed.stage, 'preview');
    assert.equal(resumed.revision, d.revision + 1);
    assert.equal(Object.hasOwn(resumed.config.modules!, 'atlas'), false);
    assert.equal(resumed.config.modules!.trailmarks, true);
    assert.equal(resumed.config.modules!.supply, true);
    assert.deepEqual(resumed.organization!.ranks, d.organization!.ranks);
    assert.deepEqual(resumed.resourceSelections, ['EXTRA:chat']);
    assert.deepEqual(resumed.organization!.resources.map(r => r.discordId), ['chat-channel', 'location-channel']);
    assert.deepEqual(resumed.organization!.additionalResources.map(r => r.key), ['EXTRA:chat']);
    assert.deepEqual(resumed.editor!.refinement!.pending!.features, ['supply']);
    assert.ok(resumed.editor!.refinement!.history.every(p => p.step !== 'atlas'));
    assert.equal(resumed.messageConversation!.answerAction, undefined);
    assert.equal(resumed.messageConversation!.textPrompt, undefined);
    assert.equal(saves, 1);
    assert.equal(normalizeSetupDraft(resumed, config()), false);
    const wizard = new SetupWizard({ ...store, async load() { return config(); }, async organization() { return emptyOrganization(); } } as any, async () => 'not called', true);
    await wizard.start('g', 'owner');
    let rendered: any;
    await wizard.handle({ guildId: 'g', user: { id: 'owner' }, memberPermissions: { has: () => true }, customId: `setup:${persisted.revision}:resume`, async update(payload: any) { rendered = payload; } });
    assert.match(rendered.content, /Review Your Setup/);
    assert.doesNotMatch(rendered.content, /Atlas/);
});

test('retired or disabled resource overrides never reach repair while their historical IDs remain', async () => {
    const additional: ResourceSpec[] = [
        { key: 'ATLAS', kind: 'CHANNEL', name: 'map' } as any,
        { key: 'EXTRA:map', kind: 'CHANNEL', name: 'map-child', parent: 'ATLAS' } as any,
        { key: 'TRAILMARK:old', kind: 'CHANNEL', name: 'old-location', parent: 'TRAILMARK_CATEGORY' },
        { key: 'EXTRA:field', kind: 'CHANNEL', name: 'field-chat', parent: 'TRAILMARK_CATEGORY' },
        { key: 'EXTRA:chat', kind: 'CHANNEL', name: 'organization-chat', parent: 'ORGANIZATION_CATEGORY' },
    ];
    const records: ManagedResource[] = [
        { guildId: 'g', key: 'TRAILMARK_CATEGORY', discordId: 'historical-category', kind: 'CATEGORY' },
        { guildId: 'g', key: 'TRAILMARK:old', discordId: 'historical-location', kind: 'CHANNEL' },
        { guildId: 'g', key: 'ATLAS', discordId: 'historical-map', kind: 'CHANNEL' } as any,
    ];
    const restored: string[] = [], checked: string[] = [], created: string[] = [];
    const registry = { async list() { return records; }, async put(row: ManagedResource) { const index = records.findIndex(r => r.key === row.key); if (index < 0) records.push(row); else records[index] = row; } };
    const provisioner = {
        async exists(id: string) { checked.push(id); return true; },
        async create(spec: ResourceSpec) { created.push(spec.key); return 'new-' + spec.key; },
        async restorePermissions(row: ManagedResource) { restored.push(row.key); },
    };
    const modules = { ...config().modules, trailmarks: false, intelligence: true };
    await repairResources('g', configuredResources(modules, additional), registry, provisioner);
    assert.ok(restored.includes('CONTACTS') && restored.includes('FUNDS') && restored.includes('EXTRA:chat'));
    assert.ok(restored.every(key => !key.startsWith('TRAILMARK') && !['ATLAS', 'EXTRA:map', 'EXTRA:field'].includes(key)));
    assert.ok(checked.every(id => !id.startsWith('historical-')));
    assert.ok(records.some(r => r.discordId === 'historical-location'));
    const reenabled = await repairResources('g', configuredResources({ ...modules, trailmarks: true }, additional), registry, provisioner);
    assert.ok(reenabled.retained.includes('TRAILMARK:old'));
    assert.ok(!created.includes('TRAILMARK:old'));
    assert.ok(!restored.includes('ATLAS'));
});

test('review cannot silently accept a new server default without the Trailmarks answer', async () => {
    const d = draft();
    d.config.modules!.intelligence = false;
    d.organization!.ranks.push({ guildId: 'g', id: 'rank', name: 'Member', tier: 'LEVEL_1', roleId: 'role' });
    d.organization!.additionalResources.push({ key: 'BOT_COMMANDS', kind: 'CHANNEL', name: 'commands' }, { key: 'BOT_LOGS', kind: 'CHANNEL', name: 'logs' });
    d.editor!.refinement!.step = 'review'; d.editor!.section = 'preview'; d.stage = 'preview';
    let persisted: StoredSetupDraft | undefined = d, saved = 0, provisioned = 0;
    const store: any = {
        async load() { return undefined; }, async organization() { return emptyOrganization(); },
        async loadSetupDraft() { return persisted && structuredClone(persisted); },
        async saveSetupDraft(next: StoredSetupDraft) { persisted = structuredClone(next); },
        async deleteSetupDraft() { persisted = undefined; },
        async saveOrganization(next: ServerConfig) { assert.equal(next.modules.trailmarks, false); saved++; },
    };
    const wizard = new SetupWizard(store, async () => { provisioned++; return 'Ready'; }, true);
    const interaction = () => ({ guildId: 'g', user: { id: 'owner' }, memberPermissions: { has: () => true }, customId: `setup:${persisted!.revision}:confirm`, guild: { id: 'g', roles: { async fetch() { return new Map([['role', { editable: true }]]); } }, members: { async fetchMe() { return {}; } } }, async deferUpdate() {}, async editReply() {} });
    await assert.rejects(wizard.handle(interaction()), /Trailmark choices/);
    assert.equal(saved, 0);
    assert.equal(provisioned, 0);
    persisted!.featureChoices!.trailmarks = true;
    await wizard.handle(interaction());
    assert.equal(saved, 1);
    assert.equal(provisioned, 1);
    assert.equal(persisted, undefined);
});
