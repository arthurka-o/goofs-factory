import{useEffect as dt,useRef as ft,useState as gt}from"react";var L={color:{bg:"#161616",bgDeep:"#080808",surface:"#242424",surfaceAlt:"#2e2e2e",overlay:"#3a3a3a",text:"#fafafa",textMuted:"#aeaeae",textFaint:"#808080",textInverse:"#161616",accent:"#3b5cf6",accentText:"#a2bcff",accentHover:"#c3d4fd",border:"#ffffff1a",borderMuted:"#ffffff14",borderStrong:"#ffffff33",focus:"#a2bcff",ok:"#6bd586",warn:"#f2cf76",danger:"#f17471",info:"#7698fd",track:"#ffffff14"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a",lg:"0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},lt={color:{bg:"#ffffff",bgDeep:"#fafafa",surface:"#fafafa",surfaceAlt:"#f2f2f2",overlay:"#eeeeee",text:"#161616",textMuted:"#5c5c5c",textFaint:"#808080",textInverse:"#ffffff",accent:"#3b5cf6",accentText:"#3b5cf6",accentHover:"#0b34f4",border:"#0000001a",borderMuted:"#00000014",borderStrong:"#00000033",focus:"#7698fd",ok:"#198b43",warn:"#cb9f34",danger:"#b82d35",info:"#3250df",track:"#00000014"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #0000001a, 0 1px 2px -1px #00000014, 0 2px 4px #0000000a",lg:"0 0 0 0.5px #0000001a, 0 8px 16px #00000014, 0 16px 32px #0000000a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},ct={dark:L,light:lt};function Ut(e){return ct[e]}var Ne=["color","font","space","radius","shadow","motion","z","safeArea"];function Ce(e,t=L){if(typeof e!="object"||e===null)return t;for(let o of Object.keys(e))if(!Ne.includes(o))throw new Error("unknown token group: "+o);let r={...t,color:{...t.color},font:{...t.font,size:{...t.font.size},weight:{...t.font.weight},lineHeight:{...t.font.lineHeight}},space:{...t.space},radius:{...t.radius},shadow:{...t.shadow},motion:{...t.motion},z:{...t.z},safeArea:{...t.safeArea}};for(let o of Ne){let a=e[o];if(!a)continue;let i=r[o],n=a;for(let l of Object.keys(n)){if(!(l in i))throw new Error("unknown token: "+o+"."+l);let s=n[l];if(s===void 0)continue;let c=i[l];typeof c=="object"&&c!==null&&typeof s=="object"&&s!==null&&!Array.isArray(c)?i[l]={...c,...s}:i[l]=s}}return r}function S(e){return e.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase()}var x="--gf";function de(e){let t={};for(let[r,o]of Object.entries(e.color))t[x+"-color-"+S(r)]=o;for(let[r,o]of Object.entries(e.font.size))t[x+"-font-size-"+S(r)]=o+"px";for(let[r,o]of Object.entries(e.font.weight))t[x+"-font-weight-"+S(r)]=String(o);for(let[r,o]of Object.entries(e.font.lineHeight))t[x+"-font-line-height-"+S(r)]=String(o);t[x+"-font-family"]=e.font.family,t[x+"-font-mono"]=e.font.mono;for(let[r,o]of Object.entries(e.space))t[x+"-space-"+S(r)]=o+"px";for(let[r,o]of Object.entries(e.radius))t[x+"-radius-"+S(r)]=o+"px";for(let[r,o]of Object.entries(e.shadow))t[x+"-shadow-"+S(r)]=o;for(let[r,o]of Object.entries(e.motion)){let a=r==="easing"?"easing":S(r).replace(/ms$/,"-ms");t[x+"-motion-"+a]=String(o)}for(let[r,o]of Object.entries(e.z))t[x+"-z-"+S(r)]=String(o);return t[x+"-safe-area-inset"]=e.safeArea.inset+"px",t}function h(e){return"var("+x+"-color-"+S(e)+")"}function R(e){return typeof e=="number"?e+"px":"var("+x+"-space-"+S(e)+")"}function q(e){return"var("+x+"-radius-"+S(e)+")"}function J(e){return"var("+x+"-font-size-"+S(e)+")"}function ae(e){return"var("+x+"-font-weight-"+S(e)+")"}function ne(e){return"var("+x+"-shadow-"+S(e)+")"}var Pe={neutral:"textMuted",accent:"accent",ok:"ok",warn:"warn",danger:"danger"};function Qt(e){return Pe[e]}function G(e){return"var("+x+"-color-"+S(Pe[e])+")"}function g(e,t,r){return Number.isFinite(e)?Math.min(Math.max(e,t),r):t}function Zt(e){return typeof e=="number"&&Number.isFinite(e)}function ie(e){let t=Math.trunc(e)>>>0||2654435769;return()=>{t=t+1831565813>>>0;let r=t;return r=Math.imul(r^r>>>15,r|1),r^=r+Math.imul(r^r>>>7,r|61),((r^r>>>14)>>>0)/4294967296}}function fe(e){let t=Math.max(0,Math.trunc(e)),r=Math.floor(t/6e4),o=Math.floor(t%6e4/1e3);return r+":"+String(o).padStart(2,"0")}function ge(e){return String(Math.max(0,Math.ceil(e/1e3)))}function p(e){let t={};for(let[r,o]of Object.entries(e))o!==void 0&&(t[r]=o);return t}import{jsx as z}from"react/jsx-runtime";function pt(e,t,r,o,a){if(a==="none"||a==="fill"||e<=0||t<=0)return 1;let i=e/r,n=t/o;return a==="cover"?Math.max(i,n):Math.min(i,n)}function ar({width:e=1920,height:t=1080,fit:r="contain",background:o="transparent",safeArea:a=!0,children:i}){let n=ft(null),[l,s]=gt(1);return dt(()=>{let c=n.current;if(!c)return;let f=()=>{let w=c.getBoundingClientRect();s(pt(w.width,w.height,e,t,r))};if(f(),typeof ResizeObserver>"u")return;let u=new ResizeObserver(f);return u.observe(c),()=>u.disconnect()},[e,t,r]),z("div",{className:"gf-stage-frame",ref:n,children:z("div",{className:"gf-stage","data-fit":r,"data-safe":a?"1":"0",style:p({"--gf-stage-width":e+"px","--gf-stage-height":t+"px","--gf-stage-scale":String(l),"--gf-stage-bg":o==="transparent"?"transparent":h(o)}),children:z("div",{className:"gf-stage-safe",children:i})})})}function nr({z:e=10,style:t,className:r,children:o}){let a=r?"gf-layer "+r:"gf-layer";return z("div",{className:a,style:{...t,zIndex:e},children:o})}function ir({to:e,inset:t="md",children:r}){return z("div",{className:"gf-anchor gf-anchor-"+e,style:p({"--gf-anchor-inset":R(t)}),children:r})}function sr({padding:e="none",margin:t="none",background:r,radius:o="none",border:a,shadow:i="none",width:n,height:l,children:s}){return z("div",{className:"gf-box",style:p({"--gf-box-padding":R(e),"--gf-box-margin":R(t),"--gf-box-bg":r===void 0||r==="transparent"?"transparent":h(r),"--gf-box-radius":q(o),"--gf-box-border":a===!1||a===void 0?"transparent":h(a),"--gf-box-shadow":ne(i),"--gf-box-width":typeof n=="number"?n+"px":n,"--gf-box-height":typeof l=="number"?l+"px":l}),children:s})}function lr({direction:e="column",gap:t="md",align:r="stretch",justify:o="start",wrap:a=!1,children:i}){return z("div",{className:"gf-stack","data-direction":e,"data-align":r,"data-justify":o,style:p({"--gf-stack-gap":R(t),"--gf-stack-wrap":a?"wrap":"nowrap"}),children:i})}function cr({gap:e="md",align:t="center",justify:r="start",wrap:o=!1,children:a}){return z("div",{className:"gf-stack","data-direction":"row","data-align":t,"data-justify":r,style:p({"--gf-stack-gap":R(e),"--gf-stack-wrap":o?"wrap":"nowrap"}),children:a})}function dr({columns:e,rows:t,gap:r="md",align:o="stretch",children:a}){let i=typeof e=="number"?Math.min(Math.max(Math.trunc(e),1),24):e,n=typeof t=="number"?Math.max(Math.trunc(t),1):t;return z("div",{className:"gf-grid","data-align":o,"data-rows":n===void 0?"0":"1",style:p({"--gf-grid-columns":typeof i=="number"?String(i):void 0,"--gf-grid-template":typeof i=="number"?void 0:i,"--gf-grid-rows":n===void 0?void 0:String(n),"--gf-grid-gap":R(r)}),children:a})}function fr({size:e="md",grow:t=!1}){return z("div",{className:"gf-spacer",style:p({"--gf-spacer-size":R(e),"--gf-spacer-grow":t?"1":"0"})})}function gr({orientation:e="horizontal",inset:t="none",color:r="border",thickness:o=1}){return z("div",{className:"gf-divider","data-orientation":e,style:p({"--gf-divider-inset":R(t),"--gf-divider-color":h(r),"--gf-divider-thickness":o+"px"})})}import{jsx as ue}from"react/jsx-runtime";function yr({as:e="span",size:t="lg",weight:r="regular",color:o="text",align:a="left",maxLines:i,uppercase:n=!1,shadow:l=!1,tabular:s=!1,children:c}){return ue(e,{className:"gf-text","data-uppercase":n?"1":"0","data-tabular":s?"1":"0",style:p({"--gf-text-size":J(t),"--gf-text-weight":ae(r),"--gf-text-color":h(o),"--gf-text-align":a,"--gf-text-shadow":l?"var(--gf-shadow-sm)":"none","--gf-text-lines":i===void 0?void 0:String(i)}),children:c})}var pe={dot:"M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z",check:"M3 8.5l3.2 3.2L13 5",x:"M4 4l8 8M12 4l-8 8",chevronRight:"M6 3.5L10.5 8 6 12.5",chevronDown:"M3.5 6L8 10.5 12.5 6",chevronLeft:"M10 3.5L5.5 8 10 12.5",arrowUp:"M8 12.5V3.5M4 7.5L8 3.5l4 4",arrowDown:"M8 3.5v9M4 8.5l4 4 4-4",plus:"M8 3.5v9M3.5 8h9",minus:"M3.5 8h9",star:"M8 2.5l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.8l4-.6z",heart:"M8 13S2.5 9.6 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.5 9.6 8 13 8 13z",bolt:"M9 2L4 8.5h3L7 14l5-6.5H9z",trophy:"M5 3h6v3a3 3 0 01-6 0zM5 4H3v1.5A2.5 2.5 0 005.5 8M11 4h2v1.5A2.5 2.5 0 0110.5 8M8 9v3M6 13h4",skull:"M8 2.5c3 0 5 2.1 5 4.8 0 1.6-.7 2.5-1.5 3.1v1.6h-7V10.4C4 9.8 3 8.9 3 7.3 3 4.6 5 2.5 8 2.5zM6 7.5h.01M10 7.5h.01",chat:"M3 4.5h10v6H7l-3 2v-2H3z",user:"M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3.5 13a4.5 4.5 0 019 0",mic:"M8 2.5a1.8 1.8 0 011.8 1.8v3.4a1.8 1.8 0 11-3.6 0V4.3A1.8 1.8 0 018 2.5zM4.5 7.8a3.5 3.5 0 007 0M8 11.3v2.2",music:"M6 12V4l6-1.5V11M6 12a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zM12 11a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z",clock:"M8 3a5 5 0 100 10A5 5 0 008 3zM8 5.5V8l2 1.5",play:"M5.5 3.5l7 4.5-7 4.5z",pause:"M6 3.5v9M10 3.5v9",stop:"M4.5 4.5h7v7h-7z",volume:"M4 6h2.5L9 3.5v9L6.5 10H4zM11 6.2a2.6 2.6 0 010 3.6",camera:"M3 5.5h3l1-1.5h2l1 1.5h3v7H3zM8 9a1.8 1.8 0 100-3.6A1.8 1.8 0 008 9z",warn:"M8 2.5l6 10.5H2zM8 6.5v3.5M8 11.8h.01",info:"M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 7v3.5M8 5h.01",settings:"M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",target:"M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",flame:"M8 2.5s3 2.2 3 5a3 3 0 11-6 0c0-1.2.6-2 1-2.6 0 1 .6 1.6 1.2 1.6.8 0 1.2-.7 1.2-1.8 0-.7-.4-1.4-.4-2.2z"};function xr({name:e,size:t=16,color:r="text",strokeWidth:o=1}){let a=pe[e]??pe.dot;return ue("svg",{className:"gf-icon",width:t,height:t,viewBox:"0 0 16 16",fill:"none","aria-hidden":"true",focusable:"false",style:{stroke:h(r)},children:ue("path",{d:a,strokeWidth:o,strokeLinecap:"round",strokeLinejoin:"round"})})}var br=Object.keys(pe);import{memo as vt}from"react";import{useEffect as Ve,useMemo as _e,useState as Be}from"react";import{createContext as ht,useCallback as Oe,useContext as yt,useSyncExternalStore as xt}from"react";var ut={width:1920,height:1080,dpr:1};function ze(){return{state:null,hasState:!1,controls:{},viewport:ut,theme:void 0,rev:0}}function Re(e){if(!(!e||typeof e!="object"||Array.isArray(e)))try{return Ce(e,L)}catch{return}}var he=class{mode="host";port=null;listeners=new Set;messageHandlers=new Set;pending=new Map;snapshot=ze();capabilityList=[];disposed=!1;get capabilities(){return this.capabilityList}getSnapshot(){return this.snapshot}setState(t,r){this.snapshot={...this.snapshot,state:t,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1},this.emit()}subscribe(t){return this.listeners.add(t),()=>{this.listeners.delete(t)}}onMessage(t){return this.messageHandlers.add(t),()=>{this.messageHandlers.delete(t)}}send(t){this.port?.postMessage(t)}request(t,r){let o="requestId"in t?t.requestId:void 0;return o===void 0?(this.send(t),Promise.resolve(null)):new Promise(a=>{let i=setTimeout(()=>{this.pending.delete(o),a(null)},r);this.pending.set(o,{resolve:a,timer:i}),this.send(t)})}dispose(){this.disposed=!0;for(let t of this.pending.values())clearTimeout(t.timer),t.resolve(null);this.pending.clear(),this.listeners.clear(),this.messageHandlers.clear(),this.port?.close(),this.port=null}adopt(t,r,o,a){this.port=t,this.capabilityList=r,t.onmessage=n=>{this.handle(n.data)},t.start();let i=Re(o);this.snapshot={...this.snapshot,theme:i??this.snapshot.theme,viewport:a??this.snapshot.viewport},this.emit()}handle(t){if(!t||typeof t!="object")return;for(let o of this.messageHandlers)o(t);let r=t;if(typeof r.requestId=="number"){let o=this.pending.get(r.requestId);o&&(clearTimeout(o.timer),this.pending.delete(r.requestId),o.resolve(t))}t.tag==="state"?this.snapshot={...this.snapshot,state:t.state,hasState:!0,controls:t.controls??this.snapshot.controls,theme:Re(t.theme)??this.snapshot.theme,rev:t.rev}:t.tag==="controls"?this.snapshot={...this.snapshot,controls:t.controls,rev:t.rev}:t.tag==="resize"&&(this.snapshot={...this.snapshot,viewport:{width:t.width,height:t.height,dpr:t.dpr}}),this.emit()}emit(){if(!this.disposed)for(let t of this.listeners)t()}},ye=class{mode="standalone";capabilities=[];listeners=new Set;messageHandlers=new Set;snapshot=ze();getSnapshot(){return this.snapshot}setState(t,r){this.snapshot={...this.snapshot,state:t,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1};for(let o of this.listeners)o()}subscribe(t){return this.listeners.add(t),()=>{this.listeners.delete(t)}}onMessage(t){return this.messageHandlers.add(t),()=>{this.messageHandlers.delete(t)}}send(t){let r="requestId"in t?t.requestId:void 0;if(r!==void 0){if(t.tag==="audio"){this.emit({tag:"audio",op:t.op,requestId:r,cue:t.cue,result:{ok:!1,code:"unsupported"}});return}t.tag==="asset.request"&&this.emit({tag:"asset.data",requestId:r,assetId:t.assetId,error:"not_available"})}}request(t,r){return new Promise(o=>{setTimeout(()=>o(null),Math.min(r,0))})}dispose(){this.listeners.clear()}emit(t){for(let r of this.messageHandlers)r(t);for(let r of this.listeners)r()}},me=null;function se(){return me||(me=new ye),me}function mt(){let e=globalThis.__GOOF_BOOT__;return!e||typeof e!="object"?null:e}function Ee(e){let t=mt();return!t||!t.nonce?Promise.reject(new Error("missing boot nonce")):new Promise((r,o)=>{let a=new he,i=!1,n=setTimeout(()=>{i||(i=!0,window.removeEventListener("message",l),o(new Error("host handshake timed out")))},e),l=s=>{if(i||s.source!==window.parent)return;let c=s.data;if(!c||c.tag!=="hello"||c.protocol!==1||c.nonce!==t.nonce)return;let f=s.ports[0];if(!f)return;i=!0,clearTimeout(n),window.removeEventListener("message",l);let u=s.data;a.adopt(f,u.capabilities??[],u.theme,u.viewport),r(a)};window.addEventListener("message",l)})}import{jsx as bt}from"react/jsx-runtime";var Ae=ht(null);function Ie({bridge:e,children:t}){return bt(Ae.Provider,{value:{bridge:e,snapshot:e.getSnapshot()},children:t})}function E(){let t=yt(Ae)?.bridge??se(),r=Oe(i=>t.subscribe(i),[t]),o=Oe(()=>t.getSnapshot(),[t]),a=xt(r,o,o);return{bridge:t,snapshot:a}}function Er(){let{snapshot:e}=E();return e.state}function Or(){let{snapshot:e}=E();return e.viewport}function He(){let{snapshot:e}=E();return e.theme??L}var Le=0;function je(){return Le+=1,Le}function xe(e){let{bridge:t}=E(),[r,o]=Be({status:"idle"});return Ve(()=>{if(!e){o({status:"idle"});return}let a=!1,i;o({status:"loading"});let n=je();return t.request({tag:"asset.request",requestId:n,assetId:e},1e4).then(l=>{if(a)return;if(!l||l.tag!=="asset.data"){o({status:"error",error:"timeout"});return}if(!l.bytes){o({status:"error",error:l.error??"not_found"});return}let s=new Blob([l.bytes],{type:l.mime??"application/octet-stream"});i=URL.createObjectURL(s),o({status:"ready",url:i})}),()=>{a=!0,i&&URL.revokeObjectURL(i)}},[t,e]),r}function De(){let{bridge:e}=E();return _e(()=>{let t=async(r,o,a)=>{let i=je(),n=await e.request({tag:"audio",op:r,requestId:i,cue:o,volume:a?.volume,loop:a?.loop,fadeMs:a?.fadeMs},1e4);return!n||n.tag!=="audio"?{ok:!1,code:"unsupported"}:{ok:n.result?.ok??!1,code:n.result?.code}};return{play:(r,o)=>t("play",r,o),stop:r=>t("stop",r??"").then(()=>{}),setVolume:(r,o)=>t("volume",r,{volume:o}).then(()=>{})}},[e])}function Ar(e){let{bridge:t}=E(),[r,o]=Be(void 0);return Ve(()=>t.onMessage(i=>{i.tag==="scene.summary"&&i.sceneId===e&&o(i.summary)}),[t,e]),_e(()=>{if(!r)return{status:"unavailable",tier:null,backend:null};let a=r.contextLosses>r.recoveries,i=r.backend==="canvas2d"||r.qualityTier==="potato";return{status:a?"context-lost":i?"degraded":"ready",tier:r.qualityTier,backend:r.backend,summary:r}},[r])}import{jsx as m,jsxs as V}from"react/jsx-runtime";function Hr({padding:e="lg",radius:t="md",background:r="surface",border:o="border",shadow:a="sm",accentBar:i=!1,children:n}){return m("div",{className:"gf-card",style:p({"--gf-card-padding":R(e),"--gf-card-radius":q(t),"--gf-card-bg":h(r),"--gf-card-border":o===!1?"transparent":h(o),"--gf-card-shadow":ne(a),"--gf-card-accent":i===!1?"transparent":h(i)}),children:n})}function jr({tone:e="neutral",size:t="sm",children:r}){return m("span",{className:"gf-badge","data-size":t,style:p({"--gf-badge-tone":G(e)}),children:r})}function Dr({asset:e,alt:t="",fit:r="contain",width:o,height:a,radius:i="none",children:n}){let{status:l,url:s}=xe(e),c=l==="ready"&&s;return V("div",{className:"gf-image","data-fit":r,"data-status":l,style:p({"--gf-image-radius":q(i),"--gf-image-width":typeof o=="number"?o+"px":o,"--gf-image-height":typeof a=="number"?a+"px":a}),children:[c?m("img",{className:"gf-image-img",src:s,alt:t}):m("div",{className:"gf-image-placeholder","aria-label":t||void 0}),n]})}function Fr({asset:e,name:t,size:r=96,speaking:o=!1,ringColor:a="accent",fallbackColor:i="surface",children:n}){let{status:l,url:s}=xe(e??""),c=(t??"").trim().slice(0,1).toUpperCase();return V("div",{className:"gf-avatar","data-speaking":o?"1":"0",style:p({"--gf-avatar-size":r+"px","--gf-avatar-ring":h(a),"--gf-avatar-fallback":h(i)}),children:[l==="ready"&&s?m("img",{className:"gf-avatar-img",src:s,alt:t??""}):m("span",{className:"gf-avatar-initial",children:c}),n]})}var wt=vt(function({id:t,author:r,body:o,badge:a,at:i,tone:n,dense:l}){return V("li",{className:"gf-chat-row","data-dense":l?"1":"0",style:p({"--gf-chat-tone":n?G(n):void 0}),children:[a?m("span",{className:"gf-chat-badge",children:a}):null,m("span",{className:"gf-chat-author",children:r}),m("span",{className:"gf-chat-body",children:o}),i===void 0?null:m("span",{className:"gf-chat-at",children:new Date(i).toISOString().slice(11,16)}),m("span",{className:"gf-chat-id",hidden:!0,children:t})]})});function qr({messages:e,max:t=8,dense:r=!1,empty:o,children:a}){let i=e.slice(Math.max(0,e.length-t));return i.length===0?m("div",{className:"gf-chat-empty",children:o??null}):V("ul",{className:"gf-chat-list",children:[i.map(n=>m(wt,{id:n.id,author:n.author,body:n.body,badge:n.badge,at:n.at,tone:n.tone,dense:r},n.id)),a]})}function Gr({items:e,dense:t=!1,empty:r,maxItems:o=100,children:a}){let i=e.slice(0,Math.max(0,o));return i.length===0?m("div",{className:"gf-list-empty",children:r??null}):V("ul",{className:"gf-list","data-dense":t?"1":"0",children:[i.map(n=>V("li",{className:"gf-list-row",style:p({"--gf-list-tone":n.tone?G(n.tone):void 0}),children:[n.leading?m("span",{className:"gf-list-leading",children:n.leading}):null,V("span",{className:"gf-list-text",children:[m("span",{className:"gf-list-title",children:n.title}),n.subtitle?m("span",{className:"gf-list-subtitle",children:n.subtitle}):null]}),n.trailing?m("span",{className:"gf-list-trailing",children:n.trailing}):null]},n.key)),a]})}function $r({columns:e,rows:t,empty:r,maxRows:o=50,children:a}){let i=e.slice(0,16),n=t.slice(0,Math.max(0,Math.min(o,200)));return n.length===0?m("div",{className:"gf-table-empty",children:r??null}):V("div",{className:"gf-table-wrap",children:[V("table",{className:"gf-table",children:[m("thead",{children:m("tr",{children:i.map(l=>m("th",{"data-align":l.align??"left",style:p({"--gf-table-column-width":typeof l.width=="number"?l.width+"px":l.width}),children:l.header},l.key))})}),m("tbody",{children:n.map(l=>m("tr",{children:i.map(s=>m("td",{"data-align":s.align??"left",children:l.cells[s.key]??null},s.key))},l.key))})]}),a]})}import{useMemo as Fe}from"react";import{jsx as b,jsxs as O}from"react/jsx-runtime";function Yr({label:e,value:t,delta:r,suffix:o,tone:a="neutral",size:i="xl",children:n}){return O("div",{className:"gf-stat",style:p({"--gf-stat-tone":G(a),"--gf-stat-size":J(i)}),children:[O("span",{className:"gf-stat-value",children:[t,o?b("span",{className:"gf-stat-suffix",children:o}):null]}),r===void 0?null:O("span",{className:"gf-stat-delta","data-direction":r>=0?"up":"down",children:[r>=0?"+":"",r]}),b("span",{className:"gf-stat-label",children:e}),n]})}function Qr({value:e,max:t=100,min:r=0,tone:o="accent",showValue:a=!1,label:i,animated:n=!0,size:l=8}){let s=t>r?t:r+1,c=g(Number.isFinite(e)?e:r,r,s),f=(c-r)/(s-r)*100;return O("div",{className:"gf-progress-wrap",children:[i===void 0?null:b("span",{className:"gf-progress-label",children:i}),b("div",{className:"gf-progress","data-animated":n?"1":"0",style:p({"--gf-progress-tone":G(o),"--gf-progress-size":l+"px","--gf-progress-value":f+"%"}),role:"progressbar","aria-valuenow":c,"aria-valuemin":r,"aria-valuemax":s,children:b("div",{className:"gf-progress-fill"})}),a?b("span",{className:"gf-progress-value",children:Math.round(c)}):null]})}function Zr({data:e,max:t,height:r=120,showAxis:o=!1,children:a}){let i=t??e.reduce((l,s)=>Math.max(l,s.value),0),n=i>0?i:1;return O("div",{className:"gf-barchart",style:p({"--gf-barchart-height":r+"px"}),children:[b("div",{className:"gf-barchart-bars",children:e.map(l=>b("div",{className:"gf-barchart-item",children:b("div",{className:"gf-barchart-bar",style:p({"--gf-barchart-bar-height":g(l.value/n*100,0,100)+"%","--gf-barchart-bar-color":l.color?h(l.color):"var(--gf-color-accent)"})})},l.key))}),o?b("div",{className:"gf-barchart-axis",children:e.map(l=>b("span",{className:"gf-barchart-tick",children:l.label},l.key))}):null,a]})}function eo({values:e,width:t=120,height:r=28,stroke:o="accent",fill:a=!1,min:i,max:n,children:l}){let s=e.slice(0,256),c=Fe(()=>{let w=i??(s.length?Math.min(...s):0),y=n??(s.length?Math.max(...s):1);return{lowest:w,highest:y>w?y:w+1}},[s,i,n]),f=Fe(()=>{if(s.length===0)return"";let w=s.length>1?t/(s.length-1):0;return s.map((y,T)=>{let K=T*w,j=r-(y-c.lowest)/(c.highest-c.lowest)*r;return(T===0?"M":"L")+K.toFixed(2)+" "+j.toFixed(2)}).join(" ")},[s,t,r,c]),u=f?f+" L"+t+" "+r+" L0 "+r+" Z":"";return O("svg",{className:"gf-sparkline",width:t,height:r,viewBox:"0 0 "+t+" "+r,role:"img",children:[a?b("path",{d:u,fill:h(o),fillOpacity:.16,stroke:"none"}):null,b("path",{d:f,fill:"none",stroke:h(o),strokeWidth:1.5,strokeLinecap:"round"}),l]})}function to({remainingMs:e,totalMs:t,label:r,urgentBelowMs:o=1e4,format:a="clock",paused:i=!1}){let n=Math.max(0,Math.round(e)),l=!i&&n<=o,s=a==="seconds"?ge(n):fe(n);return O("div",{className:"gf-timer","data-urgent":l?"1":"0","data-paused":i?"1":"0",children:[r===void 0?null:b("span",{className:"gf-timer-label",children:r}),b("span",{className:"gf-timer-value",children:s}),t===void 0?null:O("span",{className:"gf-timer-total",children:["/ ",a==="seconds"?ge(t):fe(t)]})]})}function ro({label:e,value:t,align:r="left",children:o}){return O("div",{className:"gf-keyvalue","data-align":r,children:[b("span",{className:"gf-keyvalue-label",children:e}),b("span",{className:"gf-keyvalue-value",children:t}),o]})}function oo({rows:e,maxRows:t=10,highlightFirst:r=!0,children:o}){let a=e.slice(0,Math.max(0,t));return O("ol",{className:"gf-scoreboard",children:[a.map((i,n)=>O("li",{className:"gf-scoreboard-row","data-highlight":r&&n===0?"1":"0",children:[b("span",{className:"gf-scoreboard-place",children:i.place??n+1}),b("span",{className:"gf-scoreboard-name",children:i.name}),b("span",{className:"gf-scoreboard-score",children:i.score})]},i.key)),o]})}import{useEffect as Ge,useMemo as Tt,useRef as $e,useState as Nt}from"react";function kt(e){return e>=97&&e<=122||e>=48&&e<=57||e===95||e===45}function St(e){if(typeof e!="string"||e.length<1||e.length>64)return!1;for(let t=0;t<e.length;t+=1)if(!kt(e.charCodeAt(t)))return!1;return!0}function te(e,t){return typeof e=="number"&&Number.isFinite(e)&&Math.abs(e)<=t}function Mt(e){if(typeof e!="object"||e===null)return!1;let t=e;return te(t.x,1e5)&&te(t.y,1e5)&&te(t.width,1e5)&&te(t.height,1e5)}function qe(e){if(typeof e!="object"||e===null)return!1;let t=e;return t.tag!=="scene.mount"||!St(t.sceneId)||!Mt(t.rect)||!te(t.z,1024)||t.fit!=="contain"&&t.fit!=="cover"&&t.fit!=="stretch"?!1:typeof t.visible=="boolean"}import{jsx as be,jsxs as We}from"react/jsx-runtime";var Ct="gf:scene-mount";function Pt(e){qe(e)&&(typeof window>"u"||(window.parent&&window.parent!==window&&window.parent.postMessage(e,"*"),window.dispatchEvent(new CustomEvent(Ct,{detail:e}))))}function fo({sceneId:e,fit:t="contain",z:r=0,visible:o=!0,pointerEvents:a=!1,children:i}){let n=$e(null),[l,s]=Nt(null),c=$e("");return Ge(()=>{let f=n.current;if(!f)return;let u=()=>{let y=f.getBoundingClientRect();s({x:y.left,y:y.top,width:y.width,height:y.height})};if(u(),typeof ResizeObserver>"u")return;let w=new ResizeObserver(u);return w.observe(f),window.addEventListener("scroll",u,!0),()=>{w.disconnect(),window.removeEventListener("scroll",u,!0)}},[e]),Ge(()=>{if(!l)return;let f=[l.x,l.y,l.width,l.height].join(",");f!==c.current&&(c.current=f,Pt({tag:"scene.mount",sceneId:e,rect:l,z:r,fit:t,visible:o}))},[l,e,r,t,o]),be("div",{className:"gf-scene-canvas",ref:n,"data-fit":t,"data-visible":o?"1":"0",style:p({"--gf-scene-z":String(r),"--gf-scene-pointer":a?"auto":"none"}),children:i})}function go({sceneId:e,count:t=0,atlas:r,blend:o="normal",children:a}){return We("div",{className:"gf-sprite-layer","data-blend":o,style:p({"--gf-sprite-count":String(t),"--gf-sprite-atlas":r??""}),"aria-hidden":"true",children:[be("span",{className:"gf-sprite-scene-id",hidden:!0,children:e}),a]})}var Ke=["#3b5cf6","#6bd586","#f2cf76","#f17471","#a2bcff","#7698fd"];function po({preset:e="confetti",count:t=500,seed:r=1,intensity:o=1,children:a}){let i=Tt(()=>{let n=ie(r),l=Math.round(g(t,0,1e3)*g(o,0,4)),s=[];for(let c=0;c<l;c+=1)s.push({left:n()*100,delay:n()*4,duration:2.5+n()*3.5,size:4+n()*6,drift:(n()-.5)*240,color:Ke[Math.floor(n()*Ke.length)]??"#3b5cf6"});return s},[t,r,o]);return We("div",{className:"gf-confetti","data-preset":e,"aria-hidden":"true",children:[i.map((n,l)=>be("span",{className:"gf-particle",style:p({"--gf-particle-left":n.left+"%","--gf-particle-delay":n.delay+"s","--gf-particle-duration":n.duration+"s","--gf-particle-size":n.size+"px","--gf-particle-drift":n.drift+"px","--gf-particle-color":n.color})},l)),a]})}import{useEffect as Rt,useState as Xe}from"react";import{jsx as le,jsxs as Ue}from"react/jsx-runtime";var zt="webcam";function wo({cue:e,volume:t=1,loop:r=!1,autoplay:o=!1,fadeMs:a=0,onEnd:i,children:n}){let l=De(),[s,c]=Xe(!1),[f,u]=Xe(void 0);return Rt(()=>{if(!o)return;let y=!1;return l.play(e,{volume:t,loop:r,fadeMs:a}).then(T=>{y||(c(T.ok),u(T.ok?void 0:T.code),T.ok&&i?.())}),()=>{y=!0}},[o,l,e,t,r,a,i]),Ue("div",{className:"gf-audio","data-playing":s?"1":"0","data-error":f,children:[le("button",{className:"gf-audio-button",type:"button",onClick:()=>{if(s){l.stop(e),c(!1);return}l.play(e,{volume:t,loop:r,fadeMs:a}).then(y=>{c(y.ok),u(y.ok?void 0:y.code),y.ok&&i?.()})},"aria-label":s?"stop":"play",children:s?"\u25A0":"\u25B6"}),le("span",{className:"gf-audio-cue",children:e}),n]})}function ko({source:e,width:t=320,height:r=180,radius:o="md",border:a="border",mirror:i=!1,placeholder:n,children:l}){let{bridge:s}=E(),c=s.capabilities.includes(zt),f=c&&!!e;return Ue("div",{className:"gf-webcam","data-live":f?"1":"0","data-empty":!f&&n==null?"1":"0","data-mirror":i?"1":"0",style:p({"--gf-webcam-width":t+"px","--gf-webcam-height":r+"px","--gf-webcam-radius":q(o),"--gf-webcam-border":a===!1?"transparent":h(a)}),children:[c&&e?le("video",{className:"gf-webcam-video",src:e,width:t,height:r,muted:!0,playsInline:!0,autoPlay:!0}):le("div",{className:"gf-webcam-placeholder",children:n??null}),l]})}var $=[{name:"Stage",category:"layout",props:["width","height","fit","background","safeArea","children"],description:"Root scaling box for the stream canvas."},{name:"Layer",category:"layout",props:["z","style","className","children"],description:"Absolute full-bleed stacking layer."},{name:"Anchor",category:"layout",props:["to","inset","children"],description:"Positions children against one stage edge."},{name:"Box",category:"layout",props:["padding","margin","background","radius","border","shadow","width","height","children"],description:"Generic box primitive."},{name:"Stack",category:"layout",props:["direction","gap","align","justify","wrap","children"],description:"Flex layout."},{name:"Row",category:"layout",props:["gap","align","justify","wrap","children"],description:"Row-oriented stack."},{name:"Grid",category:"layout",props:["columns","rows","gap","align","children"],description:"Grid layout."},{name:"Spacer",category:"layout",props:["size","grow"],description:"Flexible gap."},{name:"Divider",category:"layout",props:["orientation","inset","color","thickness"],description:"Hairline separator."},{name:"Text",category:"typography",props:["as","size","weight","color","align","maxLines","uppercase","shadow","tabular","children"],description:"Text run."},{name:"Icon",category:"typography",props:["name","size","color","strokeWidth"],description:"16x16 line glyph."},{name:"Card",category:"content",props:["padding","radius","background","border","shadow","accentBar","children"],description:"Raised surface."},{name:"Badge",category:"content",props:["tone","size","children"],description:"Small tag."},{name:"Image",category:"content",props:["asset","alt","fit","width","height","radius","children"],description:"Manifest asset image."},{name:"Avatar",category:"content",props:["asset","name","size","speaking","ringColor","fallbackColor","children"],description:"Circular identity."},{name:"Stat",category:"data",props:["label","value","delta","suffix","tone","size","children"],description:"Number with a label."},{name:"ProgressBar",category:"data",props:["value","max","min","tone","showValue","label","animated","size"],description:"Bounded progress track."},{name:"BarChart",category:"data",props:["data","max","height","showAxis","children"],description:"DOM bar chart."},{name:"Sparkline",category:"data",props:["values","width","height","stroke","fill","min","max","children"],description:"Compact trend line."},{name:"Timer",category:"data",props:["remainingMs","totalMs","label","urgentBelowMs","format","paused"],description:"Logic-time countdown."},{name:"Scoreboard",category:"data",props:["rows","maxRows","highlightFirst","children"],description:"Ranked list."},{name:"KeyValue",category:"data",props:["label","value","align","children"],description:"Label and value pair."},{name:"ChatList",category:"content",props:["messages","max","dense","empty","children"],description:"Chat tail."},{name:"List",category:"content",props:["items","dense","empty","maxItems","children"],description:"Vertical list of rows."},{name:"Table",category:"content",props:["columns","rows","empty","maxRows","children"],description:"Tabular rows."},{name:"SceneCanvas",category:"scene",props:["sceneId","fit","z","visible","pointerEvents","children"],description:"Placeholder rect for the privileged scene canvas."},{name:"SpriteLayer",category:"scene",props:["sceneId","count","atlas","blend","children"],description:"Declarative sprite batch hint."},{name:"Confetti",category:"scene",props:["preset","count","seed","intensity","children"],description:"Pure visual recipe."},{name:"AudioPlayer",category:"media",props:["cue","volume","loop","autoplay","fadeMs","onEnd","children"],description:"Proxy to the host audio engine."},{name:"WebcamFrame",category:"media",props:["source","width","height","radius","border","mirror","placeholder","children"],description:"Camera feed behind a capability grant."},{name:"Drawing",category:"content",props:["width","height","viewBox","style","children"],description:"SVG canvas for Shape and ArtText; coordinates default to pixels."},{name:"Shape",category:"content",props:["kind","x","y","rotate","opacity","fill","stroke","strokeWidth","shadow","width","height","radius","r","rx","ry","points","innerR","start","sweep","d"],description:"Inside Drawing: x/y set local origin (center for radial shapes). Arc degrees clockwise from top."},{name:"ArtText",category:"typography",props:["x","y","rotate","opacity","fill","stroke","strokeWidth","shadow","size","weight","mono","italic","spacing","anchor","path","children"],description:"Inside Drawing: baseline text with outer stroke and optional SVG path."},{name:"Motion",category:"layout",props:["show","trigger","frames","exit","shake","durationMs","delayMs","staggerMs","index","easing","loop","children"],description:"Animate children on mount or trigger change. Sequence frames {x,y,scale,rotate,opacity}; easing spring/out/inOut/linear, shake in px, delayMs + index * staggerMs. Keep mounted for show=false exit."},{name:"Particles",category:"content",props:["trigger","seed","count","durationMs","x","y","angle","spread","speed","gravity","bounce","attract","size","colors","shape","trail"],description:"Local particle burst. Change trigger to replay; false stops. Fractional x/y, clockwise degrees from right, pixel/second physics."}],Je=$.map(e=>e.name);function Et(e){return $.find(t=>t.name===e)}function Ot(e){return $.filter(t=>t.category===e)}var Ro=Object.freeze(Object.fromEntries($.map(e=>[e.name,Object.freeze([...e.props])]))),zo=["layout","typography","content","data","scene","media"];var Ye=`/* Goofs Factory overlay base stylesheet.
   Canonical source: src/css/base.ts. Generated copy: src/css/base.css. */
:root {
  --gf-color-bg: #161616;
  --gf-color-bg-deep: #080808;
  --gf-color-surface: #242424;
  --gf-color-surface-alt: #2e2e2e;
  --gf-color-overlay: #3a3a3a;
  --gf-color-text: #fafafa;
  --gf-color-text-muted: #aeaeae;
  --gf-color-text-faint: #808080;
  --gf-color-text-inverse: #161616;
  --gf-color-accent: #3b5cf6;
  --gf-color-accent-text: #a2bcff;
  --gf-color-accent-hover: #c3d4fd;
  --gf-color-border: #ffffff1a;
  --gf-color-border-muted: #ffffff14;
  --gf-color-border-strong: #ffffff33;
  --gf-color-focus: #a2bcff;
  --gf-color-ok: #6bd586;
  --gf-color-warn: #f2cf76;
  --gf-color-danger: #f17471;
  --gf-color-info: #7698fd;
  --gf-color-track: #ffffff14;
  --gf-font-family: "InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif;
  --gf-font-mono: "OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace;
  --gf-font-size-xs: 13px;
  --gf-font-size-sm: 16px;
  --gf-font-size-md: 20px;
  --gf-font-size-lg: 28px;
  --gf-font-size-xl: 40px;
  --gf-font-size-xxl: 64px;
  --gf-font-size-xxxl: 96px;
  --gf-font-size-display: 144px;
  --gf-font-weight-regular: 440;
  --gf-font-weight-medium: 530;
  --gf-font-weight-bold: 670;
  --gf-font-line-height-tight: 1.05;
  --gf-font-line-height-normal: 1.3;
  --gf-font-line-height-relaxed: 1.5;
  --gf-space-none: 0px;
  --gf-space-xxs: 2px;
  --gf-space-xs: 4px;
  --gf-space-sm: 8px;
  --gf-space-md: 12px;
  --gf-space-lg: 16px;
  --gf-space-xl: 24px;
  --gf-space-xxl: 32px;
  --gf-space-xxxl: 64px;
  --gf-radius-none: 0px;
  --gf-radius-xs: 2px;
  --gf-radius-sm: 4px;
  --gf-radius-md: 6px;
  --gf-radius-lg: 8px;
  --gf-radius-xl: 10px;
  --gf-radius-pill: 999px;
  --gf-shadow-none: none;
  --gf-shadow-sm: 0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a;
  --gf-shadow-lg: 0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a;
  --gf-motion-instant-ms: 0;
  --gf-motion-fast-ms: 120;
  --gf-motion-standard-ms: 200;
  --gf-motion-slow-ms: 300;
  --gf-motion-easing: cubic-bezier(0.22, 1, 0.36, 1);
  --gf-z-scene: 0;
  --gf-z-content: 10;
  --gf-z-overlay: 20;
  --gf-z-veil: 30;
  --gf-z-debug: 40;
  --gf-safe-area-inset: 48px;
}

:root[data-gf-theme="light"] {
  --gf-color-bg: #ffffff;
  --gf-color-bg-deep: #fafafa;
  --gf-color-surface: #fafafa;
  --gf-color-surface-alt: #f2f2f2;
  --gf-color-overlay: #eeeeee;
  --gf-color-text: #161616;
  --gf-color-text-muted: #5c5c5c;
  --gf-color-text-faint: #808080;
  --gf-color-text-inverse: #ffffff;
  --gf-color-accent: #3b5cf6;
  --gf-color-accent-text: #3b5cf6;
  --gf-color-accent-hover: #0b34f4;
  --gf-color-border: #0000001a;
  --gf-color-border-muted: #00000014;
  --gf-color-border-strong: #00000033;
  --gf-color-focus: #7698fd;
  --gf-color-ok: #198b43;
  --gf-color-warn: #cb9f34;
  --gf-color-danger: #b82d35;
  --gf-color-info: #3250df;
  --gf-color-track: #00000014;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  background: transparent;
}

body {
  font-family: var(--gf-font-family);
  color: var(--gf-color-text);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

button {
  font: inherit;
  color: inherit;
}

/* layout */
.gf-stage-frame {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.gf-stage {
  position: absolute;
  top: 0;
  left: 0;
  width: var(--gf-stage-width, 1920px);
  height: var(--gf-stage-height, 1080px);
  transform: scale(var(--gf-stage-scale, 1));
  transform-origin: top left;
  background: var(--gf-stage-bg, transparent);
}

.gf-stage[data-fit="fill"] {
  width: 100%;
  height: 100%;
  transform: none;
}

.gf-stage-safe {
  position: absolute;
  inset: 0;
}

.gf-stage[data-safe="1"] .gf-stage-safe {
  padding: var(--gf-safe-area-inset);
}

.gf-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.gf-anchor {
  position: absolute;
  display: flex;
  max-width: 100%;
}

.gf-anchor-top-left {
  top: var(--gf-anchor-inset);
  left: var(--gf-anchor-inset);
}

.gf-anchor-top {
  top: var(--gf-anchor-inset);
  left: 50%;
  transform: translateX(-50%);
}

.gf-anchor-top-right {
  top: var(--gf-anchor-inset);
  right: var(--gf-anchor-inset);
}

.gf-anchor-left {
  left: var(--gf-anchor-inset);
  top: 50%;
  transform: translateY(-50%);
}

.gf-anchor-center {
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}

.gf-anchor-right {
  right: var(--gf-anchor-inset);
  top: 50%;
  transform: translateY(-50%);
}

.gf-anchor-bottom-left {
  bottom: var(--gf-anchor-inset);
  left: var(--gf-anchor-inset);
}

.gf-anchor-bottom {
  bottom: var(--gf-anchor-inset);
  left: 50%;
  transform: translateX(-50%);
}

.gf-anchor-bottom-right {
  bottom: var(--gf-anchor-inset);
  right: var(--gf-anchor-inset);
}

.gf-box {
  padding: var(--gf-box-padding, 0px);
  margin: var(--gf-box-margin, 0px);
  background: var(--gf-box-bg, transparent);
  border-radius: var(--gf-box-radius, 0px);
  border: 0.5px solid var(--gf-box-border, transparent);
  box-shadow: var(--gf-box-shadow, none);
  width: var(--gf-box-width, auto);
  height: var(--gf-box-height, auto);
}

.gf-stack {
  display: flex;
  flex-direction: column;
  gap: var(--gf-stack-gap, 12px);
  flex-wrap: var(--gf-stack-wrap, nowrap);
}

.gf-stack[data-direction="row"] {
  flex-direction: row;
}

.gf-stack[data-align="start"] {
  align-items: flex-start;
}

.gf-stack[data-align="center"] {
  align-items: center;
}

.gf-stack[data-align="end"] {
  align-items: flex-end;
}

.gf-stack[data-align="stretch"] {
  align-items: stretch;
}

.gf-stack[data-justify="start"] {
  justify-content: flex-start;
}

.gf-stack[data-justify="center"] {
  justify-content: center;
}

.gf-stack[data-justify="end"] {
  justify-content: flex-end;
}

.gf-stack[data-justify="between"] {
  justify-content: space-between;
}

.gf-stack[data-justify="around"] {
  justify-content: space-around;
}

.gf-grid {
  display: grid;
  grid-template-columns: var(--gf-grid-template, repeat(var(--gf-grid-columns, 1), 1fr));
  gap: var(--gf-grid-gap, 12px);
}

.gf-grid[data-rows="1"] {
  grid-template-rows: repeat(var(--gf-grid-rows), auto);
}

.gf-grid[data-align="start"] {
  align-items: start;
}

.gf-grid[data-align="center"] {
  align-items: center;
}

.gf-grid[data-align="stretch"] {
  align-items: stretch;
}

.gf-spacer {
  flex: var(--gf-spacer-grow, 0) 1 auto;
  min-width: var(--gf-spacer-size, 12px);
  min-height: var(--gf-spacer-size, 12px);
}

.gf-divider {
  background: var(--gf-divider-color, var(--gf-color-border));
  flex: none;
}

.gf-divider[data-orientation="horizontal"] {
  width: 100%;
  height: var(--gf-divider-thickness, 1px);
  margin: var(--gf-divider-inset, 0px) 0;
}

.gf-divider[data-orientation="vertical"] {
  height: 100%;
  width: var(--gf-divider-thickness, 1px);
  margin: 0 var(--gf-divider-inset, 0px);
}

/* typography */
.gf-text {
  margin: 0;
  font-family: var(--gf-font-family);
  font-size: var(--gf-text-size, 28px);
  font-weight: var(--gf-text-weight, 440);
  color: var(--gf-text-color, var(--gf-color-text));
  text-align: var(--gf-text-align, left);
  line-height: var(--gf-font-line-height-normal);
  text-shadow: var(--gf-text-shadow, none);
}

.gf-text[data-uppercase="1"] {
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.gf-text[data-tabular="1"] {
  font-variant-numeric: tabular-nums;
}

.gf-text[style*="--gf-text-lines"] {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.gf-icon {
  display: block;
  flex: none;
}

/* content */
.gf-card {
  position: relative;
  padding: var(--gf-card-padding, 16px);
  background: var(--gf-card-bg, var(--gf-color-surface));
  border-radius: var(--gf-card-radius, 6px);
  border: 0.5px solid var(--gf-card-border, var(--gf-color-border));
  box-shadow: var(--gf-card-shadow, var(--gf-shadow-sm));
  overflow: hidden;
}

.gf-card::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 3px;
  background: var(--gf-card-accent, transparent);
}

.gf-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  height: 16px;
  border-radius: var(--gf-radius-xs, 2px);
  border: 0.5px solid var(--gf-badge-tone, var(--gf-color-text-muted));
  background: var(--gf-color-surface-alt);
  color: var(--gf-badge-tone, var(--gf-color-text-muted));
  font-size: 11px;
  font-weight: 530;
  line-height: 16px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.gf-badge[data-size="md"] {
  height: 20px;
  font-size: 12px;
  line-height: 20px;
}

.gf-image {
  position: relative;
  overflow: hidden;
  border-radius: var(--gf-image-radius, 0px);
  width: var(--gf-image-width, auto);
  height: var(--gf-image-height, auto);
}

.gf-image-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.gf-image[data-fit="cover"] .gf-image-img {
  object-fit: cover;
}

.gf-image-placeholder {
  width: 100%;
  height: 100%;
  background: transparent;
}

.gf-avatar {
  position: relative;
  width: var(--gf-avatar-size, 96px);
  height: var(--gf-avatar-size, 96px);
  border-radius: var(--gf-radius-pill, 999px);
  overflow: hidden;
  background: var(--gf-avatar-fallback, var(--gf-color-surface));
  border: 0.5px solid var(--gf-avatar-ring, var(--gf-color-accent));
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.gf-avatar[data-speaking="1"] {
  box-shadow: 0 0 0 2px var(--gf-avatar-ring, var(--gf-color-accent));
}

.gf-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.gf-avatar-initial {
  font-size: calc(var(--gf-avatar-size, 96px) * 0.4);
  font-weight: 530;
  color: var(--gf-color-text-muted);
}

.gf-chat-list,
.gf-list,
.gf-scoreboard {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--gf-space-xs, 4px);
}

.gf-chat-row {
  display: flex;
  align-items: baseline;
  gap: var(--gf-space-xs, 4px);
  font-size: var(--gf-font-size-sm, 16px);
  line-height: 1.35;
}

.gf-chat-row[data-dense="1"] {
  font-size: var(--gf-font-size-xs, 13px);
}

.gf-chat-author {
  font-weight: 530;
  color: var(--gf-chat-tone, var(--gf-color-accent-text));
}

.gf-chat-badge {
  font-size: 11px;
  font-weight: 530;
  color: var(--gf-color-warn);
  text-transform: uppercase;
}

.gf-chat-body {
  color: var(--gf-color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gf-chat-at {
  margin-left: auto;
  font-size: 12px;
  color: var(--gf-color-text-faint);
  font-variant-numeric: tabular-nums;
}

.gf-chat-empty,
.gf-list-empty,
.gf-table-empty {
  color: var(--gf-color-text-faint);
  font-size: var(--gf-font-size-xs, 13px);
  padding: var(--gf-space-sm, 8px) 0;
}

.gf-list-row {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  padding: var(--gf-space-xs, 4px) 0;
  font-size: var(--gf-font-size-sm, 16px);
}

.gf-list[data-dense="1"] .gf-list-row {
  padding: 2px 0;
  font-size: var(--gf-font-size-xs, 13px);
}

.gf-list-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.gf-list-title {
  color: var(--gf-color-text);
}

.gf-list-subtitle {
  color: var(--gf-color-text-muted);
  font-size: var(--gf-font-size-xs, 13px);
}

.gf-list-trailing {
  margin-left: auto;
  color: var(--gf-list-tone, var(--gf-color-text-muted));
  font-variant-numeric: tabular-nums;
}

.gf-list-leading {
  display: flex;
  align-items: center;
}

.gf-table-wrap {
  width: 100%;
  overflow: hidden;
}

.gf-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--gf-font-size-sm, 16px);
  font-variant-numeric: tabular-nums;
}

.gf-table th {
  text-align: left;
  font-size: var(--gf-font-size-xs, 13px);
  font-weight: 530;
  color: var(--gf-color-text-muted);
  padding: var(--gf-space-xs, 4px) var(--gf-space-sm, 8px);
  border-bottom: 0.5px solid var(--gf-color-border-muted);
}

.gf-table td {
  padding: var(--gf-space-xs, 4px) var(--gf-space-sm, 8px);
  border-bottom: 0.5px solid var(--gf-color-border-muted);
}

.gf-table th[data-align="center"],
.gf-table td[data-align="center"] {
  text-align: center;
}

.gf-table th[data-align="right"],
.gf-table td[data-align="right"] {
  text-align: right;
}

/* data */
.gf-stat {
  display: flex;
  flex-direction: column;
  gap: var(--gf-space-xxs, 2px);
}

.gf-stat-value {
  font-size: var(--gf-stat-size, 40px);
  font-weight: var(--gf-font-weight-medium, 530);
  line-height: var(--gf-font-line-height-tight, 1.05);
  color: var(--gf-stat-tone, var(--gf-color-text));
  font-variant-numeric: tabular-nums;
}

.gf-stat-suffix {
  font-size: 0.5em;
  color: var(--gf-color-text-muted);
  margin-left: 2px;
}

.gf-stat-delta {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-ok);
}

.gf-stat-delta[data-direction="down"] {
  color: var(--gf-color-danger);
}

.gf-stat-label {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
}

.gf-progress-wrap {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  width: 100%;
}

.gf-progress-label {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
  white-space: nowrap;
}

.gf-progress {
  position: relative;
  flex: 1 1 auto;
  height: var(--gf-progress-size, 8px);
  border-radius: var(--gf-radius-pill, 999px);
  background: var(--gf-color-track);
  overflow: hidden;
}

.gf-progress-fill {
  height: 100%;
  width: var(--gf-progress-value, 0%);
  border-radius: inherit;
  background: var(--gf-progress-tone, var(--gf-color-accent));
  transition: width var(--gf-motion-standard-ms, 200ms) var(--gf-motion-easing, ease);
}

.gf-progress[data-animated="1"] .gf-progress-fill::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.25), transparent);
  animation: gf-progress-shimmer 1.6s linear infinite;
}

.gf-progress-value {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
  font-variant-numeric: tabular-nums;
}

.gf-barchart {
  display: flex;
  flex-direction: column;
  gap: var(--gf-space-xs, 4px);
  width: 100%;
}

.gf-barchart-bars {
  display: flex;
  align-items: flex-end;
  gap: var(--gf-space-xs, 4px);
  height: var(--gf-barchart-height, 120px);
}

.gf-barchart-item {
  flex: 1 1 0;
  height: 100%;
  display: flex;
  align-items: flex-end;
}

.gf-barchart-bar {
  width: 100%;
  height: var(--gf-barchart-bar-height, 0%);
  min-height: 2px;
  border-radius: var(--gf-radius-xs, 2px);
  background: var(--gf-barchart-bar-color, var(--gf-color-accent));
}

.gf-barchart-axis {
  display: flex;
  gap: var(--gf-space-xs, 4px);
}

.gf-barchart-tick {
  flex: 1 1 0;
  text-align: center;
  font-size: 12px;
  color: var(--gf-color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gf-sparkline {
  display: block;
}

.gf-timer {
  display: flex;
  align-items: baseline;
  gap: var(--gf-space-sm, 8px);
  font-variant-numeric: tabular-nums;
}

.gf-timer-label {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
}

.gf-timer-value {
  font-family: var(--gf-font-mono);
  font-size: var(--gf-font-size-xl, 40px);
  font-weight: var(--gf-font-weight-medium, 530);
  line-height: var(--gf-font-line-height-tight, 1.05);
}

.gf-timer[data-urgent="1"] .gf-timer-value {
  color: var(--gf-color-danger);
}

.gf-timer[data-paused="1"] .gf-timer-value {
  color: var(--gf-color-text-faint);
}

.gf-timer-total {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-faint);
}

.gf-keyvalue {
  display: flex;
  gap: var(--gf-space-sm, 8px);
  font-size: var(--gf-font-size-sm, 16px);
}

.gf-keyvalue[data-align="right"] {
  justify-content: flex-end;
}

.gf-keyvalue-label {
  color: var(--gf-color-text-muted);
}

.gf-keyvalue-value {
  color: var(--gf-color-text);
  font-variant-numeric: tabular-nums;
}

.gf-scoreboard-row {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  font-size: var(--gf-font-size-sm, 16px);
}

.gf-scoreboard-place {
  width: 20px;
  color: var(--gf-color-text-faint);
  font-variant-numeric: tabular-nums;
}

.gf-scoreboard-name {
  color: var(--gf-color-text);
}

.gf-scoreboard-row[data-highlight="1"] .gf-scoreboard-name {
  color: var(--gf-color-accent-text);
  font-weight: 530;
}

.gf-scoreboard-score {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  color: var(--gf-color-text);
}

/* scene */
.gf-scene-canvas {
  position: absolute;
  inset: 0;
  z-index: var(--gf-scene-z, 0);
  pointer-events: var(--gf-scene-pointer, none);
  background: transparent;
}

.gf-scene-canvas[data-visible="0"] {
  display: none;
}

.gf-sprite-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  mix-blend-mode: normal;
}

.gf-sprite-layer[data-blend="add"] {
  mix-blend-mode: screen;
}

.gf-confetti {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.gf-particle {
  position: absolute;
  top: 0;
  left: var(--gf-particle-left, 50%);
  width: var(--gf-particle-size, 6px);
  height: var(--gf-particle-size, 6px);
  border-radius: 1px;
  background: var(--gf-particle-color, var(--gf-color-accent));
  opacity: 0;
  animation-delay: var(--gf-particle-delay, 0s);
  animation-duration: var(--gf-particle-duration, 4s);
  animation-iteration-count: infinite;
  animation-timing-function: linear;
}

.gf-confetti[data-preset="confetti"] .gf-particle,
.gf-confetti[data-preset="rain"] .gf-particle,
.gf-confetti[data-preset="snow"] .gf-particle {
  animation-name: gf-particle-fall;
}

.gf-confetti[data-preset="starfield"] .gf-particle {
  animation-name: gf-particle-twinkle;
  border-radius: 50%;
}

.gf-confetti[data-preset="fireflies"] .gf-particle {
  animation-name: gf-particle-drift;
  border-radius: 50%;
  filter: blur(1px);
}

/* media */
.gf-audio {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
}

.gf-audio-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--gf-radius-pill, 999px);
  border: 0.5px solid var(--gf-color-border);
  background: var(--gf-color-surface);
  cursor: pointer;
}

.gf-webcam {
  position: relative;
  width: var(--gf-webcam-width, 320px);
  height: var(--gf-webcam-height, 180px);
  overflow: hidden;
  border-radius: var(--gf-webcam-radius, 6px);
  border: 0.5px solid var(--gf-webcam-border, var(--gf-color-border));
  background: transparent;
}

.gf-webcam[data-empty="1"] {
  border-color: transparent;
}

.gf-webcam-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.gf-webcam[data-mirror="1"] .gf-webcam-video {
  transform: scaleX(-1);
}

.gf-webcam-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--gf-color-text-faint);
  font-size: var(--gf-font-size-xs, 13px);
}

@keyframes gf-progress-shimmer {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(100%);
  }
}

@keyframes gf-particle-fall {
  from {
    transform: translate3d(0, -10vh, 0) rotate(0deg);
    opacity: 1;
  }
  to {
    transform: translate3d(var(--gf-particle-drift, 0px), 110vh, 0) rotate(540deg);
    opacity: 0.6;
  }
}

@keyframes gf-particle-twinkle {
  0%,
  100% {
    opacity: 0.15;
  }
  50% {
    opacity: 0.9;
  }
}

@keyframes gf-particle-drift {
  0%,
  100% {
    transform: translate3d(0, 0, 0);
    opacity: 0.35;
  }
  50% {
    transform: translate3d(var(--gf-particle-drift, 0px), -18px, 0);
    opacity: 0.9;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gf-particle,
  .gf-progress[data-animated="1"] .gf-progress-fill::after {
    animation: none;
  }
}
`;var Qe="data-gf-base";function Ze(e=Ye){if(typeof document>"u"||document.querySelector("style["+Qe+"]"))return;let t=document.createElement("style");t.setAttribute(Qe,""),t.textContent=e,document.head.appendChild(t)}import{Component as At}from"react";import{createRoot as It}from"react-dom/client";import{jsx as ce}from"react/jsx-runtime";function Lt(){let e=globalThis.__GOOF_BOOT__;return!e||typeof e!="object"?null:e}var ve=class extends At{state={failed:!1};static getDerivedStateFromError(){return{failed:!0}}componentDidCatch(t,r){this.props.bridge.send({tag:"error",phase:"error-boundary",message:t.message,stack:t.stack,componentStack:r.componentStack??void 0})}render(){return this.state.failed?null:this.props.children}};function Vt({view:e}){let{snapshot:t}=E();return t.hasState?ce(e,{state:t.state,controls:t.controls}):null}var et=new Set;function tt(e,t,r,o){let a=t+":"+r;et.has(a)||(et.add(a),e.send({tag:"error",phase:t,message:r,stack:o}))}function _t(e){let t=o=>{tt(e,"unhandled",o.message,o.error?.stack)},r=o=>{let a=o.reason instanceof Error?o.reason.message:String(o.reason);tt(e,"unhandled",a)};return window.addEventListener("error",t),window.addEventListener("unhandledrejection",r),()=>{window.removeEventListener("error",t),window.removeEventListener("unhandledrejection",r)}}async function Bt(e){if(e.bridge)return e.bridge;let t=e.handshakeTimeoutMs??5e3;try{return await Ee(t)}catch{return se()}}async function Ht(e,t={}){Ze();let r=t.root??document.getElementById("root")??document.body;if(!r)return;let o=await Bt(t),a=Lt(),i=o.getSnapshot().theme??L,n=de(i);for(let[s,c]of Object.entries(n))document.documentElement.style.setProperty(s,c);o.subscribe(()=>{let s=o.getSnapshot().theme;if(s)for(let[c,f]of Object.entries(de(s)))document.documentElement.style.setProperty(c,f)}),t.state!==void 0&&o.setState(t.state,t.controls);let l=_t(o);It(r).render(ce(Ie,{bridge:o,children:ce(ve,{bridge:o,children:ce(Vt,{view:e})})})),o.send({tag:"ready",protocol:1,nonce:a?.nonce??"",fingerprint:a?.fingerprint??"",bundleHash:a?.bundleHash??"",usedPrimitives:a?.usedPrimitives??[],usedAssets:a?.usedAssets??[],usedAudioCues:a?.usedAudioCues??[]}),window.addEventListener("pagehide",l,{once:!0})}import{useId as ot}from"react";import{jsx as v,jsxs as Se}from"react/jsx-runtime";function Wo({width:e,height:t,viewBox:r,style:o,children:a}){return v("svg",{width:e,height:t,viewBox:r??`0 0 ${e} ${t}`,style:{display:"block",overflow:"visible",...o},children:a})}function ke(e){return typeof e=="string"&&Object.hasOwn(L.color,e)?h(e):"none"}function rt(e,t){if(typeof e=="string")return{value:e==="none"?e:ke(e)};let r=e.colors.slice(0,16);if(!r.length)return{value:"none"};let o=r.map((i,n)=>v("stop",{offset:n/Math.max(1,r.length-1),stopColor:ke(i)},n)),a=e.radial?v("radialGradient",{id:t,children:o}):v("linearGradient",{id:t,gradientTransform:`rotate(${e.angle??0} .5 .5)`,children:o});return{value:`url(#${t})`,definition:a}}function at({ink:e,open:t,children:r}){let o=ot(),{x:a=0,y:i=0,rotate:n=0,opacity:l,shadow:s}=e,c=rt(e.fill??(t?"none":"text"),o+"f"),f=rt(e.stroke??(t?"text":"none"),o+"s"),u=s&&`drop-shadow(${g(s.x??0,-512,512)}px ${g(s.y??0,-512,512)}px ${g(s.blur??0,0,64)}px ${ke(s.color)})`;return Se("g",{transform:`translate(${a} ${i}) rotate(${n})`,opacity:l,style:{filter:u},fill:c.value,stroke:f.value,strokeWidth:e.strokeWidth,strokeLinejoin:"round",strokeLinecap:"round",paintOrder:"stroke fill",children:[(c.definition||f.definition)&&Se("defs",{children:[c.definition,f.definition]}),r]})}function we(e,t){let r=t*Math.PI/180;return`${e*Math.sin(r)},${-e*Math.cos(r)}`}function jt(e){switch(e.kind){case"rect":return v("rect",{width:e.width,height:e.height,rx:e.radius});case"circle":return v("circle",{r:e.r});case"ellipse":return v("ellipse",{rx:e.rx,ry:e.ry});case"polygon":return v("polygon",{points:e.points});case"polyline":return v("polyline",{points:e.points});case"path":return v("path",{d:e.d});case"star":{let t=Math.round(g(e.points??5,3,128)),r=e.innerR??e.r*.45,o=Array.from({length:t*2},(a,i)=>we(i%2?r:e.r,i*180/t));return v("polygon",{points:o.join(" ")})}case"arc":{let{r:t,start:r=0,sweep:o}=e;if(!o)return null;if(Math.abs(o)>=360)return v("circle",{r:t});let a=`${Math.abs(o)>180?1:0} ${o>0?1:0}`;return v("path",{d:`M${we(t,r)} A${t} ${t} 0 ${a} ${we(t,r+o)}`})}}}function Xo(e){return v(at,{ink:e,open:e.kind==="arc"||e.kind==="polyline",children:jt(e)})}function Uo(e){let t=ot(),{path:r,anchor:o="start",size:a="xl",weight:i="bold",mono:n,italic:l,spacing:s,children:c}=e,f={start:"0%",middle:"50%",end:"100%"}[o];return Se(at,{ink:e,children:[r&&v("defs",{children:v("path",{id:t,d:r})}),v("text",{textAnchor:o,letterSpacing:s,fontStyle:l?"italic":"normal",fontFamily:n?"var(--gf-font-mono)":"var(--gf-font-family)",fontSize:typeof a=="number"?a:J(a),fontWeight:typeof i=="number"?i:ae(i),children:r?v("textPath",{href:`#${t}`,startOffset:f,children:c}):c})]})}import{useLayoutEffect as nt,useRef as Me,useState as Dt}from"react";import{jsx as Gt}from"react/jsx-runtime";var A=(e=0,t=0)=>Number.isFinite(e)?e:t;function Y({x:e,y:t,rotate:r,scale:o=1,opacity:a=1}){return{transform:`translate(${A(e)}px, ${A(t)}px) rotate(${A(r)}deg) scale(${A(o,1)})`,opacity:String(Math.max(0,Math.min(1,A(a,1))))}}var Ft="linear("+Array.from({length:61},(e,t)=>{let r=t/60,o=Math.sqrt(75);return t===60?1:(1-Math.exp(-5*r)*(Math.cos(o*r)+5/o*Math.sin(o*r))).toFixed(4)}).join(",")+")",it={out:"cubic-bezier(0.23, 1, 0.32, 1)",inOut:"cubic-bezier(0.77, 0, 0.175, 1)",linear:"linear",spring:Ft};function qt({show:e=!0,trigger:t,frames:r,exit:o,shake:a=0,delayMs:i,staggerMs:n,index:l,easing:s="out",durationMs:c=s==="spring"?500:200,loop:f=!1,children:u}){let w=Me(null),[y,T]=Dt(e),K=Me(u),j=Me(null),W=e||y;return nt(()=>{(e||!W)&&(K.current=u)}),nt(()=>{let I=w.current,X=j.current;if(j.current=null,!I)return;e&&T(!0);let Q=X&&X.show!==e?X:null,C=r?.length?r.map(Y):a?[]:[Y({opacity:0}),Y({})];C.length===1&&C.unshift(Y({}));let oe=C.at(-1)??Y({}),D=Math.max(0,A(c)),_=window.matchMedia("(prefers-reduced-motion: reduce)"),B=[];function H(){for(let d of B.splice(0))d.onfinish=null,d.cancel()}let Z=d=>{if(H(),e&&Object.assign(I.style,oe),_.matches||!D||!I.animate){e||T(!1);return}let k={duration:D,delay:e&&!Q?Math.max(0,A(i)+A(l)*A(n)):0,iterations:e&&f&&!d?1/0:1,fill:"both"};if(e&&A(a)||d&&d.translate!=="none"){let F=(e?[0,-1,1,-.5,.5,0]:[0,0]).map(st=>({translate:`${st*A(a)}px`}));d&&(F[0]={translate:d.translate}),B.push(I.animate(F,k))}let N=d?.pose??{transform:I.style.transform,opacity:I.style.opacity},P=e?[...C]:[N,Y(o??{opacity:0})];if(e&&d&&(P.length?P[0]=N:P.push(N,oe)),P.length){let U=it[s]??it.out;B.push(I.animate(P.map(F=>({...F,easing:U})),k))}let M=B.at(-1);M&&(M.onfinish=()=>{e?d&&f?Z(null):H():T(!1)})},ee=()=>{(_.matches||f)&&Z(null)};return Z(Q),_.addEventListener("change",ee),()=>{if(_.removeEventListener("change",ee),B.length){let{transform:d,opacity:k,translate:N}=getComputedStyle(I);j.current={show:e,pose:{transform:d,opacity:k},translate:N}}H()}},[W,e,e?t:null,e&&f]),W?Gt("div",{ref:w,children:e?u:K.current}):null}import{useLayoutEffect as $t,useRef as Kt}from"react";import{jsx as Xt}from"react/jsx-runtime";var re=60,Te=0;function Wt(e){let t=new Path2D;if(e==="square")t.rect(-1,-1,2,2);else if(e==="spark")t.moveTo(-2,0),t.lineTo(0,-.36),t.lineTo(1,0),t.lineTo(0,.36),t.closePath();else if(Array.isArray(e)&&e.length>=3){for(let r of e.slice(0,16))t.lineTo(g(r?.[0],-1,1),g(r?.[1],-1,1));t.closePath()}else t.arc(0,0,1,0,Math.PI*2);return t}function aa(e){let t=Kt(null),r=He();return $t(()=>{let o=t.current;if(!o||e.trigger===!1||Te>=8)return;let a=matchMedia("(prefers-reduced-motion: reduce)"),i=o.clientWidth,n=o.clientHeight,l=Math.floor(g(e.count??64,0,256));if(a.matches||!l||!i||!n)return;let s=o.getContext("2d");if(!s)return;let c=ie(e.seed??1),f=g(e.durationMs??1200,34,5e3),u=Math.floor(g(e.trail??0,0,12)),w=g(e.speed??420,0,3e3),y=g(e.gravity??360,-5e3,5e3),T=g(e.bounce??0,0,1),K=g(e.attract?.x??.5,0,1)*i,j=g(e.attract?.y??.5,0,1)*n,W=g(e.attract?.strength??0,-5e3,5e3),I=Wt(e.shape),X=e.colors?.slice(0,16).map(d=>typeof d=="string"&&d.length<=9&&/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(d)?d:r.color[d]),Q=Array.from({length:l},()=>{let d=(g(e.angle??-90,-360,360)+(c()-.5)*g(e.spread??360,0,360))*Math.PI/180,k=w*(.35+c()*.65),N=g(e.size??5,1,Math.min(48,i/2,n/2))*(.55+c()*.45);return{x:g(e.x??.5,0,1)*i,y:g(e.y??.5,0,1)*n,vx:k*Math.cos(d),vy:k*Math.sin(d),r:N,color:X?.[Math.floor(c()*X.length)]??r.color.accentText,history:new Float32Array(u*2)}}),C=0;function oe(){for(let d of Q){if(u){let k=C%u*2;d.history[k]=d.x,d.history[k+1]=d.y}if(W){let k=K-d.x,N=j-d.y,P=W/(re*Math.max(1,Math.hypot(k,N)));d.vx+=k*P,d.vy+=N*P}d.vy+=y/re,d.x+=d.vx/re,d.y+=d.vy/re,e.bounce!==void 0&&((d.x<d.r||d.x>i-d.r)&&(d.x=g(d.x,d.r,i-d.r),d.vx*=-T),(d.y<d.r||d.y>n-d.r)&&(d.y=g(d.y,d.r,n-d.r),d.vy*=-T))}C++}Te++;let D=Math.min(1,1920/i,1080/n);o.width=Math.ceil(i*D),o.height=Math.ceil(n*D);let _=0,B=!1,H=()=>{B||(B=!0,Te--,cancelAnimationFrame(_),a.removeEventListener("change",H),o.width=o.height=0)},Z=performance.now(),ee=d=>{let k=d-Z;if(k>=f)return H();_=requestAnimationFrame(ee);let N=Math.floor(k*re/1e3);if(N<=C)return;for(;C<N;)oe();s.setTransform(D,0,0,D,0,0),s.clearRect(0,0,i,n);let P=Math.min(1,(1-k/f)*3);for(let M of Q){if(u){s.globalAlpha=P*.45,s.strokeStyle=M.color,s.lineWidth=M.r*.8,s.beginPath(),s.moveTo(M.x,M.y);for(let U=1;U<=Math.min(C,u);U++){let F=(C-U)%u*2;s.lineTo(M.history[F],M.history[F+1])}s.stroke()}s.globalAlpha=P,s.fillStyle=M.color,s.save(),s.translate(M.x,M.y),e.shape==="spark"&&s.rotate(Math.atan2(M.vy,M.vx)),s.scale(M.r,M.r),s.fill(I),s.restore()}};return a.addEventListener("change",H),_=requestAnimationFrame(ee),H},[e.trigger]),Xt("canvas",{ref:t,"aria-hidden":"true",width:0,height:0,style:{position:"absolute",inset:0,width:"100%",height:"100%",pointerEvents:"none"}})}export{ir as Anchor,Uo as ArtText,wo as AudioPlayer,Fr as Avatar,Qe as BASE_STYLE_ATTRIBUTE,jr as Badge,Zr as BarChart,sr as Box,x as CSS_VAR_PREFIX,Hr as Card,qr as ChatList,po as Confetti,gr as Divider,Wo as Drawing,dr as Grid,xr as Icon,Dr as Image,ro as KeyValue,nr as Layer,Gr as List,qt as Motion,Ie as OverlayProvider,aa as Particles,Qr as ProgressBar,cr as Row,Ct as SCENE_MOUNT_EVENT,fo as SceneCanvas,oo as Scoreboard,Xo as Shape,fr as Spacer,eo as Sparkline,go as SpriteLayer,lr as Stack,ar as Stage,Yr as Stat,$r as Table,yr as Text,to as Timer,zt as WEBCAM_CAPABILITY,ko as WebcamFrame,Ot as catalogByCategory,zo as catalogCategories,Et as catalogEntry,Ro as catalogProps,g as clamp,h as colorVar,$ as componentCatalog,Je as componentNames,L as defaultTokens,J as fontSizeVar,ae as fontWeightVar,fe as formatClock,ge as formatSeconds,br as iconNames,Ze as injectBaseStyles,Zt as isFiniteNumber,S as kebabCase,lt as lightTokens,Ht as mountView,Pt as postSceneMount,q as radiusVar,Ce as resolveTokens,ie as seededRandom,ne as shadowVar,R as spaceVar,p as styleVars,Ut as themeTokens,ct as themes,de as tokenCssVars,Qt as toneColor,G as toneVar,xe as useAsset,De as useAudio,Er as useGoofState,E as useOverlay,Ar as useScene,He as useTheme,Or as useViewport};
