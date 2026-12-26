import test from 'node:test';
import assert from 'node:assert/strict';
import { Events, InteractionType, MessageFlags } from 'discord.js';
import { createBot } from '../src/runtime/bot.js';

for (const [state, expectedMethod] of [
    ['unacknowledged', 'reply'],
    ['deferred', 'editReply'],
    ['replied', 'followUp'],
] as const) {
    test(`interaction errors preserve ${state} response visibility and log safe context`, { timeout: 2000 }, async () => {
        const client = createBot({} as any);
        const logs: any[] = [], responses: Array<{ method: string; payload: any }> = [];
        const originalError = console.error;
        let complete!: () => void;
        const completed = new Promise<void>(resolve => { complete = resolve; });
        console.error = (...args: unknown[]) => { logs.push(args); };
        const respond = async (method: string, payload: any) => { responses.push({ method, payload }); complete(); };
        const interaction: any = {
            id: '100', type: InteractionType.ApplicationCommand, commandName: 'server',
            guildId: null, guild: null, channel: null,
            user: { id: 'owner' }, token: 'PRIVATE_INTERACTION_TOKEN',
            replied: state === 'replied', deferred: state === 'deferred',
            isAutocomplete: () => false, isAnySelectMenu: () => false, isRepliable: () => true,
            reply: (payload: any) => respond('reply', payload),
            editReply: (payload: any) => respond('editReply', payload),
            followUp: (payload: any) => respond('followUp', payload),
        };
        try {
            client.emit(Events.InteractionCreate, interaction);
            await completed;
            assert.equal(responses.length, 1);
            const response = responses[0]!;
            assert.equal(response.method, expectedMethod);
            assert.match(response.payload.content, /inside a server/);
            assert.equal('ephemeral' in response.payload, false);
            if (state === 'deferred') assert.equal('flags' in response.payload, false);
            else assert.equal(response.payload.flags, MessageFlags.Ephemeral);
            assert.equal(logs.length, 1);
            assert.equal(logs[0][0].stage, 'interaction-route');
            assert.equal(logs[0][0].hasGuildId, false);
            assert.equal(logs[0][0].hasGuild, false);
            assert.equal(logs[0][0].hasChannel, false);
            assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_INTERACTION_TOKEN|owner/);
        } finally {
            console.error = originalError;
            await client.destroy();
        }
    });
}

test('failed error replies have a distinct safe diagnostic', { timeout: 2000 }, async () => {
    const client = createBot({} as any);
    const logs: any[] = [];
    const originalError = console.error;
    let complete!: () => void;
    const completed = new Promise<void>(resolve => { complete = resolve; });
    console.error = (...args: any[]) => {
        logs.push(args);
        if (args[0]?.stage === 'interaction-error-response') complete();
    };
    try {
        client.emit(Events.InteractionCreate, {
            id: '101', type: InteractionType.ApplicationCommand, commandName: 'server',
            guildId: null, guild: null, channel: null, user: { id: 'owner' },
            isAutocomplete: () => false, isAnySelectMenu: () => false, isRepliable: () => true,
            async reply() {
                throw Object.assign(new Error('PRIVATE_RESPONSE_PAYLOAD'), { code: 'InteractionAlreadyReplied' });
            },
        } as any);
        await completed;
        assert.equal(logs.length, 2);
        assert.equal(logs[0][0].stage, 'interaction-route');
        assert.equal(logs[1][0].stage, 'interaction-error-response');
        assert.equal(logs[1][0].code, 'InteractionAlreadyReplied');
        assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_RESPONSE_PAYLOAD|owner/);
    } finally {
        console.error = originalError;
        await client.destroy();
    }
});
