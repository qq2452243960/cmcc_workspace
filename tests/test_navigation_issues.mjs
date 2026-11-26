import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

class Element {
  constructor(key) { this.dataset={issueKey:key};this.children=[];this.attributes={};this.hidden=false; }
  setAttribute(key,value) { this.attributes[key]=value; }
  querySelector(selector) { return this.children.find(child=>'.'+child.className===selector)||null; }
  insertBefore(child,before) { const index=this.children.indexOf(before);if(index<0)this.children.push(child);else this.children.splice(index,0,child); }
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(initial={'/seven-day':3},couponTotal=0,memberPage=false,netAgePage=false) {
  const items=[new Element('/seven-day'),new Element('/lingxi/tasks'),new Element('accounts'),new Element('/coupons'),new Element('/member-benefits'),new Element('/net-age')];
  const events={},timers=[],calls=[],dispatched=[];
  const document={hidden:false,getElementById:id=>id==='workspace-navigation'?{querySelectorAll:()=>items}:
    (id==='member-accounts'&&memberPage||id==='age-accounts'&&netAgePage)?{}:null,
    createElement:()=>new Element(),addEventListener:(name,fn)=>{events[name]=fn;}};
  const control={counts:initial,couponTotal,memberCounts:{},netAgeCounts:{},ok:true,wait:null};
  const fetch=async(url,options)=>{
    calls.push({url,options});const counts={...control.counts},wait=control.wait;control.wait=null;
    if(wait)await wait;
    return {ok:control.ok,json:async()=>({counts,coupon_reminders:{total:control.couponTotal},member_benefit_counts:control.memberCounts,net_age_counts:control.netAgeCounts})};
  };
  vm.runInNewContext(fs.readFileSync(new URL('../static/navigation-issues.js',import.meta.url),'utf8'),{
    document,window:{addEventListener:(name,fn)=>{events[name]=fn;},dispatchEvent:event=>dispatched.push(event)},
    CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail;}},fetch,setInterval:fn=>timers.push(fn),
  });
  await flush();return {items,events,timers,calls,control,document,dispatched};
}

test('sidebar navigation does not render count badges or poll on pages without legacy account count listeners',async()=>{
  const {items,calls}=await fixture({'/seven-day':123,'/lingxi/tasks':2,'/coupons':1,'/member-benefits':4,'/net-age':3},14);
  for (const item of items) {
    assert.equal(item.querySelector('.workspace-issue-badge'),null);
    assert.equal(item.querySelector('.workspace-coupon-badge'),null);
    assert.equal(item.children.length,0);
  }
  assert.equal(calls.length,0);
});

test('legacy membership page still receives per-account count updates without rendering sidebar badges',async()=>{
  const {items,control,events,dispatched,calls}=await fixture({'/member-benefits':4},0,true);
  control.memberCounts={a:2,b:1};
  await events['member-benefits-changed']();
  const update=dispatched.at(-1);
  assert.equal(update.type,'member-benefit-counts-updated');
  assert.deepEqual(update.detail,{a:2,b:1});
  assert.ok(calls.every(call=>call.url==='/api/navigation/issues'));
  for (const item of items) {
    assert.equal(item.children.length,0);
  }
});

test('legacy net-age page still receives per-account count updates without rendering sidebar badges',async()=>{
  const {items,control,events,dispatched,calls}=await fixture({'/net-age':3},0,false,true);
  control.netAgeCounts={a:0,b:1};
  await events['net-age-counts-changed']();
  assert.equal(dispatched.at(-1).type,'net-age-counts-updated');
  assert.deepEqual(dispatched.at(-1).detail,{a:0,b:1});
  assert.ok(calls.every(call=>call.url==='/api/navigation/issues'));
  for (const item of items) {
    assert.equal(item.children.length,0);
  }
});

test('hidden pages stop polling and in-flight refreshes coalesce cleanly',async()=>{
  const {document,control,timers,calls,events}=await fixture({},0,true);
  document.hidden=true;await timers[0]();assert.equal(calls.length,1);
  document.hidden=false;
  let release;control.wait=new Promise(resolve=>{release=resolve;});
  const first=events.focus();await flush();
  events['accounts-changed']();events['accounts-changed']();
  release();await first;await flush();
  assert.equal(calls.length,3);
});
