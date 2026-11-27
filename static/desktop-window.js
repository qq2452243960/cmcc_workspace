// A live connection identifies this client tab so a second EXE launch reuses it.
document.title='本地工具台 · 客户端 — '+document.title;
const clientId=crypto.randomUUID().replaceAll('-','');
let stream=null,revision=null,closedByPageHide=false;
let cachedCsrfToken=document.querySelector('meta[name="workspace-csrf-token"]')?.content?.trim()||'';
function ensureCsrfToken(){
  const fromDom=document.querySelector('meta[name="workspace-csrf-token"]')?.content?.trim()||'';
  if(fromDom){cachedCsrfToken=fromDom;return;}
  if(cachedCsrfToken)return;
  fetch('/api/csrf',{method:'GET',credentials:'same-origin',cache:'no-store'})
    .then(res=>res.ok?res.json():null)
    .then(data=>{
      const token=typeof data?.csrf_token==='string'?data.csrf_token.trim():'';
      if(token)cachedCsrfToken=token;
    })
    .catch(()=>{});
}
function closeStream(){
  stream?.close();
  stream=null;
}
function connect(){
  if(stream)return;
  const current=new EventSource('/_desktop/window-events?id='+clientId);
  stream=current;
  current.onmessage=event=>{
    const next=JSON.parse(event.data).focus;
    if(revision!==null&&next!==revision)window.focus();
    revision=next;
  };
  current.onerror=()=>{
    if(current.readyState===EventSource.CLOSED){
      current.close();
      if(stream===current)stream=null;
    }
  };
}
addEventListener('pageshow',()=>{
  ensureCsrfToken();
  if(!stream&&closedByPageHide){
    closedByPageHide=false;
    connect();
  }
});
addEventListener('pagehide',()=>{
  closedByPageHide=true;
  closeStream();
  const headers={'Content-Type':'application/json'};
  const csrfToken=document.querySelector('meta[name="workspace-csrf-token"]')?.content?.trim()||cachedCsrfToken;
  if(csrfToken)headers['X-CSRF-Token']=csrfToken;
  fetch('/_desktop/window-closed',{
    method:'POST',
    credentials:'same-origin',
    keepalive:true,
    headers,
    body:JSON.stringify({id:clientId}),
  }).catch(()=>{});
});
ensureCsrfToken();
connect();
