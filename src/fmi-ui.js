'use strict';
const fmiBrowser = (() => {
  const zip2 = 0x02014b50, zipLocal = 0x04034b50, zipEnd = 0x06054b50;
  const decode = new TextDecoder('utf-8', {fatal:true});
  const maxXml = 2*1024*1024;
  function view(bytes){return new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)}
  const bytesOf = async(file,a,b)=>new Uint8Array(await file.slice(a,b).arrayBuffer());

  async function descriptionFromZip(file) {
    const tailOffset=Math.max(0,file.size-65557), tail=await bytesOf(file,tailOffset,file.size), tv=view(tail);
    let e=-1;
    for(let i=tail.length-22;i>=0;i--){
      if(tv.getUint32(i,true)===zipEnd&&i+22+tv.getUint16(i+20,true)===tail.length){e=i;break}
    }
    if(e<0||tv.getUint16(e+4,true)!==0||tv.getUint16(e+6,true)!==0)throw Error('无可读的 FMU ZIP 目录');
    const count=tv.getUint16(e+10,true),size=tv.getUint32(e+12,true),offset=tv.getUint32(e+16,true);
    if(count===65535||size>4*1024*1024||offset+size>tailOffset+e)throw Error('暂不支持该 ZIP64 或超大 FMU 目录');
    const dir=await bytesOf(file,offset,offset+size),dv=view(dir),bins=[];
    let model=null,j=0;
    for(let i=0;i<count;i++){
      if(j+46>dir.length||dv.getUint32(j,true)!==zip2)throw Error('FMU 的目录条目损坏');
      const nl=dv.getUint16(j+28,true),skip=nl+dv.getUint16(j+30,true)+dv.getUint16(j+32,true);
      if(j+46+skip>dir.length)throw Error('FMU 的目录长度无效');
      const name=decode.decode(dir.subarray(j+46,j+46+nl));
      if(name==='modelDescription.xml'){
        if(model!==null)throw Error('出现重复的 modelDescription.xml');
        model={flags:dv.getUint16(j+8,true),method:dv.getUint16(j+10,true),
          compressed:dv.getUint32(j+20,true),size:dv.getUint32(j+24,true),offset:dv.getUint32(j+42,true)};
      }
      if(/^binaries\/[a-zA-Z0-9_-]+\/.+\.(dll|so|dylib)$/i.test(name))bins.push(name.split('/')[1]);
      j+=46+skip;
    }
    if(!model||model.size>maxXml||model.compressed>maxXml||model.flags&1||![0,8].includes(model.method)||
      model.offset+30>offset)throw Error('FMU 缺少可读的 modelDescription.xml');
    const lh=view(await bytesOf(file,model.offset,model.offset+30));
    if(lh.getUint32(0,true)!==zipLocal)throw Error('FMU 本地文件头无效');
    const start=model.offset+30+lh.getUint16(26,true)+lh.getUint16(28,true);
    if(start+model.compressed>offset)throw Error('FMU 模型说明越界');
    const payload=file.slice(start,start+model.compressed);
    if(model.method===0){
      const data=new Uint8Array(await payload.arrayBuffer());
      if(data.length!==model.size)throw Error('FMU 模型说明长度不一致');
      return {xml:decode.decode(data),platforms:[...new Set(bins)]};
    }
    const stream=payload.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const buffer=new Uint8Array(model.size);let used=0;
    try{
      for(;;){
        const {value,done}=await stream.read();
        if(done)break;
        if(used+value.length>buffer.length)throw Error('FMU 模型说明超出声明长度');
        buffer.set(value,used);used+=value.length;
      }
    }finally{await stream.cancel().catch(()=>{});stream.releaseLock()}
    if(used!==buffer.length)throw Error('FMU 模型说明长度不一致');
    return {xml:decode.decode(buffer),platforms:[...new Set(bins)]};
  }

  async function inspect(file) {
    const {xml,platforms}=await descriptionFromZip(file);
    if(/<!DOCTYPE/i.test(xml))throw Error('模型说明包含不受支持的 DTD');
    const doc=new DOMParser().parseFromString(xml,'application/xml'), r=doc.documentElement;
    if(r.tagName!=='fmiModelDescription'||doc.querySelector('parsererror'))throw Error('模型说明不是有效的 FMI XML');
    const fmi=r.getAttribute('fmiVersion'), model=r.getAttribute('modelName');
    const kinds=['CoSimulation','ModelExchange','ScheduledExecution'].filter(k=>r.querySelector(k));
    if(!fmi||!model||!kinds.length)throw Error('模型说明缺少机型名、FMI 版本或接口类型');
    const nodes=[...(r.querySelector('ModelVariables')?.children||[])];
    const ports=nodes.filter(n=>['input','output'].includes(n.getAttribute('causality'))).map(n=>({
      name:n.getAttribute('name'), direction:n.getAttribute('causality'),
      type:n.tagName==='ScalarVariable'?n.firstElementChild?.tagName:n.tagName,
      unit:n.getAttribute('unit')||n.firstElementChild?.getAttribute('unit')||'',
    }));
    return {model,fmi,kinds,platforms,ports};
  }

  function download(entry) {
    const raw=Uint8Array.from(atob(entry.base64),c=>c.charCodeAt(0));
    const url=URL.createObjectURL(new Blob([raw],{type:'application/zip'})), a=document.createElement('a');
    a.href=url;a.download=entry.file;a.click();setTimeout(()=>URL.revokeObjectURL(url),1200);
  }

  function show(info, container) {
    container.replaceChildren();
    const summary=document.createElement('p');
    summary.textContent=`${info.model} · FMI ${info.fmi} · ${info.kinds.join(' / ')}`;
    container.append(summary);
    const platforms=document.createElement('p');
    platforms.textContent=info.platforms.length?'二进制平台 '+info.platforms.join(' / '):'无预编译二进制';
    container.append(platforms);
    const list=document.createElement('ul');
    list.className='fmi-ports';
    for(const port of info.ports.slice(0,40)){
      const item=document.createElement('li');
      item.textContent=`${port.direction==='input'?'入':'出'}  ${port.name} · ${port.type||'—'}${port.unit?' · '+port.unit:''}`;
      list.append(item);
    }
    if(info.ports.length>40){
      const extra=document.createElement('li');extra.textContent='显示前 40 个端口，共 '+info.ports.length+' 个';list.append(extra);
    }
    container.append(list);
  }

  return {inspect,download,show};
})();
