// Headless, memory-only development service for a single operator-run test.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {Connection} from '@temporalio/client';

const ip='127.0.0.1';
const binaryHash='0b7d64209a7783f271bddabfb2065bd6022c7137edbd7b0d9acab5f023509c7b';
export async function verifyBinary(file) {
  const h=createHash('sha256');
  for await(const b of createReadStream(file))h.update(b);
  if(h.digest('hex')!==binaryHash)throw Error('Unexpected Temporal CLI build');
}
async function freePort(){
  const s=createServer();
  s.listen({port:0,host:ip,exclusive:true});
  await once(s,'listening');
  const {port}=s.address();
  await new Promise((resolve,reject)=>s.close(e=>e?reject(e):resolve()));
  return port;
}
export async function withService(fn){
  const binary=fileURLToPath(new URL('./bin/temporal',import.meta.url));
  await verifyBinary(binary);
  const dir='/sys/fs/cgroup/';
  const limit=Number(await readFile(dir+'memory.max','utf8').catch(()=>NaN));
  const used=Number(await readFile(dir+'memory.current','utf8').catch(()=>NaN));
  if(Number.isFinite(limit) && limit-used<800*1024*1024) throw Error('Insufficient memory for review');
  const port=await freePort(), address=ip+':'+port;
  const work=await mkdtemp(join(tmpdir(),'private-review-'));
  const child=spawn('/usr/bin/timeout',['--kill-after=8s','18m',binary,
    'server','start-dev','--headless','--ip',ip,'--port',String(port),
    '--disable-config-env','--disable-config-file','--log-level','error'],{
    cwd:work, stdio:'ignore',env:{HOME:work,TMPDIR:work,GOMAXPROCS:'1',GOMEMLIMIT:'240MiB'}
  });
  let exited=false,conn;
  const done=new Promise(resolve=>{
    const finish=()=>{exited=true;resolve()};
    child.once('close',finish);child.once('error',finish);
  });
  const shutdown=()=>{if(!exited)child.kill('SIGTERM')};
  process.once('exit',shutdown);
  try{
    for(let n=0;n<20 && !exited;n++){
      await delay(250);
      try {
        conn=await Connection.connect({address,connectTimeout:1000});
        break;
      }catch{}
    }
    if(exited||!conn)throw Error('Private Temporal service did not start');
    return await fn({address,conn});
  }finally{
    try{await conn?.close()}finally{
      shutdown(); await done;
      process.off('exit',shutdown);
      await rm(work,{recursive:true,force:true});
    }
  }
}
