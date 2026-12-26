import type { ServerConfig } from '../domain.js';
export function disabledFeature(config: ServerConfig | undefined, system: string): string | undefined {
    if (system === 'atlas')
        return 'This map integration has been removed. Open /help for the available Discord features.';
    if (config?.modules.intelligence === false && ['intel', 'contact', 'alliance'].includes(system))
        return 'Intelligence is not enabled for this group.';
    if (config?.modules.trailmarks === false && ['trailmark', 'patrol'].includes(system))
        return 'Trailmarks are not enabled for this group.';
    return undefined;
}
/** Context-sensitive actions remain guarded even if Discord has an older registration. */
export function disabledAction(config: ServerConfig | undefined, system: string, action?: string | null): string | undefined {
    if (system === 'trailmark' && action === 'leave') return undefined;
    const disabled = disabledFeature(config, system);
    if (disabled) return disabled;
    if (system === 'intel' && action === 'set-hq' && config?.modules.trailmarks === false)
        return 'Trailmarks are not enabled for this group. Reports are submitted directly with /intel report.';
    if (system === 'intel' && action === 'report' && config?.modules.trailmarks !== false)
        return 'Use /trailmark report inside your active Trailmark. Direct reports are available when Trailmarks are disabled.';
    return undefined;
}
export async function requireFeature(store: object, guild: string, system: string): Promise<void> {
    if (system === 'atlas') throw new Error(disabledFeature(undefined, system));
    if (!['intel', 'contact', 'alliance', 'trailmark', 'patrol'].includes(system)) return;
    const loader = (store as {
        load?: (guild: string) => Promise<ServerConfig | undefined>;
    }).load;
    const error = disabledFeature(await loader?.call(store, guild), system);
    if (error)
        throw new Error(error);
}
export function backgroundFeatures(config: ServerConfig) {
    return { trailmarks: config.modules.trailmarks !== false, intelligence: config.modules.intelligence !== false };
}
