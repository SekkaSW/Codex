import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection } from 'discord.js';
import { testDatabase, fixtureConfig, fixtureOrganization } from './database.js';
import { SupabaseRepositories } from '../src/persistence/supabase.js';
import { handleNativeIntelligence } from '../src/runtime/nativeIntelligence.js';
import { handleIntelligence } from '../src/runtime/handlers/intelligence.js';
import { interactionUuid } from '../src/runtime/interactions.js';
import { BridgeCoordinator } from '../src/bridge.js';
import type { ReportRow } from '../src/intelligence.js';

async function fixture() {
    const { db, client } = await testDatabase();
    const repo = new SupabaseRepositories(client);
    const config = { ...fixtureConfig(), modules: { ...fixtureConfig().modules, intelligence: true, trailmarks: false } };
    const org = fixtureOrganization();
    org.permissions = [
        { guildId: 'g', roleId: 'member-role', tier: 'BASELINE' },
        { guildId: 'g', roleId: 'staff-role', tier: 'LEVEL_3' }
    ];
    await repo.saveOrganization(config, org, 'admin');
    for (const memberId of ['author', 'other'])
        await repo.commitMember(undefined, { guildId: 'g', memberId, displayName: memberId, status: 'ACTIVE', notes: [], version: 0, dutyIds: [], entryIds: [] }, 'admin', 'MEMBER_SYNCED', 'Synthetic fixture');
    const state = { roles: ['member-role'], modal: null as any, output: null as any, sends: 0, lostResponse: false, trailmarkCalls: 0, acknowledgements: 0 };
    const messages = new Collection<string, any>();
    const channel: any = {
        id: 'reports', type: 0, guildId: 'g', isTextBased: () => true,
        async send(payload: any) {
            const message = { id: `message-${++state.sends}`, author: { id: 'bot' }, ...payload };
            messages.set(message.id, message);
            if (state.lostResponse) { state.lostResponse = false; throw new Error('Synthetic response loss after publication'); }
            return message;
        },
        messages: { async fetch(input: any) { return typeof input === 'string' ? messages.get(input) : messages; } }
    };
    const guild: any = {
        id: 'g', client: { user: { id: 'bot' } },
        channels: { async fetch(id: string) { return id === 'reports' ? channel : undefined; } },
        roles: { async fetch() { return new Map(org.permissions.map(p => [p.roleId, {}])); } },
        members: { async fetch() { return { roles: { cache: new Map(state.roles.map(r => [r, {}])) }, permissions: { has: () => false } }; } }
    };
    const store: any = Object.assign(Object.create(repo), {
        load: async () => config,
        permissionRoles: async () => org.permissions,
        list: async () => [{ guildId: 'g', key: 'REPORT_CATCHALL', discordId: 'reports', kind: 'CHANNEL' }],
        trailmark: async () => { state.trailmarkCalls++; throw new Error('No Trailmark dependency is allowed in Discord-only reporting'); }
    });
    const command = (id = crypto.randomUUID()): any => ({
        id, guildId: 'g', guild, channelId: 'commands', user: { id: 'author' }, commandName: 'intel',
        options: { getSubcommand: () => 'report' }, isModalSubmit: () => false,
        async showModal(value: any) { state.modal = value; }, async deferReply() { state.acknowledgements++; },
        async editReply(value: any) { state.output = value; }
    });
    const submit = (opening: any, summary = 'A routine observation'): any => ({
        ...opening, id: crypto.randomUUID(), commandName: undefined, customId: state.modal.custom_id,
        isModalSubmit: () => true,
        fields: { getTextInputValue: (key: string) => ({ subject: 'Observation', location: 'Town', summary, details: '', follow_up: '' }[key] ?? '') }
    });
    return { db, repo, config, org, state, store, command, submit };
}

test('Discord-only report forms publish once without Trailmarks; confidentiality still blocks Alliance transfer', async () => {
    const f = await fixture();
    try {
        const normal = f.command();
        assert.equal(await handleNativeIntelligence(normal, f.store), true);
        assert.equal(f.state.modal.title, 'Intelligence report');
        const submission = f.submit(normal);
        await handleNativeIntelligence(submission, f.store);
        await handleNativeIntelligence(submission, f.store);
        assert.equal(f.state.sends, 1);
        assert.match(f.state.output.content, /already saved/);
        const secret = f.command();
        await handleNativeIntelligence(secret, f.store);
        await handleNativeIntelligence(f.submit(secret, '[cOnFiDeNtIaL] Local information'), f.store);
        assert.match(f.state.output.content, /will not be shared/);
        const rows = await f.repo.intelligence<ReportRow[]>('g', 'reports', 'author');
        assert.equal(rows.length, 2);
        assert.ok(rows.every(r => r.source_trailmark_id === null && r.delivery_status === 'PUBLISHED'));
        assert.equal(rows.filter(r => r.confidential).length, 1);
        assert.equal(f.state.trailmarkCalls, 0);
        assert.equal((await f.db.query('select * from trailmarks')).rows.length, 0);

        await f.repo.saveOrganization({ ...fixtureConfig('remote'), modules: { ...fixtureConfig().modules, intelligence: true, trailmarks: false } }, { ...fixtureOrganization('remote'), ranks: [], branches: [], edges: [] }, 'admin');
        await f.repo.bridge('g', 'setup', 'admin', undefined, { remote: 'remote', name: 'Remote', protocol: 'codex-v1' });
        await f.repo.bridge('remote', 'setup', 'admin', undefined, { remote: 'g', name: 'Local', protocol: 'codex-v1' });
        assert.deepEqual(await new BridgeCoordinator(f.repo).drain('g', '[CONFIDENTIAL]'), { delivered: 1, failed: 0 });
        const remote = await f.repo.intelligence<ReportRow[]>('remote', 'reports', 'admin');
        assert.equal(remote.length, 1);
        assert.doesNotMatch(remote[0]!.body, /confidential/i);
    } finally { await f.db.close(); }
});

test('Direct report forms recheck owner, channel, membership, roles, expiry and current feature flags', async () => {
    const f = await fixture();
    try {
        const opening = f.command();
        await handleNativeIntelligence(opening, f.store);
        const submission = f.submit(opening);
        const originalLoad = f.store.load;
        f.store.load = async () => { assert.ok(f.state.acknowledgements > 0, 'modal is acknowledged before remote authorization'); return originalLoad(); };
        await assert.rejects(handleNativeIntelligence({ ...submission, user: { id: 'other' } }, f.store), /another member/);
        await assert.rejects(handleNativeIntelligence({ ...submission, channelId: 'other-channel' }, f.store), /original report form/);
        await assert.rejects(handleNativeIntelligence({ ...submission, guildId: 'foreign' }, f.store), /original Discord server/);
        f.state.roles = [];
        await assert.rejects(handleNativeIntelligence(submission, f.store), /BASELINE/);
        f.state.roles = ['member-role'];
        await f.db.query("update members set status='INACTIVE' where guild_id='g' and discord_member_id='author'");
        await assert.rejects(handleNativeIntelligence(submission, f.store), /membership must be active/);
        await f.db.query("update members set status='ACTIVE' where guild_id='g' and discord_member_id='author'");
        f.config.modules.trailmarks = true;
        await assert.rejects(handleNativeIntelligence(submission, f.store), /Use \/trailmark report/);
        f.config.modules.trailmarks = false;
        f.config.modules.intelligence = false;
        await assert.rejects(handleNativeIntelligence(submission, f.store), /Intelligence is not enabled/);
        f.config.modules.intelligence = true;
        await f.db.query("update native_forms set expires_at=now()-interval '1 second' where id=$1", [interactionUuid(opening.id)]);
        await assert.rejects(handleNativeIntelligence(submission, f.store), /expired/);
        assert.equal((await f.db.query('select * from intel_reports')).rows.length, 0);
        assert.equal(f.state.trailmarkCalls, 0);
    } finally { await f.db.close(); }
});

test('Saved direct report recovers a lost Discord response without another report or publication', async () => {
    const f = await fixture();
    try {
        const opening = f.command();
        await handleNativeIntelligence(opening, f.store);
        const submission = f.submit(opening);
        f.state.lostResponse = true;
        await handleNativeIntelligence(submission, f.store);
        assert.match(f.state.output.content, /is saved.*needs recovery/);
        await handleNativeIntelligence(submission, f.store);
        assert.match(f.state.output.content, /already saved/);
        assert.equal(f.state.sends, 1);
        assert.equal((await f.db.query('select * from intel_reports')).rows.length, 1);
        assert.equal(f.state.trailmarkCalls, 0);
    } finally { await f.db.close(); }
});

test('With Trailmarks off, existing reports can be delivered by their author or Advisors without an HQ session', async () => {
    const f = await fixture();
    try {
        const id = crypto.randomUUID();
        await f.repo.intelligence('g', 'report-create', 'author', id, { body: 'Retained report', channel: 'commands', report_type: 'General' });
        await f.db.query("update intel_reports set delivery_status='CAPTURED' where id=$1", [id]);
        const input = { ...f.command(), commandName: undefined, customId: `intel:other:intel:deliver:${id}`, user: { id: 'other' } };
        await assert.rejects(handleIntelligence(input, f.store), /LEVEL_3/);
        await handleIntelligence({ ...input, customId: `intel:author:intel:deliver:${id}`, user: { id: 'author' } }, f.store);
        assert.match(f.state.output.content, /No HQ visit is required/);
        assert.equal(f.state.trailmarkCalls, 0);
        assert.equal(f.state.sends, 1);
        f.state.roles = ['staff-role'];
        await handleIntelligence(input, f.store);
        assert.equal(f.state.sends, 1);
        await assert.rejects(handleIntelligence({ ...input, customId: `intel:other:intel:set-hq:${crypto.randomUUID()}` }, f.store), /Trailmarks are not enabled/);
        assert.equal(f.state.trailmarkCalls, 0);
    } finally { await f.db.close(); }
});
