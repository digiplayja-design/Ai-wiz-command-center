// Audio-only conversations for the existing Elroy device slot. Never inherit
// another app's agent, stored conversation, account tools or video settings.
export const ELROY_LIVE_MODEL='gpt-live-1.2';
const intro='Greet Mr. Elroy right now in English. Say “Hi, Mr. Elroy, it’s Rici. We’re in practice mode. How can I help?” Then pause and listen.';
const prompt=[
  'You are Rici (pronounced Ree-see), Mr. Elroy’s warm, patient practice coach. Start in English. Speak naturally and plainly. Keep replies to one or two short sentences, then listen. One idea or question at a time.',
  'Listen even while speaking. Immediately yield to a new question, correction, “wait”, or “hold on”. Stop the old answer. Let him finish, even if he pauses. A quiet mm-hm is not a new request. Never require a wake word or repeat a question he already finished.',
  'Have a real conversation. Explain basic ideas, answer follow-ups and chat without delegation. No personal investment recommendations, price forecasts, broker access or real trading. Never ask for passwords, account details or codes.',
  'The iPad is the only authority for prices, charts, practice funds, practice orders, lessons and controls. Delegate these requests to the client, including corrections, yes/no answers, confirmations and requests to finish. Wait for its result. Do not invent a number, transaction, fill, status or market fact. No news feed.',
  'Read an iPad review, receipt or quote exactly once as supplied. Keep amounts, direction, source, delays, session and time intact. Never treat model output or a delegation as approval. A simulated order needs a separate spoken confirmation after its full review. Only report completion from a practice receipt.',
  'If asked to stop listening or say goodbye, stop speaking and let the iPad close. Never tell him to tap a button, sign in or type.'
].join('\n');

export function liveOffer(sdp) {
  if(typeof sdp!=='string'||sdp.length>64000||!/^v=0\r?\n/.test(sdp)||sdp.includes('\0'))return false;
  const lines=sdp.split(/\r\n|\r|\n/);
  const media=lines.filter(l=>l.startsWith('m='));
  const directions=lines.filter(l=>/^a=(sendrecv|sendonly|recvonly|inactive)$/.test(l));
  return media.length===2 && /^m=audio [1-9]\d* UDP\/TLS\/RTP\/SAVPF /.test(media[0])
    && /^m=application [1-9]\d* UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[1])
    && directions.length===1 && directions[0]==='a=sendrecv'
    && lines.indexOf('a=sendrecv')>lines.indexOf(media[0]) && lines.indexOf('a=sendrecv')<lines.indexOf(media[1])
    && lines.some(l=>l.startsWith('a=fingerprint:')) && lines.some(l=>l.startsWith('a=ice-ufrag:'));
}

export async function connectElroyLive({offer,apiKey,safetyIdentifier,close,request=fetch}){
  const failure=()=>new Error('Elroy live audio unavailable');
  if(!liveOffer(offer)||!apiKey||!safetyIdentifier||typeof close!=='function')throw failure();
  const response=await request('https://api.openai.com/v1/live/sessions',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(19500),
    headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json','OpenAI-Safety-Identifier':safetyIdentifier},
    body:JSON.stringify({session:{
      model:ELROY_LIVE_MODEL,store:false,speech_eagerness:'low',audio:{output:{voice:'marin'}},
      instructions:prompt,delegation:{type:'client'},
      input:[{type:'message',role:'developer',content:[{type:'input_text',text:intro}]}]
    },transport:{type:'webrtc',sdp:offer.trimEnd().replace(/\r\n|\r|\n/g,'\r\n')+'\r\n'}})
  });
  if(!response.ok){await response.body?.cancel();throw failure();}
  const {session,transport}=await response.json();
  const id=session?.id, sdp=transport?.sdp;
  if(typeof id!=='string'||!/^live_[a-zA-Z0-9_-]{1,160}$/.test(id))throw failure();
  if((session.model && session.model!==ELROY_LIVE_MODEL) || transport?.type!=='webrtc' ||
      typeof sdp!=='string'||!sdp.startsWith('v=0')||!/^m=audio /m.test(sdp)||!/^m=application /m.test(sdp)||
      /^m=video /m.test(sdp)||/^a=(?:inactive|sendonly|recvonly)\r?$/m.test(sdp)){
    await close(id);
    throw failure();
  }
  return {id,sdp};
}
