'use strict';
/* 按单调时钟调度。落后时限制每轮补算量，不越过物理步。 */
const LabClock = (kernel => class {
  static frameTimeoutMs=500;
  constructor(now=performance.now(),model='DF'){
    this.runId=0;
    this.apply({op:'load',config:kernel.defaults(model)},now);
  }
  apply(a,now=performance.now()){
    if(a.op==='load'||a.op==='reset'){
      const r=new kernel.Run(a.op==='reset'?this.r.config:a.config);
      this.r=r;this.runId++;this.live=true;this.late=0;this.peak=0;this.sum=0;this.steps=0;
      this.computeMin=Infinity;
      this.longestLate=0;this.consecutiveLate=0;this.releasePeak=0;this.finishPeak=0;
      this.endN=0;this.endMean=0;this.endM2=0;this.endMin=Infinity;this.endMax=-Infinity;
      this.lastFrameAt=null;this.inputState=this.r.config.wind.mode==='live'?'waiting':null;this.error=null;
    }else if(a.op==='pause')this.live=false;
    else if(a.op==='play'){
      if(this.error)throw Error('求解已停止，请重跑或重新载入配置');
      this.live=true;
    }else if(a.op==='step'){
      if(this.error)throw Error('求解已停止，请重跑或重新载入配置');
      if(this.r.config.wind.mode==='live'&&!this.fresh(now))throw Error('需要有效的在线输入帧');
      this.live=false;
      this.advance();
    }
    else throw Error('未知操作');
    this.epoch=now-this.r.k*this.frameMs();
  }
  frameMs(){return this.r.frameDt*1000}
  fresh(now){return this.lastFrameAt!==null&&now-this.lastFrameAt<=this.constructor.frameTimeoutMs}
  ingest(frame,runId,now=performance.now()){
    if(runId!==this.runId||this.r.config.wind.mode!=='live')throw Error('在线算例已切换或尚未启用');
    const data=kernel.validateInput(frame);
    if(this.r.frame&&data.seq<=this.r.frame.seq)throw Error('帧序号必须严格递增');
    if(!this.fresh(now))this.epoch=now-this.r.k*this.frameMs();
    this.r.frame=data;
    this.lastFrameAt=now;
    this.inputState='active';
  }
  advance(release){
    const start=performance.now();
    const frameMs=this.frameMs();
    try {this.r.step()}catch(e){this.live=false;this.error=e.message;return false}
    const finish=performance.now(),ms=finish-start;
    this.peak=Math.max(this.peak,ms);if(ms<this.computeMin)this.computeMin=ms;
    this.sum+=ms;this.steps++;
    if(release!==undefined){
      const end=finish-release;
      this.releasePeak=Math.max(this.releasePeak,start-release);
      this.finishPeak=Math.max(this.finishPeak,end);
      this.endN++;
      const delta=end-this.endMean;
      this.endMean+=delta/this.endN;
      this.endM2+=delta*(end-this.endMean);
      if(end<this.endMin)this.endMin=end;
      if(end>this.endMax)this.endMax=end;
      if(finish>release+frameMs){
        this.late++;this.consecutiveLate++;
        this.longestLate=Math.max(this.longestLate,this.consecutiveLate);
      }else this.consecutiveLate=0;
    }
    return {start,finish,ms};
  }
  tick(now=performance.now()){
    if(this.r.config.wind.mode==='live'&&!this.fresh(now)){
      this.inputState=this.lastFrameAt===null?'waiting':'stale';
      this.epoch=now-this.r.k*this.frameMs();
      return;
    }
    if(!this.live)return;
    const stepMs=this.frameMs(),due=Math.floor((now-this.epoch)/stepMs);
    for(let n=0;n<50&&this.r.k<due;n++){
      if(!this.advance(this.epoch+stepMs*(this.r.k+1)))break;
    }
  }
  packet(now=performance.now()){
    const frameMs=this.frameMs(),endOn=this.endN>0;
    return {s:this.r.read(),id:this.runId,live:this.live,
      lag:this.live?Math.max(0,now-this.epoch-frameMs*this.r.k):0,late:this.late,
      mean:this.sum/Math.max(this.steps,1),peak:this.peak,min:this.steps?this.computeMin:0,
      endMean:endOn?this.endMean:0,endMin:endOn?this.endMin:0,endMax:endOn?this.endMax:0,
      jitter:this.endN>1?Math.sqrt(this.endM2/this.endN):0,endFrames:this.endN,
      releasePeak:this.releasePeak,finishPeak:this.finishPeak,longestLate:this.longestLate,
      inputState:this.inputState,error:this.error,
      solver:this.r.config.numerics.solver,stepMs:frameMs,variable:this.r.adaptive};
  }
})(typeof module!=='undefined'?require('./engine.cjs'):WT);
if(typeof module!=='undefined')module.exports=LabClock;
