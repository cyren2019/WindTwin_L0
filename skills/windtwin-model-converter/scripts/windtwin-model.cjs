'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');

try{
  const args=process.argv.slice(2);
  const option=args.indexOf('--platform');
  const configured=option<0?process.env.WINDTWIN_PLATFORM:args.splice(option,2)[1];
  if(option>=0&&!configured)throw Error('--platform 需要 WindTwin_L0 目录');
  const dirs=configured?[path.resolve(configured)]:[process.cwd(),path.join(process.cwd(),'WindTwin_L0')];
  if(!configured){
    for(let d=process.cwd();d!==path.dirname(d);d=path.dirname(d))dirs.push(path.join(path.dirname(d),'WindTwin_L0'));
    dirs.push(path.resolve(__dirname,'../../..'));
  }
  const folder=dirs.find(d=>['tools/model-tool.cjs','src/model-format.cjs'].every(f=>fs.existsSync(path.join(d,f))));
  if(!folder)throw Error('未找到 WindTwin v2 平台目录。使用 --platform 显式指定。');
  const run=spawnSync(process.execPath,[path.join(folder,'tools/model-tool.cjs'),...args],{stdio:'inherit'});
  if(run.error)throw run.error;
  process.exitCode=run.status??1;
}catch(error){console.error(error.message);process.exitCode=1}
