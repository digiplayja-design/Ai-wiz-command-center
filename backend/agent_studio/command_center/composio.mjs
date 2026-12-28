// Read one public tool definition with a scoped project key. No tool execution,
// mailbox, redirect, webhook, model, credential persistence or sending operation.
const slug='GMAIL_FETCH_EMAILS';
const url='https://backend.composio.dev/api/v3.1/tools/'+slug+'?toolkit_versions=latest';
const output=status=>({provider:'composio',access:'tool_definition_only',tool:slug,status,mailboxAccess:false,sending:false});

export function validDefinition(d){
  const fields=d?.input_parameters?.properties ?? d?.input_parameters;
  return d?.slug===slug && d?.toolkit?.slug?.toLowerCase?.()==='gmail' &&
    d.no_auth===false && d.is_deprecated!==true && typeof d.version==='string' &&
    !!d.version.trim() && !!fields && typeof fields==='object' &&
    Object.hasOwn(fields,'query') && Object.hasOwn(fields,'max_results');
}

export async function checkComposio({apiKey=process.env.COMPOSIO_API_KEY,transport=globalThis.fetch}={}){
  if(!apiKey?.trim())return output('missing_key');
  if(!/^[!-~]{12,512}$/.test(apiKey))return output('invalid_key');
  try{
    const res=await transport(url,{method:'GET',headers:{accept:'application/json','x-api-key':apiKey},
      signal:AbortSignal.timeout(8000),credentials:'omit',redirect:'error',cache:'no-store'});
    if(res.status!==200||!/^application\/json\b/i.test(res.headers.get('content-type')||'')){
      await res.body?.cancel();
      return output([401,403].includes(res.status)?'key_or_scope_rejected':res.status===429?'limited':'unavailable');
    }
    const chunks=[];let size=0;
    for await(const chunk of res.body){
      size+=chunk.byteLength;
      if(size>524288)return output('invalid_definition');
      chunks.push(chunk);
    }
    const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return output(validDefinition(d)?'verified':'invalid_definition');
  }catch{
    // Never include response bodies, request headers or error details in results.
    return output('unavailable');
  }
}
