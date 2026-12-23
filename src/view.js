'use strict';
const $=id=>document.getElementById(id), items=o=>Object.entries(o),isBackend=document.documentElement.dataset.host==='backend';
const fmt=(n,i=2)=>Number.isFinite(n)?n.toFixed(i):'—';
const pad=(n,w=2)=>String(n).padStart(w,'0');
const wallTime=ms=>{const d=new Date(ms);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds())+'.'+pad(d.getMilliseconds(),3)};
const set=(id,x)=>{if($(id))$(id).textContent=x};
const catalog=new Map(Object.keys(WT.models).map(id=>[id,WT.defaults(id)]));
let config,chosen='gen',view='scale',hubM=70,last,historyRows=[],library=[],notifier,connected=!isBackend,controlDraft=null;
const tip=msg=>{clearTimeout(notifier);set('toast',msg);$('toast').hidden=false;notifier=setTimeout(()=>$('toast').hidden=true,4100)};
const dedicatedInput=w=>w.mode==='live'||(w.mode==='csv'&&w.rows?.[0]?.length===6);
function effectiveControlMode(c=config){return dedicatedInput(c.wind)?'dedicated':c.control.source;}
const paths={
  aero:'M11 10 Q5 4 11 2 L13 9 M14 12 Q22 9 22 15 L14 14 M11 14 Q9 22 4 20 L9 13 M11 12h2',
  pitch:'M5 10a7 7 0 1 1 3 8 M2 6l3 5 5-2 M8 14l11-7-7 9Z',
  shaft:'M2 10h20v4H2z M5 6v12h3V6z M16 6v12h3V6Z',
  gear:'M8 4l1-2h6l1 3 3-1 3 5-2 3 2 3-3 5-4-1-1 3h-4l-2-3-3 1-3-5 2-3-2-3 3-5 3 1Z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  gen:'M2 5h20v14H2z M5 12q3-9 7 0t7 0',
  conv:'M3 3h18v18H3z M3 21L21 3 M6 8h5 M15 16h3 M15 18h3',
  ctrl:'M3 6h18 M3 12h18 M3 18h18 M9 4v4 M15 10v4 M7 16v4'
};
const icon=k=>`<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[k]}"/></svg>`;
const isCC=()=>WT.modelKey(config)==='CCWE87DF';
const hasScale=()=>!!config.geometry;
const specs=()=>{
  const mode=effectiveControlMode();
  const ctrl=mode==='modbus'
    ?['外部 Modbus 主控','EXTERNAL CONTROLLER · MODBUS TCP','PLC 通过 Modbus TCP 提供三叶片最终桨距和发电机轴侧转矩，风速仍由平台风况提供。']
    :mode==='dedicated'
      ?['专用外部指令','EXTERNAL COMMAND INPUT','六列 CSV 或本机实时帧直接提供三叶片指令和转矩，Modbus 监听保持停止。']
      :['内置控制器','INTERNAL CONTROLLER','模型按风况、转速和参数计算桨距与转矩指令。'];
  const k=slot=>config.components[slot].kernel;
  const result={
  aero:['二维 Cp 查表','AERODYNAMICS','读取机型的 Cp(叶尖速比，桨距) 曲面，三支叶片的平均桨距参与集体气动计算。',[['v','风速','m/s'],['tsr','叶尖速比',''],['cp','功率系数','',4],['ta','气动转矩','MN·m'],['pa','气动功率','MW']]],
  pitch:['三叶片一阶响应','PITCH ACTUATOR','内置主控使用集体指令。六列回放和实时输入可分别给定三支叶片。',[['bref1','1 号指令','°'],['beta1','1 号预测角','°'],['bref2','2 号指令','°'],['beta2','2 号预测角','°'],['bref3','3 号指令','°'],['beta3','3 号预测角','°']]],
  shaft:k('shaft')==='one-mass'?['单质量刚体','DRIVETRAIN','风轮与发电机等效为单一刚体，只保留转速与总动能。',[['rpm','风轮转速','rpm'],['grpm','发电机转速','rpm'],['eshaft','轴系弹性储能','MJ'],['shaftDamping','阻尼损耗','kW']]]:
    k('shaft')==='three-mass'?['标幺三质量','DRIVETRAIN','风轮、中间轴与发电机通过两段弹簧阻尼耦合，保留两阶扭转。',[['rpm','风轮转速','rpm'],['grpm','发电机转速','rpm'],['midPu','中间轴转速','pu'],['twist2','高速轴扭转','rad'],['tl','低速轴转矩','MN·m'],['tl2','高速轴转矩','MN·m'],['eshaft','轴系弹性储能','MJ'],['shaftDamping','阻尼损耗','kW']]]:
    ['标幺双质量','DRIVETRAIN','风轮和发电机转动体通过含弹性与阻尼的轴系耦合。',[['rpm','风轮转速','rpm'],['grpm','发电机转速','rpm'],['tl','轴系转矩','MN·m'],['eshaft','轴系弹性储能','MJ'],['shaftDamping','阻尼损耗','kW']]],
  gear:['转速基准比 · ×'+fmt(WT.ratio(config),2),'GEARBOX','瞬态两端转速由双质量模型分别求解。',[['rpm','低速侧','rpm'],['grpm','高速侧','rpm'],['gearLoss','传动损耗','kW']]],
  gen:config.type==='DF'?['双馈感应 · DFIG','GENERATOR / DFIG',k('gen')==='dfig-dq'?'定子直接并网，转子经 DQ 电压电流方程与直流母线变流器耦合。':'定子直接并网。转子支路有功按理想转差分配及配置效率计算。',[['grpm','发电机转速','rpm',1],['slip','转差率','',4],['ps','定子有功','MW',3],['pr','转子支路有功','MW',3],...(k('gen')==='dfig-dq'?[['ids','定子 d 电流','A',1],['iqs','定子 q 电流','A',1],['idr','转子 d 电流','A',1],['iqr','转子 q 电流','A',1]]:[])]]:
    ['永磁同步 · PMSG','GENERATOR / PMSG',k('gen')==='pmsg-dq'?'按转子磁场定向 DQ 方程计算电流、磁链与电磁转矩，经全功率变流器并网。':'发电机功率通过全功率变流器送至电网。',[['grpm','发电机转速','rpm'],['te','电磁转矩','kN·m'],['pm','机侧机械功率','MW'],['pr','机侧电功率','MW'],...(k('gen')==='pmsg-dq'?[['id','d 轴电流','A',1],['iq','q 轴电流','A',1]]:[])]],
  conv:[config.type==='DF'?'部分功率 · 双向':'全功率 · 背靠背','CONVERTER',k('conv')==='dc-link'?'直流母线能量平衡、电压限幅与 chopper 泄放共同决定网侧送出功率。':'按转矩动态与效率估算支路有功。正值表示向电网送出。',[['tref','转矩指令','kN·m'],['te','电磁阻转矩','kN·m'],['pc','网侧支路','MW',3],['load','支路负载率','%'],...(k('conv')==='dc-link'?[['vdc','直流母线电压','V',1],['dcIn','机侧输入','MW',3],['dcPower','网侧输出','MW',3],['chopper','chopper 状态','']]:[])]],
  ctrl:[...ctrl,[['grpm','发电机转速','rpm'],['bref','平均桨距指令','°'],['tref','转矩指令','kN·m'],['p','总有功','MW',3]]],
  };
  return result;
};
const seq=n=>Array.from({length:n},(_,j)=>j),str=(n,fn)=>seq(n).map(fn).join('');
const stops=(id,colors,x=0,y=1)=>`<linearGradient id="${id}" x2="${x}" y2="${y}">${colors.map((c,i)=>`<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;
const defs=`<defs>
<pattern id="grid" width="28" height="28" patternUnits="userSpaceOnUse"><path d="M28 0H0V28" fill="none" stroke="#b6dcfa" opacity=".08"/></pattern>
<filter id="shine" x="-35%" y="-35%" width="170%" height="170%"><feGaussianBlur stdDeviation="2.3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
${stops('steel',['#476f85','#a4cadd','#dce9ed','#62879e','#1d4055','#092637','#62879d'])}
${stops('alloy',['#719fb0','#c0e6f0','#56879e','#264955','#113348'])}
${stops('copper',['#a96734','#ffdba1','#db935a','#864825','#422618','#945126'])}
${stops('tower',['#1b384a','#6a91a2','#adced8','#44697a','#183a50','#0f283b'],1,0)}
${stops('glass',['#6293ad','#a7d5ef','#366583','#163650'])}
${stops('teal',['#5cdbce','#2e817f','#104e57'])}
${['#84bddd','#ffbe77','#54e2cb'].map((c,i)=>`<marker id="m${i}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path fill="${c}" d="M0 0L10 5 0 10z"/></marker>`).join('')}
</defs><rect width="810" height="425" fill="url(#grid)"/>`;
const pick=(k,content)=>`<g data-pick="${k}" tabindex="0" role="button" aria-label="${WT.names[k]}">${content}</g>`;
const cylinder=(x,y,w,r,fill='steel',cls='')=>`<g transform="translate(${x} ${y})">
<ellipse cx="${w}" rx="${r*.32}" ry="${r}" fill="#355972" stroke="#a0c4d5"/>
<path class="${cls}" d="M0 ${-r}H${w}a${r*.32} ${r} 0 0 1 0 ${r*2}H0Z" fill="url(#${fill})" stroke="#7196a9"/>
<ellipse class="${cls}" rx="${r*.32}" ry="${r}" fill="#24495e" stroke="#a0c3cf"/>
<ellipse rx="${r*.24}" ry="${r*.84}" fill="url(#${fill})" stroke="#0e344b"/></g>`;
const gearwheel=(x,y,r)=>`<g transform="translate(${x} ${y}) scale(.64 1)">
${str(18,j=>`<rect x="-4.6" y="${-r-5}" width="9.2" height="9" transform="rotate(${j*20})" fill="#90b0c1" stroke="#25495b"/>`)}
<circle r="${r}" fill="url(#alloy)" stroke="#bbd8e2"/><circle r="${r*.67}" fill="#16364a" stroke="#44697a"/><circle r="${r*.44}" fill="url(#steel)" stroke="#b0dbe7"/><circle r="${r*.19}" fill="#1e4656"/>
${str(6,j=>`<circle cy="${-r*.79}" r="2.1" transform="rotate(${j*60})" fill="#233c4c"/>`)}</g>`;
const annotation=(k,x,y,ax,ay,label,w=78)=>pick(k,`<path d="M${x} ${y}V${(ay+y)/2}L${ax} ${ay}" stroke="#5aa8bd" stroke-width="1" fill="none" opacity=".85"/><circle class="rim" r="2.8" cx="${x}" cy="${y}" fill="#9ff3f2" stroke="#0e2c3d"/>
<rect class="tag" x="${ax-w/2}" y="${ay-12}" width="${w}" height="24" rx="4" fill="#0c2c3d" stroke="#3b8a9e"/>
<text class="lbl" x="${ax}" y="${ay+4.5}" fill="#cfeef4" font-size="12.5" text-anchor="middle" font-family="Consolas,monospace">${label}</text>`);
function cut(){
  const dd=config.type==='DD',df=config.type==='DF',genX=dd?347:485,gr=dd?72:52;
  const flat='fill="#0f3446" fill-opacity=".42" stroke="#6fc8da" stroke-width="1.6"';
  return defs+`
<path d="M16 34V18H32 M778 18H794V34 M16 374V390H32 M778 390H794V374" fill="none" stroke="#489fb5" stroke-width="1.5" opacity=".8"/>
<path d="M362 288L353 425H503L492 288Z" class="rim" ${flat}/>
<path d="M368 290L359 425M497 425L486 290" stroke="#3d8ba0" stroke-width="1" opacity=".55" fill="none"/>
<path d="M358 330H499M356 370H501" stroke="#3f8fa5" stroke-width="1.2" opacity=".7"/>
<ellipse cx="428" cy="288" rx="72" ry="11" fill="none" stroke="#5ce8dc" stroke-width="1.4" opacity=".7"/>
<ellipse cx="428" cy="288" rx="64" ry="7" fill="none" stroke="#3f8fa5" stroke-width="1" stroke-dasharray="3 5" opacity=".8"/>
<rect x="322" y="270" width="204" height="36" rx="11" ${flat}/>
<path d="M177 164L224 125Q241 110 292 110H655Q718 112 728 150L744 231Q748 272 714 283L272 291L183 260Z" fill="none" stroke="#7fdff0" stroke-width="1.4" stroke-dasharray="7 6" opacity=".8"/>
<path d="M201 171L241 138Q253 128 300 128H659Q693 128 706 153L722 226Q729 252 694 263L273 271L201 247Z" fill="none" stroke="#3d8ba0" stroke-width="1" opacity=".6"/>
<path d="M300 128V158 M470 128V160 M628 130V156 M300 271V246 M470 271V250 M672 267V246" stroke="#3d8ba0" stroke-width="1.1" opacity=".55" fill="none"/>
<path d="M224 258H708L690 273L247 277Z" ${flat}/>
<path d="M567 150V170H662V154" stroke="#5ce8dc" stroke-width="1.4" fill="none" stroke-dasharray="4 4" opacity=".8"/>
${pick('shaft',`<path d="M165 209H${dd?401:548}" stroke="#3f8fa5" stroke-width="1" stroke-dasharray="8 5" opacity=".45" fill="none"/>
<rect class="rim" x="173" y="195" width="${dd?228:375}" height="28" rx="6" ${flat}/>
<rect x="181" y="189" width="8" height="40" rx="2" fill="#0f3446" fill-opacity=".6" stroke="#6fc8da" stroke-width="1.2"/>
${[240,288].map(x=>`<rect x="${x-9}" y="181" width="18" height="56" rx="5" fill="#0f3446" fill-opacity=".6" stroke="#6fc8da" stroke-width="1.4"/><circle cx="${x}" cy="209" r="7" fill="none" stroke="#9ff3f2" stroke-width="1.2"/><path d="M${x-13} 237v6 M${x+13} 237v6" stroke="#6fc8da" stroke-width="1.8"/>`).join('')}
<rect x="212" y="199" width="95" height="20" rx="5" ${flat}/>
<rect x="${dd?333:318}" y="191" width="10" height="36" rx="2" fill="#0f3446" fill-opacity=".6" stroke="#6fc8da" stroke-width="1.2"/>`)}
${pick('gen',`<rect class="rim" x="${genX}" y="${203-gr}" width="${576-genX}" height="${gr*2}" rx="${Math.round(gr*.42)}" ${flat}/>
${str(Math.max(8,Math.round((560-genX)/9)),j=>`<path d="M${genX+20+j*9} ${203-gr}v-4 M${genX+20+j*9} ${203+gr}v4" stroke="#6fc8da" stroke-width="1.2" opacity=".65"/>`)}
<rect x="${genX+8}" y="${203-gr+7}" width="${560-genX}" height="${gr*2-14}" rx="${Math.round(gr*.3)}" fill="none" stroke="#3f8fa5" stroke-width="1" opacity=".7"/>
<path d="M${genX+2} 203H570" stroke="#3f8fa5" stroke-width="1" stroke-dasharray="6 5" opacity=".5" fill="none"/>
${str(df?10:14,j=>`<path d="M${genX+18+j*((540-genX)/(df?10:14))} ${203-gr+9}v${gr*2-18}" stroke="${df?'#ffbe77':'#5ce8dc'}" stroke-width="1.6" opacity=".72"/>`)}
<rect x="${genX+4}" y="${203-12}" width="58" height="24" rx="4" fill="#0c2c3d" stroke="${df?'#c98f55':'#3b9a96'}"/>
<text x="${genX+33}" y="${203+4}" text-anchor="middle" font-size="12" font-family="Consolas,monospace" fill="${df?'#ffcf94':'#8ff3e8'}">${df?'DFIG':'PMSG'}</text>
<rect x="${genX-14}" y="188" width="22" height="30" rx="5" fill="#0f3446" fill-opacity=".6" stroke="#6fc8da" stroke-width="1.4"/>
<rect x="${dd?genX+64:genX+3}" y="${203-gr-14}" width="34" height="12" rx="2" fill="none" stroke="#6fc8da" stroke-width="1.2"/>
<path d="M${dd?genX+74:genX+13} ${203-gr-2}v6 M${dd?genX+88:genX+27} ${203-gr-2}v6" stroke="#6fc8da" stroke-width="1.2" opacity=".7"/>`)}
${dd?'':pick('gear',`<path class="rim" d="M339 172L360 148H422L453 169V246L435 258H353L332 239Z" ${flat}/>
<path d="M342 176L352 166 M448 176L438 166 M345 170V240 M448 166V246" stroke="#3d8ba0" stroke-width="1.1" opacity=".6" fill="none"/>
<circle cx="383" cy="203" r="34" fill="#0f3446" fill-opacity=".7" stroke="#7fdff0" stroke-width="1.6"/>
<circle cx="383" cy="203" r="20" fill="none" stroke="#4a93a8" stroke-width="1.3"/>
${str(8,j=>`<path d="M383 169v-8" transform="rotate(${j*45} 383 203)" stroke="#7fdff0" stroke-width="3" stroke-linecap="round"/>`)}
${str(6,j=>`<path d="M383 188v-14" transform="rotate(${j*60} 383 203)" stroke="#3f8fa5" stroke-width="1.4" opacity=".8"/>`)}
<circle cx="383" cy="203" r="4" fill="#7fdff0"/>
<circle cx="422" cy="181" r="15" fill="#0f3446" fill-opacity=".7" stroke="#7fdff0" stroke-width="1.5"/>
${str(6,j=>`<path d="M422 171v-3" transform="rotate(${j*60} 422 181)" stroke="#7fdff0" stroke-width="2" stroke-linecap="round"/>`)}
<circle cx="424" cy="224" r="11" fill="#0f3446" fill-opacity=".7" stroke="#7fdff0" stroke-width="1.4"/>`)}
${pick('conv',`<rect class="rim" x="624" y="140" width="80" height="112" rx="6" fill="#0f3446" fill-opacity=".42" stroke="#6fc8da" stroke-width="1.6"/>
<path d="M632 147H696 M632 245H696" stroke="#5ce8dc" stroke-width="1.2" opacity=".6"/>
${str(3,j=>`<g transform="translate(${632+j*23} 150)"><rect width="19" height="92" rx="3" fill="#0f3446" fill-opacity=".7" stroke="#5ce8dc" stroke-width="1.3"/>${str(8,n=>`<path d="M5 ${20+n*7}h9" stroke="#5ce8dc" stroke-width="1.4" opacity=".65"/>`)}</g>`)}
${str(6,j=>`<path d="M${665+j*4} 250v5" stroke="#5ce8dc" stroke-width="1.2" opacity=".6"/>`)}`)}
${pick('ctrl',`<rect class="rim" x="531" y="126" width="74" height="24" rx="4" fill="#0f3446" fill-opacity=".6" stroke="#5ce8dc" stroke-width="1.4"/>
${str(6,i=>`<path d="M${540+i*11} 132v12" stroke="#5ce8dc" stroke-width="2.4" opacity=".8"/>`)}
${str(3,i=>`<circle cx="${560+i*11}" cy="146" r="1.7" fill="#5ce8dc" opacity=".8"/>`)}`)}
${pick('aero',`<g transform="translate(153 209) scale(.61 1)"><g id="wheel">${str(3,j=>`<g transform="rotate(${j*120})">
<path class="rim" d="M-13 -26L-24 -80Q-31 -116 -17 -158L1 -237Q5 -246 8 -234L23 -102Q26 -78 14 -26Z" fill="#0f3446" fill-opacity=".55" stroke="#8fe3ea" stroke-width="2.6"/>
<path d="M-10 -30L-18 -100L1 -225L-4 -100Z" fill="#5ce8dc" fill-opacity=".18"/>
<path d="M-14 -36H16 M-15 -46H16" stroke="#5ce8dc" stroke-width="1.8" opacity=".7"/>
</g>`)}</g></g>
<ellipse class="rim" cx="153" cy="209" rx="26" ry="38" fill="#0f3446" fill-opacity=".42" stroke="#6fc8da" stroke-width="1.6"/>
<ellipse cx="153" cy="209" rx="20" ry="30" fill="none" stroke="#3f8fa5" stroke-width="1" stroke-dasharray="3 4" opacity=".8"/>
<ellipse cx="153" cy="209" rx="12" ry="18" fill="none" stroke="#4a93a8" stroke-width="1.2"/>
<path d="M139 195Q127 209 139 223" fill="none" stroke="#9ff3f2" stroke-width="1.2" opacity=".6"/>`)}
${pick('pitch',`<ellipse class="rim" cx="151" cy="209" rx="30" ry="44" fill="none" stroke="#5ce8dc" stroke-width="1.6"/>
<ellipse cx="145" cy="209" rx="22" ry="34" fill="#0f3446" fill-opacity=".42" stroke="#6fc8da" stroke-width="1.5"/>
<ellipse cx="145" cy="209" rx="16" ry="25" fill="none" stroke="#3f8fa5" stroke-width="1" stroke-dasharray="3 4" opacity=".8"/>
<ellipse cx="145" cy="209" rx="8" ry="13" fill="none" stroke="#4a93a8" stroke-width="1.2"/>
<path d="M175 185v10 M175 203v10 M175 221v12 M117 189v10 M117 207v10 M117 225v8" stroke="#5ce8dc" stroke-width="1.6" opacity=".6"/>`)}
${annotation('aero',145,146,80,56,'风轮气动',66)}
${annotation('shaft',274,193,282,69,'主轴与轴承',80)}
${dd?'':annotation('gear',383,157,405,48,df?'高速齿轮箱':'中速齿轮箱',88)}
${annotation('ctrl',567,131,542,65,'主控策略',66)}
${annotation('pitch',158,239,140,339,'变桨执行器',80)}
${annotation('gen',dd?406:511,245,dd?370:464,353,df?'双馈发电机':'永磁发电机',88)}
${annotation('conv',662,249,679,336,df?'部分功率变流器':'全功率变流器',104)}
<g font-family="Consolas,monospace" font-size="11.5" fill="#7fb3c4"><text x="24" y="412">NACELLE CUTAWAY · 机舱透视示意</text><text x="786" y="412" text-anchor="end">SCHEMATIC · NOT TO SCALE · 选择标签查看状态</text></g>`;
}
function graph(){
  const df=config.type==='DF',dd=config.type==='DD';
  const cmode=effectiveControlMode();
  const ctrlTitle=cmode==='modbus'?'外部主控':cmode==='dedicated'?'专用外部指令':'内置主控';
  const ctrlSub=cmode==='modbus'?'Modbus TCP':cmode==='dedicated'?'CSV / 本机帧':'变桨 PI + 转矩控制';
  const line=(d,i=0,rev=false,id='')=>`<path ${id?'id="'+id+'"':''} d="${d}" fill="none" stroke="${['#84bddd','#ffbe77','#54e2cb'][i]}" stroke-width="2.2" ${i===2?'stroke-dasharray="5 4"':''} marker-end="url(#m${i})" ${rev?'marker-start="url(#m'+i+')"':''}/>`;
  const label=(x,y,t,c='#bdd5dd')=>`<text x="${x}" y="${y}" fill="${c}" text-anchor="middle" font-size="13.5">${t}</text>`;
  function node(k,x,y,w,title,sub){
    const content=`<rect class="tag" x="${x-w/2}" y="${y-31}" width="${w}" height="62" rx="7" stroke="${k?'#689fb1':'#466878'}" fill="${k?'#193c4f':'#102a3a'}"/>
<text class="lbl" x="${x}" y="${y-5}" fill="#ecf8fa" font-size="15.5" font-weight="600" text-anchor="middle">${title}</text>
<text id="g_${k||x}" x="${x}" y="${y+16}" font-size="13" fill="#a6c8d5" text-anchor="middle">${sub}</text>`;
    return k?pick(k,content):content;
  }
  return defs+`
${[["机械耦合","#84bddd"],["电功率","#ffbe77"],["信号与反馈","#54e2cb"]].map(([name,color],i)=>`<path d="M${20+i*129} 28h26" stroke="${color}" stroke-width="3" ${i===2?'stroke-dasharray="5 4"':''}/>${label(87+i*129,33,name)}`).join('')}
${label(690,33,'模板装配 · 选择模块可改参数')}
${line('M96 192H123',2)}${line('M221 192H250',0,true)}
${dd?line('M354 192H525',0,true):line('M354 192H388',0,true)+line('M493 192H525',0,true)}
${line('M172 119V160',2)}${line('M329 88H228',2)}${label(277,76,'桨距指令','#74dbcc')}
${line('M303 161V129H386V119',2)}${label(344,148,'转速反馈','#74dbcc')}
${line('M500 89H662V281H617V300',2)}
${label(572,78,'转矩指令','#74dbcc')}
${line('M537 301H507V253H552V224',2)}${label(454,258,'电磁阻转矩','#74dbcc')}
${line('M599 224V299',1,df)}
${df?line('M633 191H691',1)+line('M642 332H739V224',1,true):line('M642 332H739V224',1)}
${node('',55,192,82,'风况','来流')+node('aero',172,192,98,'风轮','气动')+node('shaft',302,192,104,'传动链','刚性单质量')}
${dd?label(440,179,'直连 · N = 1'):node('gear',441,192,104,'齿轮箱','×'+fmt(WT.ratio(config),2))}
${node('gen',579,192,106,df?'双馈电机':'永磁电机',df?'DFIG':'PMSG')+node('conv',579,333,125,df?'部分变流器':'全功率变流器','背靠背')}
${node('',740,192,96,'电网','并网')+node('pitch',172,88,110,'变桨执行器','角度与桨速')+node('ctrl',415,88,172,ctrlTitle,ctrlSub)}
<g font-size="14" fill="#ffcb8f" text-anchor="middle">
<text id="branch" x="${df?688:699}" y="380"></text>
${df?'<text id="stator" x="730" y="138"></text>':''}
</g>
${label(249,399,df?'定子直连电网，转子支路可双向交换功率':'发电机输出经全功率变流器并网')}`;
}
const faultNames=['正常','等待会话','无效指令','状态或模式不符','重复序号','序号跳变','指令超时','模型异常','配置错误','风况冲突','预稳定恢复失败'];
function updateModbusStatus(){
  const box=$('modbus-status');if(!box)return;
  let state='stopped',title='',lines=[],note='';
  if(!config)return;
  const applied=effectiveControlMode(config);
  if(applied==='dedicated'){
    title='专用外部指令通道';
    lines.push('六列 CSV 或本机实时帧正在接管三叶片桨距与转矩。');
    lines.push('Modbus 监听保持停止；切换回普通风况后可重新选择主控来源。');
  }else if(config.control.source==='builtin'){
    title='内置控制器';
    lines.push(isBackend?'未开放 Modbus 监听端口。':'当前由浏览器内置求解器运行。');
  }else if(!isBackend){
    state='error';title='外部 Modbus 需要本机后台';
    lines.push('请运行 node server.cjs，再在后台页面启用外部 Modbus。');
  }else{
    const m=last?.modbus;
    if(!m||m.desired!=='modbus'||m.state==='stopped'){
      state='starting';title='正在应用外部 Modbus 配置';
      lines.push('配置已接收，正在重建监听器和模型会话。');
    }else if(m.state==='error'){
      state='error';title='Modbus 监听失败';
      lines.push(m.error||'监听地址或端口不可用。');
    }else if(m.state==='starting'){
      state='starting';title='正在启动 Modbus 监听';
      lines.push(config.control.modbus.host+':'+config.control.modbus.port);
    }else{
      state='listening';title='监听 '+m.host+':'+m.port;
      lines.push('Unit '+m.unitId+' · 指令超时 '+m.staleMs+' ms');
      if(!m.sessionActive)lines.push('等待 PLC 建立会话 · 模型保持就绪暂停');
      else if(m.fault===0)lines.push('会话 0x'+m.sessionId.toString(16).toUpperCase()+' · 模型已使用序号 '+(m.usedSequence??'—'));
      else lines.push('会话故障 '+(m.fault??'—')+' · '+(faultNames[m.fault]??'未知'));
    }
  }
  let invalid=null;
  try{WT.withControl(config,controlDraft);}catch(e){invalid=e.message;}
  if(controlDraft.source==='modbus'&&!isBackend)invalid='外部 Modbus 需通过 node server.cjs 运行。';
  const changed=JSON.stringify(controlDraft)!==JSON.stringify(config.control);
  if(changed)note='<span class="draft-note">草稿尚未应用</span>';
  box.dataset.state=state;
  box.innerHTML='<strong>'+title+'</strong>'+lines.map(x=>'<div>'+x+'</div>').join('')+note;
  const warning=$('control-warning');
  if(warning)warning.innerHTML=invalid?'<div class="control-warning">'+invalid+'</div>':'';
  if(chosen==='ctrl')$('apply').disabled=!!invalid;
}
function renderControllerPanel(){
  if(!controlDraft)controlDraft=structuredClone(config.control);
  const draft=controlDraft,dedicated=dedicatedInput(config.wind);
  const builtinDisabled=dedicated;
  const modbusDisabled=dedicated||!isBackend;
  const params=$('params');
  let body='';
  if(draft.source==='builtin'){
    body=items(WT.fieldsFor(config).ctrl).map(([id,[name,unit,min,max]])=>
      `<label for="f_${id}"><span>${name}<small>${unit}</small></span><input type="number" step="any" id="f_${id}" value="${config.components.ctrl.params[id]}" min="${min}" max="${max}" title="${min} ～ ${max}"></label>`).join('');
  }else{
    const m=draft.modbus;
    body='<div class="unused-params">内置控制器参数保留在模型中，本次外部控制不参与计算。</div>'+
      `<div class="modbus-fields">
<label for="mb_host">监听地址<input id="mb_host" type="text" value="${m.host}" spellcheck="false" autocomplete="off"></label>
<label for="mb_port">端口<input id="mb_port" type="number" min="1" max="65535" step="1" value="${m.port}"></label>
<label for="mb_unit">Unit ID<input id="mb_unit" type="number" min="1" max="255" step="1" value="${m.unitId}"></label>
<label for="mb_stale">指令超时 ms<input id="mb_stale" type="number" min="50" max="60000" step="50" value="${m.staleMs}"></label>
</div>`;
  }
  const note=dedicated?'当前输入使用专用外部指令，不能启用外部 Modbus。'
    :draft.source==='modbus'?'应用时停止旧监听、断开 PLC 会话并重置模型。'
    :'模型按当前风况和控制器参数计算桨距与转矩。';
  params.innerHTML=`<div class="ctrl-source"><small>控制器来源</small><div class="controller-seg" role="radiogroup" aria-label="控制器来源">
<button type="button" data-ctrl-source="builtin" class="${draft.source==='builtin'?'active':''}" aria-pressed="${draft.source==='builtin'}" ${builtinDisabled?'disabled':''}>内置控制器</button>
<button type="button" data-ctrl-source="modbus" class="${draft.source==='modbus'?'active':''}" aria-pressed="${draft.source==='modbus'}" ${modbusDisabled?'disabled':''}>外部 Modbus</button>
</div><p class="control-note">${note}</p></div>${body}<div id="control-warning"></div><div class="modbus-status" id="modbus-status" aria-live="polite"></div>`;
  params.querySelectorAll('[data-ctrl-source]').forEach(btn=>btn.onclick=()=>{
    controlDraft.source=btn.dataset.ctrlSource;renderControllerPanel();
  });
  if(draft.source==='modbus'){
    const bind=(id,key)=>{
      const el=$(id);if(!el)return;
      el.addEventListener('input',()=>{
        controlDraft.modbus[key]=key==='host'?el.value:el.valueAsNumber;
        updateModbusStatus();
      });
    };
    bind('mb_host','host');bind('mb_port','port');bind('mb_unit','unitId');bind('mb_stale','staleMs');
  }
  updateModbusStatus();
}
function renderKernelChoice(){
  const box=$('kernel-choice'),sel=$('kernel-select');if(!box||!sel||!config)return;
  const info=WT.kernelInfo?.[chosen];
  if(!['shaft','gear','gen','conv'].includes(chosen)||!info){box.hidden=true;return;}
  box.hidden=false;
  const cur=config.components[chosen].kernel;
  const keys=Object.keys(info).filter(k=>{
    if(chosen==='gear'&&config.type==='DD')return k==='fixed-ratio';
    if(chosen==='gen')return (config.type==='DF')===k.startsWith('dfig');
    return true;
  });
  sel.innerHTML=keys.map(k=>{const [name,lv]=info[k];return `<option value="${k}" ${k===cur?'selected':''}>${name} · ${lv}</option>`}).join('');
  sel.title='切换当前部件的模型复杂度；装配后重新校验并重跑';
}
function renderSolverControls(){
  const ss=$('solver-select'),ts=$('step-select'),box=$('solver-choice');
  if(!ss||!ts||!config)return;
  const info=WT.solverInfo||{};
  ss.innerHTML=(WT.solvers||['ode3']).map(s=>`<option value="${s}" ${s===config.numerics.solver?'selected':''}>${info[s]?.label||s}</option>`).join('');
  ss.title='数值积分求解器；切换后重新校验并重跑';
  if(config.numerics.solver==='ode45'){
    ts.innerHTML='<option value="variable" selected>可变步长 · ode45</option>';ts.disabled=true;
    box.hidden=false;
    $('rel-tol').value=config.numerics.rel_tol;
    $('abs-tol').value=config.numerics.abs_tol;
  }else{
    ts.disabled=false;
    ts.innerHTML=WT.stepOptions.map(s=>`<option value="${s}" ${s===config.numerics.step_s?'selected':''}>${+(s*1000).toPrecision(6)} ms</option>`).join('');
    box.hidden=true;
  }
  ts.title='固定步长同时决定积分、控制更新、输出与调度节拍；修改后重跑';
}
function selectPart(k){
  chosen=k;
  document.querySelectorAll('[data-pick]').forEach(g=>g.classList.toggle('hot',g.dataset.pick===k));
  document.querySelectorAll('[data-part]').forEach(g=>g.classList.toggle('active',g.dataset.part===k));
  const [alias,code,summary,metrics]=specs()[k];set('title',WT.names[k]);set('class',code);set('desc',summary);
  renderKernelChoice();
  $('signals').innerHTML=metrics.map(([id,label,unit])=>`<div class="between"><span>${label}</span><span><b id="m_${id}"></b> <small>${unit}</small></span></div>`).join('');
  if(k==='ctrl')renderControllerPanel();
  else{
    $('params').innerHTML=items(WT.fieldsFor(config)[k]).map(([id,[name,unit,min,max]])=>`<label for="f_${id}"><span>${name}<small>${unit}</small></span><input type="number" step="any" id="f_${id}" value="${config.components[k].params[id]}" min="${min}" max="${max}" title="${min} ～ ${max}"></label>`).join('');
    $('apply').disabled=false;
  }
  set('apply',k==='ctrl'?'应用并重置':'应用并重跑');
  const fmu=selectedFmu();
  $('fmi-module').disabled=!fmu;
  $('fmi-run').hidden=!isBackend||!fmu;
  $('fmi-turbine').disabled=!isCC();
  if(last)signalValues(last.s);
}
function signalValues(s){
  for(const [id,,,digits] of specs()[chosen][3]){
    const v=s[id];
    set('m_'+id,typeof v==='number'?fmt(v,digits??2):(v===null||v===undefined?'—':String(v)));
  }
}
function matchSlots(){
  const type=$('trans').value,df=type==='DF';
  const good=$('motor').value===(df?'DF':'PM')&&$('drive').value===(df?'partial':'full');
  $('mount').disabled=!good;
  set('compat',good?'组合可用 · '+WT.tags[type]+'。切换拓扑时载入相应整机模板。':
    (df?'当前高速模板需搭配双馈感应电机和部分功率变流器。':'当前模板需搭配永磁同步电机和全功率变流器。')+'下图仍为已装配机组。');
  $('compat').classList.toggle('bad',!good);
}
for(const id of ['trans','motor','drive'])$(id).onchange=matchSlots;
$('mount').onclick=()=>{
  const type=$('trans').value;
  if(type===config.type)return cmd('load',config);
  pickModel(type);
};
$('slowPitch').onclick=()=>{
  if(!config)return;
  selectPart('pitch');$('f_tauB').value=.6;$('f_rate').value=4;
  tip('已载入变桨示例。点击“应用并重跑”，比较实际桨距与目标桨距。');
};
function redraw(){
  if(view==='scale'&&!hasScale())view='cut';
  for(const b of $('views').children){
    b.hidden=b.dataset.view==='scale'&&!hasScale();
    b.classList.toggle('active',b.dataset.view===view);
  }
  $('scale-settings').hidden=view!=='scale';
  const radius=config.components.aero.params.R;
  if(hasScale()&&hubM<=radius+1)hubM=config.geometry.hubHeightM;
  $('hub-m').value=hubM;
  $('assemble').hidden=view!=='graph';
  $('trans').value=config.type;$('motor').value=config.type==='DF'?'DF':'PM';$('drive').value=config.type==='DF'?'partial':'full';matchSlots();
  $('scene').innerHTML=view==='scale'?turbineGeometry.draw(radius,hubM,isCC()&&hubM===70&&radius===43.5):view==='cut'?cut():graph();
  $('scene').querySelectorAll('[data-pick]').forEach(el=>{
    el.onclick=()=>selectPart(el.dataset.pick);
    el.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();el.onclick()}};
  });
  selectPart(chosen);
  if(last)drawScene(last.s);
}
function drawScene(s){
  if(view==='scale'||view==='cut')$('wheel').setAttribute('transform','rotate('+(s.az*180/Math.PI-4)+')');
  else{
    const f=config.type==='DF';
    const labels={'55':fmt(s.v,1)+' m/s','740':fmt(s.p,2)+' MW',pitch:fmt(s.beta,1)+'°',gen:fmt(s.grpm,1)+' rpm',shaft:fmt(s.rpm,2)+' rpm',aero:fmt(s.ta,2)+' MN·m',conv:fmt(s.pc,3)+' MW'};
    for(const [k,v] of items(labels))set('g_'+k,v);
    set('stator','定子 '+fmt(s.ps,3)+' MW');set('branch',(f?'转子支路':'全功率支路')+' '+(s.pc>=0?'送出 ':'吸收 ')+fmt(Math.abs(s.pc),3)+' MW');
  }
}
const plotDefs=[['v','风速','m/s','#2576b4',1],['p','并网功率','MW','#007a70',3],['rpm','风轮转速','rpm','#7258ad',2],['beta','实际桨距','°','#bc631e',2]];
$('plots').innerHTML=plotDefs.map(([id,title,unit,c])=>`<div class="chart"><div class="between"><label><i class="swatch" style="--c:${c}"></i>${title}</label><span><b class="num" id="n${id}"></b> <span class="unit">${unit}</span></span></div><svg id="plot${id}" aria-label="${title}趋势"></svg></div>`).join('');
function drawPlots(s){
  const span=Math.min(60,Math.max(10,s.t)),start=Math.max(0,s.t-span);
  for(const [k,title,unit,color,d] of plotDefs){
    set('n'+k,fmt(s[k],d));
    const svg=$('plot'+k),w=svg.clientWidth||280,h=svg.clientHeight||65;
    const a=historyRows.map(x=>x[k]);
    let max=Math.max(...a),min=Math.min(...a),pad=Math.max((max-min)*.15,k==='p'?.2:.5);
    min=Math.max(0,min-pad);max+=pad;
    const px=t=>33+(t-start)/span*(w-42),py=v=>9+(max-v)/(max-min)*(h-28);
    const points=historyRows.map(r=>fmt(px(r.t),1)+','+fmt(py(r[k]),1)).join(' ');
    const note=(x,y,val,anchor='start')=>`<text x="${x}" y="${y}" text-anchor="${anchor}">${val}</text>`;
    svg.innerHTML=`<path d="M32 9H${w-6}M32 ${(h-10)/2}H${w-6}M32 ${h-19}H${w-6}" fill="none" stroke="#e1e8ed" stroke-dasharray="3 3"/>
${note(0,12,fmt(max,1))}${note(0,h-16,fmt(min,1))}${note(32,h-2,fmt(start,0)+'s')}${note(w-3,h-2,fmt(start+span,0)+'s','end')}
<polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/><circle cx="${px(s.t)}" cy="${py(s[k])}" r="3" fill="${color}"/>`;
  }
}
function formWind(){
  const mode=$('wind').value, file=mode==='csv',one=mode==='steady';
  const hideSpeed=file||mode==='original'||mode==='live';
  for(const id of ['lo','units'])$(id).hidden=hideSpeed;
  $('hi').hidden=$('arrow').hidden=hideSpeed||one;$('csv').hidden=!file;
  set('arrow',mode==='noise'?'～':'→');
}
function renderConfig(){
  controlDraft=structuredClone(config.control);
  if(chosen==='gear'&&config.type==='DD')chosen='gen';
  if(!catalog.has(WT.modelKey(config)))catalog.set(WT.modelKey(config),structuredClone(config));
  renderCatalog();
  $('wind').innerHTML=items(WT.modesFor(config)).filter(([id])=>id!=='live'||isBackend).map(([id,t])=>`<option value="${id}">${t}</option>`).join('');
  const w=config.wind,[lo,hi]=WT.windRange(config);
  for(const id of ['lo','hi']){const el=$(id);el.min=lo;el.max=hi;el.title=lo+' 至 '+hi+' m/s'}
  $('wind').value=w.mode;$('lo').value=w.lo;$('hi').value=w.hi;formWind();
  const list=items(WT.names).filter(([k])=>!(k==='gear'&&config.type==='DD'));
  set('machine',config.name+' · 仿真基准 '+config.components.ctrl.params.rated+' MW');set('count',list.length+' 个在用');
  const lv=WT.levelOf(config);
  for(const b of $('levels')?.children??[])b.classList.toggle('active',b.dataset.level===lv);
  renderSolverControls();
  $('parts').innerHTML=list.map(([k,v])=>{const ki=WT.kernelInfo?.[k]?.[config.components[k].kernel];return `<button class="part" data-part="${k}" title="${ki?ki[0]+' · '+ki[1]:''}">${icon(k)}<span><b>${v}</b><small>${specs()[k][0]}${ki?' · '+ki[1]:''}</small></span><i>›</i></button>`}).join('');
  $('parts').querySelectorAll('button').forEach(b=>b.onclick=()=>selectPart(b.dataset.part));
  const brief={step:'第 5 秒风速阶跃',ramp:'第 5–25 秒匀速变化',gust:'第 5–17 秒单次阵风',noise:'有色随机风 · 种子 '+w.seed,steady:'恒定风',csv:'CSV 回放 · 风速插值、指令保持',
    original:'NHSWind01 原始风序列',live:'本机实时输入 · POST /input'};
  $('story').innerHTML='<b>'+brief[w.mode]+'</b> · 点击部件查看状态';
  const cmode=effectiveControlMode();
  set('hint',cmode==='modbus'?'外部 Modbus 主控提供三叶片桨距和转矩，风速由平台风况提供。':
    cmode==='dedicated'?'当前输入直接提供三叶片桨距与转矩，专用通道工作时不开放 Modbus。':
    '内置控制器根据当前风况计算桨距和转矩。两列 CSV 回放风速，六列 CSV 可直接驱动执行机构。来源 '+config.provenance.sources[0]);
  set('boundary',config.provenance.kind==='engineering-template'?'模型格式 v2 · 工程模板参数 · 研究仿真':'模型格式 v2 · 发电工况 · 研究仿真');
  redraw();
}
function update(p){
  const changed=!last||p.id!==last.id||p.s.t<last.s.t;
  if(changed)historyRows=[];
  last=p;
  if(p.config){
    const switched=config?.model!==p.config.model;
    config=structuredClone(p.config);
    if(switched){hubM=config.geometry?.hubHeightM??70;view=config.geometry?'scale':'cut'}
    renderConfig();
  }
  if(!config)return;
  const s=p.s,prev=historyRows.at(-1);
  if(!prev||prev.t!==s.t)historyRows.push({...s,wallMs:Date.now()});
  while(historyRows.length&&(historyRows[0].t<s.t-60||historyRows.length>1500))historyRows.shift();
  const stalled=p.inputState==='waiting'||p.inputState==='stale';
  const cmode=effectiveControlMode(config),modbus=cmode==='modbus',offlineExternal=!isBackend&&config.control.source==='modbus';
  const ms=p.modbus,md=ms?.desired==='modbus'?ms:null;
  const status=p.error?'求解停止':offlineExternal?'需后台运行':modbus?
    md?.state==='error'?'Modbus 错误':md?.state==='listening'?(md.sessionActive?(md.fault===0?'PLC 闭环':'PLC 故障'):'等待 PLC'):'启动 Modbus':
    !p.live?'已暂停':p.inputState==='waiting'?'等待输入':p.inputState==='stale'?'输入断流':'仿真中';
  set('time',fmt(s.t)+' s');set('status',status);
  $('status').classList.toggle('off',!p.live||stalled||!!p.error||offlineExternal);
  $('play').disabled=modbus||offlineExternal;
  $('step').disabled=modbus||offlineExternal||stalled||!!p.error;
  set('play',modbus?'PLC 控制':p.live?'Ⅱ 暂停':'▶ 运行');
  const mbAlert=modbus&&md?.state==='error'?md.error:modbus&&md?.fault>1?'Modbus 故障 '+md.fault+' · '+(faultNames[md.fault]??'未知'):'';
  set('alert',p.error||mbAlert||s.flags.join(' · ')||(p.lag>60&&!stalled?'仿真落后 '+Math.round(p.lag)+' ms':''));
  const stepLabel=p.variable?'可变步长':'步长 '+fmt(p.stepMs,0)+' ms';
  set('timing',p.solver+'  ·  '+stepLabel+'  ·  计算耗时 均/最大/最小 '+fmt(p.mean,3)+'/'+fmt(p.peak,3)+'/'+fmt(p.min,3)+' ms'+
    (p.endFrames>0?'  ·  端到端 均/最大/最小 '+fmt(p.endMean,2)+'/'+fmt(p.endMax,2)+'/'+fmt(p.endMin,2)+' ms  ·  超限 '+p.late+' 次  ·  抖动 '+fmt(p.jitter,2)+' ms':
      '  ·  非实时（仅统计计算耗时）'));
  if(p.commandError)tip(p.commandError);
  if(chosen==='ctrl')updateModbusStatus();
  drawScene(s);signalValues(s);drawPlots(s);
}

let local;
function cmd(op,c){
  if(!connected){tip('后端正重连');return}
  try{
    const a={op};if(c)a.config=WT.validate(c);
    if(!isBackend&&c?.wind.mode==='live')throw Error('在线实时输入需通过本机后台页面运行');
    if(!isBackend&&a.config?.control.source==='modbus'){
      if(op!=='load')throw Error('外部 Modbus 需通过本机后台页面运行');
      local.apply(a);local.apply({op:'pause'});update({...local.packet(),config:local.r.config});return;
    }
    if(isBackend){
      fetch('/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(a)})
      .then(async r=>{if(!r.ok)throw Error(await r.text())}).catch(e=>tip(e.message));
    }else{
      local.apply(a);update({...local.packet(),config:['load','reset'].includes(op)?local.r.config:undefined});
    }
  }catch(e){tip(e.message);if(config)renderConfig()}
}
function writeFile(name,string,mime='application/json'){
  const url=URL.createObjectURL(new Blob([string],{type:mime})),a=document.createElement('a');
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function saveModule(){
  const values={};
  for(const id of Object.keys(WT.fieldsFor(config)[chosen])){
    const el=$('f_'+id);values[id]=el?el.valueAsNumber:config.components[chosen].params[id];
  }
  return WT.exportPart(WT.editParams(config,chosen,values),chosen);
}
function tryAction(f){try{return f()}catch(e){tip(e.message)}}
function insert(rec){
  if(rec?.kind==='parameter-set'){
    const legacy={version:1,type:rec.type,...(rec.model?{model:rec.model}:{}),p:rec.values};
    const name=rec.name;
    rec=WT.exportPart(WT.validate(legacy),rec.slot);
    if(typeof name==='string'&&name.trim())rec.name=name.slice(0,100);
  }
  rec=WT.checkPart(rec);
  library.push(rec);$('empty').hidden=true;
  const bt=document.createElement('button');bt.textContent=rec.name;bt.title='装配 '+WT.names[rec.slot]+' 并重跑';
  bt.onclick=()=>tryAction(()=>{
    const next=WT.replacePart(config,rec);
    chosen=rec.slot;
    cmd('load',next);
  });
  $('saved').append(bt);tip('已加入模块库。点击模块可装配并重跑。');
}
function choose(kind){
  const f=$('files');f.accept=kind==='csv'?'.csv':'.json';f.value='';
  f.onchange=async()=>{
    try{
      const file=f.files[0];if(!file)return;
      if(file.size>2097152)throw Error('导入文件应小于 2 MiB');
      const txt=(await file.text()).replace(/^\uFEFF/,'').trim();
      if(kind==='csv'){
        const rows=WT.parseCsv(txt);
        const c=structuredClone(config);c.wind={...c.wind,mode:'csv',rows};
        if(dedicatedInput(c.wind)&&c.control.source==='modbus')c.control={...c.control,source:'builtin'};
        cmd('load',WT.validate(c));
      }else{
        const rec=JSON.parse(txt);
        if(rec?.kind==='parameter-set'||rec?.kind==='component')insert(rec);
        else {
          const incoming=WT.validate(rec);
          if(Object.hasOwn(WT.models,incoming.model)&&incoming.type!==catalog.get(incoming.model).type)throw Error('内置机型标识与拓扑不一致，请使用新标识');
          catalog.set(incoming.model,structuredClone(incoming));
          cmd('load',incoming);
        }
      }
    }catch(e){tip('导入失败 · '+e.message);renderConfig()}
  };
  f.oncancel=()=>renderConfig();f.click();
}
function pickModel(id){
  const c=structuredClone(catalog.get(id));
  if(!c||config?.model===id)return;
  cmd('load',c);
}
function renderCatalog(){
  $('types').replaceChildren();
  for(const [id,m] of catalog){
    const button=document.createElement('button');
    button.dataset.type=id;button.textContent=m.name;button.classList.toggle('active',id===config.model);
    button.onclick=()=>pickModel(id);
    $('types').append(button);
  }
}
for(const e of $('views').children)e.onclick=()=>{if(!config)return;view=e.dataset.view;for(const b of $('views').children)b.classList.toggle('active',e===b);redraw()};
for(const b of $('levels')?.children??[])b.onclick=()=>{
  if(!config)return;
  try{cmd('load',WT.applyLevel(config,b.dataset.level));tip('已切换到 '+WT.levelLabels[b.dataset.level]);}
  catch(e){tip(e.message)}
};
$('kernel-select').onchange=e=>{
  if(!config)return;
  try{cmd('load',WT.setKernel(config,chosen,e.target.value));}
  catch(err){tip(err.message);selectPart(chosen)}
};
function applyNumerics(numerics){
  if(!config)return;
  try{cmd('load',{...config,numerics});}
  catch(err){tip(err.message);renderConfig()}
}
$('solver-select').onchange=e=>{
  if(!config)return;
  const solo=e.target.value,n=config.numerics;
  applyNumerics(solo==='ode45'
    ?{solver:'ode45',step_s:'variable',initialization:n.initialization,rel_tol:n.rel_tol??1e-4,abs_tol:n.abs_tol??1e-6}
    :{solver:solo,step_s:typeof n.step_s==='number'?n.step_s:0.01,initialization:n.initialization});
};
$('step-select').onchange=e=>{
  if(!config)return;const n=config.numerics;
  applyNumerics(e.target.value==='variable'
    ?{solver:'ode45',step_s:'variable',initialization:n.initialization,rel_tol:n.rel_tol??1e-4,abs_tol:n.abs_tol??1e-6}
    :{...n,step_s:Number(e.target.value)});
};
for(const id of ['rel-tol','abs-tol'])$(id).onchange=()=>{
  if(!config)return;
  applyNumerics({...config.numerics,[id==='rel-tol'?'rel_tol':'abs_tol']:$(id).valueAsNumber});
};
$('hub-m').onchange=()=>{
  try{
    const value=$('hub-m').valueAsNumber;
    if(value>350)throw Error('本视图支持 350 m 以内的轮毂高度');
    turbineGeometry.dimensions(config.components.aero.params.R,value);hubM=value;redraw();
  }catch(e){$('hub-m').value=hubM;tip(e.message)}
};
for(const name of ['lo','hi','wind'])$(name).onchange=()=>{
  if(!config)return;
  if($('wind').value==='csv'){formWind();return choose('csv')}
  const wind={mode:$('wind').value,lo:$('lo').valueAsNumber,hi:$('hi').valueAsNumber,seed:config.wind.seed};
  const next={...config,wind};
  if(dedicatedInput(wind)&&next.control.source==='modbus')next.control={...next.control,source:'builtin'};
  cmd('load',next);
};
$('csv').onclick=()=>choose('csv');$('import').onclick=()=>choose('json');
$('play').onclick=()=>cmd(last?.live?'pause':'play');$('step').onclick=()=>cmd('step');$('reset').onclick=()=>cmd('reset');
$('export').onclick=()=>writeFile('WindTwin_'+WT.modelKey(config)+'.json',
  JSON.stringify(hasScale()?{...config,geometry:{hubHeightM:hubM}}:config,null,2));
$('download').onclick=()=>{
  const cols='t v rpm grpm beta bref rate tsr cp ta tl te tref pa pm ps pr pc p slip gearLoss genLoss convLoss ekin de load'.split(' ');
  let head='time,time_s,wind_ms,rotor_rpm,gen_rpm,beta_deg,betaCmd_deg,pitchRate_deg_s,TSR,Cp,Ta_MNm,Tload_MNm,Te_kNm,Tcmd_kNm,Pa_MW,Pmech_MW,Pstator_MW,PbranchIn_MW,PbranchGrid_MW,Pgrid_MW,slip,PgearLoss_kW,PgenLoss_kW,PconvLoss_kW,Ekin_MJ,dE_MW,capacity_pct';
  {
    cols.push('beta1','beta2','beta3','bref1','bref2','bref3','seq');
    head+=',beta1_deg,beta2_deg,beta3_deg,beta1Cmd_deg,beta2Cmd_deg,beta3Cmd_deg,input_seq';
  }
  cols.push('midPu','twist2','tl2','vdc','dcIn','dcPower','chopper','id','iq','ids','iqs','idr','iqr');
  head+=',midSpeed_pu,shaft2Twist_rad,shaft2Torque_MNm,vdc_V,dcIn_MW,dcPower_MW,chopper,dq_dAxis_A,dq_qAxis_A,stator_dAxis_A,stator_qAxis_A,rotor_dAxis_A,rotor_qAxis_A';
  const cell=v=>v===null||v===undefined?'':typeof v==='number'?fmt(v,7):v;
  const csv=[head+',flags',...historyRows.map(s=>wallTime(s.wallMs)+','+cols.map(k=>cell(s[k])).join(',')+','+s.flags.join('|'))].join('\r\n');
  writeFile('WindTwin_'+WT.modelKey(config)+'_60s.csv','\uFEFF'+csv,'text/csv;charset=utf-8');
};
$('apply').onclick=()=>tryAction(()=>{
  let next=WT.replacePart(config,saveModule());
  if(chosen==='ctrl'&&controlDraft)next=WT.withControl(next,controlDraft);
  cmd('load',next);
});
$('restore').onclick=()=>{
  const base=catalog.get(config.model)?.components[chosen],current=config.components[chosen];
  if(base?.kernel!==current.kernel)return tip('本部件与初始机型内核不同，请从模块库重新装配。');
  if(chosen==='ctrl'){
    controlDraft=structuredClone(WT.controlDefaults());renderControllerPanel();
    for(const id of Object.keys(current.params))if($('f_'+id))$('f_'+id).value=base.params[id];
    return tip('已恢复主控默认来源和参数，点击应用后生效。');
  }
  for(const id of Object.keys(current.params))$('f_'+id).value=base.params[id];
  tip('已恢复编辑框中的初始值，点击应用后生效。');
};
$('save').onclick=()=>tryAction(()=>{const rec=saveModule(),name=prompt('为参数集命名',WT.names[chosen]+' '+(library.length+1));if(name?.trim())insert({...rec,name:name.trim()})});
$('moduleOut').onclick=()=>tryAction(()=>writeFile('WindTwin_'+WT.modelKey(config)+'_'+chosen+'.json',JSON.stringify(saveModule(),null,2)));
function selectedFmu(){
  return config&&isCC()?windTwinFmuPackages.find(x=>x.slots.includes(chosen)):undefined;
}
$('fmi-turbine').onclick=()=>fmiBrowser.download(windTwinFmuPackages.find(x=>x.slots.includes('unit')));
$('fmi-module').onclick=()=>{const f=selectedFmu();if(f)fmiBrowser.download(f)};
$('fmi-import').onclick=()=>{$('fmi-file').value='';$('fmi-file').click()};
$('fmi-file').onchange=async()=>{
  try{
    const file=$('fmi-file').files[0];
    if(file)fmiBrowser.show(await fmiBrowser.inspect(file),$('fmi-info'));
  }catch(e){set('fmi-info',e.message)}
};
$('fmi-run').onclick=async()=>{
  const f=selectedFmu();if(!f)return;
  $('fmi-run').disabled=true;
  set('fmi-info','正在运行 '+f.name+'…');
  try{
    const r=await fetch('/fmi/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:f.name})});
    if(!r.ok)throw Error(await r.text());
    const result=await r.json();
    const shown=Object.entries(result.final).slice(0,3).map(([k,v])=>k+' '+fmt(v,4)).join(' · ');
    set('fmi-info',result.model+' · 完成 '+result.steps+' 步 · '+shown);
  }catch(e){set('fmi-info',e.message)}
  finally{$('fmi-run').disabled=false}
};
if(isBackend){
  set('mode','本机后端 · 独立运行');const stream=new EventSource('/stream');
  stream.onmessage=e=>{connected=true;update(JSON.parse(e.data))};
  stream.onerror=()=>{connected=false;set('status','重连中');$('status').classList.add('off')};
}else{
  set('mode','离线仿真 · 浏览器求解');local=new LabClock(performance.now(),'CCWE87DF');update({...local.packet(),config:local.r.config});
  let prev=performance.now();
  setInterval(()=>{if(!local.live)return;local.tick();if(performance.now()-prev>=95){prev=performance.now();update(local.packet())}},8);
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&local.live){cmd('pause');tip('离线模式下切走页面已自动暂停。')}});
}
