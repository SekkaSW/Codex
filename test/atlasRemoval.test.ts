import test from 'node:test';
import assert from 'node:assert/strict';
import { GatewayIntentBits } from 'discord.js';
import { commandDefinitions } from '../src/runtime/commands.js';
import { availableActions, panelRequirement } from '../src/runtime/panels.js';
import { disabledAction, backgroundFeatures } from '../src/runtime/features.js';
import { handleField } from '../src/runtime/handlers/field.js';
import { createBot, route } from '../src/runtime/bot.js';
import { retiredRegistrationCleanup } from '../src/runtime/registration.js';
import { expireEnabledTrailmarks } from '../src/jobs.js';
import { SupabaseRepositories } from '../src/persistence/supabase.js';
import type { ServerConfig } from '../src/domain.js';
import { TrailmarkLifecycle, type AccessSession, type FieldStore, type TrailmarkAccessAdapter } from '../src/field.js';

const config = (trailmarks = false): ServerConfig => ({
    guildId: 'guild', organizationName: 'Example', commandNamespace: 'order',
    confidentialityMarker: '[CONFIDENTIAL]',
    modules: { briefings: true, patrols: true, supply: true, intelligence: true, trailmarks },
});

test('registered commands remove the map surface and provide direct Discord reports', () => {
    const definitions = commandDefinitions('order') as any[];
    assert.equal(definitions.some(command => command.name === 'atlas'), false);
    const trailmark = definitions.find(command => command.name === 'trailmark');
    assert.doesNotMatch(JSON.stringify(trailmark), /atlas/i);
    assert.ok(trailmark.options.some((option: any) => option.name === 'report'));
    const intel = definitions.find(command => command.name === 'intel');
    assert.ok(intel.options.some((option: any) => option.name === 'report'));
    assert.equal(panelRequirement('intel', 'report'), 'BASELINE');
    assert.throws(() => commandDefinitions('atlas'), /conflicts/);
});

test('disabled Trailmarks leave Intel, Contacts and other Discord features available', async () => {
    const actions = async (system: string, enabled = false) =>
        (await availableActions({} as any, {} as any, config(enabled), system, () => true)).map(action => action.name);
    assert.deepEqual(await actions('trailmark'), []);
    assert.deepEqual(await actions('patrol'), []);
    assert.deepEqual(await actions('atlas'), []);
    assert.ok((await actions('intel')).includes('report'));
    assert.equal((await actions('intel')).includes('set-hq'), false);
    assert.equal((await actions('intel', true)).includes('report'), false);
    assert.ok((await actions('intel', true)).includes('set-hq'));
    for (const system of ['contact', 'alliance', 'funds', 'strongbox', 'application', 'assignment', 'supply', 'briefing'])
        assert.ok((await actions(system)).length, `${system} remains usable`);
    assert.deepEqual(backgroundFeatures(config()), { trailmarks: false, intelligence: true });
    assert.equal(disabledAction(config(), 'trailmark', 'leave'), undefined);
    assert.match(disabledAction(config(), 'intel', 'set-hq')!, /not enabled/);
});

test('old map slash commands and Trailmark component forms cannot reach services', async () => {
    const store = new Proxy({ load: async () => config(true) }, {
        get(target, key) {
            if (key in target) return target[key as keyof typeof target];
            throw new Error(`Unexpected service access: ${String(key)}`);
        },
    });
    await assert.rejects(() => route({ guildId: 'guild', commandName: 'atlas', options: { getSubcommand: () => 'link' } }, {} as any, store as any), /removed/);
    await assert.rejects(() => handleField({ guildId: 'guild', user: { id: 'member' }, customId: 'field:member:trail:atlas-form:record/0' }, store as any), /no longer available/);
});

test('registration cleanup targets retired map commands and old Trailmark options only', () => {
    const oldTrailmarkOptions = [{ name: 'create', options: [{ name: 'atlas_location_id' }] }];
    const existing = [
        { id: 'retired', name: 'atlas', type: 1 },
        { id: 'user-menu', name: 'atlas', type: 2 },
        { id: 'unrelated', name: 'custom', type: 1 },
        { id: 'organization', name: 'order', type: 1 },
        { id: 'trail', name: 'trailmark', type: 1, options: oldTrailmarkOptions },
        { id: 'intel-shadow', name: 'intel', type: 1, options: [{ name: 'reports' }] },
    ];
    const result = retiredRegistrationCleanup(existing, 'order');
    assert.deepEqual(result.remove.map(command => command.id), ['retired']);
    assert.deepEqual(result.refresh.map(command => command.name), ['trailmark', 'intel']);
    assert.doesNotMatch(JSON.stringify(result.refresh), /atlas/i);
    assert.deepEqual(retiredRegistrationCleanup([{ id: 'trail', name: 'trailmark', options: [{ name: 'report' }] }]), { remove: [], refresh: [] });
    assert.equal(oldTrailmarkOptions[0]!.options[0]!.name, 'atlas_location_id');
});

test('expiration jobs never read Trailmark sessions in disabled guilds', async () => {
    const expired: string[] = [], revoked: string[] = [];
    await expireEnabledTrailmarks([config(false), { ...config(true), guildId: 'enabled' }], {
        async expire(guild, revoke) {
            expired.push(guild!);
            const session = { id: 'session', guildId: guild!, trailmarkId: 'trail', memberId: 'member', active: true, expiresAt: '2000-01-01T00:00:00Z' };
            await revoke?.(session);
            return [session];
        },
    }, { async revokeTrailmark(guild) { revoked.push(guild); } });
    assert.deepEqual(expired, ['enabled']);
    assert.deepEqual(revoked, ['enabled']);
});

test('leaving a disabled Trailmark only revokes the caller and can retry failed cleanup', async () => {
    const own: AccessSession = { id: 'own', guild_id: 'guild', trailmark_id: 'trail', discord_member_id: 'member', expires_at: '2100-01-01T00:00:00Z', state: 'ACTIVE', active: true };
    const other: AccessSession = { ...own, id: 'other', discord_member_id: 'another-member' };
    const calls: string[] = [], revoked: string[] = [];
    const store = {
        async trailmark(guild: string, action: string, member: string, id?: string) {
            calls.push(action);
            assert.equal(guild, 'guild');
            assert.equal(member, 'member');
            if (action === 'leave') { own.state = 'REVOKING'; own.active = false; return {}; }
            // Deliberately include another member to verify the cleanup's defensive scope.
            if (action === 'sessions') return [own, other].filter(session => session.state !== 'CLOSED');
            if (action === 'get') return { id: 'trail', guild_id: 'guild' };
            assert.equal(id, own.id);
            if (action === 'session-revoke') { own.state = 'REVOKING'; return {}; }
            if (action === 'session-closed') { own.state = 'CLOSED'; return {}; }
            throw new Error(`Trailmarks are disabled: ${action}`);
        },
    } as unknown as FieldStore;
    let fail = true;
    const adapter = {
        async revoke(_trailmark: unknown, member: string) {
            if (fail) throw new Error('Discord unavailable');
            revoked.push(member);
        },
        async ensure() { throw new Error('Cleanup must not create channels'); },
        async grant() { throw new Error('Cleanup must not grant access'); },
        async eligible() { throw new Error('Cleanup must not require eligibility'); },
    } as unknown as TrailmarkAccessAdapter;
    const lifecycle = new TrailmarkLifecycle(store, adapter);
    await assert.rejects(() => lifecycle.leave('guild', 'member'), /pending retry/);
    assert.equal(own.state, 'REVOKING');
    fail = false;
    await lifecycle.leave('guild', 'member');
    assert.equal(own.state, 'CLOSED');
    assert.equal(other.state, 'ACTIVE');
    assert.deepEqual(revoked, ['member']);
    assert.equal(calls.includes('pending'), false);
});

test('configuration reads and writes ignore retired or unknown module keys', async () => {
    let saved: any;
    const client: any = {
        from(table: string) {
            return {
                select() { return this; }, eq() { return this; },
                async limit() {
                    return { data: [{ guild_id: 'guild', organization_name: 'Example', command_namespace: 'order', confidentiality_marker: '[CONFIDENTIAL]', server_modules: [{ module_key: 'atlas', enabled: true }, { module_key: 'trailmarks', enabled: false }, { module_key: 'constructor', enabled: true }] }], error: null };
                },
                async upsert(value: any) { if (table === 'server_modules') saved = value; return { data: null, error: null }; },
            };
        },
    };
    const repository = new SupabaseRepositories(client);
    const loaded = await repository.server('guild');
    assert.equal(loaded!.modules.trailmarks, false);
    assert.equal(Object.hasOwn(loaded!.modules, 'atlas'), false);
    assert.equal(Object.hasOwn(loaded!.modules, 'constructor'), false);
    await repository.saveServer({ ...config(), modules: { ...config().modules, atlas: true } } as any);
    assert.equal(saved.some((row: any) => row.module_key === 'atlas'), false);
});

test('the Discord client no longer requests presence for a map integration', async () => {
    const previous = process.env.CODEX_DISCORD_PRESENCE;
    process.env.CODEX_DISCORD_PRESENCE = 'true';
    const client = createBot({} as any);
    try {
        assert.equal(client.options.intents.has(GatewayIntentBits.GuildPresences), false);
    } finally {
        await client.destroy();
        if (previous === undefined) delete process.env.CODEX_DISCORD_PRESENCE;
        else process.env.CODEX_DISCORD_PRESENCE = previous;
    }
});
