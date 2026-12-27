import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type PointerEvent as ReactPointer} from "react";
import {NavIcon} from "./NavIcon";
import {backdropRays,createOptics} from "./navOptics";

const tabs=[["home","主页"],["records","记录"],["vdot","跑力值"],["prediction","预测建议"],["shoes","鞋库"]] as const;
type Page=(typeof tabs)[number][0];
type Press={id:number;x:number;y:number;at:number;first:number;step:number;drag:boolean};
const clamp=(n:number)=>Math.max(0,Math.min(tabs.length-1,n));
export function GlassNav({active,onSelect}:{active:Page;onSelect:(page:Page)=>void}){
  const nav=useRef<HTMLElement>(null),press=useRef<Press|null>(null),blocked=useRef(false);
  const [hover,setHover]=useState<number|null>(null);
  const optics=useRef<ReturnType<typeof createOptics>>();
  const pending=useRef<number|null>(null), rollback=useRef(0);
  const index=tabs.findIndex(([p])=>p===active);
  function clearPosition(){
    window.clearTimeout(rollback.current);
    pending.current=null;
    nav.current?.style.removeProperty("--glass-position");
    setHover(null);
  }
  function reset(tap=false){
    press.current=null;
    clearPosition();
    nav.current?.removeAttribute("data-dragging");
    optics.current?.settle(tap);
  }
  function cancel(){if(press.current)blocked.current=true;reset();}
  useEffect(()=>{
    optics.current=createOptics(nav.current!);
    return ()=>{window.clearTimeout(rollback.current);optics.current?.dispose()};
  },[]);
  // Continuous pointer events may be painted before React commits the new SVG.
  useLayoutEffect(()=>{if(hover!==null&&press.current)optics.current?.move()},[hover]);
  // Keep the lens at the destination until the matching page actually commits.
  // Clearing on pointerup would snap the spring back to the previous tab first.
  useLayoutEffect(()=>{
    if(pending.current===index&&!press.current)clearPosition();
  },[index]);
  useEffect(()=>{
    const blur=()=>cancel(), visibility=()=>{if(document.hidden)cancel()};
    const otherFinger=(e:PointerEvent)=>{if(press.current&&e.pointerId!==press.current.id)cancel()};
    window.addEventListener("pointerdown",otherFinger,true);window.addEventListener("blur",blur);document.addEventListener("visibilitychange",visibility);
    return ()=>{window.removeEventListener("pointerdown",otherFinger,true);window.removeEventListener("blur",blur);document.removeEventListener("visibilitychange",visibility)};
  },[]);
  function down(e:ReactPointer<HTMLElement>){
    if(press.current||!e.isPrimary){cancel();blocked.current=true;return;}
    if(e.button!==0)return;
    blocked.current=false;
    window.clearTimeout(rollback.current);pending.current=null;
    const buttons=e.currentTarget.querySelectorAll("button");
    const b=buttons[0].getBoundingClientRect(), next=buttons[1].getBoundingClientRect();
    if(!b.width)return;
    press.current={id:e.pointerId,x:e.clientX,y:e.clientY,at:performance.now(),first:b.x+b.width/2,step:next.x-b.x,drag:false};
    const target=Math.round(clamp((e.clientX-b.x-b.width/2)/(next.x-b.x)));
    e.currentTarget.style.setProperty("--glass-position",String(target));
    setHover(target);
    optics.current?.move();
    // Preserve native tap targeting. Capture the original button, not the nav.
    ((e.target as Element).closest("button")??e.currentTarget).setPointerCapture(e.pointerId);
  }
  function move(e:ReactPointer<HTMLElement>){
    const p=press.current;if(!p||p.id!==e.pointerId)return;
    const dx=Math.abs(e.clientX-p.x),dy=Math.abs(e.clientY-p.y);
    if(!p.drag){
      if(dy>8&&dy>=dx){cancel();return;}
      if(dx<7||dx<dy*1.25)return;
      if(performance.now()-p.at>550){cancel();return;}
      p.drag=true;blocked.current=true;nav.current?.setAttribute("data-dragging","");
    }
    const r=e.currentTarget.getBoundingClientRect();
    if(e.clientY<r.top-36||e.clientY>r.bottom+36){cancel();return;}
    const pos=clamp((e.clientX-p.first)/p.step);
    e.currentTarget.style.setProperty("--glass-position",String(pos));
    setHover(Math.round(pos));
    optics.current?.move();
  }
  function up(e:ReactPointer<HTMLElement>){
    const p=press.current;if(!p||p.id!==e.pointerId)return;
    if(!p.drag&&performance.now()-p.at>550)blocked.current=true;
    const next=Math.round(clamp((e.clientX-p.first)/p.step));
    const accepted=p.drag||!blocked.current;
    if(!accepted){reset();return;}
    press.current=null;
    nav.current?.removeAttribute("data-dragging");
    if(p.drag){
      nav.current?.style.setProperty("--glass-position",String(next));setHover(next);
    }
    const target=p.drag?next:Math.round(clamp((p.x-p.first)/p.step));
    if(target===index){
      clearPosition();
    }else{
      pending.current=target;
      // The unsaved-edit guard can decline navigation. Return to the active tab
      // only when no matching route has committed after a short grace period.
      rollback.current=window.setTimeout(clearPosition,500);
    }
    optics.current?.settle(!p.drag);
    if(p.drag&&next!==index)onSelect(tabs[next][0]);
  }
  return <nav ref={nav} className="view-tabs" aria-label="页面切换" style={{"--glass-tab-index":index} as CSSProperties}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
    onLostPointerCapture={e=>{if(press.current?.id===e.pointerId)cancel()}}
    onContextMenu={e=>{e.preventDefault();cancel()}}
    onClickCapture={e=>{if(e.detail!==0&&blocked.current){e.preventDefault();e.stopPropagation()}}}>
    <span className="nav-selection" aria-hidden="true"/>
    <canvas aria-hidden="true"/>
    <svg className="nav-optics" aria-hidden="true" focusable="false" width="0" height="0">
      <defs>
        <filter id="nav-surface" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feImage x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="surface"/>
          <feDisplacementMap in="SourceGraphic" in2="surface" xChannelSelector="R" yChannelSelector="G" scale={backdropRays.green} result="base"/>
          <feDisplacementMap in="SourceGraphic" in2="surface" xChannelSelector="R" yChannelSelector="G" scale={backdropRays.red} result="near"/>
          <feDisplacementMap in="SourceGraphic" in2="surface" xChannelSelector="R" yChannelSelector="G" scale={backdropRays.blue} result="far"/>
          {/* Recombine disjoint channels, then mix only at the curved rim.
              The central region retains the original full-colour sample. */}
          <feColorMatrix in="near" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red"/>
          <feColorMatrix in="base" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green"/>
          <feColorMatrix in="far" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue"/>
          <feBlend in="red" in2="green" mode="screen" result="rg"/>
          <feBlend in="rg" in2="blue" mode="screen" result="spectrum"/>
          <feColorMatrix in="surface" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0" result="rim"/>
          <feComposite in="spectrum" in2="rim" operator="in" result="fringe"/>
          <feComposite in="fringe" in2="base" operator="over"/>
        </filter>
      </defs>
    </svg>
    {tabs.map(([page,label],i)=><button key={page} type="button" className={page===active?"active":""}
      data-lit={(hover??index)===i?"true":undefined} aria-current={page===active?"page":undefined}
      onClick={()=>onSelect(page)}><NavIcon index={i} selected={(hover??index)===i}/><span>{label}</span></button>)}
  </nav>;
}
