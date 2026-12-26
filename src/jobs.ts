import type { ServerConfig } from './domain.js';
import type { TrailmarkService } from './services.js';

export interface JobGuildAdapter {
    revokeTrailmark(guildId: string, trailmarkId: string, memberId: string): Promise<void>;
}

/** Disabled guilds do not need Trailmark sessions to use core features. */
export async function expireEnabledTrailmarks(configs: ServerConfig[], trailmarks: Pick<TrailmarkService, 'expire'>, adapter: JobGuildAdapter): Promise<void> {
    for (const config of configs) {
        if (config.modules.trailmarks === false) continue;
        await trailmarks.expire(config.guildId, session => adapter.revokeTrailmark(session.guildId, session.trailmarkId, session.memberId));
    }
}

export function startBackgroundJobs(configs: () => Promise<ServerConfig[]>, trailmarks: TrailmarkService, adapter: JobGuildAdapter): () => void {
    let running = false;
    const expire = setInterval(() => {
        if (running) return;
        running = true;
        void configs().then(rows => expireEnabledTrailmarks(rows, trailmarks, adapter)).catch(console.error).finally(() => { running = false; });
    }, 60_000);
    expire.unref();
    return () => clearInterval(expire);
}
