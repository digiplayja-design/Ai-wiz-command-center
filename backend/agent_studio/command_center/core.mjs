// Shared business rules. Only the trusted server may settle connected work.
export const roles={
  rici:{name:'Rici',title:'Executive coordinator',detail:'Turns a brief into a plan, identifies open questions and assigns the next steps.'},
  daniel:{name:'Daniel',title:'Marketing',detail:'Prepares campaign concepts, audience notes and copy. Cannot publish or buy ads.'},
  sales:{name:'Sales',title:'Sales agent',detail:'Drafts quotes and follow-ups from approved terms. Cannot contact leads.'},
  operations:{name:'Operations',title:'Operations agent',detail:'Organizes responsibilities, dependencies and a delivery checklist. Cannot change schedules.'},
  nova:{name:'Nova',title:'Quality supervisor',detail:'Checks the original brief and approved work for inconsistencies or unsupported claims.'}
};
export const ids=Object.keys(roles), price=5;
export const runningFor=180000;
export class RuleError extends Error{}
export function must(ok,message){if(!ok)throw new RuleError(message)}
function str(value,max){
  must(typeof value==='string' && value.trim() && value.trim().length<=max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value),'Check the text and length of your entry.');
  return value.trim();
}
export const month=at=>new Date(at).toISOString().slice(0,7);
export function empty(){
  return {rev:0,paused:false,disabled:[],limits:{practice:100,live:0},ledger:{},tasks:[],events:[]};
}
export function spent(s,mode,at=Date.now()){return s.ledger[month(at)]?.[mode]??0}
export function effective(s,mode,cap=0){return mode==='practice'?s.limits.practice:Math.min(s.limits.live,cap)}
function log(s,at,action,t,role,info={}){
  s.events.unshift({at,action,task:t?.id,title:t?.title,mode:t?.mode,role,...info});
  s.events=s.events.slice(0,500);
}
export function block(s,t,cap=0,at=Date.now()){
  if(s.paused)return 'All runs are paused. Resume them in Controls.';
  if(t.paused)return 'Resume this task to run it.';
  if(t.mode==='live'&&!cap)return 'The server has disabled paid calls.';
  if(s.disabled.includes(t.steps[t.index].role))return 'This agent is paused. Resume the agent in Team.';
  if(s.tasks.some(w=>w.status==='running'))return 'Another step is running. Wait for it to finish.';
  if(spent(s,t.mode,at)+price>effective(s,t.mode,cap))return 'Insufficient monthly allowance. Check Controls.';
  return '';
}
export function move(state,action,cap=0,at=Date.now()){
  must(action&&typeof action==='object','Missing action.');
  const a=action,s=structuredClone(state);
  const confirm=()=>must(a.confirm===true,'Confirm this decision first.');
  const toggle=v=>{must(typeof v==='boolean','Choose on or off.');return v};
  const checkMode=mode=>must(mode==='practice'||(mode==='live'&&cap>0),'Paid calls are disabled.');
  let job=null;
  if(a.type==='create'){
    checkMode(a.mode);
    must(s.tasks.length<100,'Remove a closed task from the queue before adding another.');
    const list=a.roles;
    must(Array.isArray(list)&&list.length>=3&&list[0]==='rici'&&list.at(-1)==='nova'&&new Set(list).size===list.length&&list.every(r=>ids.includes(r)),'Select at least one specialist between Rici and Nova.');
    const t={id:crypto.randomUUID(),title:str(a.title,100),brief:str(a.brief,2200),index:0,mode:a.mode,status:'ready',paused:false,updated:at,
      steps:list.map(role=>({role,text:'',flagged:false,feedback:'',attempts:0}))};
    s.tasks.unshift(t); log(s,at,'Task created',t);
  }else if(a.type==='global'){
    confirm();s.paused=toggle(a.paused);log(s,at,s.paused?'New runs paused':'New runs resumed');
  }else if(a.type==='agent'){
    confirm();must(ids.includes(a.role),'Unknown agent.');
    s.disabled=s.disabled.filter(x=>x!==a.role);
    if(toggle(a.paused))s.disabled.push(a.role);
    log(s,at,a.paused?'Agent paused':'Agent resumed',null,a.role);
  }else if(a.type==='budget'){
    confirm();checkMode(a.mode);
    must(Number.isSafeInteger(a.cents)&&a.cents>=0&&a.cents<=(a.mode==='practice'?10000:cap),'Choose a valid amount within the server limit.');
    s.limits[a.mode]=a.cents;log(s,at,'Monthly allowance updated',null,null,{mode:a.mode,cents:a.cents});
  }else{
    const t=s.tasks.find(w=>w.id===a.id);must(t,'Task unavailable.');
    const k=t.steps[t.index],role=k.role;
    if(a.type==='archive'){
      confirm();must(['done','cancelled'].includes(t.status),'Finish or cancel the task first.');
      s.tasks.splice(s.tasks.indexOf(t),1);log(s,at,'Task removed from queue',t);
      s.rev++;return {state:s,job};
    }
    must(!['done','cancelled'].includes(t.status),'This task is closed.');
    t.updated=at;
    if(a.type==='cancel'){
      confirm();t.status='cancelled';t.paused=false;log(s,at,'Task cancelled',t,role);
    }else if(a.type==='pause'){
      must(t.status!=='running','Wait for the run to finish or cancel it.');t.paused=toggle(a.paused);
      log(s,at,t.paused?'Task paused':'Task resumed',t,role);
    }else if(a.type==='run'){
      confirm();must(t.status==='ready','Review the current step first.');
      if(t.mode==='live')must(a.authorizeCents===price,'Approve exactly five cents for this step.');
      const reason=block(s,t,cap,at);must(!reason,reason);
      const used=s.ledger[month(at)]??={practice:0,live:0};used[t.mode]+=price;
      t.status='running';k.attempts++;k.attemptId=crypto.randomUUID();k.flagged=false;k.text='';k.usage=null;
      job={attemptId:k.attemptId,role,title:t.title,brief:t.brief,feedback:k.feedback,mode:t.mode,
        approved:t.steps.slice(0,t.index).map(step=>({role:step.role,text:step.text}))};
      log(s,at,'Run authorized',t,role,{cents:price});
    }else if(a.type==='recover'){
      confirm();const prev=state.tasks.find(w=>w.id===a.id);
      must(t.status==='running'&&at-prev.updated>runningFor,'The run may still be active.');
      t.status='failed';log(s,at,'Stale run closed for review',t,role);
    }else if(a.type==='retry'){
      confirm();must(t.status==='failed','No failed run to review.');
      t.status='ready';log(s,at,'Owner reviewed failed attempt',t,role);
    }else{
      must(!t.paused&&t.status==='review','There is no active decision for this step.');
      if(a.type==='revise'){
        const back=a.target??t.index;
        must(Number.isInteger(back)&&back>=0&&back<=t.index,'Choose an earlier or current step.');
        for(const step of t.steps.slice(back)){
          delete step.approvedAt;
          step.text='';step.feedback='';step.flagged=false;step.usage=null;
        }
        t.index=back;t.steps[back].feedback=str(a.feedback,600);t.status='ready';log(s,at,'Changes requested',t,t.steps[back].role);
      }else if(a.type==='approve'){
        confirm();must(k.text&&!k.flagged,'Resolve the flagged draft before approval.');
        k.approvedAt=at;log(s,at,'Draft approved',t,role);
        if(t.index===t.steps.length-1){t.status='done';log(s,at,'Task completed privately',t)}
        else {t.status='ready';t.index++}
      }else throw new RuleError('Unknown action.');
    }
  }
  s.rev++;return {state:s,job};
}
export function settle(state,attemptId,output,at=Date.now()){
  const s=structuredClone(state),t=s.tasks.find(w=>w.status==='running'&&w.steps[w.index].attemptId===attemptId);
  if(!t||!attemptId)return state;
  const k=t.steps[t.index];t.updated=at;
  if(output&&typeof output.flagged==='boolean'&&typeof output.text==='string'&&output.text.trim()&&output.text.length<=3000){
    t.status='review';k.text=output.text.trim();k.flagged=output.flagged;
    if(t.mode==='live'){
      const count=x=>Number.isSafeInteger(x)&&x>=0?x:null;
      const input=count(output.inputTokens),out=count(output.outputTokens),consumed=count(output.consumedCents);
      k.usage={input,output:out,consumed};
      if(consumed>=price||!input||!out||(input*2.5+out*5)>=price*10000){
        s.paused=true;log(s,at,'Usage requires review. New runs paused',t,k.role);
      }
    }
    log(s,at,k.flagged?'Draft flagged':'Draft ready for review',t,k.role);
  }else{
    t.status='failed';log(s,at,'Run stopped. Allowance retained',t,k.role);
    if(t.mode==='live'){s.paused=true;log(s,at,'Check the provider log before resuming',t,k.role)}
  }
  s.rev++;return s;
}
