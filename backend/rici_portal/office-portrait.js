// Key the neutral studio surround up to the opaque body of the portrait.
// Loose hair stays in the foreground, with the office visible through its openings.
function neutral(r, g, b) {
  return g > 138 && r > 140 && b > 120 && Math.max(r,g,b)-Math.min(r,g,b)<73;
}
export function cutStudioBackdrop(pixels,width,height) {
  const sample=(Math.floor(height*.24)*width+Math.floor(width*.04))*4;
  const other=(Math.floor(height*.24)*width+Math.floor(width*.96))*4;
  if(!neutral(...pixels.subarray(sample,sample+3)) || !neutral(...pixels.subarray(other,other+3))) return null;

  // The provider wordmark occupies a small area beside the jacket. Check for
  // ink across the actual lettering before extracting it from the studio paper.
  const markX=Math.floor(width*.887),markY=Math.floor(height*.882);
  const markW=Math.max(1,Math.ceil(width*.10)),markH=Math.max(1,Math.ceil(height*.092));
  let ink=0,paper=0,inkLeft=markW,inkRight=-1;
  for(let y=0;y<markH;y+=2)for(let x=0;x<markW;x+=2) {
    const i=((markY+y)*width+markX+x)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2];
    if(g<148 && Math.max(r,g,b)-Math.min(r,g,b)<44 && r+9>=b) {
      ink++;inkLeft=Math.min(inkLeft,x);inkRight=Math.max(inkRight,x);
    }else if(neutral(r,g,b))paper++;
  }
  const watermark=ink>Math.max(3,markW*markH*.012) && paper>ink*1.6 && inkRight-inkLeft>markW*.48;
  const lettering=watermark?new Uint8ClampedArray(markW*markH*4):null;
  if(lettering) {
    for(let y=0;y<markH;y++) {
      const row=(markY+y)*width*4, paperY=pixels[row+(width-1)*4+1];
      for(let x=0;x<markW;x++) {
        const i=row+(markX+x)*4,out=(y*markW+x)*4;
        const darkness=paperY-pixels[i+1];
        if(darkness<=22 || pixels[i]+15<pixels[i+2])continue;
        const alpha=Math.min(1,(darkness-22)/105);
        lettering[out]=pixels[i];lettering[out+1]=pixels[i+1];lettering[out+2]=pixels[i+2];
        lettering[out+3]=Math.round(alpha*255);
      }
    }
  }
  // A fine curl crosses a scan line for just a few pixels. Keep the strand,
  // then continue keying the pale opening until a solid run of face or jacket.
  const coreRun=Math.max(3,Math.min(15,Math.round(width*.019)));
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
    // Work inwards from the outside edges only. Light eyelids, eye whites,
    // highlights and the blouse all belong to the original performance.
    for(let side=1;side>=-1;side-=2) {
      const guide=side===1?left:right;
      const red=pixels[guide], green=pixels[guide+1], blue=pixels[guide+2];
      let solid=0;
      for(let x=side===1?0:width-1; x>=0 && x<width; x+=side) {
        const i=row+x*4;
        const inMark=watermark && x>=markX && x<markX+markW && y>=markY && y<markY+markH;
        const difference=Math.max(Math.abs(pixels[i]-red),Math.abs(pixels[i+1]-green),Math.abs(pixels[i+2]-blue));
        if(!inMark && difference>=82 && pixels[i+3]===255) {
          if(++solid>=coreRun)break;
          continue;
        }
        solid=0;
        if(inMark)pixels[i+3]=0;else if(pixels[i+3]===255)removeBackdrop(i,red,green,blue,difference);
      }
    }
  }
  // A plain decoder frame (sometimes with just the provider mark) is a
  // valid video frame, but has no portrait to put in front of the desk.
  let occupiedRows=0, upperRows=0, centerSum=0;
  const step=Math.max(1,Math.floor(width/120));
  for(let y=Math.floor(height*.09);y<height*.78;y+=step) {
    let first=width,last=-1,solid=0;
    for(let x=0;x<width;x+=step) {
      if(pixels[(y*width+x)*4+3]<200)continue;
      first=Math.min(first,x);last=x;solid++;
    }
    if(solid*step<width*.035)continue;
    occupiedRows++;
    if(y<height*.56){upperRows++;centerSum+=(first+last)/2;}
  }
  if(occupiedRows*step<height*.2 || upperRows*step<height*.07)return null;
  return {watermark,markX,markY,markW,markH,lettering,center:centerSum/upperRows/width};
}

// If the provider changes its backdrop, a detailed original frame can still
// be shown directly. Ignore the lower corner and uniform letterbox borders.
export function hasPictureDetail(pixels,width,height) {
  const dx=Math.max(1,Math.floor(width/64)),dy=Math.max(1,Math.floor(height/32));
  let rows=0;
  for(let y=Math.floor(height*.12);y<height*.76;y+=dy) {
    let edges=0;
    for(let x=Math.floor(width*.04)+dx;x<width*.96;x+=dx) {
      const i=(y*width+x)*4, prev=i-dx*4;
      if(pixels[i+3]<160 || pixels[prev+3]<160)continue;
      if(Math.max(Math.abs(pixels[i]-pixels[prev]),Math.abs(pixels[i+1]-pixels[prev+1]),
          Math.abs(pixels[i+2]-pixels[prev+2]))>20)edges++;
    }
    if(edges>=4 && ++rows>=4)return true;
  }
  return false;
}

// Verify a strip of the actual displayed face and shoulders against opaque
// source pixels. A device can report a successful draw and still paint only
// the background. In that case the native video remains the usable picture.
export function matchesForeground(strip,image,left,top,scale) {
  let samples=0,matches=0;
  for(let y=0;y<strip.height;y+=5)for(let x=1;x<strip.width;x+=4) {
    const sx=Math.floor((184+x+.5-left)/scale),sy=Math.floor((90+y+.5-top)/scale);
    if(sx<0 || sx>=image.width || sy<0 || sy>=image.height)continue;
    const src=(sy*image.width+sx)*4,out=(y*strip.width+x)*4;
    if(image.data[src+3]<245)continue;
    samples++;
    if(Math.max(Math.abs(image.data[src]-strip.data[out]),Math.abs(image.data[src+1]-strip.data[out+1]),
        Math.abs(image.data[src+2]-strip.data[out+2]))<=35)matches++;
  }
  return samples>=12 && matches>=samples*.72;
}

export class OfficePortrait {
  constructor(layer,video,onPicture=()=>{}) {
    this.layer=layer;this.video=video;this.onPicture=onPicture;
    this.mode='waiting';this.closed=false;
  }
  report(mode) {
    if(this.mode===mode)return;
    this.mode=mode;
    this.onPicture();
  }
  async start(roomBlob) {
    if(!this.video || this.closed)return;
    const room=this.room=document.createElement('video');
    room.muted=room.defaultMuted=true;room.loop=true;room.playsInline=true;
    room.setAttribute('playsinline','');room.setAttribute('aria-hidden','true');
    room.className='rici-room-source';this.layer.before(room);
    this.resume=()=>{
      if(this.closed || document.hidden)return;
      if(room.src && room.paused)void room.play().catch(()=>{});
      if(this.video.srcObject && this.video.paused && !this.video.ended)void this.video.play().catch(()=>{});
    };
    this.onVisibility=()=>{if(document.hidden){room.pause();this.report('waiting');}else this.resume();};
    document.addEventListener('visibilitychange',this.onVisibility);
    document.addEventListener('pointerdown',this.resume,{passive:true});
    const canvas=this.canvas=document.createElement('canvas');
    canvas.className='rici-office-portrait';canvas.width=960;canvas.height=540;canvas.hidden=true;
    canvas.setAttribute('aria-hidden','true');this.layer.before(canvas);
    const raw=document.createElement('canvas'),foreground=document.createElement('canvas');
    const draw=canvas.getContext('2d'),source=raw.getContext('2d',{willReadFrequently:true}),cutout=foreground.getContext('2d');
    const mark=document.createElement('canvas'),ink=mark.getContext('2d');
    const probe=document.createElement('canvas');probe.width=12;probe.height=300;
    const check=probe.getContext('2d',{willReadFrequently:true});
    if(draw && source && cutout && check) {
      let nextPaint=0,lastKey,lastDecoded=0,processedKey,anchor,mask,image,usable=false;
      const video=this.video;
      let presented=0;
      if(video.requestVideoFrameCallback) {
        const count=()=>{
          if(this.closed)return;
          presented++;
          this.videoFrame=video.requestVideoFrameCallback(count);
        };
        this.videoFrame=video.requestVideoFrameCallback(count);
      }
      const paint=now=>{
        if(this.closed)return;
        this.frame=requestAnimationFrame(paint);
        if(document.hidden || !this.layer.hidden){this.report('waiting');return;}
        if(now<nextPaint)return;
        nextPaint=now+1000/28;
        if(video.readyState<2 || !video.videoWidth || !video.videoHeight || video.paused || video.ended ||
          (video.srcObject?.getVideoTracks?.()||[]).some(track=>track.muted || track.readyState==='ended')) {
          processedKey=undefined;this.report('waiting');return;
        }
        const decoded=Math.max(presented,video.getVideoPlaybackQuality?.().totalVideoFrames || 0);
        const key=decoded || Math.floor(video.currentTime*24);
        if(lastKey!==key){lastDecoded=now;lastKey=key;}
        if(now-lastDecoded>1600){this.report('waiting');return;}
        try {
          if(processedKey!==key) {
            const scale=Math.min(1,768/video.videoWidth,540/video.videoHeight);
            const w=Math.max(2,Math.round(video.videoWidth*scale)),h=Math.max(2,Math.round(video.videoHeight*scale));
            if(raw.width!==w || raw.height!==h) {
              raw.width=foreground.width=w;raw.height=foreground.height=h;anchor=undefined;
            }
            source.clearRect(0,0,w,h);
            source.drawImage(video,0,0,w,h);
            image=source.getImageData(0,0,w,h);
            const detailed=hasPictureDetail(image.data,w,h);
            mask=cutStudioBackdrop(image.data,w,h);
            usable=!!mask || detailed;
            if(mask) {
              cutout.putImageData(image,0,0);
              if(mask.lettering && ink) {
                if(mark.width!==mask.markW || mark.height!==mask.markH){mark.width=mask.markW;mark.height=mask.markH;}
                ink.putImageData(new ImageData(mask.lettering,mask.markW,mask.markH),0,0);
              }
              // Keep natural head movements in place. Reframe only if the
              // incoming camera switches to a substantially different layout.
              if(anchor===undefined || Math.abs(anchor-mask.center)>.15)anchor=mask.center;
            }
            processedKey=key;
          }
          if(!usable){this.report('waiting');return;}
          if(!mask || room.readyState<2 || room.paused || !room.videoWidth){this.report('native');return;}
          const h=544,w=h*foreground.width/foreground.height,left=189-anchor*w;
          // Both the visible RGB pixels and their matte come from one decoded
          // frame. Never publish a desk-only pass or re-read a moving video.
          draw.drawImage(room,0,0,960,540);
          draw.drawImage(foreground,left,540-h,w,h);
          try {
            check.drawImage(canvas,184,90,probe.width,probe.height,0,0,probe.width,probe.height);
            const strip=check.getImageData(0,0,probe.width,probe.height);
            if(!matchesForeground(strip,image,left,540-h,h/image.height)){this.report('native');return;}
          } catch {this.report('native');return;}
          if(mask.watermark && ink) {
            const mw=76,mh=mw*mark.height/mark.width;
            draw.save();draw.shadowColor='#fff';draw.shadowBlur=2;
            draw.drawImage(mark,952-mw,532-mh,mw,mh);draw.restore();
          }
          this.report('office');
        } catch {processedKey=undefined;this.report('waiting');}
      };
      this.frame=requestAnimationFrame(paint);
    }
    // The original live picture can be used while the working room downloads.
    try {
      const blob=await roomBlob;
      if(!this.closed){room.src=this.roomUrl=URL.createObjectURL(blob);this.resume();}
    } catch { /* The live portrait and listening shot work without this download. */ }
  }
  close(){
    this.closed=true;cancelAnimationFrame(this.frame);this.canvas?.remove();
    if(this.videoFrame!==undefined)this.video.cancelVideoFrameCallback?.(this.videoFrame);
    if(!this.room)return;
    document.removeEventListener('visibilitychange',this.onVisibility);
    document.removeEventListener('pointerdown',this.resume);
    this.room.pause();this.room.removeAttribute('src');this.room.load();this.room.remove();
    if(this.roomUrl)URL.revokeObjectURL(this.roomUrl);
    this.room=null;
  }
}
