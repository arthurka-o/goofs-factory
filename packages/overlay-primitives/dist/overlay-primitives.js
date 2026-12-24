import{useEffect as _e,useRef as Le,useState as Be}from"react";var T={color:{bg:"#161616",bgDeep:"#080808",surface:"#242424",surfaceAlt:"#2e2e2e",overlay:"#3a3a3a",text:"#fafafa",textMuted:"#aeaeae",textFaint:"#808080",textInverse:"#161616",accent:"#3b5cf6",accentText:"#a2bcff",accentHover:"#c3d4fd",border:"#ffffff1a",borderMuted:"#ffffff14",borderStrong:"#ffffff33",focus:"#a2bcff",ok:"#6bd586",warn:"#f2cf76",danger:"#f17471",info:"#7698fd",track:"#ffffff14"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a",lg:"0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},Ve={color:{bg:"#ffffff",bgDeep:"#fafafa",surface:"#fafafa",surfaceAlt:"#f2f2f2",overlay:"#eeeeee",text:"#161616",textMuted:"#5c5c5c",textFaint:"#808080",textInverse:"#ffffff",accent:"#3b5cf6",accentText:"#3b5cf6",accentHover:"#0b34f4",border:"#0000001a",borderMuted:"#00000014",borderStrong:"#00000033",focus:"#7698fd",ok:"#198b43",warn:"#cb9f34",danger:"#b82d35",info:"#3250df",track:"#00000014"},font:{family:'"InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif',mono:'"OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace',size:{xs:13,sm:16,md:20,lg:28,xl:40,xxl:64,xxxl:96,display:144},weight:{regular:440,medium:530,bold:670},lineHeight:{tight:1.05,normal:1.3,relaxed:1.5}},space:{none:0,xxs:2,xs:4,sm:8,md:12,lg:16,xl:24,xxl:32,xxxl:64},radius:{none:0,xs:2,sm:4,md:6,lg:8,xl:10,pill:999},shadow:{none:"none",sm:"0 0 0 0.5px #0000001a, 0 1px 2px -1px #00000014, 0 2px 4px #0000000a",lg:"0 0 0 0.5px #0000001a, 0 8px 16px #00000014, 0 16px 32px #0000000a"},motion:{instantMs:0,fastMs:120,standardMs:200,slowMs:300,easing:"cubic-bezier(0.22, 1, 0.36, 1)"},z:{scene:0,content:10,overlay:20,veil:30,debug:40},safeArea:{inset:48}},Ie={dark:T,light:Ve};function pt(t){return Ie[t]}var Z=["color","font","space","radius","shadow","motion","z","safeArea"];function ee(t,e=T){if(typeof t!="object"||t===null)return e;for(let o of Object.keys(t))if(!Z.includes(o))throw new Error("unknown token group: "+o);let r={...e,color:{...e.color},font:{...e.font,size:{...e.font.size},weight:{...e.font.weight},lineHeight:{...e.font.lineHeight}},space:{...e.space},radius:{...e.radius},shadow:{...e.shadow},motion:{...e.motion},z:{...e.z},safeArea:{...e.safeArea}};for(let o of Z){let a=t[o];if(!a)continue;let s=r[o],n=a;for(let i of Object.keys(n)){if(!(i in s))throw new Error("unknown token: "+o+"."+i);let l=n[i];if(l===void 0)continue;let c=s[i];typeof c=="object"&&c!==null&&typeof l=="object"&&l!==null&&!Array.isArray(c)?s[i]={...c,...l}:s[i]=l}}return r}function x(t){return t.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase()}var u="--gf";function H(t){let e={};for(let[r,o]of Object.entries(t.color))e[u+"-color-"+x(r)]=o;for(let[r,o]of Object.entries(t.font.size))e[u+"-font-size-"+x(r)]=o+"px";for(let[r,o]of Object.entries(t.font.weight))e[u+"-font-weight-"+x(r)]=String(o);for(let[r,o]of Object.entries(t.font.lineHeight))e[u+"-font-line-height-"+x(r)]=String(o);e[u+"-font-family"]=t.font.family,e[u+"-font-mono"]=t.font.mono;for(let[r,o]of Object.entries(t.space))e[u+"-space-"+x(r)]=o+"px";for(let[r,o]of Object.entries(t.radius))e[u+"-radius-"+x(r)]=o+"px";for(let[r,o]of Object.entries(t.shadow))e[u+"-shadow-"+x(r)]=o;for(let[r,o]of Object.entries(t.motion)){let a=r==="easing"?"easing":x(r).replace(/ms$/,"-ms");e[u+"-motion-"+a]=String(o)}for(let[r,o]of Object.entries(t.z))e[u+"-z-"+x(r)]=String(o);return e[u+"-safe-area-inset"]=t.safeArea.inset+"px",e}function p(t){return"var("+u+"-color-"+x(t)+")"}function w(t){return typeof t=="number"?t+"px":"var("+u+"-space-"+x(t)+")"}function R(t){return"var("+u+"-radius-"+x(t)+")"}function O(t){return"var("+u+"-font-size-"+x(t)+")"}function V(t){return"var("+u+"-font-weight-"+x(t)+")"}function I(t){return"var("+u+"-shadow-"+x(t)+")"}var te={neutral:"textMuted",accent:"accent",ok:"ok",warn:"warn",danger:"danger"};function ht(t){return te[t]}function z(t){return"var("+u+"-color-"+x(te[t])+")"}function k(t,e,r){return Number.isFinite(t)?Math.min(Math.max(t,e),r):e}function yt(t){return typeof t=="number"&&Number.isFinite(t)}function re(t){let e=Math.trunc(t)>>>0||2654435769;return()=>{e=e+1831565813>>>0;let r=e;return r=Math.imul(r^r>>>15,r|1),r^=r+Math.imul(r^r>>>7,r|61),((r^r>>>14)>>>0)/4294967296}}function j(t){let e=Math.max(0,Math.trunc(t)),r=Math.floor(e/6e4),o=Math.floor(e%6e4/1e3);return r+":"+String(o).padStart(2,"0")}function D(t){return String(Math.max(0,Math.ceil(t/1e3)))}function f(t){let e={};for(let[r,o]of Object.entries(t))o!==void 0&&(e[r]=o);return e}import{jsx as S}from"react/jsx-runtime";function He(t,e,r,o,a){if(a==="none"||a==="fill"||t<=0||e<=0)return 1;let s=t/r,n=e/o;return a==="cover"?Math.max(s,n):Math.min(s,n)}function kt({width:t=1920,height:e=1080,fit:r="contain",background:o="transparent",safeArea:a=!0,children:s}){let n=Le(null),[i,l]=Be(1);return _e(()=>{let c=n.current;if(!c)return;let d=()=>{let v=c.getBoundingClientRect();l(He(v.width,v.height,t,e,r))};if(d(),typeof ResizeObserver>"u")return;let h=new ResizeObserver(d);return h.observe(c),()=>h.disconnect()},[t,e,r]),S("div",{className:"gf-stage-frame",ref:n,children:S("div",{className:"gf-stage","data-fit":r,"data-safe":a?"1":"0",style:f({"--gf-stage-width":t+"px","--gf-stage-height":e+"px","--gf-stage-scale":String(i),"--gf-stage-bg":o==="transparent"?"transparent":p(o)}),children:S("div",{className:"gf-stage-safe",children:s})})})}function St({z:t=10,style:e,className:r,children:o}){let a=r?"gf-layer "+r:"gf-layer";return S("div",{className:a,style:{...e,zIndex:t},children:o})}function Mt({to:t,inset:e="md",children:r}){return S("div",{className:"gf-anchor gf-anchor-"+t,style:f({"--gf-anchor-inset":w(e)}),children:r})}function Nt({padding:t="none",margin:e="none",background:r,radius:o="none",border:a,shadow:s="none",width:n,height:i,children:l}){return S("div",{className:"gf-box",style:f({"--gf-box-padding":w(t),"--gf-box-margin":w(e),"--gf-box-bg":r===void 0||r==="transparent"?"transparent":p(r),"--gf-box-radius":R(o),"--gf-box-border":a===!1||a===void 0?"transparent":p(a),"--gf-box-shadow":I(s),"--gf-box-width":typeof n=="number"?n+"px":n,"--gf-box-height":typeof i=="number"?i+"px":i}),children:l})}function Tt({direction:t="column",gap:e="md",align:r="stretch",justify:o="start",wrap:a=!1,children:s}){return S("div",{className:"gf-stack","data-direction":t,"data-align":r,"data-justify":o,style:f({"--gf-stack-gap":w(e),"--gf-stack-wrap":a?"wrap":"nowrap"}),children:s})}function Ct({gap:t="md",align:e="center",justify:r="start",wrap:o=!1,children:a}){return S("div",{className:"gf-stack","data-direction":"row","data-align":e,"data-justify":r,style:f({"--gf-stack-gap":w(t),"--gf-stack-wrap":o?"wrap":"nowrap"}),children:a})}function Pt({columns:t,rows:e,gap:r="md",align:o="stretch",children:a}){let s=typeof t=="number"?Math.min(Math.max(Math.trunc(t),1),24):t,n=typeof e=="number"?Math.max(Math.trunc(e),1):e;return S("div",{className:"gf-grid","data-align":o,"data-rows":n===void 0?"0":"1",style:f({"--gf-grid-columns":typeof s=="number"?String(s):void 0,"--gf-grid-template":typeof s=="number"?void 0:s,"--gf-grid-rows":n===void 0?void 0:String(n),"--gf-grid-gap":w(r)}),children:a})}function Rt({size:t="md",grow:e=!1}){return S("div",{className:"gf-spacer",style:f({"--gf-spacer-size":w(t),"--gf-spacer-grow":e?"1":"0"})})}function zt({orientation:t="horizontal",inset:e="none",color:r="border",thickness:o=1}){return S("div",{className:"gf-divider","data-orientation":t,style:f({"--gf-divider-inset":w(e),"--gf-divider-color":p(r),"--gf-divider-thickness":o+"px"})})}import{jsx as q}from"react/jsx-runtime";function It({as:t="span",size:e="lg",weight:r="regular",color:o="text",align:a="left",maxLines:s,uppercase:n=!1,shadow:i=!1,tabular:l=!1,children:c}){return q(t,{className:"gf-text","data-uppercase":n?"1":"0","data-tabular":l?"1":"0",style:f({"--gf-text-size":O(e),"--gf-text-weight":V(r),"--gf-text-color":p(o),"--gf-text-align":a,"--gf-text-shadow":i?"var(--gf-shadow-sm)":"none","--gf-text-lines":s===void 0?void 0:String(s)}),children:c})}var F={dot:"M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z",check:"M3 8.5l3.2 3.2L13 5",x:"M4 4l8 8M12 4l-8 8",chevronRight:"M6 3.5L10.5 8 6 12.5",chevronDown:"M3.5 6L8 10.5 12.5 6",chevronLeft:"M10 3.5L5.5 8 10 12.5",arrowUp:"M8 12.5V3.5M4 7.5L8 3.5l4 4",arrowDown:"M8 3.5v9M4 8.5l4 4 4-4",plus:"M8 3.5v9M3.5 8h9",minus:"M3.5 8h9",star:"M8 2.5l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.8l4-.6z",heart:"M8 13S2.5 9.6 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.5 9.6 8 13 8 13z",bolt:"M9 2L4 8.5h3L7 14l5-6.5H9z",trophy:"M5 3h6v3a3 3 0 01-6 0zM5 4H3v1.5A2.5 2.5 0 005.5 8M11 4h2v1.5A2.5 2.5 0 0110.5 8M8 9v3M6 13h4",skull:"M8 2.5c3 0 5 2.1 5 4.8 0 1.6-.7 2.5-1.5 3.1v1.6h-7V10.4C4 9.8 3 8.9 3 7.3 3 4.6 5 2.5 8 2.5zM6 7.5h.01M10 7.5h.01",chat:"M3 4.5h10v6H7l-3 2v-2H3z",user:"M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3.5 13a4.5 4.5 0 019 0",mic:"M8 2.5a1.8 1.8 0 011.8 1.8v3.4a1.8 1.8 0 11-3.6 0V4.3A1.8 1.8 0 018 2.5zM4.5 7.8a3.5 3.5 0 007 0M8 11.3v2.2",music:"M6 12V4l6-1.5V11M6 12a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zM12 11a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z",clock:"M8 3a5 5 0 100 10A5 5 0 008 3zM8 5.5V8l2 1.5",play:"M5.5 3.5l7 4.5-7 4.5z",pause:"M6 3.5v9M10 3.5v9",stop:"M4.5 4.5h7v7h-7z",volume:"M4 6h2.5L9 3.5v9L6.5 10H4zM11 6.2a2.6 2.6 0 010 3.6",camera:"M3 5.5h3l1-1.5h2l1 1.5h3v7H3zM8 9a1.8 1.8 0 100-3.6A1.8 1.8 0 008 9z",warn:"M8 2.5l6 10.5H2zM8 6.5v3.5M8 11.8h.01",info:"M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 7v3.5M8 5h.01",settings:"M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",target:"M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",flame:"M8 2.5s3 2.2 3 5a3 3 0 11-6 0c0-1.2.6-2 1-2.6 0 1 .6 1.6 1.2 1.6.8 0 1.2-.7 1.2-1.8 0-.7-.4-1.4-.4-2.2z"};function _t({name:t,size:e=16,color:r="text",strokeWidth:o=1}){let a=F[t]??F.dot;return q("svg",{className:"gf-icon",width:e,height:e,viewBox:"0 0 16 16",fill:"none","aria-hidden":"true",focusable:"false",style:{stroke:p(r)},children:q("path",{d:a,strokeWidth:o,strokeLinecap:"round",strokeLinejoin:"round"})})}var Lt=Object.keys(F);import{memo as Xe}from"react";import{useEffect as de,useMemo as fe,useState as ge}from"react";import{createContext as Fe,useCallback as se,useContext as qe,useSyncExternalStore as Ge}from"react";var je={width:1920,height:1080,dpr:1};function ae(){return{state:null,hasState:!1,controls:{},viewport:je,theme:void 0,rev:0}}function oe(t){if(!(!t||typeof t!="object"||Array.isArray(t)))try{return ee(t,T)}catch{return}}var K=class{mode="host";port=null;listeners=new Set;messageHandlers=new Set;pending=new Map;snapshot=ae();capabilityList=[];disposed=!1;get capabilities(){return this.capabilityList}getSnapshot(){return this.snapshot}setState(e,r){this.snapshot={...this.snapshot,state:e,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1},this.emit()}subscribe(e){return this.listeners.add(e),()=>{this.listeners.delete(e)}}onMessage(e){return this.messageHandlers.add(e),()=>{this.messageHandlers.delete(e)}}send(e){this.port?.postMessage(e)}request(e,r){let o="requestId"in e?e.requestId:void 0;return o===void 0?(this.send(e),Promise.resolve(null)):new Promise(a=>{let s=setTimeout(()=>{this.pending.delete(o),a(null)},r);this.pending.set(o,{resolve:a,timer:s}),this.send(e)})}dispose(){this.disposed=!0;for(let e of this.pending.values())clearTimeout(e.timer),e.resolve(null);this.pending.clear(),this.listeners.clear(),this.messageHandlers.clear(),this.port?.close(),this.port=null}adopt(e,r,o,a){this.port=e,this.capabilityList=r,e.onmessage=n=>{this.handle(n.data)},e.start();let s=oe(o);this.snapshot={...this.snapshot,theme:s??this.snapshot.theme,viewport:a??this.snapshot.viewport},this.emit()}handle(e){if(!e||typeof e!="object")return;for(let o of this.messageHandlers)o(e);let r=e;if(typeof r.requestId=="number"){let o=this.pending.get(r.requestId);o&&(clearTimeout(o.timer),this.pending.delete(r.requestId),o.resolve(e))}e.tag==="state"?this.snapshot={...this.snapshot,state:e.state,hasState:!0,controls:e.controls??this.snapshot.controls,theme:oe(e.theme)??this.snapshot.theme,rev:e.rev}:e.tag==="controls"?this.snapshot={...this.snapshot,controls:e.controls,rev:e.rev}:e.tag==="resize"&&(this.snapshot={...this.snapshot,viewport:{width:e.width,height:e.height,dpr:e.dpr}}),this.emit()}emit(){if(!this.disposed)for(let e of this.listeners)e()}},X=class{mode="standalone";capabilities=[];listeners=new Set;messageHandlers=new Set;snapshot=ae();getSnapshot(){return this.snapshot}setState(e,r){this.snapshot={...this.snapshot,state:e,hasState:!0,controls:r??this.snapshot.controls,rev:this.snapshot.rev+1};for(let o of this.listeners)o()}subscribe(e){return this.listeners.add(e),()=>{this.listeners.delete(e)}}onMessage(e){return this.messageHandlers.add(e),()=>{this.messageHandlers.delete(e)}}send(e){let r="requestId"in e?e.requestId:void 0;if(r!==void 0){if(e.tag==="audio"){this.emit({tag:"audio",op:e.op,requestId:r,cue:e.cue,result:{ok:!1,code:"unsupported"}});return}e.tag==="asset.request"&&this.emit({tag:"asset.data",requestId:r,assetId:e.assetId,error:"not_available"})}}request(e,r){return new Promise(o=>{setTimeout(()=>o(null),Math.min(r,0))})}dispose(){this.listeners.clear()}emit(e){for(let r of this.messageHandlers)r(e);for(let r of this.listeners)r()}},G=null;function _(){return G||(G=new X),G}function De(){let t=globalThis.__GOOF_BOOT__;return!t||typeof t!="object"?null:t}function ne(t){let e=De();return!e||!e.nonce?Promise.reject(new Error("missing boot nonce")):new Promise((r,o)=>{let a=new K,s=!1,n=setTimeout(()=>{s||(s=!0,window.removeEventListener("message",i),o(new Error("host handshake timed out")))},t),i=l=>{if(s||l.source!==window.parent)return;let c=l.data;if(!c||c.tag!=="hello"||c.protocol!==1||c.nonce!==e.nonce)return;let d=l.ports[0];if(!d)return;s=!0,clearTimeout(n),window.removeEventListener("message",i);let h=l.data;a.adopt(d,h.capabilities??[],h.theme,h.viewport),r(a)};window.addEventListener("message",i)})}import{jsx as Ke}from"react/jsx-runtime";var ie=Fe(null);function le({bridge:t,children:e}){return Ke(ie.Provider,{value:{bridge:t,snapshot:t.getSnapshot()},children:e})}function M(){let e=qe(ie)?.bridge??_(),r=se(s=>e.subscribe(s),[e]),o=se(()=>e.getSnapshot(),[e]),a=Ge(r,o,o);return{bridge:e,snapshot:a}}function Ut(){let{snapshot:t}=M();return t.state}function Jt(){let{snapshot:t}=M();return t.viewport}function Yt(){let{snapshot:t}=M();return t.theme??T}var ce=0;function pe(){return ce+=1,ce}function $(t){let{bridge:e}=M(),[r,o]=ge({status:"idle"});return de(()=>{if(!t){o({status:"idle"});return}let a=!1,s;o({status:"loading"});let n=pe();return e.request({tag:"asset.request",requestId:n,assetId:t},1e4).then(i=>{if(a)return;if(!i||i.tag!=="asset.data"){o({status:"error",error:"timeout"});return}if(!i.bytes){o({status:"error",error:i.error??"not_found"});return}let l=new Blob([i.bytes],{type:i.mime??"application/octet-stream"});s=URL.createObjectURL(l),o({status:"ready",url:s})}),()=>{a=!0,s&&URL.revokeObjectURL(s)}},[e,t]),r}function ue(){let{bridge:t}=M();return fe(()=>{let e=async(r,o,a)=>{let s=pe(),n=await t.request({tag:"audio",op:r,requestId:s,cue:o,volume:a?.volume,loop:a?.loop,fadeMs:a?.fadeMs},1e4);return!n||n.tag!=="audio"?{ok:!1,code:"unsupported"}:{ok:n.result?.ok??!1,code:n.result?.code}};return{play:(r,o)=>e("play",r,o),stop:r=>e("stop",r??"").then(()=>{}),setVolume:(r,o)=>e("volume",r,{volume:o}).then(()=>{})}},[t])}function Qt(t){let{bridge:e}=M(),[r,o]=ge(void 0);return de(()=>e.onMessage(s=>{s.tag==="scene.summary"&&s.sceneId===t&&o(s.summary)}),[e,t]),fe(()=>{if(!r)return{status:"unavailable",tier:null,backend:null};let a=r.contextLosses>r.recoveries,s=r.backend==="canvas2d"||r.qualityTier==="potato";return{status:a?"context-lost":s?"degraded":"ready",tier:r.qualityTier,backend:r.backend,summary:r}},[r])}import{jsx as g,jsxs as C}from"react/jsx-runtime";function ar({padding:t="lg",radius:e="md",background:r="surface",border:o="border",shadow:a="sm",accentBar:s=!1,children:n}){return g("div",{className:"gf-card",style:f({"--gf-card-padding":w(t),"--gf-card-radius":R(e),"--gf-card-bg":p(r),"--gf-card-border":o===!1?"transparent":p(o),"--gf-card-shadow":I(a),"--gf-card-accent":s===!1?"transparent":p(s)}),children:n})}function nr({tone:t="neutral",size:e="sm",children:r}){return g("span",{className:"gf-badge","data-size":e,style:f({"--gf-badge-tone":z(t)}),children:r})}function sr({asset:t,alt:e="",fit:r="contain",width:o,height:a,radius:s="none",children:n}){let{status:i,url:l}=$(t),c=i==="ready"&&l;return C("div",{className:"gf-image","data-fit":r,"data-status":i,style:f({"--gf-image-radius":R(s),"--gf-image-width":typeof o=="number"?o+"px":o,"--gf-image-height":typeof a=="number"?a+"px":a}),children:[c?g("img",{className:"gf-image-img",src:l,alt:e}):g("div",{className:"gf-image-placeholder","aria-label":e||void 0}),n]})}function ir({asset:t,name:e,size:r=96,speaking:o=!1,ringColor:a="accent",fallbackColor:s="surface",children:n}){let{status:i,url:l}=$(t??""),c=(e??"").trim().slice(0,1).toUpperCase();return C("div",{className:"gf-avatar","data-speaking":o?"1":"0",style:f({"--gf-avatar-size":r+"px","--gf-avatar-ring":p(a),"--gf-avatar-fallback":p(s)}),children:[i==="ready"&&l?g("img",{className:"gf-avatar-img",src:l,alt:e??""}):g("span",{className:"gf-avatar-initial",children:c}),n]})}var $e=Xe(function({id:e,author:r,body:o,badge:a,at:s,tone:n,dense:i}){return C("li",{className:"gf-chat-row","data-dense":i?"1":"0",style:f({"--gf-chat-tone":n?z(n):void 0}),children:[a?g("span",{className:"gf-chat-badge",children:a}):null,g("span",{className:"gf-chat-author",children:r}),g("span",{className:"gf-chat-body",children:o}),s===void 0?null:g("span",{className:"gf-chat-at",children:new Date(s).toISOString().slice(11,16)}),g("span",{className:"gf-chat-id",hidden:!0,children:e})]})});function lr({messages:t,max:e=8,dense:r=!1,empty:o,children:a}){let s=t.slice(Math.max(0,t.length-e));return s.length===0?g("div",{className:"gf-chat-empty",children:o??null}):C("ul",{className:"gf-chat-list",children:[s.map(n=>g($e,{id:n.id,author:n.author,body:n.body,badge:n.badge,at:n.at,tone:n.tone,dense:r},n.id)),a]})}function cr({items:t,dense:e=!1,empty:r,maxItems:o=100,children:a}){let s=t.slice(0,Math.max(0,o));return s.length===0?g("div",{className:"gf-list-empty",children:r??null}):C("ul",{className:"gf-list","data-dense":e?"1":"0",children:[s.map(n=>C("li",{className:"gf-list-row",style:f({"--gf-list-tone":n.tone?z(n.tone):void 0}),children:[n.leading?g("span",{className:"gf-list-leading",children:n.leading}):null,C("span",{className:"gf-list-text",children:[g("span",{className:"gf-list-title",children:n.title}),n.subtitle?g("span",{className:"gf-list-subtitle",children:n.subtitle}):null]}),n.trailing?g("span",{className:"gf-list-trailing",children:n.trailing}):null]},n.key)),a]})}function dr({columns:t,rows:e,empty:r,maxRows:o=50,children:a}){let s=t.slice(0,16),n=e.slice(0,Math.max(0,Math.min(o,200)));return n.length===0?g("div",{className:"gf-table-empty",children:r??null}):C("div",{className:"gf-table-wrap",children:[C("table",{className:"gf-table",children:[g("thead",{children:g("tr",{children:s.map(i=>g("th",{"data-align":i.align??"left",style:f({"--gf-table-column-width":typeof i.width=="number"?i.width+"px":i.width}),children:i.header},i.key))})}),g("tbody",{children:n.map(i=>g("tr",{children:s.map(l=>g("td",{"data-align":l.align??"left",children:i.cells[l.key]??null},l.key))},i.key))})]}),a]})}import{useMemo as me}from"react";import{jsx as m,jsxs as N}from"react/jsx-runtime";function hr({label:t,value:e,delta:r,suffix:o,tone:a="neutral",size:s="xl",children:n}){return N("div",{className:"gf-stat",style:f({"--gf-stat-tone":z(a),"--gf-stat-size":O(s)}),children:[N("span",{className:"gf-stat-value",children:[e,o?m("span",{className:"gf-stat-suffix",children:o}):null]}),r===void 0?null:N("span",{className:"gf-stat-delta","data-direction":r>=0?"up":"down",children:[r>=0?"+":"",r]}),m("span",{className:"gf-stat-label",children:t}),n]})}function yr({value:t,max:e=100,min:r=0,tone:o="accent",showValue:a=!1,label:s,animated:n=!0,size:i=8}){let l=e>r?e:r+1,c=k(Number.isFinite(t)?t:r,r,l),d=(c-r)/(l-r)*100;return N("div",{className:"gf-progress-wrap",children:[s===void 0?null:m("span",{className:"gf-progress-label",children:s}),m("div",{className:"gf-progress","data-animated":n?"1":"0",style:f({"--gf-progress-tone":z(o),"--gf-progress-size":i+"px","--gf-progress-value":d+"%"}),role:"progressbar","aria-valuenow":c,"aria-valuemin":r,"aria-valuemax":l,children:m("div",{className:"gf-progress-fill"})}),a?m("span",{className:"gf-progress-value",children:Math.round(c)}):null]})}function br({data:t,max:e,height:r=120,showAxis:o=!1,children:a}){let s=e??t.reduce((i,l)=>Math.max(i,l.value),0),n=s>0?s:1;return N("div",{className:"gf-barchart",style:f({"--gf-barchart-height":r+"px"}),children:[m("div",{className:"gf-barchart-bars",children:t.map(i=>m("div",{className:"gf-barchart-item",children:m("div",{className:"gf-barchart-bar",style:f({"--gf-barchart-bar-height":k(i.value/n*100,0,100)+"%","--gf-barchart-bar-color":i.color?p(i.color):"var(--gf-color-accent)"})})},i.key))}),o?m("div",{className:"gf-barchart-axis",children:t.map(i=>m("span",{className:"gf-barchart-tick",children:i.label},i.key))}):null,a]})}function xr({values:t,width:e=120,height:r=28,stroke:o="accent",fill:a=!1,min:s,max:n,children:i}){let l=t.slice(0,256),c=me(()=>{let v=s??(l.length?Math.min(...l):0),b=n??(l.length?Math.max(...l):1);return{lowest:v,highest:b>v?b:v+1}},[l,s,n]),d=me(()=>{if(l.length===0)return"";let v=l.length>1?e/(l.length-1):0;return l.map((b,P)=>{let Oe=P*v,Ae=r-(b-c.lowest)/(c.highest-c.lowest)*r;return(P===0?"M":"L")+Oe.toFixed(2)+" "+Ae.toFixed(2)}).join(" ")},[l,e,r,c]),h=d?d+" L"+e+" "+r+" L0 "+r+" Z":"";return N("svg",{className:"gf-sparkline",width:e,height:r,viewBox:"0 0 "+e+" "+r,role:"img",children:[a?m("path",{d:h,fill:p(o),fillOpacity:.16,stroke:"none"}):null,m("path",{d,fill:"none",stroke:p(o),strokeWidth:1.5,strokeLinecap:"round"}),i]})}function vr({remainingMs:t,totalMs:e,label:r,urgentBelowMs:o=1e4,format:a="clock",paused:s=!1}){let n=Math.max(0,Math.round(t)),i=!s&&n<=o,l=a==="seconds"?D(n):j(n);return N("div",{className:"gf-timer","data-urgent":i?"1":"0","data-paused":s?"1":"0",children:[r===void 0?null:m("span",{className:"gf-timer-label",children:r}),m("span",{className:"gf-timer-value",children:l}),e===void 0?null:N("span",{className:"gf-timer-total",children:["/ ",a==="seconds"?D(e):j(e)]})]})}function wr({label:t,value:e,align:r="left",children:o}){return N("div",{className:"gf-keyvalue","data-align":r,children:[m("span",{className:"gf-keyvalue-label",children:t}),m("span",{className:"gf-keyvalue-value",children:e}),o]})}function kr({rows:t,maxRows:e=10,highlightFirst:r=!0,children:o}){let a=t.slice(0,Math.max(0,e));return N("ol",{className:"gf-scoreboard",children:[a.map((s,n)=>N("li",{className:"gf-scoreboard-row","data-highlight":r&&n===0?"1":"0",children:[m("span",{className:"gf-scoreboard-place",children:s.place??n+1}),m("span",{className:"gf-scoreboard-name",children:s.name}),m("span",{className:"gf-scoreboard-score",children:s.score})]},s.key)),o]})}import{useEffect as ye,useMemo as Ye,useRef as be,useState as Qe}from"react";function We(t){return t>=97&&t<=122||t>=48&&t<=57||t===95||t===45}function Ue(t){if(typeof t!="string"||t.length<1||t.length>64)return!1;for(let e=0;e<t.length;e+=1)if(!We(t.charCodeAt(e)))return!1;return!0}function A(t,e){return typeof t=="number"&&Number.isFinite(t)&&Math.abs(t)<=e}function Je(t){if(typeof t!="object"||t===null)return!1;let e=t;return A(e.x,1e5)&&A(e.y,1e5)&&A(e.width,1e5)&&A(e.height,1e5)}function he(t){if(typeof t!="object"||t===null)return!1;let e=t;return e.tag!=="scene.mount"||!Ue(e.sceneId)||!Je(e.rect)||!A(e.z,1024)||e.fit!=="contain"&&e.fit!=="cover"&&e.fit!=="stretch"?!1:typeof e.visible=="boolean"}import{jsx as W,jsxs as ve}from"react/jsx-runtime";var Ze="gf:scene-mount";function et(t){he(t)&&(typeof window>"u"||(window.parent&&window.parent!==window&&window.parent.postMessage(t,"*"),window.dispatchEvent(new CustomEvent(Ze,{detail:t}))))}function Rr({sceneId:t,fit:e="contain",z:r=0,visible:o=!0,pointerEvents:a=!1,children:s}){let n=be(null),[i,l]=Qe(null),c=be("");return ye(()=>{let d=n.current;if(!d)return;let h=()=>{let b=d.getBoundingClientRect();l({x:b.left,y:b.top,width:b.width,height:b.height})};if(h(),typeof ResizeObserver>"u")return;let v=new ResizeObserver(h);return v.observe(d),window.addEventListener("scroll",h,!0),()=>{v.disconnect(),window.removeEventListener("scroll",h,!0)}},[t]),ye(()=>{if(!i)return;let d=[i.x,i.y,i.width,i.height].join(",");d!==c.current&&(c.current=d,et({tag:"scene.mount",sceneId:t,rect:i,z:r,fit:e,visible:o}))},[i,t,r,e,o]),W("div",{className:"gf-scene-canvas",ref:n,"data-fit":e,"data-visible":o?"1":"0",style:f({"--gf-scene-z":String(r),"--gf-scene-pointer":a?"auto":"none"}),children:s})}function zr({sceneId:t,count:e=0,atlas:r,blend:o="normal",children:a}){return ve("div",{className:"gf-sprite-layer","data-blend":o,style:f({"--gf-sprite-count":String(e),"--gf-sprite-atlas":r??""}),"aria-hidden":"true",children:[W("span",{className:"gf-sprite-scene-id",hidden:!0,children:t}),a]})}var xe=["#3b5cf6","#6bd586","#f2cf76","#f17471","#a2bcff","#7698fd"];function Er({preset:t="confetti",count:e=500,seed:r=1,intensity:o=1,children:a}){let s=Ye(()=>{let n=re(r),i=Math.round(k(e,0,1e3)*k(o,0,4)),l=[];for(let c=0;c<i;c+=1)l.push({left:n()*100,delay:n()*4,duration:2.5+n()*3.5,size:4+n()*6,drift:(n()-.5)*240,color:xe[Math.floor(n()*xe.length)]??"#3b5cf6"});return l},[e,r,o]);return ve("div",{className:"gf-confetti","data-preset":t,"aria-hidden":"true",children:[s.map((n,i)=>W("span",{className:"gf-particle",style:f({"--gf-particle-left":n.left+"%","--gf-particle-delay":n.delay+"s","--gf-particle-duration":n.duration+"s","--gf-particle-size":n.size+"px","--gf-particle-drift":n.drift+"px","--gf-particle-color":n.color})},i)),a]})}import{useEffect as tt,useState as we}from"react";import{jsx as L,jsxs as ke}from"react/jsx-runtime";var rt="webcam";function Hr({cue:t,volume:e=1,loop:r=!1,autoplay:o=!1,fadeMs:a=0,onEnd:s,children:n}){let i=ue(),[l,c]=we(!1),[d,h]=we(void 0);return tt(()=>{if(!o)return;let b=!1;return i.play(t,{volume:e,loop:r,fadeMs:a}).then(P=>{b||(c(P.ok),h(P.ok?void 0:P.code),P.ok&&s?.())}),()=>{b=!0}},[o,i,t,e,r,a,s]),ke("div",{className:"gf-audio","data-playing":l?"1":"0","data-error":d,children:[L("button",{className:"gf-audio-button",type:"button",onClick:()=>{if(l){i.stop(t),c(!1);return}i.play(t,{volume:e,loop:r,fadeMs:a}).then(b=>{c(b.ok),h(b.ok?void 0:b.code),b.ok&&s?.()})},"aria-label":l?"stop":"play",children:l?"\u25A0":"\u25B6"}),L("span",{className:"gf-audio-cue",children:t}),n]})}function jr({source:t,width:e=320,height:r=180,radius:o="md",border:a="border",mirror:s=!1,placeholder:n,children:i}){let{bridge:l}=M(),c=l.capabilities.includes(rt),d=c&&!!t;return ke("div",{className:"gf-webcam","data-live":d?"1":"0","data-empty":!d&&n==null?"1":"0","data-mirror":s?"1":"0",style:f({"--gf-webcam-width":e+"px","--gf-webcam-height":r+"px","--gf-webcam-radius":R(o),"--gf-webcam-border":a===!1?"transparent":p(a)}),children:[c&&t?L("video",{className:"gf-webcam-video",src:t,width:e,height:r,muted:!0,playsInline:!0,autoPlay:!0}):L("div",{className:"gf-webcam-placeholder",children:n??null}),i]})}var E=[{name:"Stage",category:"layout",props:["width","height","fit","background","safeArea","children"],description:"Root scaling box for the stream canvas."},{name:"Layer",category:"layout",props:["z","style","className","children"],description:"Absolute full-bleed stacking layer."},{name:"Anchor",category:"layout",props:["to","inset","children"],description:"Positions children against one stage edge."},{name:"Box",category:"layout",props:["padding","margin","background","radius","border","shadow","width","height","children"],description:"Generic box primitive."},{name:"Stack",category:"layout",props:["direction","gap","align","justify","wrap","children"],description:"Flex layout."},{name:"Row",category:"layout",props:["gap","align","justify","wrap","children"],description:"Row-oriented stack."},{name:"Grid",category:"layout",props:["columns","rows","gap","align","children"],description:"Grid layout."},{name:"Spacer",category:"layout",props:["size","grow"],description:"Flexible gap."},{name:"Divider",category:"layout",props:["orientation","inset","color","thickness"],description:"Hairline separator."},{name:"Text",category:"typography",props:["as","size","weight","color","align","maxLines","uppercase","shadow","tabular","children"],description:"Text run."},{name:"Icon",category:"typography",props:["name","size","color","strokeWidth"],description:"16x16 line glyph."},{name:"Card",category:"content",props:["padding","radius","background","border","shadow","accentBar","children"],description:"Raised surface."},{name:"Badge",category:"content",props:["tone","size","children"],description:"Small tag."},{name:"Image",category:"content",props:["asset","alt","fit","width","height","radius","children"],description:"Manifest asset image."},{name:"Avatar",category:"content",props:["asset","name","size","speaking","ringColor","fallbackColor","children"],description:"Circular identity."},{name:"Stat",category:"data",props:["label","value","delta","suffix","tone","size","children"],description:"Number with a label."},{name:"ProgressBar",category:"data",props:["value","max","min","tone","showValue","label","animated","size"],description:"Bounded progress track."},{name:"BarChart",category:"data",props:["data","max","height","showAxis","children"],description:"DOM bar chart."},{name:"Sparkline",category:"data",props:["values","width","height","stroke","fill","min","max","children"],description:"Compact trend line."},{name:"Timer",category:"data",props:["remainingMs","totalMs","label","urgentBelowMs","format","paused"],description:"Logic-time countdown."},{name:"Scoreboard",category:"data",props:["rows","maxRows","highlightFirst","children"],description:"Ranked list."},{name:"KeyValue",category:"data",props:["label","value","align","children"],description:"Label and value pair."},{name:"ChatList",category:"content",props:["messages","max","dense","empty","children"],description:"Chat tail."},{name:"List",category:"content",props:["items","dense","empty","maxItems","children"],description:"Vertical list of rows."},{name:"Table",category:"content",props:["columns","rows","empty","maxRows","children"],description:"Tabular rows."},{name:"SceneCanvas",category:"scene",props:["sceneId","fit","z","visible","pointerEvents","children"],description:"Placeholder rect for the privileged scene canvas."},{name:"SpriteLayer",category:"scene",props:["sceneId","count","atlas","blend","children"],description:"Declarative sprite batch hint."},{name:"Confetti",category:"scene",props:["preset","count","seed","intensity","children"],description:"Pure visual recipe."},{name:"AudioPlayer",category:"media",props:["cue","volume","loop","autoplay","fadeMs","onEnd","children"],description:"Proxy to the host audio engine."},{name:"WebcamFrame",category:"media",props:["source","width","height","radius","border","mirror","placeholder","children"],description:"Camera feed behind a capability grant."},{name:"Drawing",category:"content",props:["width","height","viewBox","style","children"],description:"SVG canvas for Shape and ArtText; coordinates default to pixels."},{name:"Shape",category:"content",props:["kind","x","y","rotate","opacity","fill","stroke","strokeWidth","shadow","width","height","radius","r","rx","ry","points","innerR","start","sweep","d"],description:"Inside Drawing: x/y set local origin (center for radial shapes). Arc degrees clockwise from top."},{name:"ArtText",category:"typography",props:["x","y","rotate","opacity","fill","stroke","strokeWidth","shadow","size","weight","mono","italic","spacing","anchor","path","children"],description:"Inside Drawing: baseline text with outer stroke and optional SVG path."}],Se=E.map(t=>t.name);function ot(t){return E.find(e=>e.name===t)}function at(t){return E.filter(e=>e.category===t)}var $r=Object.freeze(Object.fromEntries(E.map(t=>[t.name,Object.freeze([...t.props])]))),Wr=["layout","typography","content","data","scene","media"];var Me=`/* Goofs Factory overlay base stylesheet.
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
`;var Ne="data-gf-base";function Te(t=Me){if(typeof document>"u"||document.querySelector("style["+Ne+"]"))return;let e=document.createElement("style");e.setAttribute(Ne,""),e.textContent=t,document.head.appendChild(e)}import{Component as nt}from"react";import{createRoot as st}from"react-dom/client";import{jsx as B}from"react/jsx-runtime";function it(){let t=globalThis.__GOOF_BOOT__;return!t||typeof t!="object"?null:t}var U=class extends nt{state={failed:!1};static getDerivedStateFromError(){return{failed:!0}}componentDidCatch(e,r){this.props.bridge.send({tag:"error",phase:"error-boundary",message:e.message,stack:e.stack,componentStack:r.componentStack??void 0})}render(){return this.state.failed?null:this.props.children}};function lt({view:t}){let{snapshot:e}=M();return e.hasState?B(t,{state:e.state,controls:e.controls}):null}var Ce=new Set;function Pe(t,e,r,o){let a=e+":"+r;Ce.has(a)||(Ce.add(a),t.send({tag:"error",phase:e,message:r,stack:o}))}function ct(t){let e=o=>{Pe(t,"unhandled",o.message,o.error?.stack)},r=o=>{let a=o.reason instanceof Error?o.reason.message:String(o.reason);Pe(t,"unhandled",a)};return window.addEventListener("error",e),window.addEventListener("unhandledrejection",r),()=>{window.removeEventListener("error",e),window.removeEventListener("unhandledrejection",r)}}async function dt(t){if(t.bridge)return t.bridge;let e=t.handshakeTimeoutMs??5e3;try{return await ne(e)}catch{return _()}}async function ft(t,e={}){Te();let r=e.root??document.getElementById("root")??document.body;if(!r)return;let o=await dt(e),a=it(),s=o.getSnapshot().theme??T,n=H(s);for(let[l,c]of Object.entries(n))document.documentElement.style.setProperty(l,c);o.subscribe(()=>{let l=o.getSnapshot().theme;if(l)for(let[c,d]of Object.entries(H(l)))document.documentElement.style.setProperty(c,d)}),e.state!==void 0&&o.setState(e.state,e.controls);let i=ct(o);st(r).render(B(le,{bridge:o,children:B(U,{bridge:o,children:B(lt,{view:t})})})),o.send({tag:"ready",protocol:1,nonce:a?.nonce??"",fingerprint:a?.fingerprint??"",bundleHash:a?.bundleHash??"",usedPrimitives:a?.usedPrimitives??[],usedAssets:a?.usedAssets??[],usedAudioCues:a?.usedAudioCues??[]}),window.addEventListener("pagehide",i,{once:!0})}import{useId as ze}from"react";import{jsx as y,jsxs as Q}from"react/jsx-runtime";function go({width:t,height:e,viewBox:r,style:o,children:a}){return y("svg",{width:t,height:e,viewBox:r??`0 0 ${t} ${e}`,style:{display:"block",overflow:"visible",...o},children:a})}function Y(t){return typeof t=="string"&&Object.hasOwn(T.color,t)?p(t):"none"}function Re(t,e){if(typeof t=="string")return{value:t==="none"?t:Y(t)};let r=t.colors.slice(0,16);if(!r.length)return{value:"none"};let o=r.map((s,n)=>y("stop",{offset:n/Math.max(1,r.length-1),stopColor:Y(s)},n)),a=t.radial?y("radialGradient",{id:e,children:o}):y("linearGradient",{id:e,gradientTransform:`rotate(${t.angle??0} .5 .5)`,children:o});return{value:`url(#${e})`,definition:a}}function Ee({ink:t,open:e,children:r}){let o=ze(),{x:a=0,y:s=0,rotate:n=0,opacity:i,shadow:l}=t,c=Re(t.fill??(e?"none":"text"),o+"f"),d=Re(t.stroke??(e?"text":"none"),o+"s"),h=l&&`drop-shadow(${k(l.x??0,-512,512)}px ${k(l.y??0,-512,512)}px ${k(l.blur??0,0,64)}px ${Y(l.color)})`;return Q("g",{transform:`translate(${a} ${s}) rotate(${n})`,opacity:i,style:{filter:h},fill:c.value,stroke:d.value,strokeWidth:t.strokeWidth,strokeLinejoin:"round",strokeLinecap:"round",paintOrder:"stroke fill",children:[(c.definition||d.definition)&&Q("defs",{children:[c.definition,d.definition]}),r]})}function J(t,e){let r=e*Math.PI/180;return`${t*Math.sin(r)},${-t*Math.cos(r)}`}function gt(t){switch(t.kind){case"rect":return y("rect",{width:t.width,height:t.height,rx:t.radius});case"circle":return y("circle",{r:t.r});case"ellipse":return y("ellipse",{rx:t.rx,ry:t.ry});case"polygon":return y("polygon",{points:t.points});case"polyline":return y("polyline",{points:t.points});case"path":return y("path",{d:t.d});case"star":{let e=Math.round(k(t.points??5,3,128)),r=t.innerR??t.r*.45,o=Array.from({length:e*2},(a,s)=>J(s%2?r:t.r,s*180/e));return y("polygon",{points:o.join(" ")})}case"arc":{let{r:e,start:r=0,sweep:o}=t;if(!o)return null;if(Math.abs(o)>=360)return y("circle",{r:e});let a=`${Math.abs(o)>180?1:0} ${o>0?1:0}`;return y("path",{d:`M${J(e,r)} A${e} ${e} 0 ${a} ${J(e,r+o)}`})}}}function po(t){return y(Ee,{ink:t,open:t.kind==="arc"||t.kind==="polyline",children:gt(t)})}function uo(t){let e=ze(),{path:r,anchor:o="start",size:a="xl",weight:s="bold",mono:n,italic:i,spacing:l,children:c}=t,d={start:"0%",middle:"50%",end:"100%"}[o];return Q(Ee,{ink:t,children:[r&&y("defs",{children:y("path",{id:e,d:r})}),y("text",{textAnchor:o,letterSpacing:l,fontStyle:i?"italic":"normal",fontFamily:n?"var(--gf-font-mono)":"var(--gf-font-family)",fontSize:typeof a=="number"?a:O(a),fontWeight:typeof s=="number"?s:V(s),children:r?y("textPath",{href:`#${e}`,startOffset:d,children:c}):c})]})}export{Mt as Anchor,uo as ArtText,Hr as AudioPlayer,ir as Avatar,Ne as BASE_STYLE_ATTRIBUTE,nr as Badge,br as BarChart,Nt as Box,u as CSS_VAR_PREFIX,ar as Card,lr as ChatList,Er as Confetti,zt as Divider,go as Drawing,Pt as Grid,_t as Icon,sr as Image,wr as KeyValue,St as Layer,cr as List,le as OverlayProvider,yr as ProgressBar,Ct as Row,Ze as SCENE_MOUNT_EVENT,Rr as SceneCanvas,kr as Scoreboard,po as Shape,Rt as Spacer,xr as Sparkline,zr as SpriteLayer,Tt as Stack,kt as Stage,hr as Stat,dr as Table,It as Text,vr as Timer,rt as WEBCAM_CAPABILITY,jr as WebcamFrame,at as catalogByCategory,Wr as catalogCategories,ot as catalogEntry,$r as catalogProps,k as clamp,p as colorVar,E as componentCatalog,Se as componentNames,T as defaultTokens,O as fontSizeVar,V as fontWeightVar,j as formatClock,D as formatSeconds,Lt as iconNames,Te as injectBaseStyles,yt as isFiniteNumber,x as kebabCase,Ve as lightTokens,ft as mountView,et as postSceneMount,R as radiusVar,ee as resolveTokens,re as seededRandom,I as shadowVar,w as spaceVar,f as styleVars,pt as themeTokens,Ie as themes,H as tokenCssVars,ht as toneColor,z as toneVar,$ as useAsset,ue as useAudio,Ut as useGoofState,M as useOverlay,Qt as useScene,Yt as useTheme,Jt as useViewport};
