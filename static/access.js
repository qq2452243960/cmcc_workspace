(() => {
  'use strict';
  const $=id=>document.getElementById(id), form=$('access-form');
  if(!form)return;
  const settings=form.dataset.view==='settings', submit=$('access-submit');
  let configured=false, local=false, busy=false, deadline=0, timer;
  const csrfMeta=()=>document.querySelector?.('meta[name="workspace-csrf-token"]');
  let csrfCache='', csrfPending=null;
  function readCsrf(){
    if(csrfCache)return csrfCache;
    const token=csrfMeta()?.content?.trim()||'';
    if(token)csrfCache=token;
    return token;
  }
  function clearCsrf(){
    csrfCache='';
    const meta=csrfMeta();
    if(meta)meta.setAttribute('content','');
  }
  function refreshCsrf(){
    if(typeof document.querySelector!=='function')return Promise.resolve('');
    if(csrfPending)return csrfPending;
    csrfPending=fetch('/api/csrf',{method:'GET',credentials:'same-origin',cache:'no-store'})
      .then(async res=>{
        if(!res?.ok||typeof res.json!=='function')return '';
        const data=await res.json().catch(()=>null);
        const token=typeof data?.csrf_token==='string'?data.csrf_token.trim():'';
        if(token){csrfCache=token;const meta=csrfMeta();if(meta)meta.setAttribute('content',token);}
        return token;
      })
      .catch(()=>'')
      .finally(()=>{csrfPending=null;});
    return csrfPending;
  }
  async function csrfHeaders(){
    const headers={'Content-Type':'application/json'};
    const token=readCsrf()||await refreshCsrf();
    if(token)headers['X-CSRF-Token']=token;
    return headers;
  }
  function destination(){
    const raw=new URLSearchParams(location.search).get('next')||'/';
    if(/[\u0000-\u001f\u007f]/.test(raw)||!raw.startsWith('/')||raw.startsWith('//')||raw.includes('\\'))return '/';
    try{
      const target=new URL(raw,location.origin);
      const normalized=target.pathname.length>1?target.pathname.replace(/\/+$/,'')||'/':target.pathname;
      return target.origin!=='null'&&target.origin===location.origin&&target.pathname.startsWith('/')&&!target.pathname.startsWith('//')&&normalized!=='/access'?target.pathname+target.search+target.hash:'/';
    }catch{
      return '/';
    }
  }
  function feedback(message,error=true){const node=$('access-feedback');node.textContent=message;node.hidden=!message;node.classList.toggle('success',!error);}
  function countdown(seconds=0){
    if(seconds)deadline=Date.now()+seconds*1000;
    clearTimeout(timer);
    const remaining=Math.max(0,Math.ceil((deadline-Date.now())/1000));
    submit.disabled=busy||remaining>0;
    submit.textContent=remaining?`${remaining} 秒后可重试`:busy?'正在处理…':settings?'保存访问密码':configured?'登录':'设置密码并进入';
    if(remaining)timer=setTimeout(()=>countdown(),250);
  }
  function render(state){
    configured=state.configured;local=state.local;
    if(!settings&&state.authenticated){location.replace(destination());return;}
    $('access-title').textContent=settings?'访问密码':configured?'后台登录':'设置访问密码';
    $('access-description').textContent=settings?'本机和远程访问均需密码登录，登录状态最长保留 7 天。':configured?'请输入访问密码，继续使用本地工具台。':'首次访问尚未设置密码。请先完成设置，再进入工作台。';
    $('access-current-field').hidden=!settings||!configured;
    $('access-current-password').required=settings&&configured;
    $('access-confirmation-field').hidden=!settings&&configured;
    $('access-confirmation').required=settings||!configured;
    $('access-password-label').textContent=settings&&configured?'新访问密码':configured?'访问密码':'访问密码（至少 8 位）';
    $('access-password').autocomplete=settings||!configured?'new-password':'current-password';
    $('access-password').minLength=settings||!configured?8:1;
    if($('access-logout'))$('access-logout').hidden=!state.authenticated;
    form.hidden=false;countdown(state.retry_after);
    if(!settings)$('access-password').focus();
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(busy||Date.now()<deadline)return;
    busy=true;countdown();feedback('');
    const login=!settings&&configured;
    const payload=login?{password:$('access-password').value}:{password:$('access-password').value,confirmation:$('access-confirmation').value,current_password:$('access-current-password').value};
    try{
      const headers=await csrfHeaders();
      const response=await fetch(login?'/api/access/login':'/api/access/password',{method:'POST',headers,body:JSON.stringify(payload)});
      const result=await response.json();
      if(!response.ok){
        if(response.status===403&&result?.code==='CSRF_REJECTED'){clearCsrf();void refreshCsrf();}
        if(result.retry_after)deadline=Date.now()+result.retry_after*1000;
        throw new Error(result.error||'暂时无法完成，请稍后重试。');
      }
      if(!settings){location.replace(destination());return;}
      form.reset();render({configured:true,local,authenticated:true,retry_after:0});feedback(result.message,false);
    }catch(error){feedback(error.message);}
    finally{busy=false;countdown();}
  });
  $('access-logout')?.addEventListener('click',async()=>{
    const button=$('access-logout');button.disabled=true;
    try{
      const headers=await csrfHeaders();
      const response=await fetch('/api/access/logout',{method:'POST',headers,body:'{}'});
      if(!response.ok){
        const result=typeof response.json==='function'?await response.json().catch(()=>null):null;
        if(response.status===403&&result?.code==='CSRF_REJECTED'){clearCsrf();void refreshCsrf();}
        throw new Error(result?.error||'退出失败，请稍后重试。');
      }
      location.replace('/access');
    }catch(error){feedback(error.message);}
    finally{button.disabled=false;}
  });
  fetch('/api/access/status').then(async response=>{if(!response.ok)throw new Error('无法读取访问设置，请刷新页面。');render(await response.json());})
    .catch(error=>{$('access-description').textContent=error.message;});
})();
