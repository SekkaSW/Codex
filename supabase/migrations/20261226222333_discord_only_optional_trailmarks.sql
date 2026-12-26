-- Retire Atlas while preserving stored history and existing Discord Trailmark settings.
-- Earlier migration files stay immutable so existing deployments can upgrade in place.

insert into audit_events(guild_id,actor_id,subject_id,event_type,detail)
select sc.guild_id,'migration',sc.guild_id,'ATLAS_RETIRED',jsonb_build_object(
 'module', (select to_jsonb(sm) from server_modules sm where sm.guild_id=sc.guild_id and sm.module_key='atlas'),
 'resources', coalesce((select jsonb_agg(to_jsonb(mr)) from managed_resources mr where mr.guild_id=sc.guild_id and mr.resource_key='ATLAS'),'[]'),
 'additionalResources', sc.additional_resources
)
from server_config sc
where exists(select 1 from server_modules sm where sm.guild_id=sc.guild_id and sm.module_key='atlas')
   or exists(select 1 from managed_resources mr where mr.guild_id=sc.guild_id and mr.resource_key='ATLAS')
   or exists(select 1 from jsonb_array_elements(sc.additional_resources) r where r->>'key'='ATLAS' or r->>'parent'='ATLAS');

-- Archived Atlas records are retained, but no bot/browser service can read or mutate them.
update atlas_trailmark_access_requests set status='REJECTED',detail='Atlas was retired.',lease_until=null where status in('PENDING','PROCESSING');
update atlas_trailmark_drops set status='REJECTED',detail='Atlas was retired.',lease_until=null where status in('PENDING','PROCESSING');
update atlas_visits set ended_at=now() where ended_at is null;
do $$ declare target text; f record;begin
 foreach target in array array['atlas_discord_links','atlas_identities','atlas_profiles','atlas_trailmark_access_requests','atlas_trailmark_drops','atlas_visits','atlas_live_positions'] loop
  execute format('revoke all on table %I from public,anon,authenticated,service_role',target);
 end loop;
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and proname in(
  'codex_atlas_enabled','create_atlas_discord_link_code','claim_atlas_discord_link','get_atlas_discord_link','unlink_atlas_discord',
  'request_atlas_trailmark_access','submit_atlas_trailmark_drop','claim_pending_atlas_trailmark_access_requests','claim_pending_atlas_trailmark_drops',
  'complete_atlas_trailmark_access_request','complete_atlas_trailmark_drop','get_atlas_trailmark_access_request','get_atlas_trailmark_drop',
  'record_atlas_trailmark_visit','touch_atlas_trailmark_visit','upsert_atlas_live_position','remove_atlas_live_position','get_atlas_live_positions','codex_atlas'
 ) loop
  execute format('drop function %s',f.signature);
 end loop;
end $$;

-- Only retired logical keys are removed; custom names are never used to identify a resource.
create function codex_current_resource_plan(p_resources jsonb) returns jsonb language sql immutable set search_path=public as $$
 select coalesce(jsonb_agg(r order by n),'[]')
 from jsonb_array_elements(coalesce(p_resources,'[]')) with ordinality as entries(r,n)
 where coalesce(r->>'key','')<>'ATLAS' and coalesce(r->>'parent','')<>'ATLAS'
$$;
revoke all on function codex_current_resource_plan(jsonb) from public,anon,authenticated;
grant execute on function codex_current_resource_plan(jsonb) to service_role;

create function codex_current_setup_draft(p_draft jsonb) returns jsonb language plpgsql immutable set search_path=public as $$
declare d jsonb:=p_draft #- '{config,modules,atlas}'; path text[]; value jsonb;begin
 foreach path slice 1 in array array[array['organization','resources'],array['organization','additionalResources']] loop
  if jsonb_typeof(d#>path)='array' then d:=jsonb_set(d,path,codex_current_resource_plan(d#>path));end if;
 end loop;
 if jsonb_typeof(d->'resourceSelections')='array' then
  select coalesce(jsonb_agg(r order by n),'[]') into value from jsonb_array_elements(d->'resourceSelections') with ordinality as entries(r,n) where r is distinct from '"ATLAS"'::jsonb;
  d:=jsonb_set(d,'{resourceSelections}',value);
 end if;
 -- Old in-progress screens return to review; accepted organization values are retained.
 if d#>>'{editor,refinement,step}'='atlas' then
  d:=jsonb_set(d,'{editor,refinement,step}','"review"');d:=jsonb_set(d,'{stage}','"preview"');
  if d#>'{editor,section}' is not null then d:=jsonb_set(d,'{editor,section}','"preview"');end if;
 end if;
 if d#>>'{editor,conversation,step}'='atlas' then
  d:=jsonb_set(d,'{editor,conversation,step}','"preview"');d:=jsonb_set(d,'{stage}','"preview"');
  if d#>'{editor,section}' is not null then d:=jsonb_set(d,'{editor,section}','"preview"');end if;
 end if;
 if d#>>'{editor,section}'='atlas' then d:=jsonb_set(d,'{editor,section}','"preview"');d:=jsonb_set(d,'{stage}','"preview"');end if;
 foreach path slice 1 in array array[array['editor','refinement','history'],array['editor','conversation','history']] loop
  if jsonb_typeof(d#>path)='array' then
   select coalesce(jsonb_agg(r order by n),'[]') into value from jsonb_array_elements(d#>path) with ordinality as entries(r,n) where coalesce(r->>'step','')<>'atlas';
   d:=jsonb_set(d,path,value);
  end if;
 end loop;
 if d#>>'{editor,refinement,pending,kind}'='features' and jsonb_typeof(d#>'{editor,refinement,pending,features}')='array' and (d#>'{editor,refinement,pending,features}') ? 'atlas' then
  select coalesce(jsonb_agg(r order by n),'[]') into value from jsonb_array_elements(d#>'{editor,refinement,pending,features}') with ordinality as entries(r,n) where r is distinct from '"atlas"'::jsonb;
  d:=jsonb_set(d,'{editor,refinement,pending,features}',value);
  d:=jsonb_set(d,'{editor,refinement,pending,review}','false');
 end if;
 if d is distinct from p_draft then
  d:=d #- '{messageConversation,textPrompt}' #- '{messageConversation,rankInput}' #- '{messageConversation,answerAction}' #- '{messageConversation,question}';
 end if;
 return d;
end $$;
revoke all on function codex_current_setup_draft(jsonb) from public,anon,authenticated;
grant execute on function codex_current_setup_draft(jsonb) to service_role;

update server_config set additional_resources=codex_current_resource_plan(additional_resources)
 where additional_resources is distinct from codex_current_resource_plan(additional_resources);
update setup_drafts set payload=codex_current_setup_draft(payload),stage=coalesce(codex_current_setup_draft(payload)->>'stage',stage)
 where payload is distinct from codex_current_setup_draft(payload);
delete from managed_resources where resource_key='ATLAS';
alter table managed_resources add constraint managed_resources_current_key check(resource_key<>'ATLAS');
alter table server_config add constraint server_config_current_resources check(additional_resources=codex_current_resource_plan(additional_resources));
delete from server_modules where module_key='atlas';
alter table server_modules drop constraint server_modules_module_key_check;
alter table server_modules add constraint server_modules_module_key_check check(module_key in('briefings','patrols','supply','intelligence','trailmarks'));
update server_modules p set enabled=false where p.module_key='patrols' and p.enabled and exists(select 1 from server_modules t where t.guild_id=p.guild_id and t.module_key='trailmarks' and not t.enabled);

-- Normalize stale drafts/configuration without creating a second callable implementation.
do $$ declare definition text; guard text;begin
 definition:=pg_get_functiondef('codex_save_organization(jsonb,jsonb,text)'::regprocedure);
 guard:=$guard$
  if coalesce((p_config#>>'{modules,atlas}')::boolean,false) then raise exception 'Atlas has been removed from Codex.';end if;
  p_config:=p_config #- '{modules,atlas}';
  if p_config#>>'{modules,trailmarks}'='false' then p_config:=jsonb_set(p_config,'{modules,patrols}','false');end if;
  if p_organization ? 'resources' then p_organization:=jsonb_set(p_organization,'{resources}',codex_current_resource_plan(p_organization->'resources'));end if;
  if p_organization ? 'additionalResources' then p_organization:=jsonb_set(p_organization,'{additionalResources}',codex_current_resource_plan(p_organization->'additionalResources'));end if;
 $guard$;
 if definition !~* '\mbegin\M' then raise exception 'Unexpected organization RPC body';end if;
 execute regexp_replace(definition,'\mbegin\M','begin '||guard,'i');
 definition:=pg_get_functiondef('codex_save_draft(jsonb)'::regprocedure);
 if definition !~* '\mbegin\M' then raise exception 'Unexpected setup draft RPC body';end if;
 execute regexp_replace(definition,'\mbegin\M',$guard$begin
  if coalesce((p_draft#>>'{config,modules,atlas}')::boolean,false) then raise exception 'Atlas has been removed from Codex.';end if;
  p_draft:=codex_current_setup_draft(p_draft);
 $guard$,'i');
 -- Delete the obsolete action branch itself; stale action names reach the unknown-action error.
 definition:=pg_get_functiondef('codex_trailmarks(text,text,text,uuid,jsonb)'::regprocedure);
 if position('elsif p_action=''atlas'' then' in definition)=0 then raise exception 'Unexpected Trailmark RPC revision';end if;
 definition:=regexp_replace(definition,'\s+elsif p_action=''atlas'' then.*?\s+elsif p_action=''channel'' then',E'\n  elsif p_action=''channel'' then','s');
 execute definition;
end $$;

-- Direct Discord reports let Intelligence work when Trailmarks are explicitly disabled.
-- AT_HQ is the existing ready-for-publication state; it does not create a fictitious HQ.
do $$ declare definition text; direct_report text;begin
 definition:=pg_get_functiondef('codex_intelligence(text,text,text,uuid,jsonb)'::regprocedure);
 if position('elsif p_action=''topics'' then' in definition)=0 then raise exception 'Unexpected intelligence RPC revision';end if;
 direct_report:=$body$
 elsif p_action='report-create' then
  if not exists(select 1 from server_modules where guild_id=p_guild and module_key='trailmarks' and not enabled) then
   raise exception 'Use /trailmark report while Trailmarks are enabled.';
  end if;
  if not exists(select 1 from members where guild_id=p_guild and discord_member_id=p_actor and status='ACTIVE') then
   raise exception 'An active organization membership is required to submit a report.';
  end if;
  if p_id is null or coalesce(length(trim(p_data->>'body')),0) not between 1 and 4000
    or coalesce(length(trim(p_data->>'channel')),0) not between 1 and 100
    or coalesce(p_data->>'report_type','General') not in('General','Incident')
    or jsonb_typeof(coalesce(p_data->'metadata','{}')) is distinct from 'object'
    or length(coalesce(p_data->'metadata','{}')::text)>12000
    or length(coalesce(p_data->>'source_message',''))>100 then raise exception 'Invalid direct Discord report.';
  end if;
  p_data:=jsonb_build_object('body',p_data->>'body','channel',p_data->>'channel','source_message',p_data->>'source_message','report_type',coalesce(p_data->>'report_type','General'),'metadata',coalesce(p_data->'metadata','{}'));
  insert into intel_reports(id,guild_id,body,source,reporter_id,author_id,source_channel_id,source_message_id,delivery_status,deliverer_id,created_at,hq_delivered_at,confidential,adapter_metadata)
   values(p_id,p_guild,p_data->>'body','codex',p_actor,p_actor,p_data->>'channel',p_data->>'source_message','AT_HQ',p_actor,now(),now(),
    exists(select 1 from server_config where guild_id=p_guild and length(confidentiality_marker)>0 and position(lower(confidentiality_marker) in lower(p_data->>'body'))>0),
    jsonb_build_object('directDiscord',true,'reportType',p_data->>'report_type','details',p_data->'metadata','submission',p_data))
   on conflict(id) do nothing returning * into r;
  if not found then
   select * into r from intel_reports where id=p_id and guild_id=p_guild and author_id=p_actor and reporter_id=p_actor;
   if not found or r.source<>'codex' or r.source_trailmark_id is not null or r.adapter_metadata->'submission' is distinct from p_data then raise exception 'Report identity belongs to another submission, author, or server.';end if;
   return to_jsonb(r);
  end if;
  result:=to_jsonb(r);
 elsif p_action='topics' then
 $body$;
 execute replace(definition,'elsif p_action=''topics'' then',direct_report);
end $$;

-- Reassert the service-only boundary after replacing function bodies.
revoke all on function codex_save_organization(jsonb,jsonb,text),codex_save_draft(jsonb),codex_trailmarks(text,text,text,uuid,jsonb),codex_intelligence(text,text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function codex_save_organization(jsonb,jsonb,text),codex_save_draft(jsonb),codex_trailmarks(text,text,text,uuid,jsonb),codex_intelligence(text,text,text,uuid,jsonb) to service_role;
