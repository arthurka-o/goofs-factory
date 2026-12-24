import{useEffect as Ae,useRef as _e,useState as Ie}from"react";var w={color:{bg:"#161616",bgDeep:"#080808",surface:"#242424",surfaceAlt:"#2e2e2e",overlay:"#3a3a3a",text:"#fafafa",textMuted:"#aeaeae",textFaint:"#808080",textInverse:"#161616",accent:"#3b5cf6",accentText:"#a2bcff",accentHover:"#c3d4fd",border:"#ffffff1a",borderMuted:"#ffffff14",borderStrong:"#ffffff33",focus:"#a2bcff",ok:"#6bd586",warn:"#f2cf76",danger:"#f17471",info:"#7698fd",track:"#ffffff14"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a",lg:"0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},Ee={color:{bg:"#ffffff",bgDeep:"#fafafa",surface:"#fafafa",surfaceAlt:"#f2f2f2",overlay:"#eeeeee",text:"#161616",textMuted:"#5c5c5c",textFaint:"#808080",textInverse:"#ffffff",accent:"#3b5cf6",accentText:"#3b5cf6",accentHover:"#0b34f4",border:"#0000001a",borderMuted:"#00000014",borderStrong:"#00000033",focus:"#7698fd",ok:"#198b43",warn:"#cb9f34",danger:"#b82d35",info:"#3250df",track:"#00000014"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #0000001a, 0 1px 2px -1px #00000014, 0 2px 4px #0000000a",lg:"0 0 0 0.5px #0000001a, 0 8px 16px #00000014, 0 16px 32px #0000000a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},Oe={dark:w,light:Ee};function gt(t){return Oe[t]}var Y=["color","font","space","radius","shadow","motion","z","safeArea"];function Q(t,e=w){if(typeof t!="object"||t===null)return e;for(let a of Object.keys(t))if(!Y.includes(a))throw new Error("unknown token group: "+a);let r={...e,color:{...e.color},font:{...e.font,size:{...e.font.size},weight:{...e.font.weight},lineHeight:{...e.font.lineHeight}},space:{...e.space},radius:{...e.radius},shadow:{...e.shadow},motion:{...e.motion},z:{...e.z},safeArea:{...e.safeArea}};for(let a of Y){let o=t[a];if(!o)continue;let i=r[a],n=o;for(let s of Object.keys(n)){if(!(s in i))throw new Error("unknown token: "+a+"."+s);let l=n[s];if(l===void 0)continue;let d=i[s];typeof d=="object"&&d!==null&&typeof l=="object"&&l!==null&&!Array.isArray(d)?i[s]={...d,...l}:i[s]=l}}return r}function v(t){return t.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase()}var m="--gf";function H(t){let e={};for(let[r,a]of Object.entries(t.color))e[m+"-color-"+v(r)]=a;for(let[r,a]of Object.entries(t.font.size))e[m+"-font-size-"+v(r)]=a+"px";for(let[r,a]of Object.entries(t.font.weight))e[m+"-font-weight-"+v(r)]=String(a);for(let[r,a]of Object.entries(t.font.lineHeight))e[m+"-font-line-height-"+v(r)]=String(a);e[m+"-font-family"]=t.font.family,e[m+"-font-mono"]=t.font.mono;for(let[r,a]of Object.entries(t.space))e[m+"-space-"+v(r)]=a+"px";for(let[r,a]of Object.entries(t.radius))e[m+"-radius-"+v(r)]=a+"px";for(let[r,a]of Object.entries(t.shadow))e[m+"-shadow-"+v(r)]=a;for(let[r,a]of Object.entries(t.motion)){let o=r==="easing"?"easing":v(r).replace(/ms$/,"-ms");e[m+"-motion-"+o]=String(a)}for(let[r,a]of Object.entries(t.z))e[m+"-z-"+v(r)]=String(a);return e[m+"-safe-area-inset"]=t.safeArea.inset+"px",e}function h(t){return"var("+m+"-color-"+v(t)+")"}function k(t){return typeof t=="number"?t+"px":"var("+m+"-space-"+v(t)+")"}function P(t){return"var("+m+"-radius-"+v(t)+")"}function _(t){return"var("+m+"-font-size-"+v(t)+")"}function $(t){return"var("+m+"-font-weight-"+v(t)+")"}function I(t){return"var("+m+"-shadow-"+v(t)+")"}var Z={neutral:"textMuted",accent:"accent",ok:"ok",warn:"warn",danger:"danger"};function mt(t){return Z[t]}function z(t){return"var("+m+"-color-"+v(Z[t])+")"}function T(t,e,r){return Number.isFinite(t)?Math.min(Math.max(t,e),r):e}function ht(t){return typeof t=="number"&&Number.isFinite(t)}function ee(t){let e=Math.trunc(t)>>>0||2654435769;return()=>{e=e+1831565813>>>0;let r=e;return r=Math.imul(r^r>>>15,r|1),r^=r+Math.imul(r^r>>>7,r|61),((r^r>>>14)>>>0)/4294967296}}function j(t){let e=Math.max(0,Math.trunc(t)),r=Math.floor(e/6e4),a=Math.floor(e%6e4/1e3);return r+":"+String(a).padStart(2,"0")}function D(t){return String(Math.max(0,Math.ceil(t/1e3)))}function f(t){let e={};for(let[r,a]of Object.entries(t))a!==void 0&&(e[r]=a);return e}import{jsx as S}from"react/jsx-runtime";function Ve(t,e,r,a,o){if(o==="none"||o==="fill"||t<=0||e<=0)return 1;let i=t/r,n=e/a;return o==="cover"?Math.max(i,n):Math.min(i,n)}function wt({width:t=1920,height:e=1080,fit:r="contain",background:a="transparent",safeArea:o=!0,children:i}){let n=_e(null),[s,l]=Ie(1);return Ae(()=>{let d=n.current;if(!d)return;let c=()=>{let x=d.getBoundingClientRect();l(Ve(x.width,x.height,t,e,r))};if(c(),typeof ResizeObserver>"u")return;let p=new ResizeObserver(c);return p.observe(d),()=>p.disconnect()},[t,e,r]),S("div",{className:"gf-stage-frame",ref:n,children:S("div",{className:"gf-stage","data-fit":r,"data-safe":o?"1":"0",style:f({"--gf-stage-width":t+"px","--gf-stage-height":e+"px","--gf-stage-scale":String(s),"--gf-stage-bg":a==="transparent"?"transparent":h(a)}),children:S("div",{className:"gf-stage-safe",children:i})})})}function kt({z:t=10,style:e,className:r,children:a}){let o=r?"gf-layer "+r:"gf-layer";return S("div",{className:o,style:{...e,zIndex:t},children:a})}function te({to:t,inset:e="md",children:r}){return S("div",{className:"gf-anchor gf-anchor-"+t,style:f({"--gf-anchor-inset":k(e)}),children:r})}function St({padding:t="none",margin:e="none",background:r,radius:a="none",border:o,shadow:i="none",width:n,height:s,children:l}){return S("div",{className:"gf-box",style:f({"--gf-box-padding":k(t),"--gf-box-margin":k(e),"--gf-box-bg":r===void 0||r==="transparent"?"transparent":h(r),"--gf-box-radius":P(a),"--gf-box-border":o===!1||o===void 0?"transparent":h(o),"--gf-box-shadow":I(i),"--gf-box-width":typeof n=="number"?n+"px":n,"--gf-box-height":typeof s=="number"?s+"px":s}),children:l})}function Nt({direction:t="column",gap:e="md",align:r="stretch",justify:a="start",wrap:o=!1,children:i}){return S("div",{className:"gf-stack","data-direction":t,"data-align":r,"data-justify":a,style:f({"--gf-stack-gap":k(e),"--gf-stack-wrap":o?"wrap":"nowrap"}),children:i})}function Mt({gap:t="md",align:e="center",justify:r="start",wrap:a=!1,children:o}){return S("div",{className:"gf-stack","data-direction":"row","data-align":e,"data-justify":r,style:f({"--gf-stack-gap":k(t),"--gf-stack-wrap":a?"wrap":"nowrap"}),children:o})}function Ct({columns:t,rows:e,gap:r="md",align:a="stretch",children:o}){let i=typeof t=="number"?Math.min(Math.max(Math.trunc(t),1),24):t,n=typeof e=="number"?Math.max(Math.trunc(e),1):e;return S("div",{className:"gf-grid","data-align":a,"data-rows":n===void 0?"0":"1",style:f({"--gf-grid-columns":typeof i=="number"?String(i):void 0,"--gf-grid-template":typeof i=="number"?void 0:i,"--gf-grid-rows":n===void 0?void 0:String(n),"--gf-grid-gap":k(r)}),children:o})}function Tt({size:t="md",grow:e=!1}){return S("div",{className:"gf-spacer",style:f({"--gf-spacer-size":k(t),"--gf-spacer-grow":e?"1":"0"})})}function Rt({orientation:t="horizontal",inset:e="none",color:r="border",thickness:a=1}){return S("div",{className:"gf-divider","data-orientation":t,style:f({"--gf-divider-inset":k(e),"--gf-divider-color":h(r),"--gf-divider-thickness":a+"px"})})}import{jsx as q}from"react/jsx-runtime";function At({as:t="span",size:e="lg",weight:r="regular",color:a="text",align:o="left",maxLines:i,uppercase:n=!1,shadow:s=!1,tabular:l=!1,children:d}){return q(t,{className:"gf-text","data-uppercase":n?"1":"0","data-tabular":l?"1":"0",style:f({"--gf-text-size":_(e),"--gf-text-weight":$(r),"--gf-text-color":h(a),"--gf-text-align":o,"--gf-text-shadow":s?"var(--gf-shadow-sm)":"none","--gf-text-lines":i===void 0?void 0:String(i)}),children:d})}var F={dot:"M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z",check:"M3 8.5l3.2 3.2L13 5",x:"M4 4l8 8M12 4l-8 8",chevronRight:"M6 3.5L10.5 8 6 12.5",chevronDown:"M3.5 6L8 10.5 12.5 6",chevronLeft:"M10 3.5L5.5 8 10 12.5",arrowUp:"M8 12.5V3.5M4 7.5L8 3.5l4 4",arrowDown:"M8 3.5v9M4 8.5l4 4 4-4",plus:"M8 3.5v9M3.5 8h9",minus:"M3.5 8h9",star:"M8 2.5l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.8l4-.6z",heart:"M8 13S2.5 9.6 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.5 9.6 8 13 8 13z",bolt:"M9 2L4 8.5h3L7 14l5-6.5H9z",trophy:"M5 3h6v3a3 3 0 01-6 0zM5 4H3v1.5A2.5 2.5 0 005.5 8M11 4h2v1.5A2.5 2.5 0 0110.5 8M8 9v3M6 13h4",skull:"M8 2.5c3 0 5 2.1 5 4.8 0 1.6-.7 2.5-1.5 3.1v1.6h-7V10.4C4 9.8 3 8.9 3 7.3 3 4.6 5 2.5 8 2.5zM6 7.5h.01M10 7.5h.01",chat:"M3 4.5h10v6H7l-3 2v-2H3z",user:"M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3.5 13a4.5 4.5 0 019 0",mic:"M8 2.5a1.8 1.8 0 011.8 1.8v3.4a1.8 1.8 0 11-3.6 0V4.3A1.8 1.8 0 018 2.5zM4.5 7.8a3.5 3.5 0 007 0M8 11.3v2.2",music:"M6 12V4l6-1.5V11M6 12a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zM12 11a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z",clock:"M8 3a5 5 0 100 10A5 5 0 008 3zM8 5.5V8l2 1.5",play:"M5.5 3.5l7 4.5-7 4.5z",pause:"M6 3.5v9M10 3.5v9",stop:"M4.5 4.5h7v7h-7z",volume:"M4 6h2.5L9 3.5v9L6.5 10H4zM11 6.2a2.6 2.6 0 010 3.6",camera:"M3 5.5h3l1-1.5h2l1 1.5h3v7H3zM8 9a1.8 1.8 0 100-3.6A1.8 1.8 0 008 9z",warn:"M8 2.5l6 10.5H2zM8 6.5v3.5M8 11.8h.01",info:"M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 7v3.5M8 5h.01",settings:"M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",target:"M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",flame:"M8 2.5s3 2.2 3 5a3 3 0 11-6 0c0-1.2.6-2 1-2.6 0 1 .6 1.6 1.2 1.6.8 0 1.2-.7 1.2-1.8 0-.7-.4-1.4-.4-2.2z"};function _t({name:t,size:e=16,color:r="text",strokeWidth:a=1}){let o=F[t]??F.dot;return q("svg",{className:"gf-icon",width:e,height:e,viewBox:"0 0 16 16",fill:"none","aria-hidden":"true",focusable:"false",style:{stroke:h(r)},children:q("path",{d:o,strokeWidth:a,strokeLinecap:"round",strokeLinejoin:"round"})})}var It=Object.keys(F);import{memo as qe}from"react";import{useEffect as de,useMemo as ce,useState as fe}from"react";import{createContext as He,useCallback as ne,useContext as je,useSyncExternalStore as De}from"react";var Le={width:1920,height:1080,dpr:1};function ae(){return{state:null,hasState:!1,controls:{},viewport:Le,theme:void 0,rev:0}}function re(t){if(!(!t||typeof t!="object"||Array.isArray(t)))try{return Q(t,w)}catch{return}}var K=class{mode="host";port=null;listeners=new Set;messageHandlers=new Set;pending=new Map;snapshot=ae();capabilityList=[];disposed=!1;get capabilities(){return this.capabilityList}getSnapshot(){return this.snapshot}setState(e,r){this.snapshot={...this.snapshot,state:e,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1},this.emit()}subscribe(e){return this.listeners.add(e),()=>{this.listeners.delete(e)}}onMessage(e){return this.messageHandlers.add(e),()=>{this.messageHandlers.delete(e)}}send(e){this.port?.postMessage(e)}request(e,r){let a="requestId"in e?e.requestId:void 0;return a===void 0?(this.send(e),Promise.resolve(null)):new Promise(o=>{let i=setTimeout(()=>{this.pending.delete(a),o(null)},r);this.pending.set(a,{resolve:o,timer:i}),this.send(e)})}dispose(){this.disposed=!0;for(let e of this.pending.values())clearTimeout(e.timer),e.resolve(null);this.pending.clear(),this.listeners.clear(),this.messageHandlers.clear(),this.port?.close(),this.port=null}adopt(e,r,a,o){this.port=e,this.capabilityList=r,e.onmessage=n=>{this.handle(n.data)},e.start();let i=re(a);this.snapshot={...this.snapshot,theme:i??this.snapshot.theme,viewport:o??this.snapshot.viewport},this.emit()}handle(e){if(!e||typeof e!="object")return;for(let a of this.messageHandlers)a(e);let r=e;if(typeof r.requestId=="number"){let a=this.pending.get(r.requestId);a&&(clearTimeout(a.timer),this.pending.delete(r.requestId),a.resolve(e))}e.tag==="state"?this.snapshot={...this.snapshot,state:e.state,hasState:!0,controls:e.controls??this.snapshot.controls,theme:re(e.theme)??this.snapshot.theme,rev:e.rev}:e.tag==="controls"?this.snapshot={...this.snapshot,controls:e.controls,rev:e.rev}:e.tag==="resize"&&(this.snapshot={...this.snapshot,viewport:{width:e.width,height:e.height,dpr:e.dpr}}),this.emit()}emit(){if(!this.disposed)for(let e of this.listeners)e()}},W=class{mode="standalone";capabilities=[];listeners=new Set;messageHandlers=new Set;snapshot=ae();getSnapshot(){return this.snapshot}setState(e,r){this.snapshot={...this.snapshot,state:e,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1};for(let a of this.listeners)a()}subscribe(e){return this.listeners.add(e),()=>{this.listeners.delete(e)}}onMessage(e){return this.messageHandlers.add(e),()=>{this.messageHandlers.delete(e)}}send(e){let r="requestId"in e?e.requestId:void 0;if(r!==void 0){if(e.tag==="audio"){this.emit({tag:"audio",op:e.op,requestId:r,cue:e.cue,result:{ok:!1,code:"unsupported"}});return}e.tag==="asset.request"&&this.emit({tag:"asset.data",requestId:r,assetId:e.assetId,error:"not_available"})}}request(e,r){return new Promise(a=>{setTimeout(()=>a(null),Math.min(r,0))})}dispose(){this.listeners.clear()}emit(e){for(let r of this.messageHandlers)r(e);for(let r of this.listeners)r()}},G=null;function V(){return G||(G=new W),G}function Be(){let t=globalThis.__GOOF_BOOT__;return!t||typeof t!="object"?null:t}function oe(t){let e=Be();return!e||!e.nonce?Promise.reject(new Error("missing boot nonce")):new Promise((r,a)=>{let o=new K,i=!1,n=setTimeout(()=>{i||(i=!0,window.removeEventListener("message",s),a(new Error("host handshake timed out")))},t),s=l=>{if(i||l.source!==window.parent)return;let d=l.data;if(!d||d.tag!=="hello"||d.protocol!==1||d.nonce!==e.nonce)return;let c=l.ports[0];if(!c)return;i=!0,clearTimeout(n),window.removeEventListener("message",s);let p=l.data;o.adopt(c,p.capabilities??[],p.theme,p.viewport),r(o)};window.addEventListener("message",s)})}import{jsx as Fe}from"react/jsx-runtime";var ie=He(null);function se({bridge:t,children:e}){return Fe(ie.Provider,{value:{bridge:t,snapshot:t.getSnapshot()},children:e})}function N(){let e=je(ie)?.bridge??V(),r=ne(i=>e.subscribe(i),[e]),a=ne(()=>e.getSnapshot(),[e]),o=De(r,a,a);return{bridge:e,snapshot:o}}function Xt(){let{snapshot:t}=N();return t.state}function Ut(){let{snapshot:t}=N();return t.viewport}function Jt(){let{snapshot:t}=N();return t.theme??w}var le=0;function ge(){return le+=1,le}function X(t){let{bridge:e}=N(),[r,a]=fe({status:"idle"});return de(()=>{if(!t){a({status:"idle"});return}let o=!1,i;a({status:"loading"});let n=ge();return e.request({tag:"asset.request",requestId:n,assetId:t},1e4).then(s=>{if(o)return;if(!s||s.tag!=="asset.data"){a({status:"error",error:"timeout"});return}if(!s.bytes){a({status:"error",error:s.error??"not_found"});return}let l=new Blob([s.bytes],{type:s.mime??"application/octet-stream"});i=URL.createObjectURL(l),a({status:"ready",url:i})}),()=>{o=!0,i&&URL.revokeObjectURL(i)}},[e,t]),r}function pe(){let{bridge:t}=N();return ce(()=>{let e=async(r,a,o)=>{let i=ge(),n=await t.request({tag:"audio",op:r,requestId:i,cue:a,volume:o?.volume,loop:o?.loop,fadeMs:o?.fadeMs},1e4);return!n||n.tag!=="audio"?{ok:!1,code:"unsupported"}:{ok:n.result?.ok??!1,code:n.result?.code}};return{play:(r,a)=>e("play",r,a),stop:r=>e("stop",r??"").then(()=>{}),setVolume:(r,a)=>e("volume",r,{volume:a}).then(()=>{})}},[t])}function Yt(t){let{bridge:e}=N(),[r,a]=fe(void 0);return de(()=>e.onMessage(i=>{i.tag==="scene.summary"&&i.sceneId===t&&a(i.summary)}),[e,t]),ce(()=>{if(!r)return{status:"unavailable",tier:null,backend:null};let o=r.contextLosses>r.recoveries,i=r.backend==="canvas2d"||r.qualityTier==="potato";return{status:o?"context-lost":i?"degraded":"ready",tier:r.qualityTier,backend:r.backend,summary:r}},[r])}import{jsx as g,jsxs as C}from"react/jsx-runtime";function rr({padding:t="lg",radius:e="md",background:r="surface",border:a="border",shadow:o="sm",accentBar:i=!1,children:n}){return g("div",{className:"gf-card",style:f({"--gf-card-padding":k(t),"--gf-card-radius":P(e),"--gf-card-bg":h(r),"--gf-card-border":a===!1?"transparent":h(a),"--gf-card-shadow":I(o),"--gf-card-accent":i===!1?"transparent":h(i)}),children:n})}function ar({tone:t="neutral",size:e="sm",children:r}){return g("span",{className:"gf-badge","data-size":e,style:f({"--gf-badge-tone":z(t)}),children:r})}function or({asset:t,alt:e="",fit:r="contain",width:a,height:o,radius:i="none",children:n}){let{status:s,url:l}=X(t),d=s==="ready"&&l;return C("div",{className:"gf-image","data-fit":r,"data-status":s,style:f({"--gf-image-radius":P(i),"--gf-image-width":typeof a=="number"?a+"px":a,"--gf-image-height":typeof o=="number"?o+"px":o}),children:[d?g("img",{className:"gf-image-img",src:l,alt:e}):g("div",{className:"gf-image-placeholder","aria-label":e||void 0}),n]})}function nr({asset:t,name:e,size:r=96,speaking:a=!1,ringColor:o="accent",fallbackColor:i="surface",children:n}){let{status:s,url:l}=X(t??""),d=(e??"").trim().slice(0,1).toUpperCase();return C("div",{className:"gf-avatar","data-speaking":a?"1":"0",style:f({"--gf-avatar-size":r+"px","--gf-avatar-ring":h(o),"--gf-avatar-fallback":h(i)}),children:[s==="ready"&&l?g("img",{className:"gf-avatar-img",src:l,alt:e??""}):g("span",{className:"gf-avatar-initial",children:d}),n]})}var Ge=qe(function({id:e,author:r,body:a,badge:o,at:i,tone:n,dense:s}){return C("li",{className:"gf-chat-row","data-dense":s?"1":"0",style:f({"--gf-chat-tone":n?z(n):void 0}),children:[o?g("span",{className:"gf-chat-badge",children:o}):null,g("span",{className:"gf-chat-author",children:r}),g("span",{className:"gf-chat-body",children:a}),i===void 0?null:g("span",{className:"gf-chat-at",children:new Date(i).toISOString().slice(11,16)}),g("span",{className:"gf-chat-id",hidden:!0,children:e})]})});function ir({messages:t,max:e=8,dense:r=!1,empty:a,children:o}){let i=t.slice(Math.max(0,t.length-e));return i.length===0?g("div",{className:"gf-chat-empty",children:a??null}):C("ul",{className:"gf-chat-list",children:[i.map(n=>g(Ge,{id:n.id,author:n.author,body:n.body,badge:n.badge,at:n.at,tone:n.tone,dense:r},n.id)),o]})}function sr({items:t,dense:e=!1,empty:r,maxItems:a=100,children:o}){let i=t.slice(0,Math.max(0,a));return i.length===0?g("div",{className:"gf-list-empty",children:r??null}):C("ul",{className:"gf-list","data-dense":e?"1":"0",children:[i.map(n=>C("li",{className:"gf-list-row",style:f({"--gf-list-tone":n.tone?z(n.tone):void 0}),children:[n.leading?g("span",{className:"gf-list-leading",children:n.leading}):null,C("span",{className:"gf-list-text",children:[g("span",{className:"gf-list-title",children:n.title}),n.subtitle?g("span",{className:"gf-list-subtitle",children:n.subtitle}):null]}),n.trailing?g("span",{className:"gf-list-trailing",children:n.trailing}):null]},n.key)),o]})}function lr({columns:t,rows:e,empty:r,maxRows:a=50,children:o}){let i=t.slice(0,16),n=e.slice(0,Math.max(0,Math.min(a,200)));return n.length===0?g("div",{className:"gf-table-empty",children:r??null}):C("div",{className:"gf-table-wrap",children:[C("table",{className:"gf-table",children:[g("thead",{children:g("tr",{children:i.map(s=>g("th",{"data-align":s.align??"left",style:f({"--gf-table-column-width":typeof s.width=="number"?s.width+"px":s.width}),children:s.header},s.key))})}),g("tbody",{children:n.map(s=>g("tr",{children:i.map(l=>g("td",{"data-align":l.align??"left",children:s.cells[l.key]??null},l.key))},s.key))})]}),o]})}import{useMemo as ue}from"react";import{jsx as y,jsxs as M}from"react/jsx-runtime";function ur({label:t,value:e,delta:r,suffix:a,tone:o="neutral",size:i="xl",children:n}){return M("div",{className:"gf-stat",style:f({"--gf-stat-tone":z(o),"--gf-stat-size":_(i)}),children:[M("span",{className:"gf-stat-value",children:[e,a?y("span",{className:"gf-stat-suffix",children:a}):null]}),r===void 0?null:M("span",{className:"gf-stat-delta","data-direction":r>=0?"up":"down",children:[r>=0?"+":"",r]}),y("span",{className:"gf-stat-label",children:t}),n]})}function mr({value:t,max:e=100,min:r=0,tone:a="accent",showValue:o=!1,label:i,animated:n=!0,size:s=8}){let l=e>r?e:r+1,d=T(Number.isFinite(t)?t:r,r,l),c=(d-r)/(l-r)*100;return M("div",{className:"gf-progress-wrap",children:[i===void 0?null:y("span",{className:"gf-progress-label",children:i}),y("div",{className:"gf-progress","data-animated":n?"1":"0",style:f({"--gf-progress-tone":z(a),"--gf-progress-size":s+"px","--gf-progress-value":c+"%"}),role:"progressbar","aria-valuenow":d,"aria-valuemin":r,"aria-valuemax":l,children:y("div",{className:"gf-progress-fill"})}),o?y("span",{className:"gf-progress-value",children:Math.round(d)}):null]})}function hr({data:t,max:e,height:r=120,showAxis:a=!1,children:o}){let i=e??t.reduce((s,l)=>Math.max(s,l.value),0),n=i>0?i:1;return M("div",{className:"gf-barchart",style:f({"--gf-barchart-height":r+"px"}),children:[y("div",{className:"gf-barchart-bars",children:t.map(s=>y("div",{className:"gf-barchart-item",children:y("div",{className:"gf-barchart-bar",style:f({"--gf-barchart-bar-height":T(s.value/n*100,0,100)+"%","--gf-barchart-bar-color":s.color?h(s.color):"var(--gf-color-accent)"})})},s.key))}),a?y("div",{className:"gf-barchart-axis",children:t.map(s=>y("span",{className:"gf-barchart-tick",children:s.label},s.key))}):null,o]})}function yr({values:t,width:e=120,height:r=28,stroke:a="accent",fill:o=!1,min:i,max:n,children:s}){let l=t.slice(0,256),d=ue(()=>{let x=i??(l.length?Math.min(...l):0),u=n??(l.length?Math.max(...l):1);return{lowest:x,highest:u>x?u:x+1}},[l,i,n]),c=ue(()=>{if(l.length===0)return"";let x=l.length>1?e/(l.length-1):0;return l.map((u,R)=>{let Pe=R*x,ze=r-(u-d.lowest)/(d.highest-d.lowest)*r;return(R===0?"M":"L")+Pe.toFixed(2)+" "+ze.toFixed(2)}).join(" ")},[l,e,r,d]),p=c?c+" L"+e+" "+r+" L0 "+r+" Z":"";return M("svg",{className:"gf-sparkline",width:e,height:r,viewBox:"0 0 "+e+" "+r,role:"img",children:[o?y("path",{d:p,fill:h(a),fillOpacity:.16,stroke:"none"}):null,y("path",{d:c,fill:"none",stroke:h(a),strokeWidth:1.5,strokeLinecap:"round"}),s]})}function vr({remainingMs:t,totalMs:e,label:r,urgentBelowMs:a=1e4,format:o="clock",paused:i=!1}){let n=Math.max(0,Math.round(t)),s=!i&&n<=a,l=o==="seconds"?D(n):j(n);return M("div",{className:"gf-timer","data-urgent":s?"1":"0","data-paused":i?"1":"0",children:[r===void 0?null:y("span",{className:"gf-timer-label",children:r}),y("span",{className:"gf-timer-value",children:l}),e===void 0?null:M("span",{className:"gf-timer-total",children:["/ ",o==="seconds"?D(e):j(e)]})]})}function br({label:t,value:e,align:r="left",children:a}){return M("div",{className:"gf-keyvalue","data-align":r,children:[y("span",{className:"gf-keyvalue-label",children:t}),y("span",{className:"gf-keyvalue-value",children:e}),a]})}function xr({rows:t,maxRows:e=10,highlightFirst:r=!0,children:a}){let o=t.slice(0,Math.max(0,e));return M("ol",{className:"gf-scoreboard",children:[o.map((i,n)=>M("li",{className:"gf-scoreboard-row","data-highlight":r&&n===0?"1":"0",children:[y("span",{className:"gf-scoreboard-place",children:i.place??n+1}),y("span",{className:"gf-scoreboard-name",children:i.name}),y("span",{className:"gf-scoreboard-score",children:i.score})]},i.key)),a]})}import{useLayoutEffect as Ke,useRef as me}from"react";import{jsx as b,jsxs as E}from"react/jsx-runtime";var We=`
.gf-widget-frame {
  --ink: ${w.color.bg};
  --paper: ${w.color.text};
  --blue: var(--gf-color-accent);
  --enter: gf-widget-enter calc(var(--gf-motion-standard-ms) * 1ms) var(--gf-motion-easing) both;
  position: fixed;
  inset: 2.6em;
  overflow: hidden;
  pointer-events: none;
  font: var(--gf-font-weight-medium) min(100vw / 96, 100vh / 54) / 1.16 var(--gf-font-family);
  font-variant-numeric: tabular-nums;
  letter-spacing: -.02em;
  overflow-wrap: anywhere;
}
.gf-stage:not([data-fit="fill"]) .gf-widget-frame {
  font-size: min(var(--gf-stage-width) / 96, var(--gf-stage-height) / 54);
}
.gf-widget {
  width: 38em;
  min-width: 0;
  border-radius: .6em;
  overflow: hidden;
  background: var(--paper);
  color: var(--ink);
  animation: var(--enter);
}
.gf-widget[data-bars] { width: 45em }
.gf-widget header { background: var(--ink); color: var(--paper); padding-bottom: 1.75em }
.gf-widget-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: .6em 1em;
  padding-right: 2em;
}
.gf-widget-flag {
  display: flex;
  align-items: center;
  gap: 1em;
  min-height: 4em;
  padding: .5em 2.85em .5em 2em;
  background: var(--blue);
  clip-path: polygon(0 0, 100% 0, calc(100% - 1.35em) 100%, 0 100%);
}
.gf-widget-flag svg { width: 2em; height: 2em; flex: none }
.gf-widget-flag b { font-size: 1.85em; font-weight: 710 }
.gf-widget-meta { margin-left: auto; font-size: 1.8em; letter-spacing: -.015em }
.gf-widget-headline { margin: 1.35em 2em 0 }
.gf-widget-headline b { display: block; font-weight: 720; text-wrap: balance; line-height: 1.13; letter-spacing: -.036em }
.gf-widget-rows { padding: .35em 2em .45em }
.gf-widget-row { animation: var(--enter) }
.gf-widget-line { display: flex; align-items: center; gap: 1.6em; min-height: 5.25em }
.gf-widget-line small { flex: none; min-width: 1.45em; font-size: 1.75em; color: color-mix(in srgb, var(--ink) 70%, var(--paper)) }
.gf-widget-line span { font-size: 2.12em; font-weight: 590; letter-spacing: -.028em }
.gf-widget-line strong { margin-left: auto; font-size: 2.1em; letter-spacing: -.035em; font-weight: 740 }
.gf-widget-line svg { width: 2.4em; height: 2.4em; flex: none; color: var(--blue); animation: var(--enter) }
.gf-widget-line svg + span { font-weight: 750 }
.gf-widget-row + .gf-widget-row .gf-widget-line { border-top: .12em solid color-mix(in srgb, var(--ink) 16%, var(--paper)) }
.gf-widget-row[data-bar] { padding: 1.05em 0 }
.gf-widget-row[data-bar] .gf-widget-line { gap: 1em; min-height: 0; margin-bottom: .72em; border: 0 }
.gf-widget-track { height: .74em; background: color-mix(in srgb, var(--ink) 12%, var(--paper)) }
.gf-widget-fill {
  height: 100%;
  background: var(--blue);
  transform-origin: left;
  transition: transform calc(var(--gf-motion-slow-ms) * 1ms) var(--gf-motion-easing);
}
.gf-widget-rows:has([data-highlight]) [data-bar]:not([data-highlight]) .gf-widget-fill {
  background: var(--gf-color-text-faint);
}
@keyframes gf-widget-enter { from { opacity: 0; transform: translateY(.32em) } }
@media (prefers-reduced-motion: reduce) {
  .gf-widget-frame { --enter: none }
  .gf-widget-fill { transition: none }
}
`;function Xe({row:t}){let e=t.percent===void 0?void 0:T(t.percent,0,100);return E("div",{className:"gf-widget-row","data-bar":e!==void 0||void 0,"data-highlight":t.highlight||void 0,children:[E("div",{className:"gf-widget-line",children:[t.rank!==void 0&&b("small",{children:String(t.rank).padStart(2,"0")}),t.highlight&&b("svg",{viewBox:"0 0 24 24",fill:"none","aria-label":"\u2713",children:b("path",{d:"m3 12 6 6L21 5",stroke:"currentColor",strokeWidth:"3.6"})}),b("span",{children:t.label}),t.value!==void 0&&b("strong",{children:t.value})]}),e!==void 0&&b("div",{className:"gf-widget-track",role:"meter","aria-label":t.label,"aria-valuenow":e,"aria-valuemin":0,"aria-valuemax":100,children:b("div",{className:"gf-widget-fill",style:{transform:`scaleX(${e/100})`}})})]})}function Tr({label:t,headline:e,meta:r,rows:a=[],position:o="top-left"}){let i=me(null),n=me(null),s=a.some(c=>c.percent!==void 0),l=String(e).length,d=s?"2.8em":l>18?"2.2em":l>13?"2.6em":"3.6em";return Ke(()=>{let c=i.current,p=n.current;if(!c||!p)return;let x=()=>{p.style.scale=String(Math.min(1,c.clientHeight/Math.max(1,p.offsetHeight)))};x();let u=new ResizeObserver(x);return u.observe(c),u.observe(p),()=>u.disconnect()},[]),E("div",{ref:i,className:"gf-widget-frame",children:[b("style",{href:"gf-info-widget",precedence:"default",children:We}),b(te,{to:o,inset:0,children:E("section",{ref:n,className:"gf-widget","data-bars":s||void 0,style:{transformOrigin:o.replace("-"," ")},children:[E("header",{children:[E("div",{className:"gf-widget-strip",children:[E("div",{className:"gf-widget-flag",children:[b("svg",{"aria-hidden":"true",viewBox:"0 0 20 20",fill:"currentColor",children:b("path",{d:s?"M1 10h4v9H1zM8 1h4v18H8zM15 6h4v13h-4z":"M1 4h11V.5L20 6l-8 5.5V8H1zM1 12h7v3H1zM1 17h12v2.5H1z"})}),b("b",{children:t})]}),r!=null&&b("span",{className:"gf-widget-meta",children:r})]}),b("div",{className:"gf-widget-headline",children:b("b",{style:{fontSize:d},children:e})})]}),a.length>0&&b("div",{className:"gf-widget-rows",children:a.map(c=>b(Xe,{row:c},c.key))})]})})]})}import{useEffect as ye,useMemo as Qe,useRef as ve,useState as $e}from"react";function Ue(t){return t>=97&&t<=122||t>=48&&t<=57||t===95||t===45}function Je(t){if(typeof t!="string"||t.length<1||t.length>64)return!1;for(let e=0;e<t.length;e+=1)if(!Ue(t.charCodeAt(e)))return!1;return!0}function A(t,e){return typeof t=="number"&&Number.isFinite(t)&&Math.abs(t)<=e}function Ye(t){if(typeof t!="object"||t===null)return!1;let e=t;return A(e.x,1e5)&&A(e.y,1e5)&&A(e.width,1e5)&&A(e.height,1e5)}function he(t){if(typeof t!="object"||t===null)return!1;let e=t;return e.tag!=="scene.mount"||!Je(e.sceneId)||!Ye(e.rect)||!A(e.z,1024)||e.fit!=="contain"&&e.fit!=="cover"&&e.fit!=="stretch"?!1:typeof e.visible=="boolean"}import{jsx as U,jsxs as xe}from"react/jsx-runtime";var Ze="gf:scene-mount";function et(t){he(t)&&(typeof window>"u"||(window.parent&&window.parent!==window&&window.parent.postMessage(t,"*"),window.dispatchEvent(new CustomEvent(Ze,{detail:t}))))}function _r({sceneId:t,fit:e="contain",z:r=0,visible:a=!0,pointerEvents:o=!1,children:i}){let n=ve(null),[s,l]=$e(null),d=ve("");return ye(()=>{let c=n.current;if(!c)return;let p=()=>{let u=c.getBoundingClientRect();l({x:u.left,y:u.top,width:u.width,height:u.height})};if(p(),typeof ResizeObserver>"u")return;let x=new ResizeObserver(p);return x.observe(c),window.addEventListener("scroll",p,!0),()=>{x.disconnect(),window.removeEventListener("scroll",p,!0)}},[t]),ye(()=>{if(!s)return;let c=[s.x,s.y,s.width,s.height].join(",");c!==d.current&&(d.current=c,et({tag:"scene.mount",sceneId:t,rect:s,z:r,fit:e,visible:a}))},[s,t,r,e,a]),U("div",{className:"gf-scene-canvas",ref:n,"data-fit":e,"data-visible":a?"1":"0",style:f({"--gf-scene-z":String(r),"--gf-scene-pointer":o?"auto":"none"}),children:i})}function Ir({sceneId:t,count:e=0,atlas:r,blend:a="normal",children:o}){return xe("div",{className:"gf-sprite-layer","data-blend":a,style:f({"--gf-sprite-count":String(e),"--gf-sprite-atlas":r??""}),"aria-hidden":"true",children:[U("span",{className:"gf-sprite-scene-id",hidden:!0,children:t}),o]})}var be=["#3b5cf6","#6bd586","#f2cf76","#f17471","#a2bcff","#7698fd"];function Vr({preset:t="confetti",count:e=500,seed:r=1,intensity:a=1,children:o}){let i=Qe(()=>{let n=ee(r),s=Math.round(T(e,0,1e3)*T(a,0,4)),l=[];for(let d=0;d<s;d+=1)l.push({left:n()*100,delay:n()*4,duration:2.5+n()*3.5,size:4+n()*6,drift:(n()-.5)*240,color:be[Math.floor(n()*be.length)]??"#3b5cf6"});return l},[e,r,a]);return xe("div",{className:"gf-confetti","data-preset":t,"aria-hidden":"true",children:[i.map((n,s)=>U("span",{className:"gf-particle",style:f({"--gf-particle-left":n.left+"%","--gf-particle-delay":n.delay+"s","--gf-particle-duration":n.duration+"s","--gf-particle-size":n.size+"px","--gf-particle-drift":n.drift+"px","--gf-particle-color":n.color})},s)),o]})}import{useEffect as tt,useState as we}from"react";import{jsx as L,jsxs as ke}from"react/jsx-runtime";var rt="webcam";function Gr({cue:t,volume:e=1,loop:r=!1,autoplay:a=!1,fadeMs:o=0,onEnd:i,children:n}){let s=pe(),[l,d]=we(!1),[c,p]=we(void 0);return tt(()=>{if(!a)return;let u=!1;return s.play(t,{volume:e,loop:r,fadeMs:o}).then(R=>{u||(d(R.ok),p(R.ok?void 0:R.code),R.ok&&i?.())}),()=>{u=!0}},[a,s,t,e,r,o,i]),ke("div",{className:"gf-audio","data-playing":l?"1":"0","data-error":c,children:[L("button",{className:"gf-audio-button",type:"button",onClick:()=>{if(l){s.stop(t),d(!1);return}s.play(t,{volume:e,loop:r,fadeMs:o}).then(u=>{d(u.ok),p(u.ok?void 0:u.code),u.ok&&i?.()})},"aria-label":l?"stop":"play",children:l?"\u25A0":"\u25B6"}),L("span",{className:"gf-audio-cue",children:t}),n]})}function Kr({source:t,width:e=320,height:r=180,radius:a="md",border:o="border",mirror:i=!1,placeholder:n,children:s}){let{bridge:l}=N(),d=l.capabilities.includes(rt),c=d&&!!t;return ke("div",{className:"gf-webcam","data-live":c?"1":"0","data-empty":!c&&n==null?"1":"0","data-mirror":i?"1":"0",style:f({"--gf-webcam-width":e+"px","--gf-webcam-height":r+"px","--gf-webcam-radius":P(a),"--gf-webcam-border":o===!1?"transparent":h(o)}),children:[d&&t?L("video",{className:"gf-webcam-video",src:t,width:e,height:r,muted:!0,playsInline:!0,autoPlay:!0}):L("div",{className:"gf-webcam-placeholder",children:n??null}),s]})}var O=[{name:"Stage",category:"layout",props:["width","height","fit","background","safeArea","children"],description:"Root scaling box for the stream canvas."},{name:"Layer",category:"layout",props:["z","style","className","children"],description:"Absolute full-bleed stacking layer."},{name:"Anchor",category:"layout",props:["to","inset","children"],description:"Positions children against one stage edge."},{name:"Box",category:"layout",props:["padding","margin","background","radius","border","shadow","width","height","children"],description:"Generic box primitive."},{name:"Stack",category:"layout",props:["direction","gap","align","justify","wrap","children"],description:"Flex layout."},{name:"Row",category:"layout",props:["gap","align","justify","wrap","children"],description:"Row-oriented stack."},{name:"Grid",category:"layout",props:["columns","rows","gap","align","children"],description:"Grid layout."},{name:"Spacer",category:"layout",props:["size","grow"],description:"Flexible gap."},{name:"Divider",category:"layout",props:["orientation","inset","color","thickness"],description:"Hairline separator."},{name:"Text",category:"typography",props:["as","size","weight","color","align","maxLines","uppercase","shadow","tabular","children"],description:"Text run."},{name:"Icon",category:"typography",props:["name","size","color","strokeWidth"],description:"16x16 line glyph."},{name:"Card",category:"content",props:["padding","radius","background","border","shadow","accentBar","children"],description:"Raised surface."},{name:"Badge",category:"content",props:["tone","size","children"],description:"Small tag."},{name:"Image",category:"content",props:["asset","alt","fit","width","height","radius","children"],description:"Manifest asset image."},{name:"Avatar",category:"content",props:["asset","name","size","speaking","ringColor","fallbackColor","children"],description:"Circular identity."},{name:"Stat",category:"data",props:["label","value","delta","suffix","tone","size","children"],description:"Number with a label."},{name:"InfoWidget",category:"data",props:["label","headline","meta","rows","position"],description:"Audience information with a headline, optional ranked rows and percentage bars."},{name:"ProgressBar",category:"data",props:["value","max","min","tone","showValue","label","animated","size"],description:"Bounded progress track."},{name:"BarChart",category:"data",props:["data","max","height","showAxis","children"],description:"DOM bar chart."},{name:"Sparkline",category:"data",props:["values","width","height","stroke","fill","min","max","children"],description:"Compact trend line."},{name:"Timer",category:"data",props:["remainingMs","totalMs","label","urgentBelowMs","format","paused"],description:"Logic-time countdown."},{name:"Scoreboard",category:"data",props:["rows","maxRows","highlightFirst","children"],description:"Ranked list."},{name:"KeyValue",category:"data",props:["label","value","align","children"],description:"Label and value pair."},{name:"ChatList",category:"content",props:["messages","max","dense","empty","children"],description:"Chat tail."},{name:"List",category:"content",props:["items","dense","empty","maxItems","children"],description:"Vertical list of rows."},{name:"Table",category:"content",props:["columns","rows","empty","maxRows","children"],description:"Tabular rows."},{name:"SceneCanvas",category:"scene",props:["sceneId","fit","z","visible","pointerEvents","children"],description:"Placeholder rect for the privileged scene canvas."},{name:"SpriteLayer",category:"scene",props:["sceneId","count","atlas","blend","children"],description:"Declarative sprite batch hint."},{name:"Confetti",category:"scene",props:["preset","count","seed","intensity","children"],description:"Pure visual recipe."},{name:"AudioPlayer",category:"media",props:["cue","volume","loop","autoplay","fadeMs","onEnd","children"],description:"Proxy to the host audio engine."},{name:"WebcamFrame",category:"media",props:["source","width","height","radius","border","mirror","placeholder","children"],description:"Camera feed behind a capability grant."}],Se=O.map(t=>t.name);function at(t){return O.find(e=>e.name===t)}function ot(t){return O.filter(e=>e.category===t)}var $r=Object.freeze(Object.fromEntries(O.map(t=>[t.name,Object.freeze([...t.props])]))),Zr=["layout","typography","content","data","scene","media"];var Ne=`/* Goofs Factory overlay base stylesheet.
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
`;var Me="data-gf-base";function Ce(t=Ne){if(typeof document>"u"||document.querySelector("style["+Me+"]"))return;let e=document.createElement("style");e.setAttribute(Me,""),e.textContent=t,document.head.appendChild(e)}import{Component as nt}from"react";import{createRoot as it}from"react-dom/client";import{jsx as B}from"react/jsx-runtime";function st(){let t=globalThis.__GOOF_BOOT__;return!t||typeof t!="object"?null:t}var J=class extends nt{state={failed:!1};static getDerivedStateFromError(){return{failed:!0}}componentDidCatch(e,r){this.props.bridge.send({tag:"error",phase:"error-boundary",message:e.message,stack:e.stack,componentStack:r.componentStack??void 0})}render(){return this.state.failed?null:this.props.children}};function lt({view:t}){let{snapshot:e}=N();return e.hasState?B(t,{state:e.state,controls:e.controls}):null}var Te=new Set;function Re(t,e,r,a){let o=e+":"+r;Te.has(o)||(Te.add(o),t.send({tag:"error",phase:e,message:r,stack:a}))}function dt(t){let e=a=>{Re(t,"unhandled",a.message,a.error?.stack)},r=a=>{let o=a.reason instanceof Error?a.reason.message:String(a.reason);Re(t,"unhandled",o)};return window.addEventListener("error",e),window.addEventListener("unhandledrejection",r),()=>{window.removeEventListener("error",e),window.removeEventListener("unhandledrejection",r)}}async function ct(t){if(t.bridge)return t.bridge;let e=t.handshakeTimeoutMs??5e3;try{return await oe(e)}catch{return V()}}async function ft(t,e={}){Ce();let r=e.root??document.getElementById("root")??document.body;if(!r)return;let a=await ct(e),o=st(),i=a.getSnapshot().theme??w,n=H(i);for(let[l,d]of Object.entries(n))document.documentElement.style.setProperty(l,d);a.subscribe(()=>{let l=a.getSnapshot().theme;if(l)for(let[d,c]of Object.entries(H(l)))document.documentElement.style.setProperty(d,c)}),e.state!==void 0&&a.setState(e.state,e.controls);let s=dt(a);it(r).render(B(se,{bridge:a,children:B(J,{bridge:a,children:B(lt,{view:t})})})),a.send({tag:"ready",protocol:1,nonce:o?.nonce??"",fingerprint:o?.fingerprint??"",bundleHash:o?.bundleHash??"",usedPrimitives:o?.usedPrimitives??[],usedAssets:o?.usedAssets??[],usedAudioCues:o?.usedAudioCues??[]}),window.addEventListener("pagehide",s,{once:!0})}export{te as Anchor,Gr as AudioPlayer,nr as Avatar,Me as BASE_STYLE_ATTRIBUTE,ar as Badge,hr as BarChart,St as Box,m as CSS_VAR_PREFIX,rr as Card,ir as ChatList,Vr as Confetti,Rt as Divider,Ct as Grid,_t as Icon,or as Image,Tr as InfoWidget,br as KeyValue,kt as Layer,sr as List,se as OverlayProvider,mr as ProgressBar,Mt as Row,Ze as SCENE_MOUNT_EVENT,_r as SceneCanvas,xr as Scoreboard,Tt as Spacer,yr as Sparkline,Ir as SpriteLayer,Nt as Stack,wt as Stage,ur as Stat,lr as Table,At as Text,vr as Timer,rt as WEBCAM_CAPABILITY,Kr as WebcamFrame,ot as catalogByCategory,Zr as catalogCategories,at as catalogEntry,$r as catalogProps,T as clamp,h as colorVar,O as componentCatalog,Se as componentNames,w as defaultTokens,_ as fontSizeVar,$ as fontWeightVar,j as formatClock,D as formatSeconds,It as iconNames,Ce as injectBaseStyles,ht as isFiniteNumber,v as kebabCase,Ee as lightTokens,ft as mountView,et as postSceneMount,P as radiusVar,Q as resolveTokens,ee as seededRandom,I as shadowVar,k as spaceVar,f as styleVars,gt as themeTokens,Oe as themes,H as tokenCssVars,mt as toneColor,z as toneVar,X as useAsset,pe as useAudio,Xt as useGoofState,N as useOverlay,Yt as useScene,Jt as useTheme,Ut as useViewport};
