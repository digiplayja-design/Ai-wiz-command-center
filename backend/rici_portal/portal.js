// The same light ribbons form a rising funnel and the rim of the opening iris.
function paintRiciPortal(canvas, seconds, state, progress = 0) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const tau = 2 * Math.PI;
  const ease = x => x * x * (3 - 2 * x);
  const opening = ease(Math.min(1, Math.max(0, progress)));
  const phase = seconds * (state === 'idle' ? .55 : 1.25);
  const center = state === 'idle' ? .53 : .51;
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.scale(h, h);
  ctx.translate(w / h / 2, center);
  const bg = ctx.createRadialGradient(0, .08, .01, 0, 0, 1.04);
  bg.addColorStop(0, '#123837'); bg.addColorStop(.47, '#092123'); bg.addColorStop(1, '#030b10');
  ctx.fillStyle = bg; ctx.fillRect(-w/h, -1, 2*w/h, 2);
  ctx.globalCompositeOperation = 'lighter';
  // Project helices around a tapered column. On connection they swing forward into a ring.
  const point = (u, strand) => {
    const a = tau * (1.9 * u + strand * .008) - phase + .15 * Math.sin(u * 14 + phase);
    const flutter = .013 * Math.sin(3*a + u*10 + seconds*.45) + .009 * Math.sin(5*a - u*12);
    const radius = .055 + .38 * Math.pow(u, 1.7) + flutter + .013*Math.sin(strand*.42+u*9);
    const edge = .28 + .055*u + opening * opening * (w/h + .25);
    const x = (1-opening)*(radius*Math.cos(a) + .047*Math.sin(u*6+seconds*.35)) + opening*edge*Math.cos(a);
    const y = (1-opening)*(.35-.61*u + .24*radius*Math.sin(a)) + opening*edge*Math.sin(a);
    return [x,y];
  };
  for(let strand=0; strand<76; strand++){
    const gold = strand % 19 < 5;
    ctx.lineWidth = strand % 8 === 0 ? .012 : .0012 + .0011*(1+Math.sin(strand));
    ctx.strokeStyle = gold ? 'rgba(251,171,84,.32)' : strand%8===0 ? 'rgba(32,151,139,.14)' : 'rgba(82,207,187,.36)';
    ctx.beginPath();
    for(let k=0; k<=94; k++){
      const [x,y]=point(.025+.975*k/94, strand);
      if(k===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    }
    ctx.stroke();
  }
  for(let i=0;i<145;i++){
    const seed = Math.sin(i*81.7)*757.1;
    const u=(seed-Math.floor(seed)+seconds*(.026+.004*(i%7)))%1;
    const a=i*8.1+u*9-phase;
    const r=.08+.57*u*u;
    const x=r*Math.cos(a), y=.40-.82*u+.18*r*Math.sin(a);
    ctx.globalAlpha=(.2+.7*Math.sin(Math.PI*u))*(1-opening);
    ctx.fillStyle=i%4?'#81dace':'#ffd5a4';
    ctx.beginPath();ctx.arc(x,y,.0009+(i%5)*.0004,0,tau);ctx.fill();
  }
  ctx.globalAlpha=1;
  if(opening>0){
    const radius=opening*(w/h*.64+.15);
    ctx.globalCompositeOperation='destination-out';
    const iris=ctx.createRadialGradient(0,0,Math.max(0,radius-.042),0,0,radius+.012);
    iris.addColorStop(0,'black'); iris.addColorStop(1,'transparent');
    ctx.fillStyle=iris;ctx.fillRect(-w/h,-1,2*w/h,2);
  }
  ctx.restore();
}

(() => {
  // The installed shell constructs its Realtime client inside the signed app bundle.
  // Keep a reference to this page’s Korlix channel. Only an enabled office seat attaches a listener.
  let conversation=null,conversationPeer=null;
  const peer=window.RTCPeerConnection?.prototype;
  if(peer?.createDataChannel){
    const create=peer.createDataChannel;
    peer.createDataChannel=function(label,...args){
      const channel=create.call(this,label,...args);
      if(label==='oai-events'){conversation=channel;conversationPeer=this;}
      return channel;
    };
  }
  const mount = () => {
    const video=document.getElementById('avatar'), start=document.getElementById('start');
    if(!video || !start || video.closest('.rici-stage'))return;
    const stage=document.createElement('div'); stage.className='rici-stage';
    video.before(stage); stage.append(video);
    const canvas=document.createElement('canvas'); canvas.setAttribute('aria-hidden','true'); stage.append(canvas);
    const label=document.createElement('span');label.className='rici-wordmark';label.textContent='K O R L I X';stage.append(label);
    start.textContent='Start video call with Rici';stage.append(start);
    const controls=document.getElementById('controls'), mute=document.getElementById('mute');
    void import('./office-native.js').then(({addOfficeToCall})=>addOfficeToCall(stage,()=>conversation,()=>conversationPeer?.getReceivers().find(r=>r.track?.kind==='audio')?.track)).catch(()=>{});
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let frame=0, began=performance.now(), mode='', last=-100;
    const sync=()=>{
      const next=controls.hidden?'idle':mute.hidden?'connecting':'connected';
      if(mode!==next){mode=next;began=performance.now();last=-100;stage.dataset.phase=mode;}
      cancelAnimationFrame(frame);frame=requestAnimationFrame(draw);
    };
    const draw=now=>{
      if(document.hidden||!stage.isConnected)return;
      const age=(now-began)/1000;
      if(mode==='connected'&&(reduced.matches||age>1.25)){canvas.hidden=true;return;}
      canvas.hidden=false;
      if(now-last>=32){
        last=now;
        const width=Math.min(960,Math.max(2,Math.round(stage.clientWidth*devicePixelRatio)));
        const height=Math.round(width*9/16);
        if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
        paintRiciPortal(canvas,reduced.matches?1:now/1000,mode,mode==='connected'?age/1.25:0);
      }
      if(!reduced.matches)frame=requestAnimationFrame(draw);
    };
    const observer=new MutationObserver(sync);
    for(const element of [controls,mute])observer.observe(element,{attributes:true,attributeFilter:['hidden']});
    new ResizeObserver(sync).observe(stage);
    document.addEventListener('visibilitychange',sync);reduced.addEventListener('change',sync);sync();
  };
  const observer=new MutationObserver(()=>{if(document.getElementById('start')){mount();observer.disconnect();}});
  observer.observe(document.documentElement,{childList:true,subtree:true});mount();
})();
