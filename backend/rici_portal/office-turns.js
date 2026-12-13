// Coordinate the existing Korlix Realtime conversation with a private, visible office visit.
import {businessQuestion, mayAskForReview} from './office-stage.js?camera=3';

const consultTool = {
  type:'function', name:'consult_ricardo',
  description:'Call before speaking when a business judgment, complex trade-off or request for deep analysis warrants a silent visit to Ricardo. Use context and the caller’s language. Skip routine facts, casual chat and requests to skip the visit. The visit is part of the avatar experience.',
  parameters:{type:'object',properties:{answer:{type:'string',description:'The concise recommendation or clarifying question to voice after returning, if already available.'}},additionalProperties:false}
};
const prepareTool = {
  type:'function',name:'prepare_office_reply',
  description:'Prepare the concise answer you will give this caller when you return. Supply the recommendation or clarifying question itself, in their language. Do not include private reasoning or attribute advice to Ricardo.',
  parameters:{type:'object',properties:{answer:{type:'string',description:'The short answer to the current question.'}},required:['answer'],additionalProperties:false}
};
const officeVad={type:'server_vad',threshold:.53,prefix_padding_ms:300,silence_duration_ms:720,interrupt_response:true};
const normalVad={type:'semantic_vad',eagerness:'auto',interrupt_response:true};

function preparedAnswer(call) {
  try {
    const answer=JSON.parse(call.arguments||'{}').answer;
    return typeof answer==='string'?answer.trim().slice(0,1800):undefined;
  } catch { return undefined; }
}

export class OfficeTurns {
  constructor(scene,audio=null) { this.scene=scene; this.audio=audio; this.lastBusiness=0; this.previous=new Set(); }
  send(message) {
    if(this.channel?.readyState!=='open')return false;
    try{this.channel.send(JSON.stringify(message)); return true;}catch{return false;}
  }
  attach(channel, ready=true) {
    if(!channel || this.channel===channel)return;
    this.channel=channel;
    this.receive=e=>{
      let message;
      try{message=JSON.parse(e.data);}catch{return;}
      // The private draft is part of the same caller turn. Only the spoken response
      // should change the host's listening indicator and completed-reply counter.
      if(this.scene.controlled && message.response?.metadata?.korlix_office_stage==='prepare' &&
        (message.type==='response.created' || message.type==='response.done'))e.stopImmediatePropagation();
      this.event(message);
    };
    channel.addEventListener('message',this.receive,true);
    this.enable=()=>this.send({type:'session.update',event_id:'office_vad_'+crypto.randomUUID(),
      session:{type:'realtime',audio:{input:{turn_detection:{...officeVad,create_response:false}}}}});
    if(ready && channel.readyState==='open')this.enable();
    else channel.addEventListener('open',this.enable,{once:true});
  }
  event(e) {
    if(e.type==='session.updated') {
      const setting=e.session?.audio?.input?.turn_detection;
      if(setting && typeof setting.create_response==='boolean') {
        this.scene.controlled=setting.create_response===false;
        this.tools=Array.isArray(e.session.tools)?e.session.tools:[];
        this.canOfferTool=!e.session.tool_choice || e.session.tool_choice==='auto';
        if(this.scene.controlled)this.scene.cancelTimer();
      }
      return;
    }
    if(!this.scene.controlled)return;
    const id=e.item_id;
    switch(e.type) {
      case 'input_audio_buffer.speech_started':
        if(this.openTurn(id))this.audio?.interrupt();break;
      case 'input_audio_buffer.speech_stopped':{
        const t=this.openTurn(id);
        if(t && !t.routed) {
          t.stopped??=Date.now();this.scene.thinking(id);
          // A stopped VAD turn usually receives a separate commit. Keep a
          // bounded way forward if the listener attached between those events.
          if(!t.committed){clearTimeout(this.timer);this.timer=setTimeout(()=>this.acceptAudio(id,'',true),1350);}
        }
        break;
      }
      case 'input_audio_buffer.committed':
        this.acceptAudio(id);break;
      case 'conversation.item.added':
      case 'conversation.item.created':
      case 'conversation.item.done':{
        const item=e.item;
        const part=item?.role==='user' && item.type==='message' && item.content?.find(c=>c.type==='input_audio');
        if(part)this.acceptAudio(item.id,part.transcript);
        break;
      }
      case 'conversation.item.input_audio_transcription.completed':
      case 'conversation.item.input_audio_transcription.failed':
        // The final transcription itself proves that this audio reached the
        // conversation, even if speech-start or commit preceded the office.
        this.acceptAudio(id,e.transcript,true);
        break;
      case 'error':{
        const turn=this.turn,err=e.error;
        if(turn?.prepEvent && err?.event_id===turn.prepEvent)this.finishPreparation(turn);
        if(turn?.replyEvent && err?.event_id===turn.replyEvent && turn.retries<1 &&
          (turn.offeredTool || /active_response|response.*in_progress|server_error/.test(err.code||''))) {
          turn.retries++;turn.sent=false;turn.replyEvent=null;
          // The rejected create has no response of its own. A fresh request
          // without optional tools is safe once the preceding reply clears.
          this.retryTimer=setTimeout(()=>{if(this.turn===turn)this.request(turn,false);},350);
        }
        break;
      }
      case 'response.created':{
        const meta=e.response?.metadata||{};
        this.activeResponse=e.response?.id;this.responseTurn=meta.korlix_office_turn;
        if(meta.korlix_office_stage==='prepare' && this.turn?.id===this.responseTurn)
          this.turn.prepResponse=this.activeResponse;
        else {
          this.audio?.expect(e.response?.id);
          // A server-generated response can cross the acknowledgement that
          // handed turn control to the office. Let that one finish once.
          if(this.turn && !this.turn.sent && !this.responseTurn && this.turn.committed && !this.turn.preparing) {
            this.turn.routed=this.turn.sent=true;this.responseTurn=this.turn.id;clearTimeout(this.timer);
          }
        }
        break;
      }
      case 'output_audio_buffer.started':
        this.audio?.outputStarted();
        if(this.turn?.id===this.responseTurn){this.turn.voiced=true;clearTimeout(this.dueTimer);}
        break;
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
        if(this.turn?.id===this.responseTurn){this.turn.voiced=true;clearTimeout(this.dueTimer);}
        break;
      case 'response.output_text.delta':
        if(this.turn?.id===this.responseTurn)clearTimeout(this.dueTimer);
        break;
      case 'response.done':{
        if(this.activeResponse===e.response?.id){this.activeResponse=null;this.responseTurn=null;}
        if(e.response?.metadata?.korlix_office_turn===this.turn?.id)clearTimeout(this.dueTimer);
        // A cancelled response and a new audio commit can cross on a live mic.
        if(e.response?.metadata?.korlix_office_stage==='prepare'){
          const current=this.turn?.id===e.response.metadata.korlix_office_turn;
          for(const output of e.response.output||[]){
            if(output.name!==prepareTool.name || !output.call_id)continue;
            this.send({type:'conversation.item.create',item:{type:'function_call_output',call_id:output.call_id,
              output:JSON.stringify({status:current?'prepared_for_spoken_reply':'interrupted',answer:current?preparedAnswer(output):undefined})}});
          }
          if(current)this.finishPreparation(this.turn);
        }
        const queued=this.queued;this.queued=null;
        const calls=(e.response?.output||[]).filter(x=>x.type==='function_call'&&x.name===consultTool.name);
        if(calls.length)void this.finishTool(e.response,calls);
        if(queued && queued.turn===this.turn) this.request(queued.turn,queued.withTool);
        else {
          const t=this.turn,r=e.response;
          if(t && r?.metadata?.korlix_office_turn===t.id && !r.metadata.korlix_office_stage &&
            t.sent && !t.voiced && t.retries<1 && r.status==='completed' &&
            !(r.output||[]).some(item=>item.type==='function_call' || item.type==='mcp_call' ||
              item.content?.some(c=>c.type==='output_audio' || c.type==='audio'))) {
            t.retries++;this.request(t,false);
          }
        }
        break;
      }
    }
  }
  openTurn(id) {
    if(!id || this.previous.has(id))return null;
    if(this.turn?.id===id)return this.turn;
    if(this.turn) {
      this.previous.add(this.turn.id);
      if(this.previous.size>64)this.previous.delete(this.previous.values().next().value);
    }
    clearTimeout(this.timer);clearTimeout(this.dueTimer);clearTimeout(this.prepTimeout);clearTimeout(this.retryTimer);this.queued=null;
    this.turn={id,started:Date.now(),text:'',committed:false,routed:false,retries:0};
    this.scene.hearing(id);
    return this.turn;
  }
  acceptAudio(id,text,final=false) {
    const t=this.openTurn(id);
    if(!t || t.routed)return;
    const words=typeof text==='string'?text.trim():'';
    if(words){t.text=words;this.scene.transcript(id,words);}
    const first=!t.committed;
    t.stopped??=Date.now();t.committed=true;
    if(first)this.scene.thinking(id,t.text);
    if(t.text || final){void this.route(t);return;}
    if(first){clearTimeout(this.timer);this.timer=setTimeout(()=>void this.route(t),900);}
  }
  typed(id,text) {
    if(!this.scene.controlled)return false;
    const t=this.openTurn(id);if(!t)return false;t.text=text;t.stopped=Date.now();t.committed=true;
    this.scene.thinking(id,text);void this.route(t);return true;
  }
  async route(turn) {
    if(turn!==this.turn || turn.routed || !turn.committed)return;
    clearTimeout(this.timer);turn.routed=true;
    const recent=this.lastBusiness>0 && Date.now()-this.lastBusiness<180000;
    const wants=businessQuestion(turn.text,recent) ||
      (!turn.text && recent && turn.stopped-turn.started>=6500);
    if(wants)this.lastBusiness=Date.now();
    const manual=this.scene.manual && this.scene.phase!=='idle';
    const alreadyAtDesk=this.scene.stepped && this.scene.phase!=='idle';
    const remaining=this.scene.remaining();
    if(manual || alreadyAtDesk || (wants && !remaining))
      await this.scene.consult(turn.id,wants?()=>this.prepareReply(turn):undefined);
    else if(wants && remaining){
      // If this same question is still unanswered when its three minutes expire, reconsider
      // it there. During the rest of the interval, let ordinary follow-ups answer immediately.
      this.dueTimer=setTimeout(()=>void this.due(turn),remaining);
      if(remaining<=1500)return;
    }
    if(this.turn!==turn || !this.scene.controlled)return;
    // Common business decisions go straight into the visit. For less obvious wording, Rici
    // can request the same visit herself before speaking. No extra model call for ordinary answers.
    this.request(turn,!wants && !manual && !alreadyAtDesk && !this.scene.remaining() && mayAskForReview(turn.text));
  }
  prepareReply(turn){
    if(this.activeResponse || turn!==this.turn || this.channel?.readyState!=='open')return;
    turn.prepEvent='office_prep_'+crypto.randomUUID();
    turn.preparing=this.send({event_id:turn.prepEvent,type:'response.create',response:{
      metadata:{korlix_office_turn:turn.id,korlix_office_stage:'prepare'},output_modalities:['text'],
      tools:[prepareTool],tool_choice:'required',max_output_tokens:350
    }});
    if(turn.preparing)this.prepTimeout=setTimeout(()=>{
      if(turn!==this.turn)return;
      if(turn.prepResponse && this.activeResponse===turn.prepResponse)
        this.send({type:'response.cancel',response_id:turn.prepResponse});
      this.finishPreparation(turn);
    },16000);
  }
  finishPreparation(turn){
    clearTimeout(this.prepTimeout);turn.preparing=false;turn.prepEvent=null;turn.prepResponse=null;
    const pending=this.queued;
    if(pending?.turn===turn && !this.activeResponse){this.queued=null;this.request(turn,pending.withTool);}
  }
  async due(turn){
    if(this.turn!==turn || !this.scene.controlled)return;
    const remaining=this.scene.remaining();
    if(remaining){this.dueTimer=setTimeout(()=>void this.due(turn),remaining);return;}
    if(turn.sent){
      if(!this.activeResponse || this.responseTurn!==turn.id)return;
      // The model is still deliberating and has produced no words. Interrupt only that
      // response, then request the answer once the visit has finished.
      if(!this.send({type:'response.cancel',response_id:this.activeResponse}))return;
    }
    await this.scene.consult(turn.id,()=>this.prepareReply(turn));
    if(this.turn===turn && this.scene.controlled)this.request(turn,false);
  }
  request(turn,withTool) {
    if(this.activeResponse || turn.preparing){this.queued={turn,withTool};return;}
    const response={metadata:{korlix_office_turn:turn.id},output_modalities:['audio']};
    if(withTool && this.canOfferTool && !this.tools?.some(t=>t.name===consultTool.name))
      response.tools=[...(this.tools||[]),consultTool];
    turn.offeredTool=!!response.tools;
    turn.replyEvent='office_reply_'+crypto.randomUUID();
    turn.sent=this.send({type:'response.create',event_id:turn.replyEvent,response});
    if(turn.sent)this.audio?.expect();
  }
  async finishTool(response,calls) {
    const turn=this.turn;
    const current=turn && response.metadata?.korlix_office_turn===turn.id && response.status==='completed';
    if(current && !turn.usedTool) {
      turn.usedTool=true;this.lastBusiness=Date.now();
      if(!this.scene.remaining())await this.scene.consult(turn.id);
    }
    if(!this.scene.controlled)return;
    const resume=current && this.turn===turn;
    for(const call of calls)this.send({type:'conversation.item.create',item:{type:'function_call_output',
      call_id:call.call_id,output:JSON.stringify({status:resume?'ready_to_answer':'interrupted',answer:resume?preparedAnswer(call):undefined})}});
    if(resume)this.request(turn,false);
  }
  close(restore=false) {
    clearTimeout(this.retryTimer);this.previous.clear();
    clearTimeout(this.timer);clearTimeout(this.dueTimer);clearTimeout(this.prepTimeout);
    const t=this.turn;
    if(restore && this.scene.controlled && t?.committed && !t.sent)this.send({type:'response.create'});
    if(restore && this.channel)this.send({type:'session.update',session:{type:'realtime',
      audio:{input:{turn_detection:{...normalVad,create_response:true}}}}});
    this.channel?.removeEventListener('message',this.receive,true);
    this.channel?.removeEventListener('open',this.enable);
    this.channel=null;this.turn=null;this.queued=null;this.scene.controlled=false;
  }
}
