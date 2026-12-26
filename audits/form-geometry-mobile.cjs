const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const dist=path.resolve('dist'),out=path.resolve('../integrated-qa-1226');
(async()=>{let b=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN});
try{for(const [width,height] of [[390,844],[320,568]]){
const ctx=await b.newContext({viewport:{width,height},locale:'zh-CN',deviceScaleFactor:1});const p=await ctx.newPage();p.setDefaultTimeout(6000);let err=[],writes=[];p.on('pageerror',e=>err.push(String(e)));
const now=new Date(),date=now.toISOString(),day=date.slice(0,10);
const runs=Array.from({length:14},(_,i)=>{let d=new Date(Date.now()-i*3600000).toISOString();return{id:'sim-'+i,dateTime:d,localDate:d.slice(0,10),distanceKm:5+i/3,durationSec:1800+100*i,avgPaceSecPerKm:360,avgCadenceSpm:160,avgHeartRateBpm:145+i,avgPowerW:154,weather:{temperatureC:15,humidityPct:35,aqi:20},notes:'',splits:[],screenshotKeys:[],createdAt:d,updatedAt:d,shoeId:i%2?'demo-shoe':null}});
await ctx.route('**/*',async r=>{const u=new URL(r.request().url()),x=u.pathname;if(u.hostname!=='running.test')return r.abort();if(!x.startsWith('/api/')){const f=path.join(dist,x=='/'?'index.html':x);if(!f.startsWith(dist)||!fs.existsSync(f)||x.startsWith('/local-preview-'))return r.fulfill({status:404,body:''});return r.fulfill({path:f})}
if(r.request().method()!=='GET'){writes.push(r.request().method()+' '+x);return r.fulfill({status:403,body:''})}let data=x==='/api/me'?{user:{username:'演示跑者'}}:x==='/api/runs'?{runs}:x==='/api/weights'?{weights:[{date:day,weightKg:75}]}:x==='/api/shoes'?{shoes:[{id:'demo-shoe',name:'测试跑鞋',createdAt:date,updatedAt:date,photoKey:null,photoUrl:null}]}:x==='/api/runner-profile'?{profile:null}:x==='/api/ai-settings/deepseek'?{deepseek:{configured:false,customPrompt:'',maskedKey:null}}:x.includes('prediction-target')?{targetConfig:null,target:null}:{};return r.fulfill({json:data})});
await p.goto('https://running.test/');await p.locator('main').waitFor();for(const [i,name] of ['主页','记录','跑力值','预测建议','鞋库'].entries()){
await p.getByRole('button',{name,exact:true}).first().click();await p.waitForTimeout(500);
assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' horizontal scrolling '+width);
assert.equal(await p.locator('#run-start').count(),0);await p.screenshot({path:path.join(out,'全站-'+width+'-'+(i+1)+'-'+name+'.png')});
}
const btn=(name)=>p.getByRole('button',{name,exact:true}).first();
const snap=async(name)=>{await p.waitForTimeout(200);assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow');await p.screenshot({path:path.join(out,'表单-'+width+'-'+name+'.png')})};
const verify=async(sel)=>{const a=await p.locator(sel).evaluateAll(es=>es.filter(e=>!!e.getClientRects().length).map(e=>[getComputedStyle(e).borderTopLeftRadius,e.getBoundingClientRect().width,e.getBoundingClientRect().height]));assert.ok(a.length);assert.ok(a.every(([r,w,h])=>r==='14px'&&w>0&&h>=44),JSON.stringify(a));};
await btn('记录').click();await btn('记一次').click();await snap('00-录入选择');await p.getByRole('dialog').getByRole('button',{name:/手动记跑步/}).click();await verify('.run-form input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio]),.run-form select');await snap('01-跑步录入');
const safe=await p.evaluate(()=>{let a=document.querySelector('.run-save-bar'),n=document.querySelector('.view-tabs');let ar=a.getBoundingClientRect(),nr=n.getBoundingClientRect();return {position:getComputedStyle(a).position,round:getComputedStyle(a).borderRadius,gap:nr.top-ar.bottom}});assert.equal(safe.round,'20px');if(height>600){assert.equal(safe.position,'sticky');assert.ok(safe.gap>=2,JSON.stringify(safe))}else assert.equal(safe.position,'static');console.log('save geometry',width,safe);
await btn('+ 分段').click();await btn('+ 尾段').click();await p.locator('.split-table').scrollIntoViewIfNeeded();await snap('02-分段与尾段');
await p.getByLabel('距离 km',{exact:true}).focus();assert.equal(await p.locator('.run-save-bar').evaluate(e=>getComputedStyle(e).position),'static');await p.setViewportSize({width,height:410});await p.locator('.run-save-bar button').scrollIntoViewIfNeeded();assert.ok(await p.locator('.run-save-bar button').evaluate(e=>e.getBoundingClientRect().bottom<=document.querySelector('.view-tabs').getBoundingClientRect().top+2));await snap('03-短屏保存可达');await p.setViewportSize({width,height});
p.once('dialog',d=>d.accept());await btn('取消录入').click();await btn('记一次').click();await p.getByRole('dialog').getByRole('button',{name:/记体重/}).click();await verify('.data-form.compact input');await snap('04-体重录入');await btn('取消录入').click();
await btn('预测建议').click();await btn('调整目标').click();await verify('#c1-target-editor input:not([type=checkbox]),#c1-target-editor select');await p.locator('#c1-target-editor').scrollIntoViewIfNeeded();await snap('05-预测设置');
await btn('鞋库').click();await btn('添加跑鞋').click();await verify('#shoe-editor input:not([type=checkbox])');await snap('06-新增跑鞋');
await p.locator('.profile-menu-trigger').click();await p.locator('#runner-profile-popover').waitFor();await verify('#runner-profile-popover input:not([type=checkbox]):not([type=radio]),#runner-profile-popover select,#runner-profile-popover textarea');await snap('07-个人设置');
await btn('关闭').click();
const glass=p.locator('.view-tabs');const states=await glass.locator('button').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().height));assert.ok(states.every(h=>h>=44));
for(const name of ['主页','记录','跑力值','预测建议','鞋库']){await btn(name).click();await p.waitForTimeout(300);assert.equal(await glass.getByRole('button',{name,exact:true}).getAttribute('aria-current'),'page');assert.equal(await glass.locator('button.active').evaluate(e=>getComputedStyle(e).color),'rgb(181, 243, 45)');assert.equal(await glass.locator('button.active').count(),1);}
await btn('记录').click();await p.waitForTimeout(350);
const css=await glass.evaluate(e=>({alpha:getComputedStyle(e).backgroundImage,blur:getComputedStyle(e).backdropFilter,lens:getComputedStyle(e,'::before').transform,box:e.getBoundingClientRect().toJSON()}));assert.ok(css.blur.includes('blur(16px)'));assert.ok(css.alpha.includes('rgba'));console.log(width,css);
await p.screenshot({path:path.join(out,'液态玻璃-'+width+'-01-原位置.png')});await p.evaluate(()=>{let es=[...document.querySelectorAll(".c1-record-row.run small")];let target=es.find(el=>el.getBoundingClientRect().top>innerHeight+80);if(target) window.scrollBy(0,target.getBoundingClientRect().top-document.querySelector(".view-tabs").getBoundingClientRect().top-20);else window.scrollBy(0,130)});await p.waitForTimeout(350);await p.screenshot({path:path.join(out,'液态玻璃-'+width+'-02-滚动透光.png')});
await p.emulateMedia({reducedMotion:'reduce'});assert.ok(parseFloat(await glass.evaluate(e=>getComputedStyle(e,'::before').transitionDuration)) < 0.001);await p.emulateMedia({reducedMotion:'no-preference'});
await p.evaluate(()=>window.scrollTo(0,0));await btn('主页').click();await p.waitForTimeout(300);await p.screenshot({path:path.join(out,'液态玻璃-'+width+'-03-主页.png')});


assert.deepEqual(writes,[]);assert.deepEqual(err,[]);await ctx.close();console.log(width+' all five pages passed');}
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
