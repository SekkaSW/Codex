import type { ServerConfig } from "./domain.js";
import { retiredResource } from './resources.js';
import { isDeepStrictEqual } from 'node:util';
export type SetupStage = "identity" | "namespace" | "permissions" | "ranks" | "duties" | "assignments" | "modules" | "resources" | "destinations" | "integration" | "preview" | "confirmation" | "provisioning";
export interface SetupDraft {
    config: Partial<ServerConfig>;
    stage: SetupStage;
    revision: number;
}
export interface StoredSetupDraft extends SetupDraft {
    guildId: string;
    ownerId: string;
    updatedAt: string;
    expiresAt: string;
    organization?: import('./administration.js').OrganizationConfig;
    resourceSelections?: string[];
    refinedSetup?: boolean;
    featureChoices?: Partial<Record<'intelligence' | 'trailmarks', boolean>>;
    roleNames?: Record<string, string>;
    managedDuties?: Array<{ id: string; name: string }>;

    messageConversation?: {
        channelId: string;
        privateThread: boolean;
        threadAttempted: boolean;
        promptId?: string;
        revision?: number;
        answerAction?: string;
        question?: string;
        rankInput?: { promptId: string; revision: number; rankId: string };
        textPrompt?: { action: string; content: string };
    };
    editor?: {
        section: string;
        selected?: string;
        page: number;
        refinement?: import('./runtime/setupRefinement.js').Refinement;
        conversation?: {
            step: string;
            history: Array<{ step: string; selected?: string; group?: string; branch?: string; index: number }>;
            index: number;
            group?: string;
            branch?: string;
            sync?: boolean;
            notice?: string;
        };
    };
}
export interface SetupDraftPersistence {
    loadSetupDraft(guildId: string): Promise<StoredSetupDraft | undefined>;
    saveSetupDraft(draft: StoredSetupDraft): Promise<void>;
    deleteSetupDraft(guildId: string, ownerId?: string): Promise<void>;
}
export async function resumeSetupDraft(store: SetupDraftPersistence, guildId: string, ownerId: string, existing?: ServerConfig, now = new Date()): Promise<StoredSetupDraft> {
    let draft = await store.loadSetupDraft(guildId);
    if (draft && Date.parse(draft.expiresAt) <= now.getTime()) {
        await store.deleteSetupDraft(guildId);
        draft = undefined;
    }
    if (draft && draft.ownerId !== ownerId)
        throw new Error("Another administrator owns the active setup draft");
    if (draft) {
        if (normalizeSetupDraft(draft, existing)) {
            draft.revision++;
            draft.updatedAt = now.toISOString();
            await store.saveSetupDraft(draft);
        }
        return draft;
    }
    const initial = beginSetup(existing);
    draft = { ...initial, guildId, ownerId, featureChoices: existing ? { intelligence: true, trailmarks: true } : {}, updatedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 7 * 86400000).toISOString() };
    normalizeSetupDraft(draft, existing);
    await store.saveSetupDraft(draft);
    return draft;
}
export async function cancelSetupDraft(store: SetupDraftPersistence, guildId: string, ownerId: string): Promise<void> { const draft = await store.loadSetupDraft(guildId); if (!draft)
    throw new Error("Start /server setup first"); if (draft.ownerId !== ownerId)
    throw new Error("Only the draft owner may cancel setup"); await store.deleteSetupDraft(guildId, ownerId); }
export function beginSetup(existing?: ServerConfig): SetupDraft { return { config: existing ? structuredClone(existing) : { modules: { briefings: false, patrols: false, supply: false, trailmarks: false } }, stage: "identity", revision: 0 }; }
/** Upgrade saved drafts without losing accepted organization settings or enabling optional access. */
export function normalizeSetupDraft(draft: StoredSetupDraft, existing?: ServerConfig): boolean {
    const before = structuredClone(draft);
    const old = draft.config.modules;
    draft.featureChoices ??= {
        intelligence: !!existing || typeof old?.intelligence === 'boolean',
        trailmarks: !!existing || typeof old?.trailmarks === 'boolean',
    };
    draft.config.modules = {
        briefings: old?.briefings ?? false,
        patrols: old?.patrols ?? false,
        supply: old?.supply ?? false,
        ...(typeof old?.intelligence === 'boolean' ? { intelligence: old.intelligence } : existing ? { intelligence: existing.modules.intelligence !== false } : {}),
        trailmarks: old?.trailmarks ?? (existing ? existing.modules.trailmarks !== false : false),
    };
    const retiredKeys = new Set<string>(['ATLAS']);
    if (draft.organization) {
        for (const spec of draft.organization.additionalResources) if (retiredResource(spec)) retiredKeys.add(spec.key);
        draft.organization.additionalResources = draft.organization.additionalResources.filter(r => !retiredKeys.has(r.key));
        draft.organization.resources = draft.organization.resources.filter(r => !retiredKeys.has(r.key));
    }
    if (draft.resourceSelections) draft.resourceSelections = draft.resourceSelections.filter(key => !retiredKeys.has(key));
    const e = draft.editor, refined = e?.refinement, conversation = e?.conversation;
    if (e?.selected && retiredKeys.has(e.selected)) delete e.selected;
    if (e?.section === 'atlas') { e.section = 'preview'; draft.stage = 'preview'; }
    if (refined) {
        refined.history = refined.history.filter(p => p.step !== 'atlas');
        for (const point of refined.history) {
            const pending = (point as typeof refined).pending;
            if (pending?.features?.includes('atlas')) {
                pending.features = pending.features.filter(key => key !== 'atlas');
                pending.review = false;
            }
        }
        if (refined.pending?.features?.includes('atlas')) {
            refined.pending.features = refined.pending.features.filter(key => key !== 'atlas');
            refined.pending.review = false;
        }
        if (refined.step === 'atlas') {
            refined.step = 'review';
            draft.stage = 'preview';
            e!.section = 'preview';
            refined.notice = 'Review your Discord settings before applying them.';
        }
    }
    if (conversation) {
        conversation.history = conversation.history.filter(p => p.step !== 'atlas');
        if (conversation.step === 'atlas') {
            conversation.step = 'review';
            draft.stage = 'preview';
            e!.section = 'preview';
        }
    }
    const changed = !isDeepStrictEqual(before, draft);
    if (changed && draft.messageConversation) {
        delete draft.messageConversation.answerAction;
        delete draft.messageConversation.question;
        delete draft.messageConversation.rankInput;
        delete draft.messageConversation.textPrompt;
    }
    return changed;
}
export function updateDraft(draft: SetupDraft, patch: Partial<ServerConfig>, next: SetupStage): SetupDraft { return { config: { ...draft.config, ...patch }, stage: next, revision: draft.revision + 1 }; }
export function preview(draft: SetupDraft): string {
    const c = draft.config;
    return [`Organization: ${c.organizationName ?? "not set"}`, `Namespace: /${c.commandNamespace ?? "not set"}`, `Confidentiality: ${c.confidentialityMarker ?? "not set"}`, `Modules: ${c.modules ? Object.entries(c.modules).filter(([, v]) => v).map(([k]) => k).join(", ") || "none" : "not set"}`].join("\n");
}
export function validateForConfirmation(draft: SetupDraft): asserts draft is SetupDraft & {
    config: ServerConfig;
} {
    const c = draft.config;
    if (!c.guildId || !c.organizationName || !c.commandNamespace || !/^[a-z0-9_-]{1,32}$/.test(c.commandNamespace) || !c.confidentialityMarker || !c.modules)
        throw new Error("Setup is incomplete");
    if (draft.stage !== "preview")
        throw new Error("Setup must reach preview before confirmation");
}
export function validateRankGraph(rankIds: Iterable<string>, edges: Array<{
    fromRankId: string;
    toRankId: string;
}>): void {
    const ids = new Set(rankIds);
    for (const edge of edges) {
        if (edge.fromRankId === edge.toRankId)
            throw new Error("A rank cannot progress to itself");
        if (!ids.has(edge.fromRankId) || !ids.has(edge.toRankId))
            throw new Error("Rank progression references an unknown rank");
    }
    const active = new Set<string>(), done = new Set<string>();
    function visit(id: string): void { if (active.has(id))
        throw new Error('Rank progression contains a cycle'); if (done.has(id))
        return; active.add(id); for (const edge of edges)
        if (edge.fromRankId === id)
            visit(edge.toRankId); active.delete(id); done.add(id); }
    for (const id of ids)
        visit(id);
}
