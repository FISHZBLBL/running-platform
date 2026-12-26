import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';

const dir=path.resolve('dist'), out=fs.mkdtempSync(path.join(os.tmpdir(),'pred-distance-qa-'));
const data=Array.from({length:24},(_,i)=>{
 const t=new Date(Date.now()-(25-i)*2*86400000).toISOString(), km=5+i%8, pace=340-i;
 return {id:'synthetic-'+i,dateTime:t,shoeId:null,distanceKm:km,durationSec:km*pace,avgPaceSecPerKm:pace,avgPowerW:180,avgCadenceSpm:170,avgHeartRateBpm:148,effortScore:7,effortSource:null,performanceType:i%4===0?'race':null,elevationGainM:null,weather:{temperatureC:null,humidityPct:null,aqi:null},notes:'',splits:[],screenshotKeys:[],createdAt:t,updatedAt:t};
});
let saved={mode:'finish-date',targetDistanceKm:21.0975,targetFinishSec:7200,targetDate:null}, failSave=false, empty=false;
const patches=[], aiCalls=[];
const srv=http.createServer(async(q,r)=>{
 const u=new URL(q.url,'http://localhost'); const p=u.pathname;
 const json=(x,code=200)=>{r.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});r.end(JSON.stringify(x))};
 if(p.startsWith('/api/')){
   if(p==='/api/me')return json({user:{username:'synthetic-test'}});
   if(p==='/api/runs')return json({runs:empty?[]:data});
   if(p==='/api/weights'||p==='/api/shoes')return json({[p.slice(5)]:[]});
   if(p==='/api/ai-settings/deepseek')return json({deepseek:{configured:true,updatedAt:null,customPrompt:'',maskedKey:null}});
   if(p==='/api/runner-profile'){
     if(q.method==='PATCH'){let body='';for await(const c of q)body+=c;const value=JSON.parse(body).predictionTarget;patches.push(value);if(failSave)return json({error:'fixture save failure'},503);saved=value;}
     return json({profile:{sex:null,heightCm:null,birthDate:null,restingHeartRateBpm:null,measuredMaxHeartRateBpm:null,predictionTarget:saved}});
   }
   if(p==='/api/ai-prediction'){
     let body='';for await(const c of q)body+=c;const v=JSON.parse(body);aiCalls.push(v);const km=v.targetDistanceKm;
     await wait(km===5?750:35);
     return json({analysis:{kind:'standard',model:'mock',cached:true,summary:'fixture-'+km,recentTrend:'fixture',predictionExplanation:'fixture',aiPredictionSec:km*300,algorithmPredictionSec:km*300,dynamicRangeSec:{optimistic:km*275,conservative:km*325},appliedAdjustmentPercent:0,anomalies:[],risks:[],recommendations:[],evidence:[]},proCacheStatus:'target-date-required'});
   }
   return json({error:'unexpected API'},404);
 }
 const file=path.resolve(dir,'.'+(p==='/'?'/index.html':p));if(path.relative(dir,file).startsWith('..')||!fs.existsSync(file)||!fs.statSync(file).isFile()){r.writeHead(404).end();return;}
 const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'}[path.extname(file)];
 r.writeHead(200,{'Content-Type':mime||'application/octet-stream'});fs.createReadStream(file).pipe(r);
});
await new Promise((ok,err)=>srv.once('error',err).listen(0,'127.0.0.2',ok));
const profile=path.join(out,'isolated-chrome'),exe=process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ch=spawn(exe,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--no-proxy-server','--disable-background-networking','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
let ws;const calls=new Map(),errors=[];let next=0;
try {
 let port;for(let i=0;i<100&&!port;i++){await wait(80);try{port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0])}catch{}}
 assert(port,'Chromium launch');
 const tab=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(z=>z.type==='page');
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,err)=>{ws.onopen=ok;ws.onerror=err});
 ws.onmessage=e=>{const z=JSON.parse(e.data);if(z.method==='Runtime.exceptionThrown')errors.push(z.params.exceptionDetails.exception?.description||z.params.exceptionDetails.text);const h=calls.get(z.id);if(h){calls.delete(z.id);z.error?h[1](new Error(z.error.message)):h[0](z.result)}};
 const cdp=(method,params={})=>new Promise((a,b)=>{const id=++next;calls.set(id,[a,b]);ws.send(JSON.stringify({id,method,params}))});
 const ev=async(expression)=>{const z=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(z.exceptionDetails)throw Error(z.exceptionDetails.exception?.description||z.exceptionDetails.text);return z.result.value};
 const until=async(fn,msg='condition')=>{for(let i=0;i<75;i++){if(await fn())return;await wait(60)}throw Error('timeout: '+msg)};
 const click=async(sel)=>{const v=await ev('(()=>{const e=document.querySelector('+JSON.stringify(sel)+');if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()');assert(v,sel);await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:v[0],y:v[1]}]});await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await wait(45)};
 const jsClick=s=>ev('document.querySelector('+JSON.stringify(s)+').click()');
 const screenshot=async(name)=>fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
 const size=(width,height)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true,screenWidth:width,screenHeight:height});
 await cdp('Runtime.enable');await cdp('Page.enable');await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
 const url='http://127.0.0.2:'+srv.address().port;
 const go=async(width,height)=>{await size(width,height);await cdp('Page.navigate',{url});await until(()=>ev('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="预测建议")'),'navigation');await ev('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="预测建议").click()');await until(()=>ev('!!document.querySelector(".prediction-forecast")'),'forecast')};
 for(const width of [320,390]){
   const height=width===320?568:844;await go(width,height);
   const probes=[];
   await ev('window.scrollTo(0,24)');await wait(200);
   for(const [index,km,label] of [[0,5,'5.0 km'],[1,10,'10.0 km'],[2,21.0975,'半程马拉松'],[3,42.195,'全程马拉松']]){
     const before=await ev('scrollY');await click('.c1-race-tabs button:nth-child('+(index+1)+')');
     const result=await ev('({scroll:scrollY,input:document.activeElement.matches("input,select,textarea"),editor:!!document.querySelector("#c1-target-editor"),selected:document.querySelector(".c1-race-tabs [aria-pressed=true]")?.textContent,title:document.querySelector(".prediction-forecast span").textContent,road:document.querySelector(".prediction-roadmap h3").textContent,overflow:document.documentElement.scrollWidth>innerWidth,hit:[...document.querySelectorAll(".c1-race-tabs button")].map(b=>b.getBoundingClientRect().height)})');
     assert(!result.input&&!result.editor&&!result.overflow);assert(Math.abs(result.scroll-before)<=1,JSON.stringify(result));assert(result.hit.every(h=>h>=44),JSON.stringify(result));assert.equal(result.selected,['5 km','10 km','半马','全马'][index]);assert(result.title.includes(km.toFixed(1)));assert(result.road.includes(label));probes.push([km,before,result.scroll]);
   }
   assert.equal(patches.length,0);
   // Let a slow 5 km AI request actually start, then switch to another distance before it returns.
   await click('.c1-race-tabs button:first-child');await wait(280);await click('.c1-race-tabs button:nth-child(2)');await wait(850);
   assert.equal(await ev('document.querySelector(".ai-summary-grid p").textContent'),'fixture-10');
   assert(aiCalls.some(v=>v.targetDistanceKm===10&&v.targetFinishSec===null&&v.targetDate===null));
   await screenshot('distance-'+width);
   await click('.prediction-edit-goal');assert.equal(await ev('document.querySelector("#c1-target-editor input").value'),'21.0975');
   assert.equal(await ev('document.querySelector("#c1-target-editor select").value'),'finish-date');
   await size(width,380);await wait(100);
   const actions=await ev('[...document.querySelectorAll(".prediction-goal-actions button")].map(b=>{const r=b.getBoundingClientRect();return [r.width,r.height,r.x,r.right,getComputedStyle(b).whiteSpace]})');assert(actions.every(a=>a[0]>63&&a[1]>=44&&a[2]>=0&&a[3]<=width&&a[4]==='nowrap'),JSON.stringify(actions));await ev('document.querySelector(".prediction-goal-actions").scrollIntoView({block:"center"})');await screenshot('edit-'+width);await jsClick('.prediction-goal-actions button[type=button]');
   assert.equal(await ev('!!document.querySelector("#c1-target-editor")'),false);assert.equal(patches.length,0);await size(width,height);
   await jsClick('.prediction-saved-goal');await until(()=>ev('document.querySelector(".prediction-forecast span").textContent.includes("21.1")'));
   await until(()=>aiCalls.some(v=>v.targetDistanceKm===21.0975&&v.targetFinishSec===7200),'saved target AI');
   if(await ev('!!document.querySelector(".backtest-history-toggle")')){await jsClick('.backtest-history-toggle');assert.equal(await ev('document.querySelector(".backtest-history-toggle").getAttribute("aria-expanded")'),'true');}
   console.log('width',width,'distance/scroll-before/after',JSON.stringify(probes),'action boxes',JSON.stringify(actions));
 }
 await jsClick('.prediction-edit-goal');
 const field=async val=>ev('(()=>{const e=document.querySelector("#c1-target-editor input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,'+JSON.stringify(val)+'); e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 await field('');await jsClick('.prediction-goal-actions button[type=submit]');assert.equal(await ev('document.querySelector(".target-error").textContent'),'请先完整输入目标距离。');assert.equal(patches.length,0);
 await field('17');failSave=true;await jsClick('.prediction-goal-actions button[type=submit]');await until(()=>ev('document.querySelector(".target-error")?.textContent.includes("目标未保存")'));assert.equal(saved.targetDistanceKm,21.0975);
 failSave=false;await jsClick('.prediction-goal-actions button[type=submit]');await until(()=>ev('!document.querySelector("#c1-target-editor")'));assert.equal(saved.targetDistanceKm,17);assert.equal(saved.targetFinishSec,7200);assert.equal(patches.length,2);
 empty=true;await go(320,480);await click('.c1-race-tabs button:nth-child(2)');assert.equal(await ev('document.querySelector(".prediction-forecast strong").textContent'),'数据不足');assert.equal(await ev('document.querySelector(".prediction-target-summary strong").textContent'),'10.0 km');
 assert.deepEqual(errors,[]);console.log('PASS: saved/custom values, validation, failed save/retry, stale AI, empty, backtest; screenshots:',out);
} finally {ws?.close();ch.kill();srv.closeAllConnections();srv.close();}

