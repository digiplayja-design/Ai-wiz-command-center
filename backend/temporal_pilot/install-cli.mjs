// Build step for linux/amd64 only. Pin the release archive and executable.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir,rm,writeFile} from 'node:fs/promises';
import {verifyBinary} from './service.mjs';
if(process.arch!=='x64'||process.platform!=='linux')throw Error('Expected Linux amd64');
const url='https://github.com/temporalio/cli/releases/download/v1.11.0/temporal_cli_1.11.0_linux_amd64.tar.gz';
const digest='aa4f18975ef08c367052549568e06f94038a6c3755c4581fa1556f5eb62fa24f';
const res=await fetch(url,{signal:AbortSignal.timeout(100000)});
if(!res.ok)throw Error('CLI download failed: '+res.status);
const bytes=Buffer.from(await res.arrayBuffer());
if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('CLI checksum mismatch');
await mkdir('bin',{recursive:true});
await writeFile('bin/release.tgz',bytes,{flag:'wx'});
try{
  execFileSync('tar',['-xzf','bin/release.tgz','-C','bin','temporal','LICENSE']);
  await verifyBinary('bin/temporal');
}finally{await rm('bin/release.tgz')}
