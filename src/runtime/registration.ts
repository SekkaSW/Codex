import { commandDefinitions, retiredCommandNames } from './commands.js';
/** Upsert only this scope's definitions. Never bulk-replace unrelated guild commands. */
export function registrationPlan(guildId?: string, namespace?: string) {
    if (namespace && !guildId)
        throw new Error('An organization namespace requires DISCORD_GUILD_ID; organization roots are guild-only');
    if (guildId && !namespace)
        throw new Error('Guild registration requires its configured ORGANIZATION_NAMESPACE');
    if (namespace && !/^[a-z][a-z0-9_-]{0,31}$/.test(namespace))
        throw new Error('Use the exact configured namespace without a slash');
    const definitions = commandDefinitions(namespace) as any[];
    if (!guildId)
        return definitions;
    const root = definitions.find(c => c.name === namespace);
    if (!root || !root.options?.some((s: any) => s.name === 'sync-member'))
        throw new Error('Namespace collides with a core command');
    return [root];
}

interface ExistingCommand {
    id: string;
    name: string;
    type?: number;
    options?: Array<{ name: string; options?: Array<{ name: string }> }>;
}

/** Retire map commands and update affected guild shadows without bulk replacement. */
export function retiredRegistrationCleanup(existing: ExistingCommand[], namespace?: string): { remove: ExistingCommand[]; refresh: any[] } {
    const slash = existing.filter(command => command.type == null || command.type === 1);
    const remove = slash.filter(command => retiredCommandNames.some(name => name === command.name));
    const obsoleteOptions = new Set(['set-atlas', 'clear-atlas', 'atlas_location_id', 'clear_atlas']);
    const outdatedTrailmark = slash.some(command => command.name === 'trailmark' && command.options?.some(option => obsoleteOptions.has(option.name) || option.options?.some(input => obsoleteOptions.has(input.name))));
    const outdatedIntelligence = slash.some(command => command.name === 'intel' && !command.options?.some(option => option.name === 'report'));
    const refresh = (commandDefinitions(namespace) as any[]).filter(command => (outdatedTrailmark && command.name === 'trailmark') || (outdatedIntelligence && command.name === 'intel'));
    return { remove, refresh };
}
