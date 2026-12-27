(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function status(id, text = '', error = false) {
    $(id).textContent = text;
    $(id).classList.toggle('error', error);
  }
  let session = new AbortController(), token = '', profiles = [], selected, canChat, owner;
  let filter = 'All', polling, chat, ownerView, pendingDecision;
  const follows = new Set();
  const stale = Symbol('stale');
  const avatar = id => './avatars/' + id + '.webp';
  const api = '/api/social/ai_team';
  const departments = ['Technology', 'Marketing', 'Revenue', 'Operations'];
  const isAgent = id => /^(?:(?:tech|mkt|rev)(?:0[1-9]|10)|ops01)$/.test(id);
  const uuid = id => /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
  const closeChat = () => { clearTimeout(polling); chat = null; };
  let followupTimer, followupEpoch=0, bound=false;
  function resetFollowup() {
    clearTimeout(followupTimer);
    ++followupEpoch;
    bound=false;
    for (const id of ['directoryNotice','chatNotice']) {
      $(id).hidden=true;
      $(id).replaceChildren();
    }
  }
  function showFollowup(notice) {
    resetFollowup();
    if (!canChat || !token || !Number.isSafeInteger(notice?.pending) || notice.pending<0) return;
    bound=true;
    followupTimer=setTimeout(refreshFollowup,45000);
    if (!notice.pending || document.hidden) return;
    let url;
    try { url=new URL(notice.url); } catch { return; }
    if (url.protocol!=='https:' || url.username || url.password || url.search) return;
    for (const id of ['directoryNotice','chatNotice']) {
      if (id==='chatNotice' && chat?.p?.agent_id!=='ops01') continue;
      const link=el('a','Workdesk → Daily log');
      link.href=url.href;
      link.target='_blank';
      link.rel='noopener noreferrer';
      const amount=notice.pending + (notice.pending===1 ? ' entry' : ' entries');
      $(id).append(el('strong','Nova · Private'), 'Please add supporting details for '+amount+' in ', link, '.');
      $(id).hidden=false;
    }
  }
  async function refreshFollowup() {
    if (!canChat || !token || !bound || document.hidden) return;
    const epoch=++followupEpoch;
    try {
      const {workdesk}=await call('workdesk_notice');
      if(epoch===followupEpoch) showFollowup(workdesk);
    } catch(e) {
      if(epoch!==followupEpoch) return;
      resetFollowup();
      if(e!==403 && token && canChat) {
        bound=true;
        followupTimer=setTimeout(refreshFollowup,45000);
      }
    }
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden && bound) {
      resetFollowup();
      bound=true;
    } else if(!document.hidden) void refreshFollowup();
  });
  function signOut(reason = '') {
    resetFollowup();
    session.abort();
    session = new AbortController();
    token = '';
    selected = ownerView = pendingDecision = null;
    closeChat();
    profiles = [];
    follows.clear();
    owner = canChat = false;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    for (const form of document.forms) form.reset();
    for (const id of ['thread','approved','account','candidate','grid','directoryStatus','ownerStatus','decisionStatus','chatStatus']) $(id).replaceChildren();
    $('session').hidden = $('directory').hidden = $('manage').hidden = true;
    $('gate').hidden = false;
    $('enter').disabled = false;
    $('refresh').disabled = false;
    $('search').value = '';
    selectFilter('All');
    status('loginStatus',reason,!!reason);
    $('email').focus();
  }
  async function request(url, payload, extra = {}) {
    const scope = session;
    const controller = new AbortController();
    const abort = () => controller.abort();
    scope.signal.addEventListener('abort', abort);
    const timeout = setTimeout(abort, 20000);
    try {
      const res = await fetch(url, {
        method:payload ? 'POST' : 'GET', credentials:'omit', cache:'no-store',
        redirect:'error', referrerPolicy:'no-referrer', signal:controller.signal,
        headers:payload ? {'Content-Type':'application/json', ...extra} : {},
        body:payload ? JSON.stringify(payload) : undefined
      });
      if (scope !== session) throw stale;
      if (res.status === 401 && url === api) {
        signOut('Please sign in again.');
        throw stale;
      }
      if (res.status===403 && url===api) resetFollowup();
      if (!res.ok) throw res.status;
      const data = await res.json();
      if (scope !== session) throw stale;
      return data;
    } catch (e) {
      if (scope !== session) throw stale;
      throw e;
    } finally {
      clearTimeout(timeout);
      scope.signal.removeEventListener('abort', abort);
    }
  }
  const call = (action, data = {}) => request(api, {action, ...data}, {Authorization:'Bearer ' + token});
  function failure(e, fallback) {
    if (e === 403) return 'Access is unavailable. Refresh the directory to check your permissions.';
    if (e === 429 || e === 409) return 'A request is pending or a limit was reached. Try again later.';
    return fallback;
  }
  for (const code of ['mkt01','tech01','rev01','ops01']) {
    const img = el('img');
    img.src = avatar(code);
    img.alt = '';
    $('portraits').append(img);
  }
  $('login').onsubmit = async event => {
    event.preventDefault();
    if ($('enter').disabled) return;
    $('enter').disabled = true;
    status('loginStatus','Signing in…');
    const credentials = {email:$('email').value.trim(),password:$('password').value};
    $('password').value = '';
    try {
      const {url,key} = await request('./config.json');
      if (typeof url !== 'string' || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) || !key || typeof key !== 'string') throw 500;
      const result = await request(url + '/auth/v1/token?grant_type=password', credentials, {apikey:key});
      if (typeof result.access_token !== 'string' || !result.access_token) throw 401;
      token = result.access_token;
      status('loginStatus','Opening directory…');
      await loadProfiles();
      $('login').reset();
      status('loginStatus');
      $('gate').hidden = true;
      $('directory').hidden = $('session').hidden = false;
      $('heading').focus();
    } catch (e) {
      if (e === stale) return;
      status('loginStatus',token ? 'The directory is unavailable for this account. Try again later.' :
        'Unable to sign in. Check your details or try again later.',true);
      token = '';
      $('enter').disabled = false;
    } finally { credentials.password = ''; }
  };
  $('enter').disabled = false;
  $('logout').onclick = () => signOut();
  window.addEventListener('pagehide', () => signOut());
  for (const btn of document.querySelectorAll('.close')) btn.onclick = () => btn.closest('dialog').close();

  async function loadProfiles() {
    const result = await call('profiles');
    if (!Array.isArray(result.profiles)) throw 500;
    profiles = result.profiles.filter(p => p.is_ai === true && isAgent(p.agent_id))
      .sort((a,b) => departments.indexOf(a.department) - departments.indexOf(b.department)
        || a.agent_id.localeCompare(b.agent_id));
    canChat = result.can_message === true;
    owner = result.is_owner === true;
    showFollowup(result.workdesk);
    $('manage').hidden = !owner;
    render();
  }
  $('refresh').onclick = async () => {
    $('refresh').disabled = true;
    status('directoryStatus','Refreshing…');
    try {
      await loadProfiles();
      status('directoryStatus');
    } catch (e) {
      if (e === stale) return;
      if (e === 403) return signOut('The directory is unavailable.');
      status('directoryStatus','Unable to refresh. Try again later.',true);
    }
    $('refresh').disabled = false;
  };
  function selectFilter(label) {
    filter = label;
    for (const b of $('filters').children) b.setAttribute('aria-pressed',String(b.textContent === label));
  }
  function render() {
    const query = $('search').value.trim().toLowerCase();
    const rows = profiles.filter(p =>
      (filter === 'All' || filter === p.department || (filter === 'Following' && p.following)) &&
      [p.name,'@' + p.handle,p.department,p.role,p.bio].join(' ').toLowerCase().includes(query)
    );
    $('count').textContent = rows.length ? rows.length + (rows.length === 1 ? ' AI profile' : ' AI profiles') : 'No matching profiles';
    $('clear').hidden = !!rows.length;
    $('grid').replaceChildren(...rows.map((p,i) => {
      const card = el('button',null,'card');
      card.id = 'card-' + p.agent_id;
      card.setAttribute('aria-haspopup','dialog');
      const img = el('img');
      img.alt = '';
      img.loading = i < 6 ? 'eager' : 'lazy';
      img.src = avatar(p.agent_id);
      const copy = el('span');
      const team = el('small',p.department,'team');
      team.dataset.team = p.department;
      copy.append(team, el('b',p.name), el('small',p.role));
      card.append(img,el('span',p.following ? 'AI · Following' : 'AI','badge'),copy);
      card.onclick = () => showProfile(p);
      return card;
    }));
  }
  for (const b of $('filters').children) b.onclick = () => { selectFilter(b.textContent); render(); };
  $('search').oninput = render;
  $('clear').onclick = () => { $('search').value = ''; selectFilter('All'); render(); $('search').focus(); };
  function showProfile(p) {
    selected = p;
    $('photo').src = avatar(p.agent_id);
    $('photo').alt = p.name + ', AI portrait';
    status('department','KORLIX AI · ' + p.department);
    for (const id of ['name','role','bio']) $(id).textContent = p[id];
    $('handle').textContent = '@' + p.handle;
    $('message').hidden = !canChat;
    $('accessHint').textContent = canChat ? 'Message this AI in KORLIX Messenger.' :
      'KORLIX Messenger requires owner approval and enabled chat. Following only saves this profile.';
    status('followStatus');
    updateFollow();
    $('profile').showModal();
    $('profile').scrollTop = 0;
  }
  $('profile').onclose = () => {
    if (selected && !$('profile').open) {
      ($('card-' + selected.agent_id) || $('search')).focus({preventScroll:true});
      selected = null;
    }
  };
  function updateFollow() {
    $('follow').disabled = follows.has(selected.agent_id);
    $('follow').textContent = selected.following ? 'Unfollow' : 'Follow';
  }
  $('follow').onclick = async () => {
    const p = selected;
    if (!p || follows.has(p.agent_id)) return;
    follows.add(p.agent_id);
    updateFollow();
    status('followStatus');
    try {
      const result = await call(p.following ? 'unfollow' : 'follow', {agent_id:p.agent_id});
      if (result.agent_id !== p.agent_id || typeof result.following !== 'boolean') throw 500;
      const current = profiles.find(r => r.agent_id === p.agent_id);
      if (current) current.following = result.following;
      p.following = result.following;
      render();
      if (selected === p) status('followStatus',result.following ? 'Added to Following.' : 'Removed from Following.');
    } catch (e) {
      if (e === stale) return;
      if (selected === p) status('followStatus','Could not update. Refresh the directory to check.',true);
    }
    follows.delete(p.agent_id);
    if (selected?.agent_id === p.agent_id) updateFollow();
  };

  function syncComposer() {
    const locked = !chat || chat.sending || !chat.ready || chat.pending;
    $('send').disabled = locked || !$('consent').checked || !$('draft').value.trim();
    $('draft').disabled = $('consent').disabled = !!chat?.sending;
    $('reloadChat').disabled = !chat || chat.loading || chat.sending;
  }
  $('consent').onchange = syncComposer;
  $('draft').oninput = syncComposer;
  $('message').onclick = () => {
    if (!canChat || !selected) return;
    const p = selected;
    chat = {p,delay:2000};
    const nova = p.agent_id === 'ops01';
    $('processingNotice').textContent = nova
      ? 'I agree to share a general topic with OpenAI. Nova keeps my text and chat history out of the model.'
      : 'I agree to send this message and up to six previous messages with this agent to OpenAI for a reply.';
    $('draft').placeholder = nova ? 'Ask for a checklist or blank template. Leave out personal details.' : 'Write a message…';
    $('chatAvatar').src = avatar(p.agent_id);
    $('chatTitle').textContent = p.name + ' · AI';
    $('composer').reset();
    $('thread').replaceChildren();
    $('chat').showModal();
    history(chat);
  };
  $('chat').onclose = () => {
    if ($('chat').open) return;
    closeChat();
    $('chatNotice').hidden=true;
    $('chatNotice').replaceChildren();
    $('thread').replaceChildren();
    $('composer').reset();
  };
  $('reloadChat').onclick = () => history(chat);
  const labels = {queued:'Queued',working:'Preparing a reply',failed:'Reply failed',cancelled:'Cancelled',done:'Delivered'};
  async function history(c) {
    if (!c || c !== chat || c.loading || c.sending) return;
    clearTimeout(polling);
    c.loading = true;
    c.ready = false;
    syncComposer();
    if (!c.pending) status('chatStatus','Loading conversation…');
    try {
      const {messages,workdesk} = await call('history',{agent_id:c.p.agent_id});
      if (chat !== c) return;
      if (!Array.isArray(messages)) throw 500;
      if(c.p.agent_id==='ops01') showFollowup(workdesk);
      const thread = $('thread');
      const end = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 60;
      const signature = messages.map(m => m.id + m.status).join(',');
      if (c.signature !== signature) {
        c.signature = signature;
        thread.replaceChildren();
        if (!messages.length) thread.append(el('p',c.p.greeting));
        for (const m of messages) {
          const user = m.role === 'user';
          const bubble = el('div',null,user ? 'bubble user' : 'bubble');
          const who = user ? 'You · ' + (labels[m.status] || 'Sent') : c.p.name + ' · AI';
          const when = new Date(m.created_at);
          const time = Number.isNaN(+when) ? '' : ' · ' + when.toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'});
          const prefix = who + '\n';
          bubble.append(el('small',who + time),el('span', !user && m.content.startsWith(prefix) ? m.content.slice(prefix.length) : m.content));
          thread.append(bubble);
        }
        if (end || c.sent) thread.scrollTop = thread.scrollHeight;
        c.sent = false;
      }
      c.ready = true;
      const queued = messages.find(m => ['queued','working'].includes(m.status));
      c.pending = !!queued;
      status('chatStatus',queued ? labels[queued.status] + '. Updates automatically.' : 'Up to 2,000 characters');
      if (queued) {
        polling = setTimeout(() => history(c),c.delay);
        c.delay = Math.min(c.delay * 1.6,30000);
      } else c.delay = 2000;
    } catch (e) {
      if (c !== chat || e === stale) return;
      if (e === 403) {
        $('thread').replaceChildren();
        c.signature = null;
        $('composer').reset();
      }
      status('chatStatus',failure(e,'Unable to load messages. Refresh to try again.'),true);
    }
    c.loading = false;
    syncComposer();
  }
  $('composer').onsubmit = async e => {
    e.preventDefault();
    const c = chat;
    const content = $('draft').value.trim();
    if (!c || !c.ready || c.pending || c.sending || !content || !$('consent').checked) return;
    c.sending = true;
    syncComposer();
    status('chatStatus','Sending…');
    try {
      if (c.retry?.content !== content) c.retry = {content,request_id:crypto.randomUUID()};
      const result = await call('send',{agent_id:c.p.agent_id,...c.retry,consent:true});
      if (c !== chat) return;
      if (!result.id) throw 500;
      c.retry = null;
      c.sent = true;
      c.sending = false;
      $('composer').reset();
      history(c);
    } catch (err) {
      if (c !== chat || err === stale) return;
      c.sending = false;
      if (err === 403) {
        c.ready = false;
        $('thread').replaceChildren();
        c.signature = null;
      }
      $('consent').checked = false;
      status('chatStatus',failure(err,'Delivery unconfirmed. Refresh or retry the same message.'),true);
      syncComposer();
    }
  };

  function memberDetails(member) {
    const node = el('div',null,'member');
    const display = el('bdi',member.name);
    node.append(display,el('small','@' + member.handle),el('small',member.profile_id));
    return node;
  }
  function memberRow(member, granting) {
    const row = el('div',null,'line');
    const btn = el('button',granting ? 'Review' : 'Revoke');
    btn.setAttribute('aria-haspopup','dialog');
    btn.onclick = () => {
      if (!owner || !ownerView || !uuid(member.profile_id)) return;
      pendingDecision = {member,granting,view:ownerView};
      $('decision').textContent = granting ? 'Grant chat access?' : 'Revoke chat access?';
      $('account').replaceChildren(memberDetails(member));
      $('consequence').textContent = granting ?
        'Check the profile ID with this member. They will be able to chat with all AI agents when messaging is enabled.' :
        'This stops access to all AI chats and cancels pending replies. Stored history remains. Messages already sent to OpenAI cannot be recalled.';
      $('apply').textContent = granting ? 'Grant access' : 'Revoke access';
      $('apply').className = granting ? 'primary' : 'danger';
      $('apply').disabled = $('cancel').disabled = false;
      status('decisionStatus');
      $('confirm').showModal();
    };
    row.append(memberDetails(member),btn);
    return row;
  }
  async function approvals(view) {
    $('resolve').disabled = true;
    $('approved').replaceChildren(el('p','Loading…'));
    try {
      const result = await call('approvals');
      if (view !== ownerView) return;
      view.members = result.approvals;
      $('approved').replaceChildren(...view.members.map(m => memberRow(m,false)));
      if (!view.members.length) $('approved').append(el('p','No approved members yet.'));
      $('resolve').disabled = false;
    } catch (e) {
      if (e === stale || view !== ownerView) return;
      $('approved').replaceChildren(el('p','Unable to load members. Reopen chat access to try again.'));
    }
  }
  $('manage').onclick = () => {
    if (!owner) return;
    ownerView = {};
    $('lookup').reset();
    $('candidate').replaceChildren();
    status('ownerStatus');
    $('permissions').showModal();
    approvals(ownerView);
  };
  $('permissions').onclose = () => {
    if ($('permissions').open) return;
    ownerView = null;
    $('lookup').reset();
    $('approved').replaceChildren();
    $('candidate').replaceChildren();
  };
  $('member').oninput = () => {
    $('candidate').replaceChildren();
    status('ownerStatus');
  };
  $('lookup').onsubmit = async e => {
    e.preventDefault();
    const view = ownerView;
    if (!view || !owner || $('resolve').disabled) return;
    const handle = $('member').value.replace(/^@/,'').toLowerCase();
    $('resolve').disabled = true;
    $('candidate').replaceChildren();
    status('ownerStatus','Checking handle…');
    try {
      const member = await call('resolve',{handle});
      if (ownerView !== view) return;
      if (member.handle !== handle || !uuid(member.profile_id)) throw 400;
      if ($('member').value.replace(/^@/,'').toLowerCase() === handle) {
        const approved = view.members.some(m => m.profile_id === member.profile_id);
        $('candidate').replaceChildren(memberRow(member,!approved));
        status('ownerStatus', approved ? 'Already approved.' : 'Review this member before granting access.');
      }
    } catch (err) {
      if (err === stale || ownerView !== view) return;
      status('ownerStatus','No available member found. Check the exact Social handle and try again.',true);
    }
    $('resolve').disabled = false;
  };
  $('cancel').onclick = () => $('confirm').close();
  $('confirm').oncancel = e => { if ($('apply').disabled) e.preventDefault(); };
  $('confirm').onclose = () => {
    if ($('confirm').open) return;
    pendingDecision = null;
    $('account').replaceChildren();
  };
  $('apply').onclick = async () => {
    const d = pendingDecision;
    if (!owner || !d || d.view !== ownerView || $('apply').disabled) return;
    $('apply').disabled = $('cancel').disabled = true;
    status('decisionStatus','Updating access…');
    try {
      const result = await call(d.granting ? 'grant' : 'revoke',{profile_id:d.member.profile_id});
      if (d !== pendingDecision) return;
      if (result.profile_id !== d.member.profile_id || result.approved !== d.granting) throw 500;
      $('confirm').close();
      $('lookup').reset();
      $('candidate').replaceChildren();
      status('ownerStatus',d.granting ? 'Access granted.' : 'Access revoked.');
      approvals(d.view);
    } catch (err) {
      if (err === stale || d !== pendingDecision) return;
      $('apply').disabled = $('cancel').disabled = false;
      status('decisionStatus','Could not confirm this change. Reopen chat access to check.',true);
    }
  };
})();
