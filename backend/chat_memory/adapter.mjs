// KORLIX private backend adapter. Supply only trusted server clients and a
// verified operator's scope. No HTTP route, background ingestion or user tools.
export const model='text-embedding-3-small';
export const dimensions=1536;
const required=ok=>{if(!ok)throw Error('Private memory unavailable')};
export const validVector=v=>Array.isArray(v) && v.length===dimensions && v.every(Number.isFinite)
  && Math.abs(Math.hypot(...v)-1)<0.01;
export function memoryStore({db,owner,space}){
  required(typeof db?.rpc==='function' && typeof owner==='string' && !!owner && /^[a-z0-9_-]{1,64}$/.test(space));
  const scope={p_owner:owner,p_space:space,p_model:model};
  async function rpc(op,vector,params){
    required(validVector(vector));
    const {data,error}=await db.rpc('korlix_memory_'+op+'_v1',{...scope,p_vector:JSON.stringify(vector),...params});
    required(!error);
    return data;
  }
  return {
    async insert({key,source,roles,body,vector,expires=null}){
      required(typeof body==='string' && body.trim() && Buffer.byteLength(body)<=4096);
      required(await rpc('write',vector,{p_doc:key,p_source:source,p_roles:roles,p_body:body,p_expires:expires})===true);
    },
    async search({role,vector,minimum=0.25,margin=0.05}){
      required(Number.isFinite(minimum)&&minimum>=0.15&&minimum<=1&&Number.isFinite(margin)&&margin>=0);
      const hit=await rpc('search',vector,{p_role:role,p_min:minimum});
      if(hit===null)return null;
      const {body,reference,similarity,next_score:next,doc_key:key,source}=hit;
      required(typeof body==='string' && !!body.trim() && /^[0-9a-f]{16}$/.test(reference) &&
        typeof key==='string' && typeof source==='string' && Number.isFinite(similarity) &&
        similarity>=minimum && similarity<=1.000001);
      if(next!==null && (!Number.isFinite(next) || similarity-next<=margin))return null;
      return {memory:{body,reference},key,source,similarity,runnerUp:next};
    }
  };
}

// Bound both the bytes sent for embedding and the actual returned usage. An
// atomic server-side reservation is mandatory. Ambiguous requests never retry.
export async function embedOnce({client,texts,reserve}){
  required(Array.isArray(texts) && texts.length>=1 && texts.length<=8 &&
    texts.every(t=>typeof t==='string' && t.trim() && !t.includes('\0')));
  const input=[...texts],bytes=input.reduce((s,t)=>s+Buffer.byteLength(t),0);
  required(bytes<=4096 && typeof client?.embeddings?.create==='function' && typeof reserve==='function');
  required(await reserve()===true);
  const r=await client.embeddings.create({model,dimensions,input,encoding_format:'float'},
    {maxRetries:0,timeout:25000});
  const tokens=r?.usage?.total_tokens;
  required(r?.model===model && r.data?.length===input.length && tokens===r.usage?.prompt_tokens &&
    Number.isSafeInteger(tokens) && tokens>0 && tokens<=bytes);
  const vectors=Array(input.length).fill(null);
  for(const {index,embedding} of r.data){
    required(Number.isInteger(index) && index>=0 && index<input.length && !vectors[index] && validVector(embedding));
    vectors[index]=embedding;
  }
  required(vectors.every(validVector));
  return {vectors,tokens};
}
