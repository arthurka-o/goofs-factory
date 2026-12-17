import{useEffect as Re,useRef as ze,useState as Ee}from"react";var M={color:{bg:"#161616",bgDeep:"#080808",surface:"#242424",surfaceAlt:"#2e2e2e",overlay:"#3a3a3a",text:"#fafafa",textMuted:"#aeaeae",textFaint:"#808080",textInverse:"#161616",accent:"#3b5cf6",accentText:"#a2bcff",accentHover:"#c3d4fd",border:"#ffffff1a",borderMuted:"#ffffff14",borderStrong:"#ffffff33",focus:"#a2bcff",ok:"#6bd586",warn:"#f2cf76",danger:"#f17471",info:"#7698fd",track:"#ffffff14"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a",lg:"0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},Pe={color:{bg:"#ffffff",bgDeep:"#fafafa",surface:"#fafafa",surfaceAlt:"#f2f2f2",overlay:"#eeeeee",text:"#161616",textMuted:"#5c5c5c",textFaint:"#808080",textInverse:"#ffffff",accent:"#3b5cf6",accentText:"#3b5cf6",accentHover:"#0b34f4",border:"#0000001a",borderMuted:"#00000014",borderStrong:"#00000033",focus:"#7698fd",ok:"#198b43",warn:"#cb9f34",danger:"#b82d35",info:"#3250df",track:"#00000014"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #0000001a, 0 1px 2px -1px #00000014, 0 2px 4px #0000000a",lg:"0 0 0 0.5px #0000001a, 0 8px 16px #00000014, 0 16px 32px #0000000a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},Te={dark:M,light:Pe};function nt(t){return Te[t]}var U=["color","font","space","radius","shadow","motion","z","safeArea"];function X(t,e=M){if(typeof t!="object"||t===null)return e;for(let o of Object.keys(t))if(!U.includes(o))throw new Error("unknown token group: "+o);let r={...e,color:{...e.color},font:{...e.font,size:{...e.font.size},weight:{...e.font.weight},lineHeight:{...e.font.lineHeight}},space:{...e.space},radius:{...e.radius},shadow:{...e.shadow},motion:{...e.motion},z:{...e.z},safeArea:{...e.safeArea}};for(let o of U){let a=t[o];if(!a)continue;let s=r[o],n=a;for(let i of Object.keys(n)){if(!(i in s))throw new Error("unknown token: "+o+"."+i);let l=n[i];if(l===void 0)continue;let d=s[i];typeof d=="object"&&d!==null&&typeof l=="object"&&l!==null&&!Array.isArray(d)?s[i]={...d,...l}:s[i]=l}}return r}function y(t){return t.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase()}var p="--gf";function I(t){let e={};for(let[r,o]of Object.entries(t.color))e[p+"-color-"+y(r)]=o;for(let[r,o]of Object.entries(t.font.size))e[p+"-font-size-"+y(r)]=o+"px";for(let[r,o]of Object.entries(t.font.weight))e[p+"-font-weight-"+y(r)]=String(o);for(let[r,o]of Object.entries(t.font.lineHeight))e[p+"-font-line-height-"+y(r)]=String(o);e[p+"-font-family"]=t.font.family,e[p+"-font-mono"]=t.font.mono;for(let[r,o]of Object.entries(t.space))e[p+"-space-"+y(r)]=o+"px";for(let[r,o]of Object.entries(t.radius))e[p+"-radius-"+y(r)]=o+"px";for(let[r,o]of Object.entries(t.shadow))e[p+"-shadow-"+y(r)]=o;for(let[r,o]of Object.entries(t.motion)){let a=r==="easing"?"easing":y(r).replace(/ms$/,"-ms");e[p+"-motion-"+a]=String(o)}for(let[r,o]of Object.entries(t.z))e[p+"-z-"+y(r)]=String(o);return e[p+"-safe-area-inset"]=t.safeArea.inset+"px",e}function u(t){return"var("+p+"-color-"+y(t)+")"}function x(t){return typeof t=="number"?t+"px":"var("+p+"-space-"+y(t)+")"}function P(t){return"var("+p+"-radius-"+y(t)+")"}function V(t){return"var("+p+"-font-size-"+y(t)+")"}function Q(t){return"var("+p+"-font-weight-"+y(t)+")"}function A(t){return"var("+p+"-shadow-"+y(t)+")"}var Y={neutral:"textMuted",accent:"accent",ok:"ok",warn:"warn",danger:"danger"};function lt(t){return Y[t]}function T(t){return"var("+p+"-color-"+y(Y[t])+")"}function z(t,e,r){return Number.isFinite(t)?Math.min(Math.max(t,e),r):e}function dt(t){return typeof t=="number"&&Number.isFinite(t)}function Z(t){let e=Math.trunc(t)>>>0||2654435769;return()=>{e=e+1831565813>>>0;let r=e;return r=Math.imul(r^r>>>15,r|1),r^=r+Math.imul(r^r>>>7,r|61),((r^r>>>14)>>>0)/4294967296}}function _(t){let e=Math.max(0,Math.trunc(t)),r=Math.floor(e/6e4),o=Math.floor(e%6e4/1e3);return r+":"+String(o).padStart(2,"0")}function H(t){return String(Math.max(0,Math.ceil(t/1e3)))}function c(t){let e={};for(let[r,o]of Object.entries(t))o!==void 0&&(e[r]=o);return e}import{jsx as w}from"react/jsx-runtime";function Oe(t,e,r,o,a){if(a==="none"||a==="fill"||t<=0||e<=0)return 1;let s=t/r,n=e/o;return a==="cover"?Math.max(s,n):Math.min(s,n)}function ut({width:t=1920,height:e=1080,fit:r="contain",background:o="transparent",safeArea:a=!0,children:s}){let n=ze(null),[i,l]=Ee(1);return Re(()=>{let d=n.current;if(!d)return;let g=()=>{let v=d.getBoundingClientRect();l(Oe(v.width,v.height,t,e,r))};if(g(),typeof ResizeObserver>"u")return;let b=new ResizeObserver(g);return b.observe(d),()=>b.disconnect()},[t,e,r]),w("div",{className:"gf-stage-frame",ref:n,children:w("div",{className:"gf-stage","data-fit":r,"data-safe":a?"1":"0",style:c({"--gf-stage-width":t+"px","--gf-stage-height":e+"px","--gf-stage-scale":String(i),"--gf-stage-bg":o==="transparent"?"transparent":u(o)}),children:w("div",{className:"gf-stage-safe",children:s})})})}function mt({z:t=10,style:e,className:r,children:o}){let a=r?"gf-layer "+r:"gf-layer";return w("div",{className:a,style:{...e,zIndex:t},children:o})}function ht({to:t,inset:e="md",children:r}){return w("div",{className:"gf-anchor gf-anchor-"+t,style:c({"--gf-anchor-inset":x(e)}),children:r})}function yt({padding:t="none",margin:e="none",background:r,radius:o="none",border:a,shadow:s="none",width:n,height:i,children:l}){return w("div",{className:"gf-box",style:c({"--gf-box-padding":x(t),"--gf-box-margin":x(e),"--gf-box-bg":r===void 0||r==="transparent"?"transparent":u(r),"--gf-box-radius":P(o),"--gf-box-border":a===!1||a===void 0?"transparent":u(a),"--gf-box-shadow":A(s),"--gf-box-width":typeof n=="number"?n+"px":n,"--gf-box-height":typeof i=="number"?i+"px":i}),children:l})}function bt({direction:t="column",gap:e="md",align:r="stretch",justify:o="start",wrap:a=!1,children:s}){return w("div",{className:"gf-stack","data-direction":t,"data-align":r,"data-justify":o,style:c({"--gf-stack-gap":x(e),"--gf-stack-wrap":a?"wrap":"nowrap"}),children:s})}function vt({gap:t="md",align:e="center",justify:r="start",wrap:o=!1,children:a}){return w("div",{className:"gf-stack","data-direction":"row","data-align":e,"data-justify":r,style:c({"--gf-stack-gap":x(t),"--gf-stack-wrap":o?"wrap":"nowrap"}),children:a})}function xt({columns:t,rows:e,gap:r="md",align:o="stretch",children:a}){let s=typeof t=="number"?Math.min(Math.max(Math.trunc(t),1),24):t,n=typeof e=="number"?Math.max(Math.trunc(e),1):e;return w("div",{className:"gf-grid","data-align":o,"data-rows":n===void 0?"0":"1",style:c({"--gf-grid-columns":typeof s=="number"?String(s):void 0,"--gf-grid-template":typeof s=="number"?void 0:s,"--gf-grid-rows":n===void 0?void 0:String(n),"--gf-grid-gap":x(r)}),children:a})}function wt({size:t="md",grow:e=!1}){return w("div",{className:"gf-spacer",style:c({"--gf-spacer-size":x(t),"--gf-spacer-grow":e?"1":"0"})})}function St({orientation:t="horizontal",inset:e="none",color:r="border",thickness:o=1}){return w("div",{className:"gf-divider","data-orientation":t,style:c({"--gf-divider-inset":x(e),"--gf-divider-color":u(r),"--gf-divider-thickness":o+"px"})})}import{jsx as F}from"react/jsx-runtime";function Pt({as:t="span",size:e="lg",weight:r="regular",color:o="text",align:a="left",maxLines:s,uppercase:n=!1,shadow:i=!1,tabular:l=!1,children:d}){return F(t,{className:"gf-text","data-uppercase":n?"1":"0","data-tabular":l?"1":"0",style:c({"--gf-text-size":V(e),"--gf-text-weight":Q(r),"--gf-text-color":u(o),"--gf-text-align":a,"--gf-text-shadow":i?"var(--gf-shadow-sm)":"none","--gf-text-lines":s===void 0?void 0:String(s)}),children:d})}var j={dot:"M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z",check:"M3 8.5l3.2 3.2L13 5",x:"M4 4l8 8M12 4l-8 8",chevronRight:"M6 3.5L10.5 8 6 12.5",chevronDown:"M3.5 6L8 10.5 12.5 6",chevronLeft:"M10 3.5L5.5 8 10 12.5",arrowUp:"M8 12.5V3.5M4 7.5L8 3.5l4 4",arrowDown:"M8 3.5v9M4 8.5l4 4 4-4",plus:"M8 3.5v9M3.5 8h9",minus:"M3.5 8h9",star:"M8 2.5l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.8l4-.6z",heart:"M8 13S2.5 9.6 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.5 9.6 8 13 8 13z",bolt:"M9 2L4 8.5h3L7 14l5-6.5H9z",trophy:"M5 3h6v3a3 3 0 01-6 0zM5 4H3v1.5A2.5 2.5 0 005.5 8M11 4h2v1.5A2.5 2.5 0 0110.5 8M8 9v3M6 13h4",skull:"M8 2.5c3 0 5 2.1 5 4.8 0 1.6-.7 2.5-1.5 3.1v1.6h-7V10.4C4 9.8 3 8.9 3 7.3 3 4.6 5 2.5 8 2.5zM6 7.5h.01M10 7.5h.01",chat:"M3 4.5h10v6H7l-3 2v-2H3z",user:"M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3.5 13a4.5 4.5 0 019 0",mic:"M8 2.5a1.8 1.8 0 011.8 1.8v3.4a1.8 1.8 0 11-3.6 0V4.3A1.8 1.8 0 018 2.5zM4.5 7.8a3.5 3.5 0 007 0M8 11.3v2.2",music:"M6 12V4l6-1.5V11M6 12a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zM12 11a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z",clock:"M8 3a5 5 0 100 10A5 5 0 008 3zM8 5.5V8l2 1.5",play:"M5.5 3.5l7 4.5-7 4.5z",pause:"M6 3.5v9M10 3.5v9",stop:"M4.5 4.5h7v7h-7z",volume:"M4 6h2.5L9 3.5v9L6.5 10H4zM11 6.2a2.6 2.6 0 010 3.6",camera:"M3 5.5h3l1-1.5h2l1 1.5h3v7H3zM8 9a1.8 1.8 0 100-3.6A1.8 1.8 0 008 9z",warn:"M8 2.5l6 10.5H2zM8 6.5v3.5M8 11.8h.01",info:"M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 7v3.5M8 5h.01",settings:"M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",target:"M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",flame:"M8 2.5s3 2.2 3 5a3 3 0 11-6 0c0-1.2.6-2 1-2.6 0 1 .6 1.6 1.2 1.6.8 0 1.2-.7 1.2-1.8 0-.7-.4-1.4-.4-2.2z"};function Tt({name:t,size:e=16,color:r="text",strokeWidth:o=1}){let a=j[t]??j.dot;return F("svg",{className:"gf-icon",width:e,height:e,viewBox:"0 0 16 16",fill:"none","aria-hidden":"true",focusable:"false",style:{stroke:u(r)},children:F("path",{d:a,strokeWidth:o,strokeLinecap:"round",strokeLinejoin:"round"})})}var Rt=Object.keys(j);import{memo as He}from"react";import{useEffect as se,useMemo as ie,useState as le}from"react";import{createContext as Be,useCallback as re,useContext as Le,useSyncExternalStore as Ie}from"react";var Ve={width:1920,height:1080,dpr:1};function ee(){return{state:null,hasState:!1,controls:{},viewport:Ve,theme:void 0,rev:0}}function $(t){if(!(!t||typeof t!="object"||Array.isArray(t)))try{return X(t,M)}catch{return}}var q=class{mode="host";port=null;listeners=new Set;messageHandlers=new Set;pending=new Map;snapshot=ee();capabilityList=[];disposed=!1;get capabilities(){return this.capabilityList}getSnapshot(){return this.snapshot}setState(e,r){this.snapshot={...this.snapshot,state:e,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1},this.emit()}subscribe(e){return this.listeners.add(e),()=>{this.listeners.delete(e)}}onMessage(e){return this.messageHandlers.add(e),()=>{this.messageHandlers.delete(e)}}send(e){this.port?.postMessage(e)}request(e,r){let o="requestId"in e?e.requestId:void 0;return o===void 0?(this.send(e),Promise.resolve(null)):new Promise(a=>{let s=setTimeout(()=>{this.pending.delete(o),a(null)},r);this.pending.set(o,{resolve:a,timer:s}),this.send(e)})}dispose(){this.disposed=!0;for(let e of this.pending.values())clearTimeout(e.timer),e.resolve(null);this.pending.clear(),this.listeners.clear(),this.messageHandlers.clear(),this.port?.close(),this.port=null}adopt(e,r,o,a){this.port=e,this.capabilityList=r,e.onmessage=n=>{this.handle(n.data)},e.start();let s=$(o);this.snapshot={...this.snapshot,theme:s??this.snapshot.theme,viewport:a??this.snapshot.viewport},this.emit()}handle(e){if(!e||typeof e!="object")return;for(let o of this.messageHandlers)o(e);let r=e;if(typeof r.requestId=="number"){let o=this.pending.get(r.requestId);o&&(clearTimeout(o.timer),this.pending.delete(r.requestId),o.resolve(e))}e.tag==="state"?this.snapshot={...this.snapshot,state:e.state,hasState:!0,controls:e.controls??this.snapshot.controls,theme:$(e.theme)??this.snapshot.theme,rev:e.rev}:e.tag==="controls"?this.snapshot={...this.snapshot,controls:e.controls,rev:e.rev}:e.tag==="resize"&&(this.snapshot={...this.snapshot,viewport:{width:e.width,height:e.height,dpr:e.dpr}}),this.emit()}emit(){if(!this.disposed)for(let e of this.listeners)e()}},K=class{mode="standalone";capabilities=[];listeners=new Set;messageHandlers=new Set;snapshot=ee();getSnapshot(){return this.snapshot}setState(e,r){this.snapshot={...this.snapshot,state:e,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1};for(let o of this.listeners)o()}subscribe(e){return this.listeners.add(e),()=>{this.listeners.delete(e)}}onMessage(e){return this.messageHandlers.add(e),()=>{this.messageHandlers.delete(e)}}send(e){let r="requestId"in e?e.requestId:void 0;if(r!==void 0){if(e.tag==="audio"){this.emit({tag:"audio",op:e.op,requestId:r,cue:e.cue,result:{ok:!1,code:"unsupported"}});return}e.tag==="asset.request"&&this.emit({tag:"asset.data",requestId:r,assetId:e.assetId,error:"not_available"})}}request(e,r){return new Promise(o=>{setTimeout(()=>o(null),Math.min(r,0))})}dispose(){this.listeners.clear()}emit(e){for(let r of this.messageHandlers)r(e);for(let r of this.listeners)r()}},D=null;function B(){return D||(D=new K),D}function Ae(){let t=globalThis.__GOOF_BOOT__;return!t||typeof t!="object"?null:t}function te(t){let e=Ae();return!e||!e.nonce?Promise.reject(new Error("missing boot nonce")):new Promise((r,o)=>{let a=new q,s=!1,n=setTimeout(()=>{s||(s=!0,window.removeEventListener("message",i),o(new Error("host handshake timed out")))},t),i=l=>{if(s||l.source!==window.parent)return;let d=l.data;if(!d||d.tag!=="hello"||d.protocol!==1||d.nonce!==e.nonce)return;let g=l.ports[0];if(!g)return;s=!0,clearTimeout(n),window.removeEventListener("message",i);let b=l.data;a.adopt(g,b.capabilities??[],b.theme,b.viewport),r(a)};window.addEventListener("message",i)})}import{jsx as _e}from"react/jsx-runtime";var oe=Be(null);function ae({bridge:t,children:e}){return _e(oe.Provider,{value:{bridge:t,snapshot:t.getSnapshot()},children:e})}function S(){let e=Le(oe)?.bridge??B(),r=re(s=>e.subscribe(s),[e]),o=re(()=>e.getSnapshot(),[e]),a=Ie(r,o,o);return{bridge:e,snapshot:a}}function Ft(){let{snapshot:t}=S();return t.state}function Dt(){let{snapshot:t}=S();return t.viewport}function qt(){let{snapshot:t}=S();return t.theme??M}var ne=0;function de(){return ne+=1,ne}function G(t){let{bridge:e}=S(),[r,o]=le({status:"idle"});return se(()=>{if(!t){o({status:"idle"});return}let a=!1,s;o({status:"loading"});let n=de();return e.request({tag:"asset.request",requestId:n,assetId:t},1e4).then(i=>{if(a)return;if(!i||i.tag!=="asset.data"){o({status:"error",error:"timeout"});return}if(!i.bytes){o({status:"error",error:i.error??"not_found"});return}let l=new Blob([i.bytes],{type:i.mime??"application/octet-stream"});s=URL.createObjectURL(l),o({status:"ready",url:s})}),()=>{a=!0,s&&URL.revokeObjectURL(s)}},[e,t]),r}function ce(){let{bridge:t}=S();return ie(()=>{let e=async(r,o,a)=>{let s=de(),n=await t.request({tag:"audio",op:r,requestId:s,cue:o,volume:a?.volume,loop:a?.loop,fadeMs:a?.fadeMs},1e4);return!n||n.tag!=="audio"?{ok:!1,code:"unsupported"}:{ok:n.result?.ok??!1,code:n.result?.code}};return{play:(r,o)=>e("play",r,o),stop:r=>e("stop",r??"").then(()=>{}),setVolume:(r,o)=>e("volume",r,{volume:o}).then(()=>{})}},[t])}function Kt(t){let{bridge:e}=S(),[r,o]=le(void 0);return se(()=>e.onMessage(s=>{s.tag==="scene.summary"&&s.sceneId===t&&o(s.summary)}),[e,t]),ie(()=>{if(!r)return{status:"unavailable",tier:null,backend:null};let a=r.contextLosses>r.recoveries,s=r.backend==="canvas2d"||r.qualityTier==="potato";return{status:a?"context-lost":s?"degraded":"ready",tier:r.qualityTier,backend:r.backend,summary:r}},[r])}import{jsx as f,jsxs as N}from"react/jsx-runtime";function Qt({padding:t="lg",radius:e="md",background:r="surface",border:o="border",shadow:a="sm",accentBar:s=!1,children:n}){return f("div",{className:"gf-card",style:c({"--gf-card-padding":x(t),"--gf-card-radius":P(e),"--gf-card-bg":u(r),"--gf-card-border":o===!1?"transparent":u(o),"--gf-card-shadow":A(a),"--gf-card-accent":s===!1?"transparent":u(s)}),children:n})}function Yt({tone:t="neutral",size:e="sm",children:r}){return f("span",{className:"gf-badge","data-size":e,style:c({"--gf-badge-tone":T(t)}),children:r})}function Zt({asset:t,alt:e="",fit:r="contain",width:o,height:a,radius:s="none",children:n}){let{status:i,url:l}=G(t);return N("div",{className:"gf-image","data-fit":r,style:c({"--gf-image-radius":P(s),"--gf-image-width":typeof o=="number"?o+"px":o,"--gf-image-height":typeof a=="number"?a+"px":a}),children:[i==="ready"&&l?f("img",{className:"gf-image-img",src:l,alt:e}):f("div",{className:"gf-image-placeholder","aria-label":e||void 0}),n]})}function $t({asset:t,name:e,size:r=96,speaking:o=!1,ringColor:a="accent",fallbackColor:s="surface",children:n}){let{status:i,url:l}=G(t??""),d=(e??"").trim().slice(0,1).toUpperCase();return N("div",{className:"gf-avatar","data-speaking":o?"1":"0",style:c({"--gf-avatar-size":r+"px","--gf-avatar-ring":u(a),"--gf-avatar-fallback":u(s)}),children:[i==="ready"&&l?f("img",{className:"gf-avatar-img",src:l,alt:e??""}):f("span",{className:"gf-avatar-initial",children:d}),n]})}var je=He(function({id:e,author:r,body:o,badge:a,at:s,tone:n,dense:i}){return N("li",{className:"gf-chat-row","data-dense":i?"1":"0",style:c({"--gf-chat-tone":n?T(n):void 0}),children:[a?f("span",{className:"gf-chat-badge",children:a}):null,f("span",{className:"gf-chat-author",children:r}),f("span",{className:"gf-chat-body",children:o}),s===void 0?null:f("span",{className:"gf-chat-at",children:new Date(s).toISOString().slice(11,16)}),f("span",{className:"gf-chat-id",hidden:!0,children:e})]})});function er({messages:t,max:e=8,dense:r=!1,empty:o,children:a}){let s=t.slice(Math.max(0,t.length-e));return s.length===0?f("div",{className:"gf-chat-empty",children:o??null}):N("ul",{className:"gf-chat-list",children:[s.map(n=>f(je,{id:n.id,author:n.author,body:n.body,badge:n.badge,at:n.at,tone:n.tone,dense:r},n.id)),a]})}function tr({items:t,dense:e=!1,empty:r,maxItems:o=100,children:a}){let s=t.slice(0,Math.max(0,o));return s.length===0?f("div",{className:"gf-list-empty",children:r??null}):N("ul",{className:"gf-list","data-dense":e?"1":"0",children:[s.map(n=>N("li",{className:"gf-list-row",style:c({"--gf-list-tone":n.tone?T(n.tone):void 0}),children:[n.leading?f("span",{className:"gf-list-leading",children:n.leading}):null,N("span",{className:"gf-list-text",children:[f("span",{className:"gf-list-title",children:n.title}),n.subtitle?f("span",{className:"gf-list-subtitle",children:n.subtitle}):null]}),n.trailing?f("span",{className:"gf-list-trailing",children:n.trailing}):null]},n.key)),a]})}function rr({columns:t,rows:e,empty:r,maxRows:o=50,children:a}){let s=t.slice(0,16),n=e.slice(0,Math.max(0,Math.min(o,200)));return n.length===0?f("div",{className:"gf-table-empty",children:r??null}):N("div",{className:"gf-table-wrap",children:[N("table",{className:"gf-table",children:[f("thead",{children:f("tr",{children:s.map(i=>f("th",{"data-align":i.align??"left",style:c({"--gf-table-column-width":typeof i.width=="number"?i.width+"px":i.width}),children:i.header},i.key))})}),f("tbody",{children:n.map(i=>f("tr",{children:s.map(l=>f("td",{"data-align":l.align??"left",children:i.cells[l.key]??null},l.key))},i.key))})]}),a]})}import{useMemo as fe}from"react";import{jsx as m,jsxs as k}from"react/jsx-runtime";function lr({label:t,value:e,delta:r,suffix:o,tone:a="neutral",size:s="xl",children:n}){return k("div",{className:"gf-stat",style:c({"--gf-stat-tone":T(a),"--gf-stat-size":V(s)}),children:[k("span",{className:"gf-stat-value",children:[e,o?m("span",{className:"gf-stat-suffix",children:o}):null]}),r===void 0?null:k("span",{className:"gf-stat-delta","data-direction":r>=0?"up":"down",children:[r>=0?"+":"",r]}),m("span",{className:"gf-stat-label",children:t}),n]})}function dr({value:t,max:e=100,min:r=0,tone:o="accent",showValue:a=!1,label:s,animated:n=!0,size:i=8}){let l=e>r?e:r+1,d=z(Number.isFinite(t)?t:r,r,l),g=(d-r)/(l-r)*100;return k("div",{className:"gf-progress-wrap",children:[s===void 0?null:m("span",{className:"gf-progress-label",children:s}),m("div",{className:"gf-progress","data-animated":n?"1":"0",style:c({"--gf-progress-tone":T(o),"--gf-progress-size":i+"px","--gf-progress-value":g+"%"}),role:"progressbar","aria-valuenow":d,"aria-valuemin":r,"aria-valuemax":l,children:m("div",{className:"gf-progress-fill"})}),a?m("span",{className:"gf-progress-value",children:Math.round(d)}):null]})}function cr({data:t,max:e,height:r=120,showAxis:o=!1,children:a}){let s=e??t.reduce((i,l)=>Math.max(i,l.value),0),n=s>0?s:1;return k("div",{className:"gf-barchart",style:c({"--gf-barchart-height":r+"px"}),children:[m("div",{className:"gf-barchart-bars",children:t.map(i=>m("div",{className:"gf-barchart-item",children:m("div",{className:"gf-barchart-bar",style:c({"--gf-barchart-bar-height":z(i.value/n*100,0,100)+"%","--gf-barchart-bar-color":i.color?u(i.color):"var(--gf-color-accent)"})})},i.key))}),o?m("div",{className:"gf-barchart-axis",children:t.map(i=>m("span",{className:"gf-barchart-tick",children:i.label},i.key))}):null,a]})}function fr({values:t,width:e=120,height:r=28,stroke:o="accent",fill:a=!1,min:s,max:n,children:i}){let l=t.slice(0,256),d=fe(()=>{let v=s??(l.length?Math.min(...l):0),h=n??(l.length?Math.max(...l):1);return{lowest:v,highest:h>v?h:v+1}},[l,s,n]),g=fe(()=>{if(l.length===0)return"";let v=l.length>1?e/(l.length-1):0;return l.map((h,C)=>{let Me=C*v,Ce=r-(h-d.lowest)/(d.highest-d.lowest)*r;return(C===0?"M":"L")+Me.toFixed(2)+" "+Ce.toFixed(2)}).join(" ")},[l,e,r,d]),b=g?g+" L"+e+" "+r+" L0 "+r+" Z":"";return k("svg",{className:"gf-sparkline",width:e,height:r,viewBox:"0 0 "+e+" "+r,role:"img",children:[a?m("path",{d:b,fill:u(o),fillOpacity:.16,stroke:"none"}):null,m("path",{d:g,fill:"none",stroke:u(o),strokeWidth:1.5,strokeLinecap:"round"}),i]})}function gr({remainingMs:t,totalMs:e,label:r,urgentBelowMs:o=1e4,format:a="clock",paused:s=!1}){let n=Math.max(0,Math.round(t)),i=!s&&n<=o,l=a==="seconds"?H(n):_(n);return k("div",{className:"gf-timer","data-urgent":i?"1":"0","data-paused":s?"1":"0",children:[r===void 0?null:m("span",{className:"gf-timer-label",children:r}),m("span",{className:"gf-timer-value",children:l}),e===void 0?null:k("span",{className:"gf-timer-total",children:["/ ",a==="seconds"?H(e):_(e)]})]})}function pr({label:t,value:e,align:r="left",children:o}){return k("div",{className:"gf-keyvalue","data-align":r,children:[m("span",{className:"gf-keyvalue-label",children:t}),m("span",{className:"gf-keyvalue-value",children:e}),o]})}function ur({rows:t,maxRows:e=10,highlightFirst:r=!0,children:o}){let a=t.slice(0,Math.max(0,e));return k("ol",{className:"gf-scoreboard",children:[a.map((s,n)=>k("li",{className:"gf-scoreboard-row","data-highlight":r&&n===0?"1":"0",children:[m("span",{className:"gf-scoreboard-place",children:s.place??n+1}),m("span",{className:"gf-scoreboard-name",children:s.name}),m("span",{className:"gf-scoreboard-score",children:s.score})]},s.key)),o]})}import{useEffect as pe,useMemo as Ke,useRef as ue,useState as Ge}from"react";function Fe(t){return t>=97&&t<=122||t>=48&&t<=57||t===95||t===45}function De(t){if(typeof t!="string"||t.length<1||t.length>64)return!1;for(let e=0;e<t.length;e+=1)if(!Fe(t.charCodeAt(e)))return!1;return!0}function E(t,e){return typeof t=="number"&&Number.isFinite(t)&&Math.abs(t)<=e}function qe(t){if(typeof t!="object"||t===null)return!1;let e=t;return E(e.x,1e5)&&E(e.y,1e5)&&E(e.width,1e5)&&E(e.height,1e5)}function ge(t){if(typeof t!="object"||t===null)return!1;let e=t;return e.tag!=="scene.mount"||!De(e.sceneId)||!qe(e.rect)||!E(e.z,1024)||e.fit!=="contain"&&e.fit!=="cover"&&e.fit!=="stretch"?!1:typeof e.visible=="boolean"}import{jsx as W,jsxs as he}from"react/jsx-runtime";var We="gf:scene-mount";function Je(t){ge(t)&&(typeof window>"u"||(window.parent&&window.parent!==window&&window.parent.postMessage(t,"*"),window.dispatchEvent(new CustomEvent(We,{detail:t}))))}function wr({sceneId:t,fit:e="contain",z:r=0,visible:o=!0,pointerEvents:a=!1,children:s}){let n=ue(null),[i,l]=Ge(null),d=ue("");return pe(()=>{let g=n.current;if(!g)return;let b=()=>{let h=g.getBoundingClientRect();l({x:h.left,y:h.top,width:h.width,height:h.height})};if(b(),typeof ResizeObserver>"u")return;let v=new ResizeObserver(b);return v.observe(g),window.addEventListener("scroll",b,!0),()=>{v.disconnect(),window.removeEventListener("scroll",b,!0)}},[t]),pe(()=>{if(!i)return;let g=[i.x,i.y,i.width,i.height].join(",");g!==d.current&&(d.current=g,Je({tag:"scene.mount",sceneId:t,rect:i,z:r,fit:e,visible:o}))},[i,t,r,e,o]),W("div",{className:"gf-scene-canvas",ref:n,"data-fit":e,"data-visible":o?"1":"0",style:c({"--gf-scene-z":String(r),"--gf-scene-pointer":a?"auto":"none"}),children:s})}function Sr({sceneId:t,count:e=0,atlas:r,blend:o="normal",children:a}){return he("div",{className:"gf-sprite-layer","data-blend":o,style:c({"--gf-sprite-count":String(e),"--gf-sprite-atlas":r??""}),"aria-hidden":"true",children:[W("span",{className:"gf-sprite-scene-id",hidden:!0,children:t}),a]})}var me=["#3b5cf6","#6bd586","#f2cf76","#f17471","#a2bcff","#7698fd"];function kr({preset:t="confetti",count:e=500,seed:r=1,intensity:o=1,children:a}){let s=Ke(()=>{let n=Z(r),i=Math.round(z(e,0,1e3)*z(o,0,4)),l=[];for(let d=0;d<i;d+=1)l.push({left:n()*100,delay:n()*4,duration:2.5+n()*3.5,size:4+n()*6,drift:(n()-.5)*240,color:me[Math.floor(n()*me.length)]??"#3b5cf6"});return l},[e,r,o]);return he("div",{className:"gf-confetti","data-preset":t,"aria-hidden":"true",children:[s.map((n,i)=>W("span",{className:"gf-particle",style:c({"--gf-particle-left":n.left+"%","--gf-particle-delay":n.delay+"s","--gf-particle-duration":n.duration+"s","--gf-particle-size":n.size+"px","--gf-particle-drift":n.drift+"px","--gf-particle-color":n.color})},i)),a]})}import{useEffect as Ue,useState as ye}from"react";import{jsx as O,jsxs as be}from"react/jsx-runtime";var Xe="webcam";function Er({cue:t,volume:e=1,loop:r=!1,autoplay:o=!1,fadeMs:a=0,onEnd:s,children:n}){let i=ce(),[l,d]=ye(!1),[g,b]=ye(void 0);return Ue(()=>{if(!o)return;let h=!1;return i.play(t,{volume:e,loop:r,fadeMs:a}).then(C=>{h||(d(C.ok),b(C.ok?void 0:C.code),C.ok&&s?.())}),()=>{h=!0}},[o,i,t,e,r,a,s]),be("div",{className:"gf-audio","data-playing":l?"1":"0",children:[O("button",{className:"gf-audio-button",type:"button",onClick:()=>{if(l){i.stop(t),d(!1);return}i.play(t,{volume:e,loop:r,fadeMs:a}).then(h=>{d(h.ok),b(h.ok?void 0:h.code),h.ok&&s?.()})},"aria-label":l?"stop":"play",children:l?"\u25A0":"\u25B6"}),O("span",{className:"gf-audio-cue",children:t}),g?O("span",{className:"gf-audio-error",children:g}):null,n]})}function Or({source:t,width:e=320,height:r=180,radius:o="md",border:a="border",mirror:s=!1,placeholder:n,children:i}){let{bridge:l}=S(),d=l.capabilities.includes(Xe);return be("div",{className:"gf-webcam","data-mirror":s?"1":"0",style:c({"--gf-webcam-width":e+"px","--gf-webcam-height":r+"px","--gf-webcam-radius":P(o),"--gf-webcam-border":a===!1?"transparent":u(a)}),children:[d&&t?O("video",{className:"gf-webcam-video",src:t,width:e,height:r,muted:!0,playsInline:!0,autoPlay:!0}):O("div",{className:"gf-webcam-placeholder",children:n??null}),i]})}var R=[{name:"Stage",category:"layout",props:["width","height","fit","background","safeArea","children"],description:"Root scaling box for the stream canvas."},{name:"Layer",category:"layout",props:["z","style","className","children"],description:"Absolute full-bleed stacking layer."},{name:"Anchor",category:"layout",props:["to","inset","children"],description:"Positions children against one stage edge."},{name:"Box",category:"layout",props:["padding","margin","background","radius","border","shadow","width","height","children"],description:"Generic box primitive."},{name:"Stack",category:"layout",props:["direction","gap","align","justify","wrap","children"],description:"Flex layout."},{name:"Row",category:"layout",props:["gap","align","justify","wrap","children"],description:"Row-oriented stack."},{name:"Grid",category:"layout",props:["columns","rows","gap","align","children"],description:"Grid layout."},{name:"Spacer",category:"layout",props:["size","grow"],description:"Flexible gap."},{name:"Divider",category:"layout",props:["orientation","inset","color","thickness"],description:"Hairline separator."},{name:"Text",category:"typography",props:["as","size","weight","color","align","maxLines","uppercase","shadow","tabular","children"],description:"Text run."},{name:"Icon",category:"typography",props:["name","size","color","strokeWidth"],description:"16x16 line glyph."},{name:"Card",category:"content",props:["padding","radius","background","border","shadow","accentBar","children"],description:"Raised surface."},{name:"Badge",category:"content",props:["tone","size","children"],description:"Small tag."},{name:"Image",category:"content",props:["asset","alt","fit","width","height","radius","children"],description:"Manifest asset image."},{name:"Avatar",category:"content",props:["asset","name","size","speaking","ringColor","fallbackColor","children"],description:"Circular identity."},{name:"Stat",category:"data",props:["label","value","delta","suffix","tone","size","children"],description:"Number with a label."},{name:"ProgressBar",category:"data",props:["value","max","min","tone","showValue","label","animated","size"],description:"Bounded progress track."},{name:"BarChart",category:"data",props:["data","max","height","showAxis","children"],description:"DOM bar chart."},{name:"Sparkline",category:"data",props:["values","width","height","stroke","fill","min","max","children"],description:"Compact trend line."},{name:"Timer",category:"data",props:["remainingMs","totalMs","label","urgentBelowMs","format","paused"],description:"Logic-time countdown."},{name:"Scoreboard",category:"data",props:["rows","maxRows","highlightFirst","children"],description:"Ranked list."},{name:"KeyValue",category:"data",props:["label","value","align","children"],description:"Label and value pair."},{name:"ChatList",category:"content",props:["messages","max","dense","empty","children"],description:"Chat tail."},{name:"List",category:"content",props:["items","dense","empty","maxItems","children"],description:"Vertical list of rows."},{name:"Table",category:"content",props:["columns","rows","empty","maxRows","children"],description:"Tabular rows."},{name:"SceneCanvas",category:"scene",props:["sceneId","fit","z","visible","pointerEvents","children"],description:"Placeholder rect for the privileged scene canvas."},{name:"SpriteLayer",category:"scene",props:["sceneId","count","atlas","blend","children"],description:"Declarative sprite batch hint."},{name:"Confetti",category:"scene",props:["preset","count","seed","intensity","children"],description:"Pure visual recipe."},{name:"AudioPlayer",category:"media",props:["cue","volume","loop","autoplay","fadeMs","onEnd","children"],description:"Proxy to the host audio engine."},{name:"WebcamFrame",category:"media",props:["source","width","height","radius","border","mirror","placeholder","children"],description:"Camera feed behind a capability grant."}],ve=R.map(t=>t.name);function Qe(t){return R.find(e=>e.name===t)}function Ye(t){return R.filter(e=>e.category===t)}var Hr=Object.freeze(Object.fromEntries(R.map(t=>[t.name,Object.freeze([...t.props])]))),jr=["layout","typography","content","data","scene","media"];var xe=`/* Goofs Factory overlay base stylesheet.
   Canonical source: src/css/base.ts. Generated copy: src/css/base.css. */
:root {
  color-scheme: dark;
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
  color-scheme: light;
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
  background: var(--gf-color-surface-alt);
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

.gf-audio-error {
  color: var(--gf-color-danger);
}

.gf-webcam {
  position: relative;
  width: var(--gf-webcam-width, 320px);
  height: var(--gf-webcam-height, 180px);
  overflow: hidden;
  border-radius: var(--gf-webcam-radius, 6px);
  border: 0.5px solid var(--gf-webcam-border, var(--gf-color-border));
  background: var(--gf-color-surface);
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
`;var we="data-gf-base";function Se(t=xe){if(typeof document>"u"||document.querySelector("style["+we+"]"))return;let e=document.createElement("style");e.setAttribute(we,""),e.textContent=t,document.head.appendChild(e)}import{Component as Ze}from"react";import{createRoot as $e}from"react-dom/client";import{jsx as L}from"react/jsx-runtime";function et(){let t=globalThis.__GOOF_BOOT__;return!t||typeof t!="object"?null:t}var J=class extends Ze{state={failed:!1};static getDerivedStateFromError(){return{failed:!0}}componentDidCatch(e,r){this.props.bridge.send({tag:"error",phase:"error-boundary",message:e.message,stack:e.stack,componentStack:r.componentStack??void 0})}render(){return this.state.failed?null:this.props.children}};function tt({view:t}){let{snapshot:e}=S();return e.hasState?L(t,{state:e.state,controls:e.controls}):null}var ke=new Set;function Ne(t,e,r,o){let a=e+":"+r;ke.has(a)||(ke.add(a),t.send({tag:"error",phase:e,message:r,stack:o}))}function rt(t){let e=o=>{Ne(t,"unhandled",o.message,o.error?.stack)},r=o=>{let a=o.reason instanceof Error?o.reason.message:String(o.reason);Ne(t,"unhandled",a)};return window.addEventListener("error",e),window.addEventListener("unhandledrejection",r),()=>{window.removeEventListener("error",e),window.removeEventListener("unhandledrejection",r)}}async function ot(t){if(t.bridge)return t.bridge;let e=t.handshakeTimeoutMs??5e3;try{return await te(e)}catch{return B()}}async function at(t,e={}){Se();let r=e.root??document.getElementById("root")??document.body;if(!r)return;let o=await ot(e),a=et(),s=o.getSnapshot().theme??M,n=I(s);for(let[l,d]of Object.entries(n))document.documentElement.style.setProperty(l,d);o.subscribe(()=>{let l=o.getSnapshot().theme;if(l)for(let[d,g]of Object.entries(I(l)))document.documentElement.style.setProperty(d,g)}),e.state!==void 0&&o.setState(e.state,e.controls);let i=rt(o);$e(r).render(L(ae,{bridge:o,children:L(J,{bridge:o,children:L(tt,{view:t})})})),o.send({tag:"ready",protocol:1,nonce:a?.nonce??"",fingerprint:a?.fingerprint??"",bundleHash:a?.bundleHash??"",usedPrimitives:a?.usedPrimitives??[],usedAssets:a?.usedAssets??[],usedAudioCues:a?.usedAudioCues??[]}),window.addEventListener("pagehide",i,{once:!0})}export{ht as Anchor,Er as AudioPlayer,$t as Avatar,we as BASE_STYLE_ATTRIBUTE,Yt as Badge,cr as BarChart,yt as Box,p as CSS_VAR_PREFIX,Qt as Card,er as ChatList,kr as Confetti,St as Divider,xt as Grid,Tt as Icon,Zt as Image,pr as KeyValue,mt as Layer,tr as List,ae as OverlayProvider,dr as ProgressBar,vt as Row,We as SCENE_MOUNT_EVENT,wr as SceneCanvas,ur as Scoreboard,wt as Spacer,fr as Sparkline,Sr as SpriteLayer,bt as Stack,ut as Stage,lr as Stat,rr as Table,Pt as Text,gr as Timer,Xe as WEBCAM_CAPABILITY,Or as WebcamFrame,Ye as catalogByCategory,jr as catalogCategories,Qe as catalogEntry,Hr as catalogProps,z as clamp,u as colorVar,R as componentCatalog,ve as componentNames,M as defaultTokens,V as fontSizeVar,Q as fontWeightVar,_ as formatClock,H as formatSeconds,Rt as iconNames,Se as injectBaseStyles,dt as isFiniteNumber,y as kebabCase,Pe as lightTokens,at as mountView,Je as postSceneMount,P as radiusVar,X as resolveTokens,Z as seededRandom,A as shadowVar,x as spaceVar,c as styleVars,nt as themeTokens,Te as themes,I as tokenCssVars,lt as toneColor,T as toneVar,G as useAsset,ce as useAudio,Ft as useGoofState,S as useOverlay,Kt as useScene,qt as useTheme,Dt as useViewport};
