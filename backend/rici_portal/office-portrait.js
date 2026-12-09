// Keep Rici's original video pixels. Remove only the neutral studio backdrop
// connected to the left and right edges of each scan line.
function neutral(r, g, b) {
  return g > 138 && r > 140 && b > 120 && Math.max(r,g,b)-Math.min(r,g,b)<73;
}
export function cutStudioBackdrop(pixels,width,height) {
  const sample=(Math.floor(height*.24)*width+Math.floor(width*.04))*4;
  const other=(Math.floor(height*.24)*width+Math.floor(width*.96))*4;
  if(!neutral(...pixels.subarray(sample,sample+3)) || !neutral(...pixels.subarray(other,other+3))) return null;

  // Some Anam streams include a provider mark in the bottom right. Copy its
  // original picture area over the final composition if ink is present there.
  const markX=Math.floor(width*.875), markY=Math.floor(height*.87);
  let ink=0, paper=0;
  for(let y=markY;y<height;y+=2) {
    for(let x=markX;x<width;x+=2) {
      const i=(y*width+x)*4;
      if(pixels[i+1]<126)ink++;
      if(neutral(pixels[i],pixels[i+1],pixels[i+2]))paper++;
    }
  }
  const watermark=ink>4 && paper>ink*2;
  for(let y=0;y<height;y++) {
    const row=y*width*4, end=row+(width-1)*4;
    const left=neutral(pixels[row],pixels[row+1],pixels[row+2])?row:sample;
    const right=neutral(pixels[end],pixels[end+1],pixels[end+2])?end:other;
    function removeBackdrop(i,red,green,blue,distance) {
      const alpha=Math.min(1,Math.max(0,(distance-24)/58));
      pixels[i+3]=Math.round(255*alpha);
      if(alpha>0 && alpha<1){
        pixels[i]=(pixels[i]-red*(1-alpha))/alpha;
        pixels[i+1]=(pixels[i+1]-green*(1-alpha))/alpha;
        pixels[i+2]=(pixels[i+2]-blue*(1-alpha))/alpha;
      }
    }
    // Background can also peek through the loose curls. Protect the central
    // face, eyes, teeth and clothing, keeping the received pixels intact.
    if(y<height*.64){
      for(let x=Math.floor(width*.24);x<=width*.76;x++){
        if(x>width*.427 && x<width*.573 && y>height*.16)continue;
        const i=row+x*4,guide=x<width/2?left:right;
        const difference=Math.max(Math.abs(pixels[i]-pixels[guide]),Math.abs(pixels[i+1]-pixels[guide+1]),Math.abs(pixels[i+2]-pixels[guide+2]));
        if(difference<59 && pixels[i+1]>148)removeBackdrop(i,pixels[guide],pixels[guide+1],pixels[guide+2],difference);
      }
    }
    for(let side=1;side>=-1;side-=2) {
      const guide=side===1?left:right;
      const red=pixels[guide], green=pixels[guide+1], blue=pixels[guide+2];
      for(let x=side===1?0:width-1; x>=0 && x<width; x+=side) {
        const i=row+x*4;
        const inMark=watermark && x>=markX && y>=markY;
        const difference=Math.max(Math.abs(pixels[i]-red),Math.abs(pixels[i+1]-green),Math.abs(pixels[i+2]-blue));
        if(!inMark && difference>=82 && pixels[i+3]===255)break;
        if(inMark)pixels[i+3]=0;else if(pixels[i+3]===255)removeBackdrop(i,red,green,blue,difference);
      }
    }
  }
  return {watermark,markX,markY};
}

export class OfficePortrait {
  constructor(layer,video) { this.layer=layer; this.video=video; this.closed=false; }
  async start(blob) {
    if(!this.video || this.closed)return;
    const room=this.room=document.createElement('video');
    room.muted=true; room.defaultMuted=true; room.loop=true; room.playsInline=true;
    room.setAttribute('playsinline',''); room.setAttribute('aria-hidden','true');
    room.className='rici-room-source';
    this.layer.before(room);
    this.roomUrl=URL.createObjectURL(blob);
    room.src=this.roomUrl;
    this.resume=()=>{if(!this.closed && !document.hidden && room.paused)void room.play().catch(()=>{});};
    this.onVisibility=()=>{if(document.hidden)room.pause();else this.resume();};
    document.addEventListener('visibilitychange',this.onVisibility);
    document.addEventListener('pointerdown',this.resume,{passive:true});
    this.resume();
    const canvas=this.canvas=document.createElement('canvas');
    canvas.className='rici-office-portrait';canvas.width=960;canvas.height=540;canvas.hidden=true;
    canvas.setAttribute('aria-hidden','true');this.layer.before(canvas);
    const draw=canvas.getContext('2d'), frame=document.createElement('canvas');
    const source=frame.getContext('2d',{willReadFrequently:true});
    if(!draw || !source){this.close();return;}
    let nextPaint=0;
    const paint=now=>{
      if(this.closed)return;
      this.frame=requestAnimationFrame(paint);
      const video=this.video;
      if(document.hidden || this.listening || !this.layer.hidden || now<nextPaint)return;
      nextPaint=Math.max(nextPaint+1000/24,now+2);
      if(room.paused || room.readyState<2 || !room.videoWidth || video.readyState<2 || !video.videoWidth || video.ended){canvas.hidden=true;return;}
      const width=448, height=Math.round(width*video.videoHeight/video.videoWidth);
      if(height<150 || height>760){canvas.hidden=true;return;}
      if(frame.width!==width || frame.height!==height){frame.width=width;frame.height=height;}
      try {
        source.drawImage(video,0,0,width,height);
        const image=source.getImageData(0,0,width,height);
        const mask=cutStudioBackdrop(image.data,width,height);
        if(!mask){canvas.hidden=true;return;}
        source.putImageData(image,0,0);
        draw.drawImage(room,0,0,960,540);
        // Leave the writing hand and the open ledger visible beside Rici.
        const h=544,w=h*width/height,x=189-w/2;
        draw.drawImage(frame,x,540-h,w,h);
        if(mask.watermark) {
          const sx=.881,sy=.885,sw=.115,sh=.094, mw=80,mh=mw*sh*video.videoHeight/(sw*video.videoWidth);
          draw.drawImage(video,sx*video.videoWidth,sy*video.videoHeight,sw*video.videoWidth,sh*video.videoHeight,952-mw,532-mh,mw,mh);
        }
        canvas.hidden=false;
      } catch {this.close();}
    };
    this.frame=requestAnimationFrame(paint);
  }
  close(){
    this.closed=true; cancelAnimationFrame(this.frame); this.canvas?.remove();
    if(!this.room)return;
    document.removeEventListener('visibilitychange',this.onVisibility);
    document.removeEventListener('pointerdown',this.resume);
    this.room.pause(); this.room.removeAttribute('src'); this.room.load(); this.room.remove();
    URL.revokeObjectURL(this.roomUrl); this.room=null;
  }
}
