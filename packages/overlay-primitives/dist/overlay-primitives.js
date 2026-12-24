import{useEffect as st,useRef as lt,useState as ct}from"react";var R={color:{bg:"#161616",bgDeep:"#080808",surface:"#242424",surfaceAlt:"#2e2e2e",overlay:"#3a3a3a",text:"#fafafa",textMuted:"#aeaeae",textFaint:"#808080",textInverse:"#161616",accent:"#3b5cf6",accentText:"#a2bcff",accentHover:"#c3d4fd",border:"#ffffff1a",borderMuted:"#ffffff14",borderStrong:"#ffffff33",focus:"#a2bcff",ok:"#6bd586",warn:"#f2cf76",danger:"#f17471",info:"#7698fd",track:"#ffffff14"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a",lg:"0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},nt={color:{bg:"#ffffff",bgDeep:"#fafafa",surface:"#fafafa",surfaceAlt:"#f2f2f2",overlay:"#eeeeee",text:"#161616",textMuted:"#5c5c5c",textFaint:"#808080",textInverse:"#ffffff",accent:"#3b5cf6",accentText:"#3b5cf6",accentHover:"#0b34f4",border:"#0000001a",borderMuted:"#00000014",borderStrong:"#00000033",focus:"#7698fd",ok:"#198b43",warn:"#cb9f34",danger:"#b82d35",info:"#3250df",track:"#00000014"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #0000001a, 0 1px 2px -1px #00000014, 0 2px 4px #0000000a",lg:"0 0 0 0.5px #0000001a, 0 8px 16px #00000014, 0 16px 32px #0000000a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},it={dark:R,light:nt};function Ft(e){return it[e]}var ke=["color","font","space","radius","shadow","motion","z","safeArea"];function Me(e,t=R){if(typeof e!="object"||e===null)return t;for(let o of Object.keys(e))if(!ke.includes(o))throw new Error("unknown token group: "+o);let r={...t,color:{...t.color},font:{...t.font,size:{...t.font.size},weight:{...t.font.weight},lineHeight:{...t.font.lineHeight}},space:{...t.space},radius:{...t.radius},shadow:{...t.shadow},motion:{...t.motion},z:{...t.z},safeArea:{...t.safeArea}};for(let o of ke){let a=e[o];if(!a)continue;let i=r[o],n=a;for(let s of Object.keys(n)){if(!(s in i))throw new Error("unknown token: "+o+"."+s);let l=n[s];if(l===void 0)continue;let c=i[s];typeof c=="object"&&c!==null&&typeof l=="object"&&l!==null&&!Array.isArray(c)?i[s]={...c,...l}:i[s]=l}}return r}function x(e){return e.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase()}var m="--gf";function re(e){let t={};for(let[r,o]of Object.entries(e.color))t[m+"-color-"+x(r)]=o;for(let[r,o]of Object.entries(e.font.size))t[m+"-font-size-"+x(r)]=o+"px";for(let[r,o]of Object.entries(e.font.weight))t[m+"-font-weight-"+x(r)]=String(o);for(let[r,o]of Object.entries(e.font.lineHeight))t[m+"-font-line-height-"+x(r)]=String(o);t[m+"-font-family"]=e.font.family,t[m+"-font-mono"]=e.font.mono;for(let[r,o]of Object.entries(e.space))t[m+"-space-"+x(r)]=o+"px";for(let[r,o]of Object.entries(e.radius))t[m+"-radius-"+x(r)]=o+"px";for(let[r,o]of Object.entries(e.shadow))t[m+"-shadow-"+x(r)]=o;for(let[r,o]of Object.entries(e.motion)){let a=r==="easing"?"easing":x(r).replace(/ms$/,"-ms");t[m+"-motion-"+a]=String(o)}for(let[r,o]of Object.entries(e.z))t[m+"-z-"+x(r)]=String(o);return t[m+"-safe-area-inset"]=e.safeArea.inset+"px",t}function u(e){return"var("+m+"-color-"+x(e)+")"}function k(e){return typeof e=="number"?e+"px":"var("+m+"-space-"+x(e)+")"}function O(e){return"var("+m+"-radius-"+x(e)+")"}function V(e){return"var("+m+"-font-size-"+x(e)+")"}function X(e){return"var("+m+"-font-weight-"+x(e)+")"}function W(e){return"var("+m+"-shadow-"+x(e)+")"}var Ne={neutral:"textMuted",accent:"accent",ok:"ok",warn:"warn",danger:"danger"};function $t(e){return Ne[e]}function A(e){return"var("+m+"-color-"+x(Ne[e])+")"}function M(e,t,r){return Number.isFinite(e)?Math.min(Math.max(e,t),r):t}function Kt(e){return typeof e=="number"&&Number.isFinite(e)}function Te(e){let t=Math.trunc(e)>>>0||2654435769;return()=>{t=t+1831565813>>>0;let r=t;return r=Math.imul(r^r>>>15,r|1),r^=r+Math.imul(r^r>>>7,r|61),((r^r>>>14)>>>0)/4294967296}}function oe(e){let t=Math.max(0,Math.trunc(e)),r=Math.floor(t/6e4),o=Math.floor(t%6e4/1e3);return r+":"+String(o).padStart(2,"0")}function ae(e){return String(Math.max(0,Math.ceil(e/1e3)))}function f(e){let t={};for(let[r,o]of Object.entries(e))o!==void 0&&(t[r]=o);return t}import{jsx as N}from"react/jsx-runtime";function dt(e,t,r,o,a){if(a==="none"||a==="fill"||e<=0||t<=0)return 1;let i=e/r,n=t/o;return a==="cover"?Math.max(i,n):Math.min(i,n)}function Yt({width:e=1920,height:t=1080,fit:r="contain",background:o="transparent",safeArea:a=!0,children:i}){let n=lt(null),[s,l]=ct(1);return st(()=>{let c=n.current;if(!c)return;let d=()=>{let v=c.getBoundingClientRect();l(dt(v.width,v.height,e,t,r))};if(d(),typeof ResizeObserver>"u")return;let p=new ResizeObserver(d);return p.observe(c),()=>p.disconnect()},[e,t,r]),N("div",{className:"gf-stage-frame",ref:n,children:N("div",{className:"gf-stage","data-fit":r,"data-safe":a?"1":"0",style:f({"--gf-stage-width":e+"px","--gf-stage-height":t+"px","--gf-stage-scale":String(s),"--gf-stage-bg":o==="transparent"?"transparent":u(o)}),children:N("div",{className:"gf-stage-safe",children:i})})})}function Qt({z:e=10,style:t,className:r,children:o}){let a=r?"gf-layer "+r:"gf-layer";return N("div",{className:a,style:{...t,zIndex:e},children:o})}function Zt({to:e,inset:t="md",children:r}){return N("div",{className:"gf-anchor gf-anchor-"+e,style:f({"--gf-anchor-inset":k(t)}),children:r})}function er({padding:e="none",margin:t="none",background:r,radius:o="none",border:a,shadow:i="none",width:n,height:s,children:l}){return N("div",{className:"gf-box",style:f({"--gf-box-padding":k(e),"--gf-box-margin":k(t),"--gf-box-bg":r===void 0||r==="transparent"?"transparent":u(r),"--gf-box-radius":O(o),"--gf-box-border":a===!1||a===void 0?"transparent":u(a),"--gf-box-shadow":W(i),"--gf-box-width":typeof n=="number"?n+"px":n,"--gf-box-height":typeof s=="number"?s+"px":s}),children:l})}function tr({direction:e="column",gap:t="md",align:r="stretch",justify:o="start",wrap:a=!1,children:i}){return N("div",{className:"gf-stack","data-direction":e,"data-align":r,"data-justify":o,style:f({"--gf-stack-gap":k(t),"--gf-stack-wrap":a?"wrap":"nowrap"}),children:i})}function rr({gap:e="md",align:t="center",justify:r="start",wrap:o=!1,children:a}){return N("div",{className:"gf-stack","data-direction":"row","data-align":t,"data-justify":r,style:f({"--gf-stack-gap":k(e),"--gf-stack-wrap":o?"wrap":"nowrap"}),children:a})}function or({columns:e,rows:t,gap:r="md",align:o="stretch",children:a}){let i=typeof e=="number"?Math.min(Math.max(Math.trunc(e),1),24):e,n=typeof t=="number"?Math.max(Math.trunc(t),1):t;return N("div",{className:"gf-grid","data-align":o,"data-rows":n===void 0?"0":"1",style:f({"--gf-grid-columns":typeof i=="number"?String(i):void 0,"--gf-grid-template":typeof i=="number"?void 0:i,"--gf-grid-rows":n===void 0?void 0:String(n),"--gf-grid-gap":k(r)}),children:a})}function ar({size:e="md",grow:t=!1}){return N("div",{className:"gf-spacer",style:f({"--gf-spacer-size":k(e),"--gf-spacer-grow":t?"1":"0"})})}function nr({orientation:e="horizontal",inset:t="none",color:r="border",thickness:o=1}){return N("div",{className:"gf-divider","data-orientation":e,style:f({"--gf-divider-inset":k(t),"--gf-divider-color":u(r),"--gf-divider-thickness":o+"px"})})}import{jsx as ie}from"react/jsx-runtime";function dr({as:e="span",size:t="lg",weight:r="regular",color:o="text",align:a="left",maxLines:i,uppercase:n=!1,shadow:s=!1,tabular:l=!1,children:c}){return ie(e,{className:"gf-text","data-uppercase":n?"1":"0","data-tabular":l?"1":"0",style:f({"--gf-text-size":V(t),"--gf-text-weight":X(r),"--gf-text-color":u(o),"--gf-text-align":a,"--gf-text-shadow":s?"var(--gf-shadow-sm)":"none","--gf-text-lines":i===void 0?void 0:String(i)}),children:c})}var ne={dot:"M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z",check:"M3 8.5l3.2 3.2L13 5",x:"M4 4l8 8M12 4l-8 8",chevronRight:"M6 3.5L10.5 8 6 12.5",chevronDown:"M3.5 6L8 10.5 12.5 6",chevronLeft:"M10 3.5L5.5 8 10 12.5",arrowUp:"M8 12.5V3.5M4 7.5L8 3.5l4 4",arrowDown:"M8 3.5v9M4 8.5l4 4 4-4",plus:"M8 3.5v9M3.5 8h9",minus:"M3.5 8h9",star:"M8 2.5l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.8l4-.6z",heart:"M8 13S2.5 9.6 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.5 9.6 8 13 8 13z",bolt:"M9 2L4 8.5h3L7 14l5-6.5H9z",trophy:"M5 3h6v3a3 3 0 01-6 0zM5 4H3v1.5A2.5 2.5 0 005.5 8M11 4h2v1.5A2.5 2.5 0 0110.5 8M8 9v3M6 13h4",skull:"M8 2.5c3 0 5 2.1 5 4.8 0 1.6-.7 2.5-1.5 3.1v1.6h-7V10.4C4 9.8 3 8.9 3 7.3 3 4.6 5 2.5 8 2.5zM6 7.5h.01M10 7.5h.01",chat:"M3 4.5h10v6H7l-3 2v-2H3z",user:"M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3.5 13a4.5 4.5 0 019 0",mic:"M8 2.5a1.8 1.8 0 011.8 1.8v3.4a1.8 1.8 0 11-3.6 0V4.3A1.8 1.8 0 018 2.5zM4.5 7.8a3.5 3.5 0 007 0M8 11.3v2.2",music:"M6 12V4l6-1.5V11M6 12a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zM12 11a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z",clock:"M8 3a5 5 0 100 10A5 5 0 008 3zM8 5.5V8l2 1.5",play:"M5.5 3.5l7 4.5-7 4.5z",pause:"M6 3.5v9M10 3.5v9",stop:"M4.5 4.5h7v7h-7z",volume:"M4 6h2.5L9 3.5v9L6.5 10H4zM11 6.2a2.6 2.6 0 010 3.6",camera:"M3 5.5h3l1-1.5h2l1 1.5h3v7H3zM8 9a1.8 1.8 0 100-3.6A1.8 1.8 0 008 9z",warn:"M8 2.5l6 10.5H2zM8 6.5v3.5M8 11.8h.01",info:"M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 7v3.5M8 5h.01",settings:"M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",target:"M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",flame:"M8 2.5s3 2.2 3 5a3 3 0 11-6 0c0-1.2.6-2 1-2.6 0 1 .6 1.6 1.2 1.6.8 0 1.2-.7 1.2-1.8 0-.7-.4-1.4-.4-2.2z"};function fr({name:e,size:t=16,color:r="text",strokeWidth:o=1}){let a=ne[e]??ne.dot;return ie("svg",{className:"gf-icon",width:t,height:t,viewBox:"0 0 16 16",fill:"none","aria-hidden":"true",focusable:"false",style:{stroke:u(r)},children:ie("path",{d:a,strokeWidth:o,strokeLinecap:"round",strokeLinejoin:"round"})})}var gr=Object.keys(ne);import{memo as yt}from"react";import{useEffect as Ie,useMemo as Ve,useState as _e}from"react";import{createContext as pt,useCallback as ze,useContext as ut,useSyncExternalStore as mt}from"react";var ft={width:1920,height:1080,dpr:1};function Pe(){return{state:null,hasState:!1,controls:{},viewport:ft,theme:void 0,rev:0}}function Ce(e){if(!(!e||typeof e!="object"||Array.isArray(e)))try{return Me(e,R)}catch{return}}var le=class{mode="host";port=null;listeners=new Set;messageHandlers=new Set;pending=new Map;snapshot=Pe();capabilityList=[];disposed=!1;get capabilities(){return this.capabilityList}getSnapshot(){return this.snapshot}setState(t,r){this.snapshot={...this.snapshot,state:t,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1},this.emit()}subscribe(t){return this.listeners.add(t),()=>{this.listeners.delete(t)}}onMessage(t){return this.messageHandlers.add(t),()=>{this.messageHandlers.delete(t)}}send(t){this.port?.postMessage(t)}request(t,r){let o="requestId"in t?t.requestId:void 0;return o===void 0?(this.send(t),Promise.resolve(null)):new Promise(a=>{let i=setTimeout(()=>{this.pending.delete(o),a(null)},r);this.pending.set(o,{resolve:a,timer:i}),this.send(t)})}dispose(){this.disposed=!0;for(let t of this.pending.values())clearTimeout(t.timer),t.resolve(null);this.pending.clear(),this.listeners.clear(),this.messageHandlers.clear(),this.port?.close(),this.port=null}adopt(t,r,o,a){this.port=t,this.capabilityList=r,t.onmessage=n=>{this.handle(n.data)},t.start();let i=Ce(o);this.snapshot={...this.snapshot,theme:i??this.snapshot.theme,viewport:a??this.snapshot.viewport},this.emit()}handle(t){if(!t||typeof t!="object")return;for(let o of this.messageHandlers)o(t);let r=t;if(typeof r.requestId=="number"){let o=this.pending.get(r.requestId);o&&(clearTimeout(o.timer),this.pending.delete(r.requestId),o.resolve(t))}t.tag==="state"?this.snapshot={...this.snapshot,state:t.state,hasState:!0,controls:t.controls??this.snapshot.controls,theme:Ce(t.theme)??this.snapshot.theme,rev:t.rev}:t.tag==="controls"?this.snapshot={...this.snapshot,controls:t.controls,rev:t.rev}:t.tag==="resize"&&(this.snapshot={...this.snapshot,viewport:{width:t.width,height:t.height,dpr:t.dpr}}),this.emit()}emit(){if(!this.disposed)for(let t of this.listeners)t()}},ce=class{mode="standalone";capabilities=[];listeners=new Set;messageHandlers=new Set;snapshot=Pe();getSnapshot(){return this.snapshot}setState(t,r){this.snapshot={...this.snapshot,state:t,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1};for(let o of this.listeners)o()}subscribe(t){return this.listeners.add(t),()=>{this.listeners.delete(t)}}onMessage(t){return this.messageHandlers.add(t),()=>{this.messageHandlers.delete(t)}}send(t){let r="requestId"in t?t.requestId:void 0;if(r!==void 0){if(t.tag==="audio"){this.emit({tag:"audio",op:t.op,requestId:r,cue:t.cue,result:{ok:!1,code:"unsupported"}});return}t.tag==="asset.request"&&this.emit({tag:"asset.data",requestId:r,assetId:t.assetId,error:"not_available"})}}request(t,r){return new Promise(o=>{setTimeout(()=>o(null),Math.min(r,0))})}dispose(){this.listeners.clear()}emit(t){for(let r of this.messageHandlers)r(t);for(let r of this.listeners)r()}},se=null;function U(){return se||(se=new ce),se}function gt(){let e=globalThis.__GOOF_BOOT__;return!e||typeof e!="object"?null:e}function Re(e){let t=gt();return!t||!t.nonce?Promise.reject(new Error("missing boot nonce")):new Promise((r,o)=>{let a=new le,i=!1,n=setTimeout(()=>{i||(i=!0,window.removeEventListener("message",s),o(new Error("host handshake timed out")))},e),s=l=>{if(i||l.source!==window.parent)return;let c=l.data;if(!c||c.tag!=="hello"||c.protocol!==1||c.nonce!==t.nonce)return;let d=l.ports[0];if(!d)return;i=!0,clearTimeout(n),window.removeEventListener("message",s);let p=l.data;a.adopt(d,p.capabilities??[],p.theme,p.viewport),r(a)};window.addEventListener("message",s)})}import{jsx as ht}from"react/jsx-runtime";var Ee=pt(null);function Oe({bridge:e,children:t}){return ht(Ee.Provider,{value:{bridge:e,snapshot:e.getSnapshot()},children:t})}function T(){let t=ut(Ee)?.bridge??U(),r=ze(i=>t.subscribe(i),[t]),o=ze(()=>t.getSnapshot(),[t]),a=mt(r,o,o);return{bridge:t,snapshot:a}}function Mr(){let{snapshot:e}=T();return e.state}function Nr(){let{snapshot:e}=T();return e.viewport}function Tr(){let{snapshot:e}=T();return e.theme??R}var Ae=0;function Le(){return Ae+=1,Ae}function de(e){let{bridge:t}=T(),[r,o]=_e({status:"idle"});return Ie(()=>{if(!e){o({status:"idle"});return}let a=!1,i;o({status:"loading"});let n=Le();return t.request({tag:"asset.request",requestId:n,assetId:e},1e4).then(s=>{if(a)return;if(!s||s.tag!=="asset.data"){o({status:"error",error:"timeout"});return}if(!s.bytes){o({status:"error",error:s.error??"not_found"});return}let l=new Blob([s.bytes],{type:s.mime??"application/octet-stream"});i=URL.createObjectURL(l),o({status:"ready",url:i})}),()=>{a=!0,i&&URL.revokeObjectURL(i)}},[t,e]),r}function Be(){let{bridge:e}=T();return Ve(()=>{let t=async(r,o,a)=>{let i=Le(),n=await e.request({tag:"audio",op:r,requestId:i,cue:o,volume:a?.volume,loop:a?.loop,fadeMs:a?.fadeMs},1e4);return!n||n.tag!=="audio"?{ok:!1,code:"unsupported"}:{ok:n.result?.ok??!1,code:n.result?.code}};return{play:(r,o)=>t("play",r,o),stop:r=>t("stop",r??"").then(()=>{}),setVolume:(r,o)=>t("volume",r,{volume:o}).then(()=>{})}},[e])}function Cr(e){let{bridge:t}=T(),[r,o]=_e(void 0);return Ie(()=>t.onMessage(i=>{i.tag==="scene.summary"&&i.sceneId===e&&o(i.summary)}),[t,e]),Ve(()=>{if(!r)return{status:"unavailable",tier:null,backend:null};let a=r.contextLosses>r.recoveries,i=r.backend==="canvas2d"||r.qualityTier==="potato";return{status:a?"context-lost":i?"degraded":"ready",tier:r.qualityTier,backend:r.backend,summary:r}},[r])}import{jsx as g,jsxs as z}from"react/jsx-runtime";function Ar({padding:e="lg",radius:t="md",background:r="surface",border:o="border",shadow:a="sm",accentBar:i=!1,children:n}){return g("div",{className:"gf-card",style:f({"--gf-card-padding":k(e),"--gf-card-radius":O(t),"--gf-card-bg":u(r),"--gf-card-border":o===!1?"transparent":u(o),"--gf-card-shadow":W(a),"--gf-card-accent":i===!1?"transparent":u(i)}),children:n})}function Ir({tone:e="neutral",size:t="sm",children:r}){return g("span",{className:"gf-badge","data-size":t,style:f({"--gf-badge-tone":A(e)}),children:r})}function Vr({asset:e,alt:t="",fit:r="contain",width:o,height:a,radius:i="none",children:n}){let{status:s,url:l}=de(e),c=s==="ready"&&l;return z("div",{className:"gf-image","data-fit":r,"data-status":s,style:f({"--gf-image-radius":O(i),"--gf-image-width":typeof o=="number"?o+"px":o,"--gf-image-height":typeof a=="number"?a+"px":a}),children:[c?g("img",{className:"gf-image-img",src:l,alt:t}):g("div",{className:"gf-image-placeholder","aria-label":t||void 0}),n]})}function _r({asset:e,name:t,size:r=96,speaking:o=!1,ringColor:a="accent",fallbackColor:i="surface",children:n}){let{status:s,url:l}=de(e??""),c=(t??"").trim().slice(0,1).toUpperCase();return z("div",{className:"gf-avatar","data-speaking":o?"1":"0",style:f({"--gf-avatar-size":r+"px","--gf-avatar-ring":u(a),"--gf-avatar-fallback":u(i)}),children:[s==="ready"&&l?g("img",{className:"gf-avatar-img",src:l,alt:t??""}):g("span",{className:"gf-avatar-initial",children:c}),n]})}var bt=yt(function({id:t,author:r,body:o,badge:a,at:i,tone:n,dense:s}){return z("li",{className:"gf-chat-row","data-dense":s?"1":"0",style:f({"--gf-chat-tone":n?A(n):void 0}),children:[a?g("span",{className:"gf-chat-badge",children:a}):null,g("span",{className:"gf-chat-author",children:r}),g("span",{className:"gf-chat-body",children:o}),i===void 0?null:g("span",{className:"gf-chat-at",children:new Date(i).toISOString().slice(11,16)}),g("span",{className:"gf-chat-id",hidden:!0,children:t})]})});function Lr({messages:e,max:t=8,dense:r=!1,empty:o,children:a}){let i=e.slice(Math.max(0,e.length-t));return i.length===0?g("div",{className:"gf-chat-empty",children:o??null}):z("ul",{className:"gf-chat-list",children:[i.map(n=>g(bt,{id:n.id,author:n.author,body:n.body,badge:n.badge,at:n.at,tone:n.tone,dense:r},n.id)),a]})}function Br({items:e,dense:t=!1,empty:r,maxItems:o=100,children:a}){let i=e.slice(0,Math.max(0,o));return i.length===0?g("div",{className:"gf-list-empty",children:r??null}):z("ul",{className:"gf-list","data-dense":t?"1":"0",children:[i.map(n=>z("li",{className:"gf-list-row",style:f({"--gf-list-tone":n.tone?A(n.tone):void 0}),children:[n.leading?g("span",{className:"gf-list-leading",children:n.leading}):null,z("span",{className:"gf-list-text",children:[g("span",{className:"gf-list-title",children:n.title}),n.subtitle?g("span",{className:"gf-list-subtitle",children:n.subtitle}):null]}),n.trailing?g("span",{className:"gf-list-trailing",children:n.trailing}):null]},n.key)),a]})}function Hr({columns:e,rows:t,empty:r,maxRows:o=50,children:a}){let i=e.slice(0,16),n=t.slice(0,Math.max(0,Math.min(o,200)));return n.length===0?g("div",{className:"gf-table-empty",children:r??null}):z("div",{className:"gf-table-wrap",children:[z("table",{className:"gf-table",children:[g("thead",{children:g("tr",{children:i.map(s=>g("th",{"data-align":s.align??"left",style:f({"--gf-table-column-width":typeof s.width=="number"?s.width+"px":s.width}),children:s.header},s.key))})}),g("tbody",{children:n.map(s=>g("tr",{children:i.map(l=>g("td",{"data-align":l.align??"left",children:s.cells[l.key]??null},l.key))},s.key))})]}),a]})}import{useMemo as He}from"react";import{jsx as h,jsxs as C}from"react/jsx-runtime";function $r({label:e,value:t,delta:r,suffix:o,tone:a="neutral",size:i="xl",children:n}){return C("div",{className:"gf-stat",style:f({"--gf-stat-tone":A(a),"--gf-stat-size":V(i)}),children:[C("span",{className:"gf-stat-value",children:[t,o?h("span",{className:"gf-stat-suffix",children:o}):null]}),r===void 0?null:C("span",{className:"gf-stat-delta","data-direction":r>=0?"up":"down",children:[r>=0?"+":"",r]}),h("span",{className:"gf-stat-label",children:e}),n]})}function Kr({value:e,max:t=100,min:r=0,tone:o="accent",showValue:a=!1,label:i,animated:n=!0,size:s=8}){let l=t>r?t:r+1,c=M(Number.isFinite(e)?e:r,r,l),d=(c-r)/(l-r)*100;return C("div",{className:"gf-progress-wrap",children:[i===void 0?null:h("span",{className:"gf-progress-label",children:i}),h("div",{className:"gf-progress","data-animated":n?"1":"0",style:f({"--gf-progress-tone":A(o),"--gf-progress-size":s+"px","--gf-progress-value":d+"%"}),role:"progressbar","aria-valuenow":c,"aria-valuemin":r,"aria-valuemax":l,children:h("div",{className:"gf-progress-fill"})}),a?h("span",{className:"gf-progress-value",children:Math.round(c)}):null]})}function Xr({data:e,max:t,height:r=120,showAxis:o=!1,children:a}){let i=t??e.reduce((s,l)=>Math.max(s,l.value),0),n=i>0?i:1;return C("div",{className:"gf-barchart",style:f({"--gf-barchart-height":r+"px"}),children:[h("div",{className:"gf-barchart-bars",children:e.map(s=>h("div",{className:"gf-barchart-item",children:h("div",{className:"gf-barchart-bar",style:f({"--gf-barchart-bar-height":M(s.value/n*100,0,100)+"%","--gf-barchart-bar-color":s.color?u(s.color):"var(--gf-color-accent)"})})},s.key))}),o?h("div",{className:"gf-barchart-axis",children:e.map(s=>h("span",{className:"gf-barchart-tick",children:s.label},s.key))}):null,a]})}function Wr({values:e,width:t=120,height:r=28,stroke:o="accent",fill:a=!1,min:i,max:n,children:s}){let l=e.slice(0,256),c=He(()=>{let v=i??(l.length?Math.min(...l):0),y=n??(l.length?Math.max(...l):1);return{lowest:v,highest:y>v?y:v+1}},[l,i,n]),d=He(()=>{if(l.length===0)return"";let v=l.length>1?t/(l.length-1):0;return l.map((y,S)=>{let F=S*v,L=r-(y-c.lowest)/(c.highest-c.lowest)*r;return(S===0?"M":"L")+F.toFixed(2)+" "+L.toFixed(2)}).join(" ")},[l,t,r,c]),p=d?d+" L"+t+" "+r+" L0 "+r+" Z":"";return C("svg",{className:"gf-sparkline",width:t,height:r,viewBox:"0 0 "+t+" "+r,role:"img",children:[a?h("path",{d:p,fill:u(o),fillOpacity:.16,stroke:"none"}):null,h("path",{d,fill:"none",stroke:u(o),strokeWidth:1.5,strokeLinecap:"round"}),s]})}function Ur({remainingMs:e,totalMs:t,label:r,urgentBelowMs:o=1e4,format:a="clock",paused:i=!1}){let n=Math.max(0,Math.round(e)),s=!i&&n<=o,l=a==="seconds"?ae(n):oe(n);return C("div",{className:"gf-timer","data-urgent":s?"1":"0","data-paused":i?"1":"0",children:[r===void 0?null:h("span",{className:"gf-timer-label",children:r}),h("span",{className:"gf-timer-value",children:l}),t===void 0?null:C("span",{className:"gf-timer-total",children:["/ ",a==="seconds"?ae(t):oe(t)]})]})}function Jr({label:e,value:t,align:r="left",children:o}){return C("div",{className:"gf-keyvalue","data-align":r,children:[h("span",{className:"gf-keyvalue-label",children:e}),h("span",{className:"gf-keyvalue-value",children:t}),o]})}function Yr({rows:e,maxRows:t=10,highlightFirst:r=!0,children:o}){let a=e.slice(0,Math.max(0,t));return C("ol",{className:"gf-scoreboard",children:[a.map((i,n)=>C("li",{className:"gf-scoreboard-row","data-highlight":r&&n===0?"1":"0",children:[h("span",{className:"gf-scoreboard-place",children:i.place??n+1}),h("span",{className:"gf-scoreboard-name",children:i.name}),h("span",{className:"gf-scoreboard-score",children:i.score})]},i.key)),o]})}import{useEffect as De,useMemo as St,useRef as Fe,useState as kt}from"react";function xt(e){return e>=97&&e<=122||e>=48&&e<=57||e===95||e===45}function vt(e){if(typeof e!="string"||e.length<1||e.length>64)return!1;for(let t=0;t<e.length;t+=1)if(!xt(e.charCodeAt(t)))return!1;return!0}function D(e,t){return typeof e=="number"&&Number.isFinite(e)&&Math.abs(e)<=t}function wt(e){if(typeof e!="object"||e===null)return!1;let t=e;return D(t.x,1e5)&&D(t.y,1e5)&&D(t.width,1e5)&&D(t.height,1e5)}function je(e){if(typeof e!="object"||e===null)return!1;let t=e;return t.tag!=="scene.mount"||!vt(t.sceneId)||!wt(t.rect)||!D(t.z,1024)||t.fit!=="contain"&&t.fit!=="cover"&&t.fit!=="stretch"?!1:typeof t.visible=="boolean"}import{jsx as fe,jsxs as Ge}from"react/jsx-runtime";var Mt="gf:scene-mount";function Nt(e){je(e)&&(typeof window>"u"||(window.parent&&window.parent!==window&&window.parent.postMessage(e,"*"),window.dispatchEvent(new CustomEvent(Mt,{detail:e}))))}function ao({sceneId:e,fit:t="contain",z:r=0,visible:o=!0,pointerEvents:a=!1,children:i}){let n=Fe(null),[s,l]=kt(null),c=Fe("");return De(()=>{let d=n.current;if(!d)return;let p=()=>{let y=d.getBoundingClientRect();l({x:y.left,y:y.top,width:y.width,height:y.height})};if(p(),typeof ResizeObserver>"u")return;let v=new ResizeObserver(p);return v.observe(d),window.addEventListener("scroll",p,!0),()=>{v.disconnect(),window.removeEventListener("scroll",p,!0)}},[e]),De(()=>{if(!s)return;let d=[s.x,s.y,s.width,s.height].join(",");d!==c.current&&(c.current=d,Nt({tag:"scene.mount",sceneId:e,rect:s,z:r,fit:t,visible:o}))},[s,e,r,t,o]),fe("div",{className:"gf-scene-canvas",ref:n,"data-fit":t,"data-visible":o?"1":"0",style:f({"--gf-scene-z":String(r),"--gf-scene-pointer":a?"auto":"none"}),children:i})}function no({sceneId:e,count:t=0,atlas:r,blend:o="normal",children:a}){return Ge("div",{className:"gf-sprite-layer","data-blend":o,style:f({"--gf-sprite-count":String(t),"--gf-sprite-atlas":r??""}),"aria-hidden":"true",children:[fe("span",{className:"gf-sprite-scene-id",hidden:!0,children:e}),a]})}var qe=["#3b5cf6","#6bd586","#f2cf76","#f17471","#a2bcff","#7698fd"];function io({preset:e="confetti",count:t=500,seed:r=1,intensity:o=1,children:a}){let i=St(()=>{let n=Te(r),s=Math.round(M(t,0,1e3)*M(o,0,4)),l=[];for(let c=0;c<s;c+=1)l.push({left:n()*100,delay:n()*4,duration:2.5+n()*3.5,size:4+n()*6,drift:(n()-.5)*240,color:qe[Math.floor(n()*qe.length)]??"#3b5cf6"});return l},[t,r,o]);return Ge("div",{className:"gf-confetti","data-preset":e,"aria-hidden":"true",children:[i.map((n,s)=>fe("span",{className:"gf-particle",style:f({"--gf-particle-left":n.left+"%","--gf-particle-delay":n.delay+"s","--gf-particle-duration":n.duration+"s","--gf-particle-size":n.size+"px","--gf-particle-drift":n.drift+"px","--gf-particle-color":n.color})},s)),a]})}import{useEffect as Tt,useState as $e}from"react";import{jsx as J,jsxs as Ke}from"react/jsx-runtime";var Ct="webcam";function mo({cue:e,volume:t=1,loop:r=!1,autoplay:o=!1,fadeMs:a=0,onEnd:i,children:n}){let s=Be(),[l,c]=$e(!1),[d,p]=$e(void 0);return Tt(()=>{if(!o)return;let y=!1;return s.play(e,{volume:t,loop:r,fadeMs:a}).then(S=>{y||(c(S.ok),p(S.ok?void 0:S.code),S.ok&&i?.())}),()=>{y=!0}},[o,s,e,t,r,a,i]),Ke("div",{className:"gf-audio","data-playing":l?"1":"0","data-error":d,children:[J("button",{className:"gf-audio-button",type:"button",onClick:()=>{if(l){s.stop(e),c(!1);return}s.play(e,{volume:t,loop:r,fadeMs:a}).then(y=>{c(y.ok),p(y.ok?void 0:y.code),y.ok&&i?.()})},"aria-label":l?"stop":"play",children:l?"\u25A0":"\u25B6"}),J("span",{className:"gf-audio-cue",children:e}),n]})}function ho({source:e,width:t=320,height:r=180,radius:o="md",border:a="border",mirror:i=!1,placeholder:n,children:s}){let{bridge:l}=T(),c=l.capabilities.includes(Ct),d=c&&!!e;return Ke("div",{className:"gf-webcam","data-live":d?"1":"0","data-empty":!d&&n==null?"1":"0","data-mirror":i?"1":"0",style:f({"--gf-webcam-width":t+"px","--gf-webcam-height":r+"px","--gf-webcam-radius":O(o),"--gf-webcam-border":a===!1?"transparent":u(a)}),children:[c&&e?J("video",{className:"gf-webcam-video",src:e,width:t,height:r,muted:!0,playsInline:!0,autoPlay:!0}):J("div",{className:"gf-webcam-placeholder",children:n??null}),s]})}var I=[{name:"Stage",category:"layout",props:["width","height","fit","background","safeArea","children"],description:"Root scaling box for the stream canvas."},{name:"Layer",category:"layout",props:["z","style","className","children"],description:"Absolute full-bleed stacking layer."},{name:"Anchor",category:"layout",props:["to","inset","children"],description:"Positions children against one stage edge."},{name:"Box",category:"layout",props:["padding","margin","background","radius","border","shadow","width","height","children"],description:"Generic box primitive."},{name:"Stack",category:"layout",props:["direction","gap","align","justify","wrap","children"],description:"Flex layout."},{name:"Row",category:"layout",props:["gap","align","justify","wrap","children"],description:"Row-oriented stack."},{name:"Grid",category:"layout",props:["columns","rows","gap","align","children"],description:"Grid layout."},{name:"Spacer",category:"layout",props:["size","grow"],description:"Flexible gap."},{name:"Divider",category:"layout",props:["orientation","inset","color","thickness"],description:"Hairline separator."},{name:"Text",category:"typography",props:["as","size","weight","color","align","maxLines","uppercase","shadow","tabular","children"],description:"Text run."},{name:"Icon",category:"typography",props:["name","size","color","strokeWidth"],description:"16x16 line glyph."},{name:"Card",category:"content",props:["padding","radius","background","border","shadow","accentBar","children"],description:"Raised surface."},{name:"Badge",category:"content",props:["tone","size","children"],description:"Small tag."},{name:"Image",category:"content",props:["asset","alt","fit","width","height","radius","children"],description:"Manifest asset image."},{name:"Avatar",category:"content",props:["asset","name","size","speaking","ringColor","fallbackColor","children"],description:"Circular identity."},{name:"Stat",category:"data",props:["label","value","delta","suffix","tone","size","children"],description:"Number with a label."},{name:"ProgressBar",category:"data",props:["value","max","min","tone","showValue","label","animated","size"],description:"Bounded progress track."},{name:"BarChart",category:"data",props:["data","max","height","showAxis","children"],description:"DOM bar chart."},{name:"Sparkline",category:"data",props:["values","width","height","stroke","fill","min","max","children"],description:"Compact trend line."},{name:"Timer",category:"data",props:["remainingMs","totalMs","label","urgentBelowMs","format","paused"],description:"Logic-time countdown."},{name:"Scoreboard",category:"data",props:["rows","maxRows","highlightFirst","children"],description:"Ranked list."},{name:"KeyValue",category:"data",props:["label","value","align","children"],description:"Label and value pair."},{name:"ChatList",category:"content",props:["messages","max","dense","empty","children"],description:"Chat tail."},{name:"List",category:"content",props:["items","dense","empty","maxItems","children"],description:"Vertical list of rows."},{name:"Table",category:"content",props:["columns","rows","empty","maxRows","children"],description:"Tabular rows."},{name:"SceneCanvas",category:"scene",props:["sceneId","fit","z","visible","pointerEvents","children"],description:"Placeholder rect for the privileged scene canvas."},{name:"SpriteLayer",category:"scene",props:["sceneId","count","atlas","blend","children"],description:"Declarative sprite batch hint."},{name:"Confetti",category:"scene",props:["preset","count","seed","intensity","children"],description:"Pure visual recipe."},{name:"AudioPlayer",category:"media",props:["cue","volume","loop","autoplay","fadeMs","onEnd","children"],description:"Proxy to the host audio engine."},{name:"WebcamFrame",category:"media",props:["source","width","height","radius","border","mirror","placeholder","children"],description:"Camera feed behind a capability grant."},{name:"Drawing",category:"content",props:["width","height","viewBox","style","children"],description:"SVG canvas for Shape and ArtText; coordinates default to pixels."},{name:"Shape",category:"content",props:["kind","x","y","rotate","opacity","fill","stroke","strokeWidth","shadow","width","height","radius","r","rx","ry","points","innerR","start","sweep","d"],description:"Inside Drawing: x/y set local origin (center for radial shapes). Arc degrees clockwise from top."},{name:"ArtText",category:"typography",props:["x","y","rotate","opacity","fill","stroke","strokeWidth","shadow","size","weight","mono","italic","spacing","anchor","path","children"],description:"Inside Drawing: baseline text with outer stroke and optional SVG path."},{name:"Motion",category:"layout",props:["show","trigger","frames","exit","shake","durationMs","delayMs","staggerMs","index","easing","loop","children"],description:"Animate children on mount or trigger change. Sequence frames {x,y,scale,rotate,opacity}; easing spring/out/inOut/linear, shake in px, delayMs + index * staggerMs. Keep mounted for show=false exit."}],Xe=I.map(e=>e.name);function Pt(e){return I.find(t=>t.name===e)}function Rt(e){return I.filter(t=>t.category===e)}var ko=Object.freeze(Object.fromEntries(I.map(e=>[e.name,Object.freeze([...e.props])]))),Mo=["layout","typography","content","data","scene","media"];var We=`/* Goofs Factory overlay base stylesheet.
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
`;var Ue="data-gf-base";function Je(e=We){if(typeof document>"u"||document.querySelector("style["+Ue+"]"))return;let t=document.createElement("style");t.setAttribute(Ue,""),t.textContent=e,document.head.appendChild(t)}import{Component as zt}from"react";import{createRoot as Et}from"react-dom/client";import{jsx as Y}from"react/jsx-runtime";function Ot(){let e=globalThis.__GOOF_BOOT__;return!e||typeof e!="object"?null:e}var ge=class extends zt{state={failed:!1};static getDerivedStateFromError(){return{failed:!0}}componentDidCatch(t,r){this.props.bridge.send({tag:"error",phase:"error-boundary",message:t.message,stack:t.stack,componentStack:r.componentStack??void 0})}render(){return this.state.failed?null:this.props.children}};function At({view:e}){let{snapshot:t}=T();return t.hasState?Y(e,{state:t.state,controls:t.controls}):null}var Ye=new Set;function Qe(e,t,r,o){let a=t+":"+r;Ye.has(a)||(Ye.add(a),e.send({tag:"error",phase:t,message:r,stack:o}))}function It(e){let t=o=>{Qe(e,"unhandled",o.message,o.error?.stack)},r=o=>{let a=o.reason instanceof Error?o.reason.message:String(o.reason);Qe(e,"unhandled",a)};return window.addEventListener("error",t),window.addEventListener("unhandledrejection",r),()=>{window.removeEventListener("error",t),window.removeEventListener("unhandledrejection",r)}}async function Vt(e){if(e.bridge)return e.bridge;let t=e.handshakeTimeoutMs??5e3;try{return await Re(t)}catch{return U()}}async function _t(e,t={}){Je();let r=t.root??document.getElementById("root")??document.body;if(!r)return;let o=await Vt(t),a=Ot(),i=o.getSnapshot().theme??R,n=re(i);for(let[l,c]of Object.entries(n))document.documentElement.style.setProperty(l,c);o.subscribe(()=>{let l=o.getSnapshot().theme;if(l)for(let[c,d]of Object.entries(re(l)))document.documentElement.style.setProperty(c,d)}),t.state!==void 0&&o.setState(t.state,t.controls);let s=It(o);Et(r).render(Y(Oe,{bridge:o,children:Y(ge,{bridge:o,children:Y(At,{view:e})})})),o.send({tag:"ready",protocol:1,nonce:a?.nonce??"",fingerprint:a?.fingerprint??"",bundleHash:a?.bundleHash??"",usedPrimitives:a?.usedPrimitives??[],usedAssets:a?.usedAssets??[],usedAudioCues:a?.usedAudioCues??[]}),window.addEventListener("pagehide",s,{once:!0})}import{useId as et}from"react";import{jsx as b,jsxs as me}from"react/jsx-runtime";function Do({width:e,height:t,viewBox:r,style:o,children:a}){return b("svg",{width:e,height:t,viewBox:r??`0 0 ${e} ${t}`,style:{display:"block",overflow:"visible",...o},children:a})}function ue(e){return typeof e=="string"&&Object.hasOwn(R.color,e)?u(e):"none"}function Ze(e,t){if(typeof e=="string")return{value:e==="none"?e:ue(e)};let r=e.colors.slice(0,16);if(!r.length)return{value:"none"};let o=r.map((i,n)=>b("stop",{offset:n/Math.max(1,r.length-1),stopColor:ue(i)},n)),a=e.radial?b("radialGradient",{id:t,children:o}):b("linearGradient",{id:t,gradientTransform:`rotate(${e.angle??0} .5 .5)`,children:o});return{value:`url(#${t})`,definition:a}}function tt({ink:e,open:t,children:r}){let o=et(),{x:a=0,y:i=0,rotate:n=0,opacity:s,shadow:l}=e,c=Ze(e.fill??(t?"none":"text"),o+"f"),d=Ze(e.stroke??(t?"text":"none"),o+"s"),p=l&&`drop-shadow(${M(l.x??0,-512,512)}px ${M(l.y??0,-512,512)}px ${M(l.blur??0,0,64)}px ${ue(l.color)})`;return me("g",{transform:`translate(${a} ${i}) rotate(${n})`,opacity:s,style:{filter:p},fill:c.value,stroke:d.value,strokeWidth:e.strokeWidth,strokeLinejoin:"round",strokeLinecap:"round",paintOrder:"stroke fill",children:[(c.definition||d.definition)&&me("defs",{children:[c.definition,d.definition]}),r]})}function pe(e,t){let r=t*Math.PI/180;return`${e*Math.sin(r)},${-e*Math.cos(r)}`}function Lt(e){switch(e.kind){case"rect":return b("rect",{width:e.width,height:e.height,rx:e.radius});case"circle":return b("circle",{r:e.r});case"ellipse":return b("ellipse",{rx:e.rx,ry:e.ry});case"polygon":return b("polygon",{points:e.points});case"polyline":return b("polyline",{points:e.points});case"path":return b("path",{d:e.d});case"star":{let t=Math.round(M(e.points??5,3,128)),r=e.innerR??e.r*.45,o=Array.from({length:t*2},(a,i)=>pe(i%2?r:e.r,i*180/t));return b("polygon",{points:o.join(" ")})}case"arc":{let{r:t,start:r=0,sweep:o}=e;if(!o)return null;if(Math.abs(o)>=360)return b("circle",{r:t});let a=`${Math.abs(o)>180?1:0} ${o>0?1:0}`;return b("path",{d:`M${pe(t,r)} A${t} ${t} 0 ${a} ${pe(t,r+o)}`})}}}function Fo(e){return b(tt,{ink:e,open:e.kind==="arc"||e.kind==="polyline",children:Lt(e)})}function qo(e){let t=et(),{path:r,anchor:o="start",size:a="xl",weight:i="bold",mono:n,italic:s,spacing:l,children:c}=e,d={start:"0%",middle:"50%",end:"100%"}[o];return me(tt,{ink:e,children:[r&&b("defs",{children:b("path",{id:t,d:r})}),b("text",{textAnchor:o,letterSpacing:l,fontStyle:s?"italic":"normal",fontFamily:n?"var(--gf-font-mono)":"var(--gf-font-family)",fontSize:typeof a=="number"?a:V(a),fontWeight:typeof i=="number"?i:X(i),children:r?b("textPath",{href:`#${t}`,startOffset:d,children:c}):c})]})}import{useLayoutEffect as rt,useRef as he,useState as Bt}from"react";import{jsx as Dt}from"react/jsx-runtime";var P=(e=0,t=0)=>Number.isFinite(e)?e:t;function _({x:e,y:t,rotate:r,scale:o=1,opacity:a=1}){return{transform:`translate(${P(e)}px, ${P(t)}px) rotate(${P(r)}deg) scale(${P(o,1)})`,opacity:String(Math.max(0,Math.min(1,P(a,1))))}}var Ht="linear("+Array.from({length:61},(e,t)=>{let r=t/60,o=Math.sqrt(75);return t===60?1:(1-Math.exp(-5*r)*(Math.cos(o*r)+5/o*Math.sin(o*r))).toFixed(4)}).join(",")+")",ot={out:"cubic-bezier(0.23, 1, 0.32, 1)",inOut:"cubic-bezier(0.77, 0, 0.175, 1)",linear:"linear",spring:Ht};function jt({show:e=!0,trigger:t,frames:r,exit:o,shake:a=0,delayMs:i,staggerMs:n,index:s,easing:l="out",durationMs:c=l==="spring"?500:200,loop:d=!1,children:p}){let v=he(null),[y,S]=Bt(e),F=he(p),L=he(null),Q=e||y;return rt(()=>{(e||!Q)&&(F.current=p)}),rt(()=>{let E=v.current,Z=L.current;if(L.current=null,!E)return;e&&S(!0);let ye=Z&&Z.show!==e?Z:null,q=r?.length?r.map(_):a?[]:[_({opacity:0}),_({})];q.length===1&&q.unshift(_({}));let be=q.at(-1)??_({}),xe=Math.max(0,P(c)),G=window.matchMedia("(prefers-reduced-motion: reduce)"),B=[];function ee(){for(let w of B.splice(0))w.onfinish=null,w.cancel()}let te=w=>{if(ee(),e&&Object.assign(E.style,be),G.matches||!xe||!E.animate){e||S(!1);return}let $={duration:xe,delay:e&&!ye?Math.max(0,P(i)+P(s)*P(n)):0,iterations:e&&d&&!w?1/0:1,fill:"both"};if(e&&P(a)||w&&w.translate!=="none"){let K=(e?[0,-1,1,-.5,.5,0]:[0,0]).map(at=>({translate:`${at*P(a)}px`}));w&&(K[0]={translate:w.translate}),B.push(E.animate(K,$))}let H=w?.pose??{transform:E.style.transform,opacity:E.style.opacity},j=e?[...q]:[H,_(o??{opacity:0})];if(e&&w&&(j.length?j[0]=H:j.push(H,be)),j.length){let Se=ot[l]??ot.out;B.push(E.animate(j.map(K=>({...K,easing:Se})),$))}let we=B.at(-1);we&&(we.onfinish=()=>{e?w&&d?te(null):ee():S(!1)})},ve=()=>{(G.matches||d)&&te(null)};return te(ye),G.addEventListener("change",ve),()=>{if(G.removeEventListener("change",ve),B.length){let{transform:w,opacity:$,translate:H}=getComputedStyle(E);L.current={show:e,pose:{transform:w,opacity:$},translate:H}}ee()}},[Q,e,e?t:null,e&&d]),Q?Dt("div",{ref:v,children:e?p:F.current}):null}export{Zt as Anchor,qo as ArtText,mo as AudioPlayer,_r as Avatar,Ue as BASE_STYLE_ATTRIBUTE,Ir as Badge,Xr as BarChart,er as Box,m as CSS_VAR_PREFIX,Ar as Card,Lr as ChatList,io as Confetti,nr as Divider,Do as Drawing,or as Grid,fr as Icon,Vr as Image,Jr as KeyValue,Qt as Layer,Br as List,jt as Motion,Oe as OverlayProvider,Kr as ProgressBar,rr as Row,Mt as SCENE_MOUNT_EVENT,ao as SceneCanvas,Yr as Scoreboard,Fo as Shape,ar as Spacer,Wr as Sparkline,no as SpriteLayer,tr as Stack,Yt as Stage,$r as Stat,Hr as Table,dr as Text,Ur as Timer,Ct as WEBCAM_CAPABILITY,ho as WebcamFrame,Rt as catalogByCategory,Mo as catalogCategories,Pt as catalogEntry,ko as catalogProps,M as clamp,u as colorVar,I as componentCatalog,Xe as componentNames,R as defaultTokens,V as fontSizeVar,X as fontWeightVar,oe as formatClock,ae as formatSeconds,gr as iconNames,Je as injectBaseStyles,Kt as isFiniteNumber,x as kebabCase,nt as lightTokens,_t as mountView,Nt as postSceneMount,O as radiusVar,Me as resolveTokens,Te as seededRandom,W as shadowVar,k as spaceVar,f as styleVars,Ft as themeTokens,it as themes,re as tokenCssVars,$t as toneColor,A as toneVar,de as useAsset,Be as useAudio,Mr as useGoofState,T as useOverlay,Cr as useScene,Tr as useTheme,Nr as useViewport};
