// Trusted backend only. Never pass the key or browser handle to the desktop.
// The caller checks the active owner binding and Free plan before invoking this.
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual as equal} from 'node:util';
import {existsSync} from 'node:fs';

// Use the existing pinned Phase 14 installation. The local path is test-only.
const local=new URL('../../phase14/backend/',import.meta.url);
const base = process.env.NODE_TEST_CONTEXT && !process.env.RENDER
  ? (existsSync(local)?local:new URL('../../owner_browser/',import.meta.url))
  : new URL('file:///app/owner_browser/');
const {verifyProject}=await import(new URL('bridge.mjs',base));
const {readSample}=await import(new URL('sample.mjs',base));
const {default:Browserbase}=await import(new URL('node_modules/@browserbasehq/sdk/index.mjs',base));
const {Stagehand}=await import(new URL('node_modules/@browserbasehq/stagehand/dist/esm/index.js',base));

const validID=s=>typeof s==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(s);
const check=ok=>{if(!ok)throw Error('Browser check failed')};
// Approve an exact, synthetic shape. Never allow a link, client document,
// additional property or customer data into either isolated surface.
export function matchesSample(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const {menuItems,fulfillment,checkout,booking,delivery}=value;
  return equal(value,{menuItems,fulfillment,checkout,booking,delivery})&&
    Number.isInteger(menuItems)&&menuItems>=1&&menuItems<=60&&
    ['pickup','delivery'].includes(fulfillment)&&['hosted','counter'].includes(checkout)&&
    ['existing','none'].includes(booking)&&typeof delivery==='boolean';
}
export async function verifyBrowser({apiKey,project,sample}){
  check(validID(project)&&matchesSample(sample));
  const verified=await verifyProject(apiKey,project);
  check(verified.id===project);
}

// Confirm closure against the same project and session. A create request is
// never retried. Polling only reads the status of the already-reserved session.
async function closedSeconds(sessions,id,projectId){
  for(let i=0;i<9;i++){
    if(i)await delay(1000);
    const s=await sessions.retrieve(id);
    check(s.id===id&&s.projectId===projectId);
    if(s.status==='COMPLETED'){
      const ms=Date.parse(s.endedAt||s.updatedAt)-Date.parse(s.startedAt);
      check(s.proxyBytes===0&&Number.isFinite(ms)&&ms>=0&&ms<=100000);
      return Math.ceil(ms/1000);
    }
    check(s.status==='RUNNING');
    if(!i){
      // Disconnect may finish the session while this release is in flight.
      try{await sessions.update(id,{projectId,status:'REQUEST_RELEASE'})}catch{}
    }
  }
  throw Error('Browser closure unconfirmed');
}

export async function runBrowser(input){
  let step='configuration';
  try{
    const {apiKey,project,sample,reserve}=input;
    check(typeof reserve==='function');
    const expected=Object.freeze(structuredClone(sample));
    await verifyBrowser({apiKey,project,sample:expected});
    const {sessions}=new Browserbase({apiKey,baseURL:'https://api.browserbase.com',maxRetries:0,timeout:18000});
    step='reservation';
    check(await reserve()===true);
    step='launch';
    const session=await sessions.create({
      projectId:project,api_timeout:90,keepAlive:false,proxies:false,
      browserSettings:{recordSession:false,logSession:false,solveCaptchas:false,ignoreCertificateErrors:false}
    });
    check(validID(session.id)&&session.projectId===project);
    let stage,observations,browserSeconds;
    try{
      step='connection';
      const dest=new URL(session.connectUrl);
      check(session.keepAlive===false&&dest.protocol==='wss:'&&dest.hostname.endsWith('.browserbase.com')&&
        !dest.port&&!dest.username&&!dest.password);
      stage=new Stagehand({env:'LOCAL',localBrowserLaunchOptions:{cdpUrl:session.connectUrl},
        disableAPI:true,verbose:0,logger:()=>{}});
      await stage.init();
      step='observation';
      const pages=stage.context.pages();
      check(pages.length===1);
      // No external navigation, file transfer, free-form content or model calls.
      observations=await readSample(pages[0],expected);
      check(equal(observations,expected));
    }finally{
      const previous=step;
      step='closure';
      try{await stage?.close()}finally{browserSeconds=await closedSeconds(sessions,session.id,project)}
      step=previous;
    }
    return {...observations,closed:true,browserSeconds};
  }catch{
    throw Error('Private browser stopped at '+step);
  }
}
