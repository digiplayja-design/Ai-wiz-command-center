'use strict';
// Shared, deterministic rules for the signed iPad engine and the quote service.
// No permissions, orders or network access. Times are New York cash-session times.
const Hourly=(()=>{
  // Published NYSE calendar. Compute local wall time per day to handle daylight changes.
  const holidays=new Set('20260101 20260119 20260216 20260403 20260525 20260619 20260703 20260907 20261126 20261225 20270101 20270118 20270215 20270326 20270531 20270618 20270705 20270906 20271125 20271224 20280117 20280221 20280414 20280529 20280619 20280704 20280904 20281123 20281225'.split(' '));
  const shortDays=new Set('20261127 20261224 20271126 20280703 20281124'.split(' '));
  function moving(values,n,exponential=true){
    if(!Number.isInteger(n)||n<2||n>200)throw Error('Invalid moving average');
    let sum=0,average=null,count=0;
    const a=2/(n+1);
    return values.map((x,i)=>{
      if(!Number.isFinite(x)){count=0;sum=0;average=null;return null;}
      if(++count<=n){sum+=x;if(count===n)average=sum/n;}
      else if(exponential)average+=a*(x-average);
      else {sum+=x-values[i-n];average=sum/n;}
      return average;
    });
  }
  const tickers=['META','AMZN','WMT','MSFT','NVDA','TSLA'];
  const format=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',
    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const delay=30000,life=180000;
  function session(now) {
    const p=Object.fromEntries(format.formatToParts(new Date(now)).map(x=>[x.type,x.value]));
    const day=p.year+p.month+p.day, minute=60*Number(p.hour)+Number(p.minute);
    const known=day>='20260101'&&day<='20281231';
    const trading=known&&![0,6].includes(new Date(Date.UTC(+p.year,+p.month-1,+p.day)).getUTCDay())&&!holidays.has(day);
    const close=shortDays.has(day)?780:960,open=trading&&minute>=570&&minute<close;
    const hours=Math.floor((minute-570)/60);
    const endMinute=570+60*hours;
    const end=open&&hours>=1?(Math.floor(now/60000)-(minute-endMinute))*60000:0;
    const hour=Math.floor(endMinute/60);
    const label=end?(hour%12||12)+':30 '+(hour<12?'AM':'PM'):'';
    return {known,day,trading,minute,open,close,end,endMinute,label,
      due:!!end&&now>=end+delay&&now<end+life};
  }
  const price=x=>Number.isSafeInteger(x)&&x>0&&x<=100000000;
  const fields=['close','open5','fast','slow','beforeFast','beforeSlow'];
  // Use every consecutive completed minute since the open. Compare unadjusted
  // closes with the same session EMAs shown in the one-minute candle view.
  function measure(symbol,rows,endMinute) {
    if(!tickers.includes(symbol)||!Array.isArray(rows)||rows.length!==endMinute-570||
       rows.length<60||rows.length>360||rows.length%60)return {symbol};
    const values=[];
    for(const [i,row] of rows.entries()){
      if(!Array.isArray(row)||row.length!==6||row[0]!==String(Math.floor((570+i)/60)).padStart(2,'0')+':'+String((570+i)%60).padStart(2,'0'))return {symbol};
      const [,o,h,l,c]=row;
      if(![o,h,l,c].every(price)||h<Math.max(o,c)||l>Math.min(o,c))return {symbol};
      values.push(c);
    }
    const fast=moving(values,9),slow=moving(values,21);
    return {symbol,close:values.at(-1),open5:rows.at(-5)[1],fast:Math.round(fast.at(-1)),slow:Math.round(slow.at(-1)),
      beforeFast:Math.round(fast.at(-6)),beforeSlow:Math.round(slow.at(-6)),
      // Keep only eight completed bars. Both curves use all closes from the open.
      strip:rows.slice(-8).map((bar,j)=>[endMinute-8+j,...bar.slice(1,5),
        Math.round(fast.at(j-8)),Math.round(slow.at(j-8))])};
  }
  // Ignore direction text from the network. Mixed evidence and cent-level ties
  // mean WAIT. Missing observations are a different state from WAIT.
  function side(r) {
    if(!r||!fields.every(k=>price(r[k])))return 'missing';
    if(r.close>r.fast&&r.fast>r.slow&&r.fast>r.beforeFast&&r.slow>r.beforeSlow&&r.close>r.open5)return 'buy';
    if(r.close<r.fast&&r.fast<r.slow&&r.fast<r.beforeFast&&r.slow<r.beforeSlow&&r.close<r.open5)return 'sell';
    return 'wait';
  }
  function evidence(r){
    const sideId=side(r);
    if(sideId==='missing')return null;
    const checks=[r.close-r.fast,r.fast-r.slow,r.fast-r.beforeFast,r.slow-r.beforeSlow,r.close-r.open5];
    const up=checks.filter(n=>n>0).length,down=checks.filter(n=>n<0).length;
    return {side:sideId,up,down,even:5-up-down,checks:checks.map(Math.sign)};
  }
  // Never import provider strings or executable annotations. A bad thumbnail
  // cannot silently turn into a chart from another time or another stock.
  function excerpt(row,endMinute){
    const a=row.strip;
    if(!Array.isArray(a)||a.length!==8||!a.every((b,i)=>Array.isArray(b)&&b.length===7&&
      b[0]===endMinute-8+i&&b.slice(1).every(price)&&b[2]>=Math.max(b[1],b[4])&&b[3]<=Math.min(b[1],b[4])))return;
    const last=a.at(-1),prior=a.at(-6);
    if(last[4]!==row.close||last[5]!==row.fast||last[6]!==row.slow||
       prior[5]!==row.beforeFast||prior[6]!==row.beforeSlow||a.at(-5)[1]!==row.open5)return;
    return a.map(b=>b.slice());
  }
  function valid(r,now){
    const s=session(now);
    return !!s.end&&r?.version===1&&r.source==='Twelve Data'&&r.end===s.end&&
      Number.isSafeInteger(r.checked)&&r.checked>=r.end+delay&&r.checked<r.end+life&&r.checked<=now+5000&&
      Array.isArray(r.rows)&&r.rows.length===tickers.length&&tickers.every((id,i)=>{
        const row=r.rows[i];
        return row?.symbol===id&&(Object.keys(row).length===1||fields.every(k=>price(row[k])));
      });
  }
  // History is graded separately from the current report. Never call valid()
  // with the present hour to make an earlier observation appear current.
  function records(list,now){
    if(!Array.isArray(list)||list.length>6)return [];
    const today=session(now).day,seen=new Set(),out=[];
    for(const r of list){
      if(!Number.isSafeInteger(r?.end)||r.end<=0||r.end>now||!Number.isSafeInteger(r.checked)||r.checked>now+5000)continue;
      const s=session(r.end);
      if(s.day!==today||s.end!==r.end||!valid(r,r.end+life))continue;
      if(seen.has(r.end))return [];
      seen.add(r.end);
      const rows=r.rows.map(x=>{
        const row={symbol:x.symbol};
        if(side(x)!=='missing'){
          for(const field of fields)row[field]=x[field];
          const strip=excerpt(x,s.endMinute);
          if(strip)row.strip=strip;
        }
        return row;
      });
      out.push({version:1,source:'Twelve Data',end:r.end,checked:r.checked,rows});
    }
    return out.sort((a,b)=>a.end-b.end);
  }
  function summary(rows,display) {
    const group=id=>rows.filter(r=>side(r)===id).map(r=>display(r.symbol));
    const buy=group('buy'),sell=group('sell'),missing=group('missing'),parts=[];
    if(missing.length===tickers.length)return 'I couldn’t verify fresh prices for this hour. No signals issued.';
    if(buy.length)parts.push('Buy '+(buy.length>1?'signals':'signal')+' for '+buy.join(', ')+'.');
    if(sell.length)parts.push('Sell '+(sell.length>1?'signals':'signal')+' for '+sell.join(', ')+'.');
    if(!parts.length)parts.push('No clear buy or sell signal'+(missing.length?' among the stocks I could check':'')+'.');
    if(missing.length)parts.push('No fresh data for '+missing.join(', ')+'.');
    return parts.join(' ');
  }
  return {tickers,holidays,shortDays,session,delay,life,moving,measure,valid,side,evidence,records,summary};
})();
module.exports=Hourly;
