import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationFlagsBitField, ChannelType, ChatInputCommandInteraction, Client, GatewayIntentBits, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import type { StoredSetupDraft } from '../src/setup.js';
import { emptyOrganization } from '../src/administration.js';
import { route } from '../src/runtime/bot.js';
import { MessageSetupWizard } from '../src/runtime/messageSetup.js';

const guildId = '1550000000000000001', channelId = '1550000000000000002', ownerId = '1550000000000000003';

/** Exercise the real interaction's cache-only getters; Discord HTTP remains a fake boundary. */
function fixture(options: { cachedGuild?: boolean; cachedChannel?: boolean; privateThread?: boolean; cacheFetches?: boolean } = {}) {
    const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.MessageContent] });
    const events: string[] = [], sent: any[] = [], replies: any[] = [], acknowledgements: any[] = [];
    const channels = new Map<string, any>();
    let draft: StoredSetupDraft | undefined, writes = 0, administrator = true, sequence = 1550000000000000100n;
    let guildFailure: Error | undefined, channelFailure: Error | undefined, threadFailure = false, threadCreates = 0;
    let missingChannel = false;
    const clientPermissions = new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
        ...(options.privateThread ? [PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads] : [])]);
    function makeChannel(id: string, type: ChannelType): any {
        const channel: any = {
            id, guildId, type, archived: false,
            permissionsFor: () => clientPermissions,
            members: { async add(member: string) { assert.equal(member, ownerId); } },
            async setArchived(value: boolean) { channel.archived = value; },
            async send(payload: any) {
                events.push('send');
                const message = { id: String(++sequence), channelId: id, ...payload };
                sent.push(message);
                return message;
            },
            threads: { async create(settings: any) {
                threadCreates++;
                assert.equal(settings.type, ChannelType.PrivateThread);
                assert.equal(settings.invitable, false);
                if (threadFailure) throw new Error('Synthetic uncertain thread creation');
                return makeChannel('1550000000000000004', ChannelType.PrivateThread);
            } },
        };
        channels.set(id, channel);
        return channel;
    }
    const parent = makeChannel(channelId, ChannelType.GuildText);
    const guild: any = {
        id: guildId,
        members: {
            _add(member: any) { return member; },
            async fetch(request: any) {
                events.push('administrator');
                assert.deepEqual(request, { user: ownerId, force: true });
                return { permissions: new PermissionsBitField(administrator ? PermissionFlagsBits.Administrator : 0n) };
            },
            async fetchMe() { return { id: '1550000000000000005' }; },
        },
        channels: { async fetch(id: string) {
            events.push('channel-fetch');
            if (channelFailure) throw channelFailure;
            const channel = missingChannel ? null : channels.get(id) ?? null;
            if (channel && options.cacheFetches !== false) client.channels.cache.set(channel.id, channel);
            return channel;
        } },
    };
    client.guilds.fetch = (async (id: string) => {
        events.push('guild-fetch');
        assert.equal(id, guildId);
        if (guildFailure) throw guildFailure;
        if (options.cacheFetches !== false) client.guilds.cache.set(guild.id, guild);
        return guild;
    }) as any;
    Object.defineProperty(client, 'application', { value: { async fetch() {
        return { flags: new ApplicationFlagsBitField(ApplicationFlagsBitField.Flags.GatewayMessageContentLimited) };
    } } });
    client.rest.get = client.rest.post = client.rest.patch = (async () => { throw new Error('Unexpected real Discord HTTP request'); }) as any;
    if (options.cachedGuild) client.guilds.cache.set(guildId, guild);
    if (options.cachedChannel) client.channels.cache.set(channelId, parent);

    const store: any = {
        async load() { return undefined; },
        async organization() { return emptyOrganization(); },
        async loadSetupDraft() { return draft && structuredClone(draft); },
        async saveSetupDraft(value: StoredSetupDraft) {
            events.push('draft-write');
            if (draft) assert.equal(value.revision, draft.revision + 1);
            writes++;
            draft = structuredClone(value);
        },
        async deleteSetupDraft() { throw new Error('Unexpected draft deletion'); },
        async saveOrganization() { throw new Error('Setup start must not apply production configuration'); },
    };
    const wizard = new MessageSetupWizard(store, async () => { throw new Error('Setup start must not provision resources'); });
    function interaction(context: 'guild' | 'dm' | 'missing-channel' = 'guild'): ChatInputCommandInteraction {
        const user = { id: ownerId, username: 'SyntheticOwner', discriminator: '0', avatar: null };
        const i = Reflect.construct(ChatInputCommandInteraction, [client, {
            id: String(++sequence), application_id: '1550000000000000006', type: 2, token: 'synthetic-interaction-token', version: 1,
            ...(context === 'dm' ? { user } : { guild_id: guildId,
                member: { user, permissions: '8', roles: [], joined_at: '2026-12-26T00:00:00Z', deaf: false, mute: false } }),
            ...(context === 'missing-channel' ? {} : { channel: { id: channelId, type: context === 'dm' ? 1 : 0 } }),
            context: context === 'dm' ? 1 : 0, authorizing_integration_owners: context === 'dm' ? {} : { '0': guildId }, entitlements: [],
            data: { id: '1550000000000000007', name: 'server', type: 1, options: [{ name: 'setup', type: 1 }] },
        }]) as ChatInputCommandInteraction;
        i.deferReply = (async (payload: any) => {
            events.push('defer');
            acknowledgements.push(payload);
            i.deferred = true;
        }) as any;
        i.editReply = (async (payload: any) => { replies.push(payload); i.replied = true; }) as any;
        return i;
    }
    return {
        client, guild, parent, channels, store, wizard, interaction, events, sent, replies, acknowledgements,
        get draft() { return draft; }, get writes() { return writes; }, get threadCreates() { return threadCreates; },
        set administrator(value: boolean) { administrator = value; },
        set guildFailure(value: Error) { guildFailure = value; },
        set channelFailure(value: Error) { channelFailure = value; },
        set missingChannel(value: boolean) { missingChannel = value; },
        set threadFailure(value: boolean) { threadFailure = value; },
        async start(i = interaction()) { await route(i, wizard, store); return i; },
    };
}

test('a real uncached server interaction starts setup after private acknowledgement and context resolution', async t => {
    const f = fixture(); t.after(() => f.client.destroy());
    const i = f.interaction();
    assert.ok(i.inGuild());
    assert.equal(i.guild, null);
    assert.equal(i.channel, null);
    await f.start(i);
    assert.deepEqual(f.acknowledgements, [{ flags: MessageFlags.Ephemeral }]);
    assert.deepEqual(f.events.slice(0, 4), ['defer', 'guild-fetch', 'administrator', 'channel-fetch']);
    assert.equal(f.draft!.guildId, guildId);
    assert.equal(f.draft!.ownerId, ownerId);
    assert.equal(f.draft!.messageConversation!.channelId, channelId);
    assert.match(f.sent.at(-1).content, /Organization Name/);
    assert.match(f.replies.at(-1).content, /Continue setup/);
});

test('cached server context still rechecks current Administrator authority without redundant fetches', async t => {
    const f = fixture({ cachedGuild: true, cachedChannel: true }); t.after(() => f.client.destroy());
    const i = await f.start();
    assert.equal(i.guild, f.guild);
    assert.equal(i.channel, f.parent);
    assert.ok(f.events.includes('administrator'));
    assert.ok(!f.events.includes('guild-fetch'));
    assert.ok(!f.events.includes('channel-fetch'));
    assert.ok(f.writes > 0);
});

test('a cached guild with an uncached invocation channel resolves that channel and starts setup', async t => {
    const f = fixture({ cachedGuild: true }); t.after(() => f.client.destroy());
    await f.start();
    assert.ok(!f.events.includes('guild-fetch'));
    assert.equal(f.events.filter(event => event === 'channel-fetch').length, 1);
    assert.equal(f.draft!.messageConversation!.channelId, channelId);
});

test('genuine direct messages are rejected before acknowledgement, lookups or draft writes', async t => {
    const f = fixture(); t.after(() => f.client.destroy());
    const i = f.interaction('dm');
    assert.equal(i.inGuild(), false);
    await assert.rejects(f.wizard.startInteraction(i), { code: 'SETUP_NO_GUILD' });
    assert.deepEqual(f.events, []);
    assert.equal(f.writes, 0);
});

test('unavailable server lookup gives a safe actionable error before any draft is saved', async t => {
    const f = fixture(); t.after(() => f.client.destroy());
    f.guildFailure = new Error('Synthetic HTTP failure with private token payload');
    await assert.rejects(f.start(), error => {
        assert.equal((error as any).code, 'SETUP_GUILD_ACCESS');
        assert.match((error as Error).message, /Check that Codex is installed/);
        assert.doesNotMatch((error as Error).message, /private token|HTTP/);
        return true;
    });
    assert.deepEqual(f.events, ['defer', 'guild-fetch']);
    assert.equal(f.writes, 0);
});

for (const cached of [false, true]) test(`${cached ? 'cached' : 'fetched'} guild from a different server cannot start a draft`, async t => {
    const f = fixture({ cachedGuild: cached, cachedChannel: cached }); t.after(() => f.client.destroy());
    f.guild.id = '1550000000000000099';
    await assert.rejects(f.start(), { code: 'SETUP_GUILD_ACCESS' });
    assert.ok(!f.events.includes('administrator'));
    assert.equal(f.writes, 0);
});

test('cached interaction Administrator permissions do not bypass a fresh revoked-role check', async t => {
    const f = fixture(); t.after(() => f.client.destroy());
    const i = f.interaction();
    assert.ok(i.memberPermissions!.has(PermissionFlagsBits.Administrator));
    f.administrator = false;
    await assert.rejects(f.start(i), /Discord Administrator permission required/);
    assert.ok(f.events.includes('administrator'));
    assert.equal(f.writes, 0);
    assert.equal(f.sent.length, 0);
});

for (const cached of [false, true]) for (const mismatch of ['id', 'guildId'] as const) {
    test(`${cached ? 'cached' : 'fetched'} channel with a mismatched ${mismatch} cannot receive setup data`, async t => {
        const f = fixture({ cachedGuild: true, cachedChannel: cached }); t.after(() => f.client.destroy());
        f.parent[mismatch] = '1550000000000000099';
        await assert.rejects(f.start(), { code: 'SETUP_CHANNEL_ACCESS' });
        assert.equal(f.writes, 0);
        assert.equal(f.sent.length, 0);
    });
}

for (const failure of ['missing-id', 'not-found', 'lookup-failed', 'not-sendable'] as const) {
    test(`invocation channel ${failure} fails before creating a draft`, async t => {
        const f = fixture({ cachedGuild: true }); t.after(() => f.client.destroy());
        if (failure === 'not-found') f.missingChannel = true;
        if (failure === 'lookup-failed') f.channelFailure = new Error('Synthetic channel API failure');
        if (failure === 'not-sendable') delete f.parent.send;
        await assert.rejects(f.start(f.interaction(failure === 'missing-id' ? 'missing-channel' : 'guild')), { code: 'SETUP_CHANNEL_ACCESS' });
        assert.equal(f.writes, 0);
        assert.equal(f.sent.length, 0);
    });
}

test('an uncertain private-thread create falls back to the fetched invocation channel without relying on caches', async t => {
    const f = fixture({ privateThread: true, cacheFetches: false }); t.after(() => f.client.destroy());
    f.threadFailure = true;
    const i = await f.start();
    assert.equal(i.guild, null);
    assert.equal(i.channel, null);
    assert.equal(f.threadCreates, 1);
    assert.equal(f.draft!.messageConversation!.channelId, channelId);
    assert.equal(f.draft!.messageConversation!.privateThread, false);
    assert.match(f.sent.at(-1).content, /Discord Reply/);
    await f.start();
    assert.equal(f.threadCreates, 1);
    assert.equal(f.draft!.messageConversation!.channelId, channelId);
});

test('resolved server context preserves the private setup conversation and reuses it on resume', async t => {
    const f = fixture({ privateThread: true, cacheFetches: false }); t.after(() => f.client.destroy());
    await f.start();
    const threadId = f.draft!.messageConversation!.channelId;
    assert.notEqual(threadId, channelId);
    assert.equal(f.draft!.messageConversation!.privateThread, true);
    assert.equal(f.sent.at(-1).channelId, threadId);
    await f.start();
    assert.equal(f.threadCreates, 1);
    assert.equal(f.sent.at(-1).channelId, threadId);
    assert.match(f.sent.at(-1).content, /unfinished setup/);
});
