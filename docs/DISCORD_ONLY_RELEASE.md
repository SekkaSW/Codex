# Discord-only Codex and optional Trailmarks

Release date: 2026-12-26

Source base: `main` at `28a16fe5e877dd6248a56c0d48607e729dd51026`.
Implementation branch: `codex/discord-only-optional-trailmarks`.

## User-visible changes

Atlas is removed from Codex's commands, command options, help, dashboards, setup questions, channel planning, repository adapters and background jobs. The bot no longer links map accounts, handles map access requests or drops, synchronizes map profiles/presence, or processes visits and positions. It no longer requests Discord Presence Intent. The separate Codex-Atlas and Skyrim projects are unchanged and are not required for this bot.

Trailmarks are optional. Fresh setup drafts start with them off and require an explicit Yes/No answer. Existing servers retain their saved choice, including the previous enabled behavior for configurations without an explicit flag. Administrators can edit Trailmarks under the Channels section of `/server setup`. Confirming disable closes temporary member access before saving the disabled flag. Failed revocations remain retryable. Existing channels, reports and session history remain available for later review or re-enabling. Disabled resources are excluded from creation and repair.

Patrol depends on Trailmarks, so disabling Trailmarks also disables Patrol. Supply, Briefings, Reference, Funds, Strongbox, recruitment, applications, mentorship, voting, ranks, duties, assignments, member administration and advancement remain available under their existing rules. Intelligence is independently optional.

When Intelligence is enabled and Trailmarks are off, `/intel report` opens a structured Discord form. The submitter needs an ACTIVE organization member record and Recruit/BASELINE access. Reports enter the existing publication pipeline without a Trailmark or HQ visit. Topic classification, the catch-all destination, Contact linking/forwarding, confidentiality and authorized Alliance transfer remain in effect. A report marked with the configured confidentiality marker remains local; its channel permissions still determine local visibility.

`/intel deliver` can publish a saved report without HQ access in this mode, but only for its reporter/author or Advisors. With Trailmarks enabled, the existing field report and active-HQ-session workflow remains. `/trailmark leave` remains a cleanup route after disable and only revokes the caller's access.

## Database upgrade

The only new migration is `migrations/015_discord_only.sql`, with the CLI-generated deployment mirror `supabase/migrations/20261226222333_discord_only_optional_trailmarks.sql`. The two copies are identical; apply the project's established migration history once. Earlier migrations 001–014 are unchanged.

Migration 015 retires the 19 known Atlas RPC names and their overloads, removes Atlas module/resource configuration, sanitizes saved drafts, rejects unfinished Atlas requests/drops, and ends open map visits. All seven historical Atlas tables remain, with application-role access revoked. Old map fields on historical Trailmarks are inert. Database-owner archive access is not an application feature. No Discord channels are deleted by SQL or by this release.

The migration adds the `report-create` action to the existing Intelligence RPC. It checks current feature settings and active membership, bounds input, and rejects a reused report ID with a different author, server or submission. Metadata cannot impersonate a bridge origin. It uses the existing ready-for-publication state without creating a fake HQ. Existing service-role authorization and row-level security boundaries remain.

## Retry and permission behavior

Direct report forms bind the owner, guild and channel, expire through the existing durable form store, and recheck current roles, membership and features at submission. Modal submissions are acknowledged before remote authorization lookups. A stable form/report ID prevents a replay from creating another report. Existing Discord delivery receipts recover a lost send response without blind resending. A saved report with incomplete publication tells the user it needs recovery instead of asking for another submission.

Contact creation remains Member/LEVEL_1. Funds mutations remain Advanced Member/LEVEL_2. HQ Strongbox remains Advisors/LEVEL_3 independently of Trailmark HQ access. Server setup remains Discord Administrator-only.

## Command registration

The generated inventory now contains 24 command trees and 197 operations, including the configured organization namespace and compatibility aliases. Atlas commands and Trailmark map options are removed; `/intel report` is added. The component inventory includes the new durable report form.

Registration upserts current definitions, deletes only the retired Atlas slash command in the selected scope, and refreshes older Trailmark or Intel definitions that would otherwise shadow the changes. Unrelated registrations and context-menu commands remain. Run global registration and registration for each affected guild. Optional commands can still appear in Discord's global slash menu; help and runtime guards enforce each server's settings.

## Validation and rollout

**Final local validation:** `npm test` passed 282 tests with zero failures or skips; its TypeScript build passed. `npm run lint` (type checking) and `git diff --check` passed. Dependency installation succeeded without changing package versions. Review found no credential or generated-file findings in intended changes. Regression coverage includes fresh and populated migration upgrades, retired APIs/table grants, draft recovery, new/existing Trailmark choices, disabled resource repair, retryable access revocation, independent reporting, confidential transfer denial, authorization, form replay, and recovery after a lost Discord response. PostgreSQL behavior is exercised with the real migration chain in local PGlite; Discord boundaries are simulated.

Follow [the deployment guide](DEPLOYMENT.md) after review and merge: stop the current bot and any old Atlas gateway, preview and apply pending migrations, install dependencies and clean/rebuild generated output, register global and affected guild commands, then restart one bot writer per guild. The guide includes the existing Windows checkout's PowerShell commands and staging checks.

No hosted Supabase migration, live Discord registration, bot restart, live staging or production deployment was performed during implementation. Local tests cannot verify actual Discord role hierarchy, channel access, hosted database grants or external service availability. Git publication of the review branch is separate from deploying the bot.
