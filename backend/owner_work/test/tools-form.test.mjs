import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileName} from '../private/desktop.mjs';
import {randomUUID} from 'node:crypto';

// Exercise the exact Linux form and file checks against simulated X11 events
// and a disposable local folder. No live display or credentials are involved.
test('form creates an exclusive private copy and rejects replay and symlinks',t=>{
  const code=readFileSync(new URL('../private/desktop.mjs',import.meta.url),'utf8');
  const extract=key=>code.split('const '+key+'=String.raw`')[1].split('`;')[0];
  const editor=extract('editor').replace('OUTPUT_FILE',fileName(randomUUID()));
  const output=editor.match(/fd=os.open\("(Review-[a-f0-9]+\.json)"/)[1];
  const readback=extract('readback').replace('INPUT_FILE',output);
  assert.ok(!editor.includes("'")&&!readback.includes("'"));
  const script=String.raw`import json, pathlib, struct, tempfile, os, stat, sys
s=EDITOR_SOURCE
r=READBACK_SOURCE
compile(s,"form","exec")
compile(r,"readback","exec")
p=struct.pack
fake_events=p("<BBHHH",1,0,11,0,18)+p("<IIIIHHBBBBBBBBI",1,32768,32767,0,0,65535,1,0,0,0,0,0,8,127,0)+p("<IIII",10,0,0xffffff,0)+bytes(24)
fake_events+=p("<BBHI",1,1,1,120)+bytes(24)+b"".join(p("<I",i)for i in range(8,128))
fake_events+=p("<BBHI",9,0,2,32769)+bytes(24)
for c in b"7 delivery counter none yes":fake_events+=p("<BBHIII",2,c,3,0,10,32769)+bytes(16)
class Fake:
 def sendall(self,b):
  if b[0]!=108: assert len(b)==int.from_bytes(b[2:4],"little")*4
 def recv(self,n):
  global raw
  out,raw=raw[:n],raw[n:]
  return out
 def close(self):pass
with tempfile.TemporaryDirectory() as tmp:
 os.environ["HOME"]=tmp
 base_dir=pathlib.Path(tmp)/"Rici"
 base_dir.mkdir(mode=0o700)
 target=base_dir/OUTPUT_NAME
 s=s[:s.index("displays=")]+"sock=Fake()\n"+s[s.index("def pack("):]
 s=s.replace("while time.monotonic()<end:", "while raw:").replace("if not select.select([sock],[],[],0.5)[0]:continue","")
 raw=fake_events
 exec(s)
 assert target.is_file() and stat.S_IMODE(target.stat().st_mode)==0o600
 exec(r,{})
 raw=fake_events
 try:exec(s)
 except FileExistsError:pass
 else:raise RuntimeError("duplicate write")
 target.unlink()
 target.symlink_to(base_dir/"unrelated")
 try:exec(r,{})
 except OSError:pass
 else:raise RuntimeError("followed symlink")
 assert not (base_dir/"unrelated").exists()
`.replace('EDITOR_SOURCE',JSON.stringify(editor)).replace('READBACK_SOURCE',JSON.stringify(readback)).replace('OUTPUT_NAME',JSON.stringify(output));
  const result=spawnSync('python3',['-I','-c',script],{encoding:'utf8',env:{PATH:process.env.PATH},timeout:5000});
  if(result.error?.code==='ENOENT'){t.skip('Python unavailable');return}
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{menuItems:7,fulfillment:'delivery',checkout:'counter',booking:'none',delivery:true});
});

test('local checklist uses only validated observations and rejects unsafe files',t=>{
  const code=readFileSync(new URL('../private/desktop.mjs',import.meta.url),'utf8');
  const extract=key=>code.split('const '+key+'=String.raw`')[1].split('`;')[0];
  const source=fileName(randomUUID());
  const output=source.replace('Review-','Checklist-');
  const create=extract('checklist').replace('INPUT_FILE',source).replace('OUTPUT_FILE',output);
  const read=extract('readback').replace('INPUT_FILE',output);
  assert.ok(!create.includes("'")&&!read.includes("'"));
  const script=String.raw`import json,pathlib,tempfile,os,stat
c=CREATE_CODE
r=READ_CODE
def refuse(program):
    try:exec(program,{})
    except (SystemExit,OSError,ValueError,KeyError):return
    raise AssertionError("unexpected success")
with tempfile.TemporaryDirectory() as tmp:
    os.environ["HOME"]=tmp
    root=pathlib.Path(tmp)/"Rici"
    root.mkdir(mode=0o700)
    source=root/SOURCE_NAME
    target=root/OUTPUT_NAME
    def write(**changes):
        data=dict(menuItems=11,fulfillment="pickup",checkout="hosted",booking="existing",delivery=False)
        data.update(changes)
        source.write_text(json.dumps(data,separators=(",",":")))
        source.chmod(0o600)
    for change in [{"menuItems":True},{"menuItems":61},{"delivery":1},{"checkout":"other"},{"extra":"reject"}]:
        write(**change)
        refuse(c)
        assert not target.exists()
    write()
    source.chmod(0o644)
    refuse(c)
    source.chmod(0o600)
    alias=root/"alias"
    os.link(source,alias)
    refuse(c)
    alias.unlink()
    target.symlink_to(alias)
    refuse(c)
    assert not alias.exists()
    target.unlink()
    exec(c,{})
    assert stat.S_IMODE(target.stat().st_mode)==0o600
    exec(r,{})
    before=target.read_bytes()
    refuse(c)
    assert target.read_bytes()==before
    target.unlink()
    source.rename(alias)
    source.symlink_to(alias)
    refuse(c)
    assert not target.exists()
`.replace('CREATE_CODE',JSON.stringify(create)).replace('READ_CODE',JSON.stringify(read))
   .replace('SOURCE_NAME',JSON.stringify(source)).replace('OUTPUT_NAME',JSON.stringify(output));
  const result=spawnSync('python3',['-I','-c',script],{encoding:'utf8',env:{PATH:process.env.PATH},timeout:5000});
  if(result.error?.code==='ENOENT'){t.skip('Python unavailable');return}
  assert.equal(result.status,0,result.stderr);
  const [signal,record]=result.stdout.trim().split('\n');
  assert.equal(signal,'created');
  assert.deepEqual(JSON.parse(record),{steps:['Verify 11 menu items','Test pickup','Check hosted checkout','Test booking link','Confirm no delivery'],status:'owner_review',outbound:false});
});
