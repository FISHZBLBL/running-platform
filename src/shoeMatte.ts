/** Derive a display mask only for uniform, light studio backgrounds; never mutate source pixels.
 * Connected-to-edge classification preserves enclosed white laces and logos. Ambiguous
 * borders, weak silhouettes, existing alpha and extreme sizes deliberately return null. */
export function shoeMatte(rgba: Uint8ClampedArray, width: number, height: number) {
  const n = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || Math.min(width, height) < 24 ||
      n > 720 * 720 || rgba.length !== n * 4) return null;
  const histogram = Array.from({length:3}, () => new Uint32Array(256));
  let edgeCount = 0;
  for (let i=0; i<n; i++) {
    if (rgba[4*i+3] !== 255) return null; // Preserve images that already have alpha.
    const x=i%width, y=Math.floor(i/width);
    if (x && x<width-1 && y && y<height-1) continue;
    for(let c=0;c<3;c++) histogram[c][rgba[4*i+c]]++;
    edgeCount++;
  }
  const bg=histogram.map(hist=>{
    let s=0; for(let i=0;i<256;i++){ if((s+=hist[i])*2>=edgeCount)return i; } return 255;
  });
  if(Math.min(...bg)<208 || Math.max(...bg)-Math.min(...bg)>18) return null;
  const dist=new Uint8Array(n), marked=new Uint8Array(n), queue=new Uint32Array(n);
  let head=0,tail=0, edgeMiss=0,edgeSum=0;
  for(let i=0;i<n;i++){
    const j=i*4, x=i%width, y=Math.floor(i/width);
    const d=dist[i]=Math.max(Math.abs(rgba[j]-bg[0]),Math.abs(rgba[j+1]-bg[1]),Math.abs(rgba[j+2]-bg[2]));
    if(x===0||x===width-1||y===0||y===height-1){
      edgeSum+=d; if(d>18)edgeMiss++;
      if(d<=10){marked[i]=1;queue[tail++]=i;}
    }
  }
  if(edgeMiss>Math.max(1,Math.floor(edgeCount*0.003)) || edgeSum/edgeCount>4) return null;
  const limit=Math.min(16,7+Math.ceil(edgeSum/edgeCount*2));
  const add=(i:number)=>{if(!marked[i] && dist[i]<=limit){marked[i]=1;queue[tail++]=i;}};
  while(head<tail){
    const i=queue[head++],x=i%width;
    if(x>0)add(i-1); if(x<width-1)add(i+1); if(i>=width)add(i-width); if(i<n-width)add(i+width);
  }
  if(tail<n*.12||n-tail<n*.035) return null;
  // A neutral studio background can have a few disconnected low-contrast
  // compression specks. Find the dominant enclosed silhouette, but only
  // discard tiny, weak detached components. Any separate strong content or
  // genuinely touching object makes the mask ambiguous and keeps the original.
  const visited=new Uint8Array(n), groups:{start:number;end:number;strong:number;peak:number}[]=[];
  let filled=0;
  for(let i=0;i<n;i++){
    if(marked[i]||visited[i])continue;
    const start=filled;
    let strong=0,peak=0;
    queue[filled++]=i;visited[i]=1;
    const visit=(j:number)=>{if(!marked[j]&&!visited[j]){visited[j]=1;queue[filled++]=j;}};
    for(let q=start;q<filled;q++){
      const j=queue[q], x=j%width;
      peak=Math.max(peak,dist[j]);
      if(dist[j]>=32)strong++;
      if(x>0)visit(j-1);if(x<width-1)visit(j+1);
      if(j>=width)visit(j-width);if(j<n-width)visit(j+width);
    }
    groups.push({start,end:filled,strong,peak});
  }
  if(groups.length>1){
    const main=groups.reduce((a,b)=>a.end-a.start>=b.end-b.start?a:b);
    let specks=0, borderline=0;
    // JPEG resampling can put a handful of pixels just above the ordinary
    // foreground threshold. Relax that cutoff only for a dominant, well
    // defined product surrounded by minute detached components. No second
    // item or high-contrast disconnected detail may be silently discarded.
    const mainArea=main.end-main.start;
    const nearNoiseBudget=main.strong>=mainArea*.3 ?
      Math.min(Math.floor(n*.00025),Math.floor(mainArea*.0012)) : 0;
    for(const g of groups){
      if(g===main)continue;
      const count=g.end-g.start;
      if(count>Math.max(2,n*.0015))return null;
      if(g.strong){
        borderline+=g.strong;
        if(g.peak>42||count>Math.max(2,n*.0003)||borderline>nearNoiseBudget)return null;
      }
      specks+=count;
    }
    if(specks>n*.005)return null;
    for(const g of groups)if(g!==main)for(let k=g.start;k<g.end;k++)marked[queue[k]]=1;
    tail+=specks;
  }
  let x0=width,y0=height,x1=0,y1=0,strong=0;
  for(let i=0;i<n;i++) if(!marked[i]){
    const x=i%width,y=Math.floor(i/width);
    x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
    if(dist[i]>=32)strong++;
  }
  const bw=x1-x0+1,bh=y1-y0+1;
  if(x0<1||y0<1||x1>=width-1||y1>=height-1||bw<width*.17||bh<height*.09||
      strong<(n-tail)*.055||(n-tail)<bw*bh*.18) return null;
  const out=new Uint8ClampedArray(rgba);
  for(let i=0;i<n;i++) {
    const j=i*4;
    if(marked[i]){out[j+3]=0;continue;}
    // Feather only the one-pixel outside contour, and decontaminate it against the
    // measured backdrop. Never reduce opacity on white patches inside the subject.
    if(marked[i-1]||marked[i+1]||marked[i-width]||marked[i+width]){
      const a=Math.min(1,.5+.5*(dist[i]-limit)/28);
      if(a<1){
        out[j+3]=Math.round(255*a);
        for(let c=0;c<3;c++)out[j+c]=(rgba[j+c]-(1-a)*bg[c])/a;
      }
    }
  }
  const p=Math.max(3,Math.round(Math.max(bw,bh)*.065));
  return {pixels:out, bounds:{x:Math.max(0,x0-p),y:Math.max(0,y0-p),
    right:Math.min(width,x1+p+1),bottom:Math.min(height,y1+p+1)}};
}