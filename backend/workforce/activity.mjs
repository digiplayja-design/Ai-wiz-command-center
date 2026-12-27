const states = new Set(['working','queued','waiting','attention','available','offline']);
const valid = /^(?:(?:tech|mkt|rev)(?:0[1-9]|10)|ops01)$/;

// Keep additional status outside human work, pay, voice, and export records.
export async function loadAiWorkforce({database,org,actor,environment=process.env,now=Date.now()}) {
  if (!database?.rpc || !actor || !org) return null;
  try {
    const isOwner = environment.KORLIX_VAPI_NOVA_OWNER_UID?.toLowerCase()===actor.toLowerCase();
    const request=database.rpc('korlix_workforce_ai_activity_v1',{
      p_actor:actor,p_org:org,p_mail_agent:isOwner ? environment.KORLIX_VAPI_NOVA_AGENT_ID?.toLowerCase()||null : null,
    });
    const {data,error}=await (typeof request.abortSignal==='function' ?
      request.abortSignal(AbortSignal.timeout(3500)) : request);
    if(error || !data || !Array.isArray(data.agents) || !data.agents.length ||
       !Number.isFinite(Date.parse(data.as_of)) || Math.abs(Number(now)-Date.parse(data.as_of))>75000)return null;
    const origin=(environment.RENDER_EXTERNAL_URL||environment.KORLIX_AI_PUBLIC_URL||'').replace(/\/$/,'');
    const base=/^https:\/\/[a-z0-9.-]+$/i.test(origin) ? origin : '';
    const agents=data.agents.map(({agent_id,name,role,handle,department,updated_at,status,activity})=>{
      if(!valid.test(agent_id)||!states.has(status)|| ![name,role,handle,department,activity].every(v=>typeof v==='string'))throw Error('Invalid activity');
      if (environment.KORLIX_AI_ENABLED!=='true' && (activity.includes('Messenger') || status==='available')) {
        status='offline'; activity='Messenger disabled';
      }
      return {agent_id,name,role,handle,department,status,activity,updated_at:updated_at||null,
        avatar_url:base+'/social/ai-team/avatars/'+agent_id+'.webp'};
    });
    return {as_of:data.as_of,agents};
  } catch { return null; }
}
