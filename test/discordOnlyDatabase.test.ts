import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { testDatabase } from './database.js';
import { FieldRepository } from '../src/persistence/field.js';
import { DurableDelivery, IntelligencePipeline, type ContactRow, type ReportRow } from '../src/intelligence.js';
import { BridgeCoordinator } from '../src/bridge.js';

async function configuredDatabase() {
    const state = await testDatabase();
    await state.db.exec(`
      insert into server_config(guild_id,organization_name,command_namespace) values('a','Example','example'),('b','Peer','peer');
      insert into server_modules values('a','trailmarks',false),('a','intelligence',true),('b','trailmarks',false),('b','intelligence',true);
      insert into members(guild_id,discord_member_id,display_name,status) values('a','member','Member','ACTIVE'),('a','inactive','Inactive','INACTIVE'),('b','member','Member','ACTIVE');
    `);
    return { ...state, store: new FieldRepository(state.client) };
}

const reportInput = (body: string) => ({ body, channel: 'commands', report_type: 'General', metadata: { location: 'Town' } });

test('Discord-only migration removes Atlas RPCs and closes access to retained Atlas records', async () => {
    const { db } = await testDatabase();
    try {
        assert.deepEqual((await db.query("select proname from pg_proc where pronamespace='public'::regnamespace and proname like '%atlas%'")).rows, []);
        assert.deepEqual((await db.query("select proname from pg_proc where pronamespace='public'::regnamespace and lower(prosrc) ~ '(atlas_discord_links|atlas_identities|atlas_profiles|atlas_trailmark_access_requests|atlas_trailmark_drops|atlas_visits|atlas_live_positions|codex_atlas|create_atlas_|claim_atlas_|get_atlas_|unlink_atlas_|request_atlas_|submit_atlas_|pending_atlas_|complete_atlas_|record_atlas_|touch_atlas_|upsert_atlas_|remove_atlas_)'")).rows, []);
        assert.deepEqual((await db.query("select proname from pg_proc where pronamespace='public'::regnamespace and has_function_privilege('anon',oid,'execute')")).rows, []);
        const atlasTables = (await db.query<{ relname: string }>("select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' and relname like 'atlas_%' order by relname")).rows;
        assert.equal(atlasTables.length, 7);
        await db.exec('set role service_role');
        for (const { relname } of atlasTables) {
            await assert.rejects(db.query(`select * from ${relname}`), /permission denied/);
            await assert.rejects(db.query(`delete from ${relname}`), /permission denied/);
        }
        await assert.rejects(db.query("select create_atlas_discord_link_code('a','member',now()+interval '5 minutes')"), /does not exist/);
        await db.exec('reset role');
        assert.deepEqual((await db.query("select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity")).rows, []);
    } finally { await db.close(); }
});

test('Discord-only populated upgrade preserves records and Trailmark enablement while sanitizing retired settings', async () => {
    const trailmark = crypto.randomUUID(), session = crypto.randomUUID(), visit = crypto.randomUUID(), access = crypto.randomUUID(), drop = crypto.randomUUID();
    const report = crypto.randomUUID(), note = crypto.randomUUID();
    const draft: any = {
        guildId: 'old', ownerId: 'owner', stage: 'identity', revision: 4,
        updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
        config: { guildId: 'old', organizationName: 'Atlas is a valid group name', commandNamespace: 'old', modules: { atlas: true, trailmarks: true, supply: true } },
        organization: { resources: [{ key: 'ATLAS', discordId: 'map-channel', kind: 'CHANNEL' }, { key: 'ROSTER', discordId: 'roster', kind: 'CHANNEL' }], additionalResources: [{ key: 'ATLAS', kind: 'CHANNEL', name: 'Map' }, { key: 'EXTRA:custom', kind: 'CHANNEL', name: 'atlas' }] },
        resourceSelections: ['ATLAS', 'ROSTER'], editor: { section: 'identity', refinement: { step: 'atlas', history: [{ step: 'features' }, { step: 'atlas' }] } },
        messageConversation: { channelId: 'conversation', textPrompt: { action: 'answer', content: 'Atlas question' } }
    };
    const { db, client } = await testDatabase(async (db, file) => {
        if (file !== '015_discord_only.sql') return;
        await db.exec(`
          insert into server_config(guild_id,organization_name,command_namespace,additional_resources) values('old','Existing','old','[{"key":"ATLAS","name":"Map","kind":"CHANNEL"},{"key":"EXTRA:custom","name":"atlas","kind":"CHANNEL"}]'),('disabled','Disabled','disabled','[]');
          insert into server_modules values('old','atlas',true),('old','trailmarks',true),('disabled','atlas',true),('disabled','trailmarks',false),('disabled','patrols',true);
          insert into managed_resources(guild_id,resource_key,discord_id,resource_kind) values('old','ATLAS','map-channel','CHANNEL'),('old','ROSTER','roster','CHANNEL');
          insert into members(guild_id,discord_member_id,display_name,status) values('old','member','Member','ACTIVE');
        `);
        await db.query("insert into trailmarks(id,guild_id,slug,name,channel_id,atlas_id) values($1,'old','camp','Camp','camp-channel','old-map-id')", [trailmark]);
        await db.query("insert into trailmark_sessions(id,guild_id,trailmark_id,discord_member_id,expires_at,state) values($1,'old',$2,'member',now()+interval '1 hour','ACTIVE')", [session, trailmark]);
        await db.query("insert into atlas_visits(id,guild_id,discord_user_id,trailmark_id,session_id) values($1,'old','member',$2,$3)", [visit, trailmark, session]);
        await db.query("insert into atlas_trailmark_access_requests(id,guild_id,discord_user_id,trailmark_id,status) values($1,'old','member',$2,'PROCESSING')", [access, trailmark]);
        await db.query("insert into atlas_trailmark_drops(id,guild_id,discord_user_id,trailmark_id,payload,status) values($1,'old','member',$2,'{\"body\":\"Historical draft\"}','PENDING')", [drop, trailmark]);
        await db.query("insert into intel_reports(id,guild_id,body,source,source_trailmark_id,created_at) values($1,'old','Preserved report','codex',$2,now())", [report, trailmark]);
        await db.query("insert into member_notes(id,guild_id,discord_member_id,author_id,body) values($1,'old','member','admin','Preserved note')", [note]);
        await db.query("insert into setup_drafts(guild_id,owner_id,stage,revision,payload,expires_at) values('old','owner','identity',4,$1,now()+interval '1 hour')", [draft]);
    });
    try {
        assert.deepEqual((await db.query("select guild_id,enabled from server_modules where module_key='trailmarks' order by guild_id")).rows, [{ guild_id: 'disabled', enabled: false }, { guild_id: 'old', enabled: true }]);
        assert.equal((await db.query<{ enabled: boolean }>("select enabled from server_modules where guild_id='disabled' and module_key='patrols'")).rows[0]!.enabled, false);
        assert.equal((await db.query("select * from server_modules where module_key='atlas'")).rows.length, 0);
        assert.equal((await db.query("select * from managed_resources where resource_key='ATLAS'")).rows.length, 0);
        assert.equal((await db.query("select * from managed_resources where resource_key='ROSTER'")).rows.length, 1);
        assert.equal((await db.query("select * from intel_reports where id=$1", [report])).rows.length, 1);
        assert.equal((await db.query("select * from member_notes where id=$1", [note])).rows.length, 1);
        assert.equal((await db.query<{ state: string }>("select state from trailmark_sessions where id=$1", [session])).rows[0]!.state, 'ACTIVE');
        assert.equal((await db.query<{ atlas_id: string }>("select atlas_id from trailmarks where id=$1", [trailmark])).rows[0]!.atlas_id, 'old-map-id');
        assert.equal((await db.query<{ status: string }>("select status from atlas_trailmark_access_requests where id=$1", [access])).rows[0]!.status, 'REJECTED');
        assert.equal((await db.query<{ status: string; payload: unknown }>("select status,payload from atlas_trailmark_drops where id=$1", [drop])).rows[0]!.status, 'REJECTED');
        assert.ok((await db.query<{ ended_at: string }>("select ended_at from atlas_visits where id=$1", [visit])).rows[0]!.ended_at);
        const saved = (await db.query<{ payload: any }>("select payload from setup_drafts where guild_id='old'")).rows[0]!.payload;
        assert.equal(saved.config.organizationName, draft.config.organizationName);
        assert.equal(saved.config.modules.atlas, undefined);
        assert.equal(saved.config.modules.supply, true);
        assert.equal(saved.config.modules.trailmarks, true);
        assert.deepEqual(saved.resourceSelections, ['ROSTER']);
        assert.deepEqual(saved.organization.additionalResources, [{ key: 'EXTRA:custom', kind: 'CHANNEL', name: 'atlas' }]);
        assert.equal(saved.editor.refinement.step, 'review');
        assert.equal(saved.messageConversation.textPrompt, undefined);
        assert.equal((await db.query("select * from audit_events where event_type='ATLAS_RETIRED'")).rows.length, 2);
        await assert.rejects(db.exec("insert into server_modules values('old','atlas',true)"), /check constraint/);
        await assert.rejects(db.exec("insert into managed_resources(guild_id,resource_key,discord_id,resource_kind) values('old','ATLAS','new-map','CHANNEL')"), /check constraint/);
        await assert.rejects(new FieldRepository(client).trailmark('old', 'atlas', 'admin', trailmark, { atlas_id: 'new-id' }), /Unknown Trailmark action/);
    } finally { await db.close(); }
});

test('Direct Discord reports require the selected mode and membership, are idempotent and reject conflicting identities', async () => {
    const { db, store } = await configuredDatabase();
    try {
        await db.exec('set role service_role');
        const id = crypto.randomUUID(), input = reportInput('An observation.');
        const row = await store.intelligence<ReportRow>('a', 'report-create', 'member', id, input);
        assert.equal(row.id, id); assert.equal(row.source_trailmark_id, null); assert.equal(row.delivery_status, 'AT_HQ');
        assert.equal(row.author_id, 'member'); assert.equal(row.reporter_id, 'member'); assert.equal(row.source_channel_id, 'commands');
        assert.equal(row.adapter_metadata.directDiscord, true);
        assert.equal((await store.intelligence<ReportRow>('a', 'report-create', 'member', id, input)).id, id);
        await assert.rejects(store.intelligence('b', 'report-create', 'member', id, input), /identity/);
        await assert.rejects(store.intelligence('a', 'report-create', 'inactive', crypto.randomUUID(), input), /active organization membership/);
        await assert.rejects(store.intelligence('a', 'report-create', 'stranger', crypto.randomUUID(), input), /active organization membership/);
        await assert.rejects(store.intelligence('a', 'report-create', 'member', id, reportInput('Changed contents.')), /identity/);
        await assert.rejects(store.intelligence('a', 'report-create', 'member', id, { ...input, channel: 'elsewhere' }), /identity/);
        await assert.rejects(store.intelligence('a', 'report-create', 'member', crypto.randomUUID(), reportInput(' ')), /Invalid direct/);
        await assert.rejects(store.intelligence('a', 'report-create', 'member', crypto.randomUUID(), reportInput('x'.repeat(4001))), /Invalid direct/);
        await assert.rejects(store.intelligence('a', 'report-create', 'member', crypto.randomUUID(), { ...input, channel: '' }), /Invalid direct/);
        await assert.rejects(store.intelligence('a', 'report-create', 'member', crypto.randomUUID(), { ...input, metadata: [] }), /Invalid direct/);
        await db.exec("update server_modules set enabled=true where guild_id='a' and module_key='trailmarks'");
        await assert.rejects(store.intelligence('a', 'report-create', 'member', crypto.randomUUID(), input), /Use \/trailmark report/);
        await db.exec("update server_modules set enabled=false where guild_id='a' and module_key in('trailmarks','intelligence')");
        await assert.rejects(store.intelligence('a', 'report-create', 'member', crypto.randomUUID(), input), /Intelligence is not enabled/);
        await db.exec('reset role');
        assert.equal((await db.query("select * from intel_reports where guild_id='a'")).rows.length, 1);
        assert.equal((await db.query("select * from audit_events where guild_id='a' and event_type='INTEL_REPORT-CREATE'")).rows.length, 1);
        await db.exec('set role anon');
        await assert.rejects(store.intelligence('a', 'report-create', 'member', crypto.randomUUID(), input), /permission denied/);
        await db.exec('reset role');
    } finally { await db.close(); }
});

test('With Trailmarks off, direct reports still classify, publish, forward Contacts and bridge only non-confidential reports', async () => {
    const { db, store } = await configuredDatabase();
    try {
        await store.intelligence('a', 'topic-save', 'admin', undefined, { name: 'Commerce', keywords: ['trade'], priority: 0 });
        const contact = await store.intelligence<ContactRow>('a', 'contact-create', 'admin', crypto.randomUUID(), { name: 'Merchant', kind: 'CONTACT' });
        await store.bridge('a', 'setup', 'admin', undefined, { remote: 'b', name: 'Peer', protocol: 'codex-v1' });
        await store.bridge('b', 'setup', 'admin', undefined, { remote: 'a', name: 'Example', protocol: 'codex-v1' });
        const sends: Array<{ channel: string; key: string }> = [], publisher = { async send(channel: string, key: string) { sends.push({ channel, key }); return 'message-' + sends.length; }, async recover() { return undefined; } };
        const pipeline = new IntelligencePipeline(store, new DurableDelivery(store, publisher), { async topic(topic) { return topic?.name ?? 'catchall'; }, async contact() { return 'contact-forum'; } });
        const normal = crypto.randomUUID(), privateId = crypto.randomUUID();
        for (const [id, body] of [[normal, 'trade observations'], [privateId, '[cOnFiDeNtIaL] trade observations']] as const) {
            await store.intelligence('a', 'report-create', 'member', id, reportInput(body));
            await store.intelligence('a', 'report-links', 'member', id, { ids: [contact.id] });
            await pipeline.process('a', id);
        }
        assert.equal(sends.length, 4);
        assert.deepEqual(sends.map(x => x.channel), ['Commerce', 'contact-forum', 'Commerce', 'contact-forum']);
        await new BridgeCoordinator(store).drain('a', '[CONFIDENTIAL]');
        await pipeline.batch('b');
        assert.equal((await store.intelligence<ReportRow[]>('b', 'reports', 'admin')).length, 1);
        assert.equal((await store.intelligence<ReportRow>('a', 'report-get', 'admin', privateId)).confidential, true);
        await pipeline.batch('a'); await pipeline.batch('b'); await new BridgeCoordinator(store).drain('a', '[CONFIDENTIAL]');
        assert.equal(sends.length, 5);
        assert.equal((await db.query<{ n: number }>('select count(*)::int n from trailmarks')).rows[0]!.n, 0);
        assert.equal((await db.query<{ n: number }>('select count(*)::int n from trailmark_sessions')).rows[0]!.n, 0);
    } finally { await db.close(); }
});

test('Disabled Trailmarks rejects new work but existing sessions can still be revoked and closed', async () => {
    const { db, store } = await configuredDatabase();
    try {
        await db.exec("update server_modules set enabled=true where guild_id='a' and module_key='trailmarks'");
        const trailmark = await store.trailmark('a', 'create', 'admin', undefined, { name: 'Camp' });
        const session = await store.trailmark<any>('a', 'access', 'member', trailmark.id);
        await db.exec("update server_modules set enabled=false where guild_id='a' and module_key='trailmarks'");
        await assert.rejects(store.trailmark('a', 'create', 'admin', undefined, { name: 'Hidden' }), /Trailmarks are not enabled/);
        await assert.rejects(store.trailmark('a', 'access', 'member', trailmark.id), /Trailmarks are not enabled/);
        await assert.rejects(store.trailmark('a', 'report', 'member', trailmark.id, { id: crypto.randomUUID(), body: 'Hidden' }), /Trailmarks are not enabled/);
        await store.trailmark('a', 'leave', 'member');
        assert.equal((await store.trailmark<any[]>('a', 'sessions', 'member'))[0]!.state, 'REVOKING');
        assert.equal((await store.trailmark('a', 'get', 'member', trailmark.id)).id, trailmark.id);
        await store.trailmark('a', 'session-revoke', 'member', session.id);
        await store.trailmark('a', 'session-closed', 'member', session.id);
        assert.deepEqual(await store.trailmark('a', 'sessions', 'member'), []);
        assert.equal((await db.query<{ n: number }>('select count(*)::int n from trailmarks')).rows[0]!.n, 1);
    } finally { await db.close(); }
});

test('Discord-only migration has an identical CLI deployment mirror', async () => {
    const canonical = await readFile(new URL('../../migrations/015_discord_only.sql', import.meta.url), 'utf8');
    const directory = new URL('../../supabase/migrations/', import.meta.url);
    const names = (await readdir(directory)).filter(name => name.endsWith('_discord_only_optional_trailmarks.sql'));
    assert.equal(names.length, 1);
    assert.equal(await readFile(new URL(names[0]!, directory), 'utf8'), canonical);
});

test('Configuration writes cannot re-enable Atlas and preserve valid pending feature answers', async () => {
    const { db } = await testDatabase();
    try {
        const organization = { permissions: [], ranks: [], branches: [], edges: [], duties: [], groups: [], entries: [], resources: [], additionalResources: [{ key: 'ATLAS', kind: 'CHANNEL', name: 'Retired map' }, { key: 'EXTRA:custom', kind: 'CHANNEL', name: 'atlas' }] };
        const config = { guildId: 'new', organizationName: 'Example', commandNamespace: 'example', confidentialityMarker: '[PRIVATE]', modules: { atlas: false, trailmarks: false, intelligence: true, patrols: true, supply: false, briefings: false } };
        await db.exec('set role service_role');
        await db.query('select codex_save_organization($1,$2,$3)', [config, organization, 'admin']);
        assert.equal((await db.query("select * from server_modules where module_key='atlas'")).rows.length, 0);
        assert.equal((await db.query<{ enabled: boolean }>("select enabled from server_modules where guild_id='new' and module_key='patrols'")).rows[0]!.enabled, false);
        assert.deepEqual((await db.query<{ additional_resources: unknown }>("select additional_resources from server_config where guild_id='new'")).rows[0]!.additional_resources, [{ key: 'EXTRA:custom', kind: 'CHANNEL', name: 'atlas' }]);
        await assert.rejects(db.query('select codex_save_organization($1,$2,$3)', [{ ...config, modules: { ...config.modules, atlas: true } }, organization, 'admin']), /Atlas has been removed/);
        const draft = { guildId: 'new', ownerId: 'admin', stage: 'modules', revision: 0, config, organization, updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(), editor: { section: 'identity', page: 0, refinement: { step: 'features', pending: { kind: 'features', features: ['supply'], review: true } } } };
        await db.query('select codex_save_draft($1)', [draft]);
        let payload = (await db.query<{ payload: any }>("select payload from setup_drafts where guild_id='new'")).rows[0]!.payload;
        assert.equal(payload.config.modules.atlas, undefined);
        assert.deepEqual(payload.editor.refinement.pending, { kind: 'features', features: ['supply'], review: true });
        await assert.rejects(db.query('select codex_save_draft($1)', [{ ...draft, revision: 1, config: { ...config, modules: { ...config.modules, atlas: true } } }]), /Atlas has been removed/);
        await db.query('select codex_save_draft($1)', [{ ...draft, revision: 1, editor: { ...draft.editor, refinement: { step: 'features', pending: { kind: 'features', features: ['atlas', 'supply'], review: true } } } }]);
        payload = (await db.query<{ payload: any }>("select payload from setup_drafts where guild_id='new'")).rows[0]!.payload;
        assert.deepEqual(payload.editor.refinement.pending, { kind: 'features', features: ['supply'], review: false });
        await db.exec('reset role');
    } finally { await db.close(); }
});
