import test from 'node:test';
import assert from 'node:assert/strict';
import { interactionDiagnostic, redactedDiagnostic } from '../src/runtime/confirmation.js';

test('interaction diagnostics distinguish unavailable cached guilds from missing guild IDs', () => {
    const diagnostic = interactionDiagnostic(new Error('Use setup inside a server'), {
        type: 2, guildId: 'synthetic-guild-id', guild: null, channel: { id: 'private-channel-id' },
    }, 'interaction-route');
    assert.deepEqual(diagnostic, {
        category: 'Error', reason: 'SETUP_CONTEXT_REQUIRED', stage: 'interaction-route', kind: 'command',
        hasGuildId: true, hasGuild: false, hasChannel: true,
    });
    assert.deepEqual(interactionDiagnostic(new Error('Use Codex inside a server'), {
        type: 2, guildId: null, guild: null, channel: {},
    }, 'interaction-route'), {
        category: 'Error', reason: 'GUILD_CONTEXT_REQUIRED', stage: 'interaction-route', kind: 'command',
        hasGuildId: false, hasGuild: false, hasChannel: true,
    });
});

test('diagnostics retain known Discord and database codes without arbitrary error text', () => {
    const codes = ['InteractionAlreadyReplied', 'InteractionNotReplied', 'ClientNotReady',
        'GuildChannelResolve', 'GuildUncachedMe', 'ChannelNotCached', '23505', 'PGRST202',
        'SETUP_NO_GUILD', 'SETUP_GUILD_ACCESS', 'SETUP_CHANNEL_ACCESS', 50001];
    for (const code of codes) {
        assert.deepEqual(redactedDiagnostic(Object.assign(new Error('private report body'), { code })), {
            category: 'Error', code: String(code),
        });
    }
    assert.deepEqual(redactedDiagnostic(new TypeError('private member data')), { category: 'TypeError' });
    assert.deepEqual(redactedDiagnostic({ message: 'private database payload' }), { category: 'Unknown failure' });
});

test('unknown messages, credentials, IDs, report inputs and stacks never enter interaction diagnostics', () => {
    const secret = 'synthetic-secret-value-123456789';
    const report = '[CONFIDENTIAL] synthetic report contents';
    const error = Object.assign(new Error(`Use setup inside a server ${secret} ${report}`), {
        code: `PrivateFailure_${secret}`, name: `PrivateError_${secret}`, stack: `private-stack-${secret}`, cause: { secret },
    });
    const interaction = {
        type: 5, id: 'private-interaction-id', token: secret,
        guildId: 'private-guild-id', guild: { id: 'private-guild-id' }, channel: { id: 'private-channel-id' },
        customId: `native:form:${secret}`, fields: { body: report }, options: { note: report },
        commandName: secret, user: { id: 'private-user-id' },
    };
    const diagnostic = interactionDiagnostic(error, interaction, 'interaction-error-response');
    assert.deepEqual(diagnostic, {
        category: 'Error', stage: 'interaction-error-response', kind: 'modal',
        hasGuildId: true, hasGuild: true, hasChannel: true,
    });
    const output = JSON.stringify(diagnostic);
    for (const value of [secret, report, 'private-', 'CONFIDENTIAL', 'native:form:', 'PrivateError_', 'PrivateFailure_']) {
        assert.ok(!output.includes(value), `Diagnostic unexpectedly contains ${value}`);
    }
});

test('known administrator and Message Content failures use fixed reason labels only', () => {
    assert.deepEqual(redactedDiagnostic(new Error('Discord Administrator permission required')), {
        category: 'Error', reason: 'ADMIN_PERMISSION_REQUIRED',
    });
    assert.deepEqual(redactedDiagnostic(new Error('Setup could not verify Message Content Intent. Check Discord connectivity and Developer Portal → Bot → Privileged Gateway Intents, then run /server setup again.')), {
        category: 'Error', reason: 'SETUP_INTENT_CHECK_FAILED',
    });
    assert.deepEqual(redactedDiagnostic(new Error('Setup message replies require Message Content Intent. Enable it in Discord Developer Portal → Bot → Privileged Gateway Intents, then restart Codex and run /server setup.')), {
        category: 'Error', reason: 'SETUP_MESSAGE_CONTENT_REQUIRED',
    });
    assert.deepEqual(redactedDiagnostic(new Error('Discord Administrator permission required: confidential detail')), {
        category: 'Error',
    });
});

test('diagnostic kinds and stages are finite and missing or throwing getters are safe', () => {
    for (const [type, kind] of [[1, 'ping'], [2, 'command'], [3, 'component'], [4, 'autocomplete'], [5, 'modal'], [6, 'unknown']] as const) {
        assert.equal(interactionDiagnostic(null, { type }, 'interaction-route').kind, kind);
    }
    const broken = {
        get type(): never { throw Error('private type value'); },
        get guildId(): never { throw Error('private guild value'); },
        get guild(): never { throw Error('private guild object'); },
        get channel(): never { throw Error('private channel object'); },
    };
    assert.deepEqual(interactionDiagnostic(null, broken, 'untrusted-secret-stage' as any), {
        category: 'Unknown failure', stage: 'interaction-route', kind: 'unknown',
        hasGuildId: false, hasGuild: false, hasChannel: false,
    });
    const error = Object.defineProperty(new Error('private error'), 'code', { get() { throw new Error('private credential'); } });
    assert.deepEqual(redactedDiagnostic(error), { category: 'Error' });
    assert.equal(interactionDiagnostic(undefined, null, 'interaction-route').hasGuildId, false);
    assert.equal(interactionDiagnostic('private error', { type: 'secret-type' }, 'interaction-route').kind, 'unknown');
});
