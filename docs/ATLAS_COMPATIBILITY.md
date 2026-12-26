# Atlas retirement and historical compatibility archive

## Current release: Atlas removed

Codex now supports Discord features only. Atlas is no longer a module, command namespace, setup option or managed channel. The bot has no Atlas linking, access/drop polling, profile/presence synchronization, visit/heartbeat processing, live-position integration or Trailmark map association controls. Presence Intent is no longer requested for this integration. The companion website and Skyrim plugin repositories are unchanged and are not required to run Codex.

Migration `015_discord_only.sql` removes the former Atlas RPCs and revokes `public`, `anon`, `authenticated` and `service_role` privileges on the archived Atlas tables. Pending/processing access requests and drops are rejected, and open visits are ended. Historical rows, old Trailmark map columns and report records remain in the database; the current application neither exposes nor uses their map fields. Database-owner archive access remains an administrative concern, not an application feature.

Atlas module/resource configuration is audited and retired by logical key; channel names are not used to identify old resources. Existing Discord channels are not deleted. Saved setup drafts are upgraded without discarding accepted ranks, permissions or assignment settings. Command deployment removes the retired `/atlas` slash command in each selected scope and refreshes older Trailmark registrations that contain removed map options. Run global and affected guild registration as described in [deployment](DEPLOYMENT.md).

An old Atlas gateway will no longer work against this upgraded database. Stop any such deployment before applying migration 015. Existing Trailmarks retain their settings; new setups start off. Intelligence reporting works directly in Discord when Trailmarks are disabled. No browser or Skyrim integration verification is claimed or required for the current bot functionality.

## Historical contract archive — before migration 015

The following records the previous implementation for migration/history review. These RPCs are retired and must not be re-enabled as part of deployment. Before migration 015, Codex implemented bot-side Atlas linking, queue processing, profiles, visits and live positions. The companion and Skyrim repositories were not modified, and deployed compatibility was not verified.

### Former RPC contracts

Migration 010 preserves the names and parameter contracts actually used by the existing bot repository:

- create_atlas_discord_link_code(p_guild_id, p_discord_user_id, p_expires_at) returns the temporary code.
- claim_pending_atlas_trailmark_access_requests(p_guild_id) and claim_pending_atlas_trailmark_drops(p_guild_id) return bounded arrays with id, guildId, memberId, trailmarkId and optional payload.
- complete_atlas_trailmark_access_request(p_request_id, p_success, p_detail) and complete_atlas_trailmark_drop(p_drop_id, p_success, p_detail) finalize or retry a claim.

Additional service-only functions supplied by this repository:

- claim_atlas_discord_link(p_guild_id, p_atlas_user_id, p_code), get_atlas_discord_link(p_guild_id, p_discord_user_id), unlink_atlas_discord(p_guild_id, p_discord_user_id).
- request_atlas_trailmark_access(p_guild_id, p_atlas_user_id, p_trailmark_id, p_request_id).
- submit_atlas_trailmark_drop(p_guild_id, p_atlas_user_id, p_trailmark_id, p_drop_id, p_payload), where payload.body is bounded report text.
- get_atlas_trailmark_access_request(p_guild_id, p_discord_user_id, p_request_id) and get_atlas_trailmark_drop(p_guild_id, p_discord_user_id, p_drop_id).
- record_atlas_trailmark_visit(p_guild_id, p_discord_user_id, p_trailmark_id, p_session_id), touch_atlas_trailmark_visit(p_guild_id, p_discord_user_id, p_visit_id).
- upsert_atlas_live_position(p_guild_id, p_atlas_user_id, p_position), remove_atlas_live_position(p_guild_id, p_atlas_user_id), get_atlas_live_positions(p_guild_id). Position contains bounded numeric x/y/z; reads omit entries older than two minutes and return at most 100.

Profile/presence and queue-session binding use the internal codex_atlas RPC. No Medals dependency exists. Codes are hashed, single-use and ten-minute; queue claims have leases and bounded retries. Imported field drops retain their source through the report boundary. Active sessions govern Discord permissions and visits.

### Historical compatibility limitations

The starting repository contained declarations of several browser concepts but no executable implementations or verified deployed signatures for calibration, settlements, shares, browser identity claims or local-mod events. Those external contracts are not claimed complete and were not overwritten. A deployed database with additional same-name overloads requires signature comparison in staging before migration 010. Separate browser/mod changes, if needed to match the listed contracts, belong in Codex-Atlas and require separate authorization.

Every Atlas function here is service-role-only. A trusted authenticated service gateway must bind the caller to its account. No browser may hold the service key or self-assert another account. Direct browser Supabase integration therefore remains PARTIAL until its actual authentication contracts are reviewed against the companion.

### Historical local bridge boundary

The browser/local-mod boundary remains 127.0.0.1:38471 with GET /position, GET /events, GET /markers, POST /markers, GET /field-state, POST /field-state and OPTIONS. The bot neither implements nor reroutes this protocol. Any hosted-origin allowlist change must be checked in the companion/mod project; this repository makes no live claim about a particular deployed origin allowlist.
