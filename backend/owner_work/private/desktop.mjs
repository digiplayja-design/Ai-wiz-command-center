// The editor verifies a saved observation, creates a private copy and may
// derive a local review checklist. It has no contact or send operation.
import {isDeepStrictEqual as same} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';

const check=(ok,stage)=>{if(!ok)throw Error('Desktop held: '+stage)};
// Dependency-free X11 editor on the private virtual display. Accept input only in our active form.
const editor=String.raw`import os,pathlib,re,socket,struct,time,json,select
os.umask(0o077)
home=pathlib.Path.home()
displays=[s for s in pathlib.Path("/tmp/.X11-unix").glob("X[0-9]*") if s.name[1:].isdigit() and s.is_socket()]
if len(displays)!=1:raise SystemExit(2)
sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
sock.settimeout(3)
sock.connect(str(displays[0]))
def pack(fmt,*args):return struct.pack("<"+fmt,*args)
def uint(b,i):return struct.unpack_from("<I",b,i)[0]
def take(n):
    a=b""
    while len(a)<n:
        b=sock.recv(n-len(a))
        if not b:raise SystemExit(3)
        a+=b
    return a
def send(code,detail,payload):
    payload+=b"\0"*((-len(payload))%4)
    sock.sendall(pack("BBH",code,detail,len(payload)//4+1)+payload)
sock.sendall(pack("BBHHHHH",108,0,11,0,0,0,0))
head=take(8)
if head[0]!=1:raise SystemExit(4)
info=take(4*struct.unpack_from("<H",head,6)[0])
base=uint(info,4)
rootAt=32+((struct.unpack_from("<H",info,16)[0]+3)//4)*4+8*info[21]
root=uint(info,rootAt)
white=uint(info,rootAt+8)
black=uint(info,rootAt+12)
w=base+1
gc=base+2
first,last=info[26],info[27]
send(101,0,pack("BBxx",first,last-first+1))
rep=take(32)
if rep[0]!=1:raise SystemExit(5)
mapping=take(4*uint(rep,4))
keys={n:uint(mapping,(n-first)*rep[1]*4) for n in range(first,last+1)}
# X11 core client. Subscribe only to this form and accept text while focused.
mask=(1<<0)|(1<<15)|(1<<17)|(1<<21)
send(1,0,pack("IIhhHHHHIIII",w,root,290,240,700,180,0,1,0,2|2048,white,mask))
def prop(atom,value):
    send(18,0,pack("IIIBxxxI",w,atom,31,8,len(value))+value)
prop(67,b"riciform\0RiciForm\0")
prop(39,b"Rici - local workspace")
send(55,0,pack("IIIII",gc,w,12,black,white))
send(8,0,pack("I",w))
def draw(y,msg):
    send(76,len(msg),pack("IIhh",w,gc,28,y)+msg)
def render():
    draw(40,b"RICI    /    Private workspace      -      Sample storefront")
    draw(80,b"Items      Orders      Checkout      Booking      Delivery")
    draw(128,line.ljust(60,b" "))
line=b""
active=False
saved=False
end=time.monotonic()+36
while time.monotonic()<end:
    if not select.select([sock],[],[],0.5)[0]:continue
    ev=take(32)
    kind=ev[0]&127
    if kind==0:
        raise SystemExit(6)
    if kind==12:render()
    if kind==9 and uint(ev,4)==w:
        active=True
        if not saved:
            prop(39,b"Rici - ready for input")
    if kind==10 and uint(ev,4)==w:
        active=False
        if not saved:prop(39,b"Rici - local workspace")
    if kind!=2 or not active or saved or uint(ev,12)!=w:continue
    ch=keys.get(ev[1],0)
    if (ch==32 or 48<=ch<=57 or 97<=ch<=122) and len(line)<60:
        line+=bytes([ch])
        render()
    match=re.fullmatch(rb"([1-9][0-9]?) (pickup|delivery) (hosted|counter) (existing|none) (yes|no)",line)
    if match:
        count,orders,checkout,booking,delivery=[v.decode("ascii") for v in match.groups()]
        data=dict(menuItems=int(count),fulfillment=orders,checkout=checkout,booking=booking,delivery=delivery=="yes")
        folder=home/"Rici"
        flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
        directory=os.open(folder,flags)
        try:
            info=os.fstat(directory)
            if info.st_uid!=os.getuid() or (info.st_mode&0o7777)!=0o700:raise SystemExit(7)
            fd=os.open("OUTPUT_FILE",os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=directory)
            with os.fdopen(fd,"w") as out:
                json.dump(data,out,separators=(",",":"))
                out.flush()
                os.fsync(out.fileno())
            os.fsync(directory)
        finally:
            os.close(directory)
        saved=True
        prop(39,b"Rici - sample saved")
sock.close()`;
const readback=String.raw`import os,stat,pathlib
folder=os.open(pathlib.Path.home()/"Rici",os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
def verify(fd,mode):
    s=os.fstat(fd)
    if stat.S_IMODE(s.st_mode)!=mode or s.st_uid!=os.getuid():raise SystemExit(3)
    return s
verify(folder,0o700)
fd=os.open("INPUT_FILE",os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=folder)
s=verify(fd,0o600)
if not stat.S_ISREG(s.st_mode) or s.st_size>200 or s.st_nlink!=1:raise SystemExit(4)
with os.fdopen(fd) as f:print(f.read(201))
os.close(folder)`;
// Build a checklist from the just-saved form, never from email or model text.
// Only the two opaque, job-derived filenames are substituted into this program.
const checklist=String.raw`import os,stat,pathlib,json
os.umask(0o077)
folder=os.open(pathlib.Path.home()/"Rici",os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
info=os.fstat(folder)
if stat.S_IMODE(info.st_mode)!=0o700 or info.st_uid!=os.getuid():raise SystemExit(3)
fd=os.open("INPUT_FILE",os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=folder)
info=os.fstat(fd)
if not stat.S_ISREG(info.st_mode) or info.st_size>200 or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600 or info.st_uid!=os.getuid():raise SystemExit(4)
with os.fdopen(fd,"rb") as f:raw=f.read(201)
data=json.loads(raw)
if len(raw)>200 or json.dumps(data,separators=(",",":")).encode()!=raw or set(data)!={"menuItems","fulfillment","checkout","booking","delivery"}:raise SystemExit(5)
n=data["menuItems"]
if type(n)!=int or not 1<=n<=60 or type(data["delivery"])!=bool:raise SystemExit(6)
order={"pickup":"Test pickup","delivery":"Test delivery"}[data["fulfillment"]]
payment={"hosted":"Check hosted checkout","counter":"Check counter payment"}[data["checkout"]]
calendar={"existing":"Test booking link","none":"Verify no booking"}[data["booking"]]
availability="Check delivery area" if data["delivery"] else "Confirm no delivery"
record=dict(steps=["Verify "+str(n)+" menu items",order,payment,calendar,availability],status="owner_review",outbound=False)
fd=os.open("OUTPUT_FILE",os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=folder)
with os.fdopen(fd,"w") as out:
    json.dump(record,out,separators=(",",":"))
    out.flush()
    os.fsync(out.fileno())
os.fsync(folder)
os.close(folder)
print("created")`;
const command=source=>{
  check(!source.includes("'"),'static program');
  return "python3 -I -c '"+source+"'";
};

export function fileName(jobId){
  check(typeof jobId==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(jobId),'invalid job');
  const suffix=createHash('sha256').update('rici-local-form-v1:'+jobId.toLowerCase()).digest('hex').slice(0,32);
  return 'Review-'+suffix+'.json';
}

async function focused(desktop,title){
  for(let i=0;i<20;i++){
    if(i)await delay(450);
    const page=await desktop('display/windows');
    const active=page?.windows?.filter(w=>w.isActive===true || w.is_active===true);
    if(active?.length===1&&active[0].title===title)return;
  }
  throw Error('Desktop held: window focus');
}

async function verifyStored(execute,file,sample){
  const text=await execute(command(readback.replace('INPUT_FILE',file)),{timeout:8});
  let parsed;
  try{parsed=JSON.parse(text.trim())}catch{}
  check(same(parsed,sample),'file mismatch');
  return parsed;
}

// The previously saved file must match the new browser observation before
// any typing. Use the observation itself for entry and read the new file back.
export async function useEditor({execute,desktop},sample,jobId,phase18=false){
  check(typeof phase18==='boolean','checklist mode');
  const output=fileName(jobId);
  await verifyStored(execute,'Storefront.json',sample);
  const unused=await execute(command(`import os,pathlib
print(int(not os.path.lexists(pathlib.Path.home()/"Rici"/"${output}")))`),{timeout:5});
  check(unused.trim()==='1','form occupied');
  const {menuItems,fulfillment,checkout,booking,delivery}=sample;
  const line=[menuItems,fulfillment,checkout,booking,delivery?'yes':'no'].join(' ');
  check(/^[1-9][0-9]? (pickup|delivery) (hosted|counter) (existing|none) (yes|no)$/.test(line),'invalid input');
  await desktop('start',{environment:'xfce',resolution:{width:1280,height:720}});
  try{
    await delay(1100);
    await execute(command(editor.replace('OUTPUT_FILE',output)),{background:true,timeout:40});
    await focused(desktop,'Rici - ready for input');
    for (const key of line)await desktop('keyboard/key',{key:key===' '?'space':key});
    await focused(desktop,'Rici - sample saved');
    const actual=await verifyStored(execute,output,sample);
    if(phase18){
      const file=output.replace(/^Review-/,'Checklist-');
      const program=checklist.replace('INPUT_FILE',output).replace('OUTPUT_FILE',file);
      const created=await execute(command(program),{timeout:8});
      check(created.trim()==='created','checklist write');
      const steps=[
        'Verify '+menuItems+' menu items',
        fulfillment==='pickup'?'Test pickup':'Test delivery',
        checkout==='hosted'?'Check hosted checkout':'Check counter payment',
        booking==='existing'?'Test booking link':'Verify no booking',
        delivery?'Check delivery area':'Confirm no delivery'
      ];
      await verifyStored(execute,file,{steps,status:'owner_review',outbound:false});
    }
    return {...actual,desktop:true,keyboard:true,fileVerified:true,persistenceVerified:true,...(phase18?{checklistVerified:true}:{})};
  }finally{
    await desktop('stop',{});
  }
}
