const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output=process.env.QA_OUTPUT||'.';const dist=path.resolve('dist');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||undefined});
try{for(const [width,height,count] of [[390,844,7],[320,568,0],[768,900,3]]){
const ctx=await browser.newContext({viewport:{width,height},timezoneId:'Asia/Shanghai',locale:'zh-CN',deviceScaleFactor:1});const page=await ctx.newPage();page.setDefaultTimeout(6000);
let checks=0;const check=(a,b)=>{assert.equal(a,b);checks++;};const errors=[],confirms=[];let accept=true;
page.on('pageerror',e=>errors.push(String(e)));page.on('dialog',async d=>{confirms.push(d.message());await (accept?d.accept():d.dismiss());});
const date=new Date();const ds=date.toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});const t=ds+'T05:00:00+08:00';let runs=Array.from({length:count},(_,i)=>({id:'test-'+i,dateTime:t,localDate:ds,shoeId:null,distanceKm:3+i/10,durationSec:1300,avgPaceSecPerKm:340,avgPowerW:145,avgCadenceSpm:148,avgHeartRateBpm:140,weather:{temperatureC:12,humidityPct:45,aqi:31},notes:'',splits:[],screenshotKeys:[],createdAt:t,updatedAt:t}));let weights=[];const writes=[];
await ctx.route('**/*',async route=>{const u=new URL(route.request().url()),x=u.pathname,m=route.request().method();if(u.hostname!=='running.test')return route.abort();if(!x.startsWith('/api/')){const f=path.join(dist,x==='/'?'index.html':x);if(!f.startsWith(dist)||!fs.existsSync(f))return route.fulfill({status:404,body:''});return route.fulfill({path:f});}let val;
if(m==='GET')val=x==='/api/me'?{user:{username:'演示跑者'}}:x==='/api/runs'?{runs}:x==='/api/weights'?{weights}:x==='/api/shoes'?{shoes:[]}:x==='/api/runner-profile'?{profile:null}:{deepseek:{configured:false,customPrompt:''}};
else if(x.startsWith('/api/weights')){if(m==='DELETE')weights=weights.filter(w=>w.date!==u.searchParams.get('date'));else {const b=route.request().postDataJSON();const w={...b,createdAt:t,updatedAt:t};weights=[w,...weights.filter(z=>z.date!==w.date&&z.date!==w.previousDate)];val={weight:w};}writes.push(m+' '+x);}
else if(x.startsWith('/api/runs')){if(m==='DELETE'){runs=runs.filter(r=>r.id!==decodeURIComponent(x.split('/').pop()));}else{const r=route.request().postDataJSON();runs=[r,...runs.filter(o=>o.id!==r.id)];val={run:r};}writes.push(m+' '+x);}
else throw Error('Unexpected '+m+' '+x);return route.fulfill({json:val||{ok:true}});});
await page.goto('https://running.test');const b=(name,opts={})=>page.getByRole('button',{name,exact:true,...opts});const section=page.locator('.records-page');
await b('记录').click();await section.locator('h1').waitFor();check(await section.locator('h1').innerText(),'运动记录');check(await section.getByText('概览',{exact:true}).count(),0);
await page.waitForTimeout(450);await page.screenshot({path:path.join(output,'记录历史-'+width+'.png')});
await page.getByText('累计记录',{exact:true}).click();check(await page.getByText('跑步次数',{exact:true}).isVisible(),true);
if(count){await page.locator('.rn-latest').click();await page.locator('.c1-record-row.run[aria-expanded=true]').waitFor();await page.locator('.c1-record-row.run[aria-expanded=true]').click();}
await page.getByText('累计记录',{exact:true}).click();await b('上一周').click();const day=page.locator('.c1-weekstrip button').nth(2);await day.click();await page.locator('.c1-segments').getByRole('button',{name:'体重',exact:true}).click();const week=await page.locator('.c1-date').innerText();
const verifyRoot=async()=>{await b('记一次').waitFor();check(await page.locator('.c1-date').innerText(),week);check(await day.getAttribute('aria-pressed'),'true');check(await page.locator('.c1-segments').getByRole('button',{name:'体重',exact:true}).getAttribute('aria-pressed'),'true');};
const choose=async(name)=>{await b('记一次').click();await page.getByRole('dialog').getByRole('button',{name:new RegExp(name)}).click();};
await b('记一次').click();await page.getByRole('dialog').waitFor();await page.screenshot({path:path.join(output,'录入选择-'+width+'.png')});await page.keyboard.press('Escape');await verifyRoot();
await b('记一次').click();await page.goBack({waitUntil:'commit'});await verifyRoot();check(await page.getByRole('dialog').count(),0);
await choose('截图识别');check(await page.getByLabel('选择跑步截图').isVisible(),true);await b('取消录入').click();await verifyRoot();check(confirms.length,0);
await choose('手动记跑步');check(await page.getByLabel('选择跑步截图').isVisible(),false);await page.getByLabel('距离 km',{exact:true}).fill('3.4');accept=false;await b('取消录入').click();check(await page.getByLabel('距离 km',{exact:true}).inputValue(),'3.4');accept=true;await page.goBack({waitUntil:'commit'});await verifyRoot();
await choose('记体重');await page.getByLabel('体重 kg').fill('69.2');await b('保存体重').click();await verifyRoot();assert.ok(writes.includes('POST /api/weights'));check(confirms.length,2);
await choose('手动记跑步');for(const [name,value] of [['距离 km','3.4'],['总用时','1900'],['平均心率 bpm','150'],['平均步频 spm','169']])await page.getByLabel(name,{exact:true}).fill(value);await b('保存跑步记录').click();await verifyRoot();assert.ok(writes.includes('POST /api/runs'));check(confirms.length,2);
await page.getByText('按月管理记录',{exact:true}).click();const man=page.locator('.history-panel');await man.getByRole('button',{name:'编辑',exact:true}).first().click();await b('确认更新记录').waitFor();await b('取消编辑').click();await verifyRoot();check(confirms.length,2);
await man.getByRole('button',{name:'编辑',exact:true}).last().click();await page.getByLabel('体重 kg').fill('69.5');await b('确认更新体重').click();await verifyRoot();check(weights[0].weightKg,69.5);check(confirms.length,2);
accept=false;await man.getByRole('button',{name:'删除',exact:true}).last().click();check(weights.length,1);accept=true;await man.getByRole('button',{name:'删除',exact:true}).last().click();check(weights.length,0);check(confirms.length,4);
check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);assert.deepEqual(errors,[]);console.log('Assertions:',checks+4);console.log(width,'px OK; writes',writes,'confirmations',confirms.length);await ctx.close();
}}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
