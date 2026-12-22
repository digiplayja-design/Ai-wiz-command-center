import {connect} from 'node:http2';
import {createPrivateKey,sign} from 'node:crypto';

// TestFlight uses production APNs. Keys and device tokens are server-only.
// Missing Apple configuration leaves the authenticated foreground report usable.
export function appleSender(env=process.env){
  if(env.ELROY_PUSH_ENABLED!=='true')return null;
  const team=env.ELROY_APNS_TEAM,key=env.ELROY_APNS_KEY_ID;
  if(![team,key].every(v=>typeof v==='string'&&/^[A-Z0-9]{10}$/.test(v)))return null;
  let signer;
  try{
    signer=createPrivateKey(env.ELROY_APNS_PRIVATE_KEY.replaceAll('\\n','\n'));
    if(signer.asymmetricKeyType!=='ec'||signer.asymmetricKeyDetails?.namedCurve!=='prime256v1')return null;
  }catch{return null;}
  const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
  let issued=0,jwt='';
  function authorization(){
    const now=Math.floor(Date.now()/1000);
    if(!jwt||issued>now||now-issued>2700){
      const data=b64({alg:'ES256',kid:key})+'.'+b64({iss:team,iat:now});
      jwt=data+'.'+sign('sha256',Buffer.from(data),{key:signer,dsaEncoding:'ieee-p1363'}).toString('base64url');
      issued=now;
    }
    return 'bearer '+jwt;
  }
  return async ({token,expires,title,body})=>{
    if(!/^(?:[a-f0-9]{2}){16,128}$/.test(token)||Date.now()>=expires)return 'expired';
    const headers={':method':'POST',':path':'/3/device/'+token,authorization:authorization(),
      'apns-topic':'com.korlixdeveloper.elroytrading','apns-push-type':'alert','apns-priority':'10',
      'apns-expiration':String(Math.floor(expires/1000)),'apns-collapse-id':'elroy-hourly',
      'content-type':'application/json'};
    return new Promise(resolve=>{
      const client=connect('https://api.push.apple.com');
      const timeout=setTimeout(()=>done('unknown'),7000);
      function done(status){clearTimeout(timeout);client.destroy();resolve(status);}
      client.once('error',()=>done('unknown'));
      const req=client.request(headers);
      let status=0,reason='';
      req.on('response',h=>{status=Number(h[':status']);});
      req.on('data',b=>{if(reason.length<512)reason+=String(b);});
      req.on('error',()=>done('unknown'));
      req.on('end',()=>{
        if(status===200)return done('accepted');
        if(status===410||status===400&&/BadDeviceToken|DeviceTokenNotForTopic/.test(reason))return done('invalid');
        done('rejected');
      });
      req.end(JSON.stringify({aps:{alert:{title,body},sound:'default','thread-id':'elroy-hourly'}}));
    });
  };
}
