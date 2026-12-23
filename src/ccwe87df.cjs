'use strict';
/* Common WindTwin plant dynamics, including the reconstructed CCWE87DF controller. */
const CCWE87DF = ((data,F) => {
  const key = 'CCWE87DF';
  const dt = data.step;
  const radPerRpm = Math.PI / 30;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const originalTable={tsr:data.lambda,bladeDeg:data.beta,cp:data.cp};

  function lowerIndex(axis, x) {
    let a = 0, b = axis.length - 1;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (axis[m] <= x) a = m;
      else b = m;
    }
    return a;
  }

  function lookupCp(tsr, pitch, table=originalTable) {
    const {tsr:axis,bladeDeg:angles,cp}=table;
    const x = clamp(tsr, axis[0], axis.at(-1));
    const y = clamp(pitch, angles[0], angles.at(-1));
    const i = lowerIndex(axis, x), j = lowerIndex(angles, y);
    const tx = (x - axis[i]) / (axis[i + 1] - axis[i]);
    const ty = (y - angles[j]) / (angles[j + 1] - angles[j]);
    const a = cp[i][j] + ty * (cp[i][j + 1] - cp[i][j]);
    const b = cp[i + 1][j] + ty * (cp[i + 1][j + 1] - cp[i + 1][j]);
    return a + tx * (b - a);
  }

  function inputAt(rows, time) {
    let lo = 0, hi = rows.length - 1;
    if (time >= rows[hi][0]) return rows[hi];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (rows[mid][0] <= time) lo = mid;
      else hi = mid;
    }
    const a = rows[lo], b = rows[hi];
    return [time, a[1] + (b[1] - a[1]) * (time - a[0]) / (b[0] - a[0]), ...a.slice(2)];
  }

  class Model {
    constructor(config, makeWind) {
      this.config = structuredClone(config);
      this.p = F.flatten(this.config);
      this.table=this.config.components.aero.data;
      this.isDf=this.config.type==='DF';
      this.controller=this.config.components.ctrl;
      this.solver=this.config.numerics.solver;
      this.adaptive=this.solver==='ode45';
      // Fixed solvers use step_s as the global step; ode45 keeps a 10 ms control/output frame.
      this.frameDt=this.adaptive?dt:this.config.numerics.step_s;
      this.ode45H=null;
      this.makeWind = makeWind;
      const {Winit, rated, rotorRpm, genRpm, rho, R} = this.p;
      this.baseWatts = rated * 1e6;
      this.rotorRad = rotorRpm * radPerRpm;
      this.genRad = genRpm*this.p.genRadPerRpm;
      this.windFactor = .5 * rho * Math.PI * R * R;
      this.shaftK=this.config.components.shaft.kernel;
      this.gearK=this.config.components.gear.kernel;
      this.genK=this.config.components.gen.kernel;
      this.convK=this.config.components.conv.kernel;
      this.threeMass=this.shaftK==='three-mass';
      this.oneMass=this.shaftK==='one-mass';
      this.dcLink=this.convK==='dc-link';
      this.dq=this.genK.endsWith('-dq');
      this.pmsgDq=this.genK==='pmsg-dq';
      this.dfigDq=this.genK==='dfig-dq';
      if(this.dq){
        const gp=this.config.components.gen.params;
        this.vPhasePeak=gp.vRated*Math.sqrt(2/3);
        this.Ibase=this.baseWatts/(1.5*this.vPhasePeak);
        this.Zbase=this.vPhasePeak/this.Ibase;
        this.poles=gp.poles;
        this.weBase=this.genRad*this.poles;
        this.fluxBase=this.vPhasePeak/this.weBase;
        this.Lbase=this.Zbase/this.weBase;
        this.RsPu=gp.Rs/this.Zbase;
        if(this.dfigDq){
          this.RrPu=gp.Rr/this.Zbase;
          this.LsPu=gp.Ls/this.Lbase;this.LrPu=gp.Lr/this.Lbase;this.LmPu=gp.Lm/this.Lbase;
          this.det=this.LsPu*this.LrPu-this.LmPu*this.LmPu;
          this.LrEq=this.LrPu-this.LmPu*this.LmPu/this.LsPu;
          this.ksync=gp.syncRpm/genRpm;
          const wc=40;
          this.kpR=this.LrEq*wc/this.weBase;this.kiR=this.kpR*wc/6;
        }else{
          this.LdPu=gp.Ld/this.Lbase;this.LqPu=gp.Lq/this.Lbase;this.psiPu=gp.psi/this.fluxBase;
          const wc=100;
          this.kpD=this.LdPu*wc/this.weBase;this.kiD=this.kpD*wc/6;
          this.kpQ=this.LqPu*wc/this.weBase;this.kiQ=this.kpQ*wc/6;
        }
      }
      if(this.dcLink){
        if(!this.dq){
          const vr=this.config.components.gen.params.vRated??690;
          this.vPhasePeak=vr*Math.sqrt(2/3);this.Ibase=this.baseWatts/(1.5*this.vPhasePeak);
        }
        this.vdcDroop=this.p.Cdc*this.p.Vdc0/(this.baseWatts*.2);
        this.pMaxPu=Math.min(this.p.limit?this.p.limit/rated:Infinity,this.p.Imax/this.Ibase);
      }
      let n=8;
      if(this.threeMass){this.iWm=n++;this.iTw2=n++;}
      if(this.dcLink)this.iVdc=n++;
      if(this.dq){
        if(this.dfigDq){this.iSd=n++;this.iSq=n++;this.iRd=n++;this.iRq=n++;this.iIntD=n++;this.iIntQ=n++;}
        else{this.iD=n++;this.iQ=n++;this.iIntD=n++;this.iIntQ=n++;}
      }
      this.nStates=n;
      const init=[Winit, Winit, 0, 0, 0, 0, 0, 0];
      if(this.threeMass)init.push(Winit,0);
      if(this.dcLink)init.push(this.p.Vdc0);
      if(this.dq){
        if(this.dfigDq)init.push(0,0,0,0,0,0);
        else init.push(0,0,0,0);
      }
      this.x=init;
      this.k = 0;
      this.z = 0;
      this.seed = config.wind.seed;
      this.control = {iPitch:0, dPitch:0, pitch:0, high:0, full:false, iLow:0, iHigh:0, torque:0};
      this.frame = null;
      this.commandFrame = null;
      this.input = this.getInput(0);
      if(this.config.numerics.initialization==='equilibrium'&&this.controller.kernel==='speed-pi'){
        this.initializeEquilibrium(this.input.wind);
      }
    }

    initElectrical(torque,wg){
      const TrefPu=torque*this.genRad/this.baseWatts;
      if(this.dfigDq){
        const psiD=Math.max(1/this.ksync,.2);
        const iqr=TrefPu*this.LsPu/(psiD*this.LmPu);
        const iqs=-(this.LmPu/this.LsPu)*iqr;
        const ids=(psiD-this.LmPu*0)/this.LsPu;
        this.x[this.iSd]=ids;this.x[this.iSq]=iqs;this.x[this.iRd]=0;this.x[this.iRq]=iqr;
        this.x[this.iIntD]=0;this.x[this.iIntQ]=0;
      }else{
        const iq=-TrefPu/this.psiPu;
        this.x[this.iD]=0;this.x[this.iQ]=iq;
        this.x[this.iIntD]=0;this.x[this.iIntQ]=0;
      }
    }

    dqDerivative(x,wr,wg,torque){
      const p=this.p;
      if(this.pmsgDq){
        const id=x[this.iD],iq=x[this.iQ],intD=x[this.iIntD],intQ=x[this.iIntQ];
        const TrefPu=torque*this.genRad/this.baseWatts;
        const iqRef=-TrefPu/this.psiPu;
        const w=wg;
        const eD=-id,eQ=iqRef-iq;
        const vMax=p.modIndex*x[this.iVdc]/(2*this.vPhasePeak);
        let vd=this.RsPu*id-w*this.LqPu*iq+this.kpD*eD+intD;
        let vq=this.RsPu*iq+w*(this.LdPu*id+this.psiPu)+this.kpQ*eQ+intQ;
        const mag=Math.hypot(vd,vq);if(mag>vMax&&mag>0){const sc=vMax/mag;vd*=sc;vq*=sc;}
        const did=(this.weBase/this.LdPu)*(vd-this.RsPu*id+w*this.LqPu*iq);
        const diq=(this.weBase/this.LqPu)*(vq-this.RsPu*iq-w*(this.LdPu*id+this.psiPu));
        const tMotor=this.psiPu*iq+(this.LdPu-this.LqPu)*id*iq;
        const copper=this.RsPu*(id*id+iq*iq);
        return {torquePu:-tMotor,copperPu:copper,pOutPu:-(vd*id+vq*iq),id,iq,
          derivs:[[this.iD,did],[this.iQ,diq],[this.iIntD,this.kiD*eD],[this.iIntQ,this.kiQ*eQ]]};
      }
      const ids=x[this.iSd],iqs=x[this.iSq],idr=x[this.iRd],iqr=x[this.iRq],
        intD=x[this.iIntD],intQ=x[this.iIntQ];
      const psiSd=this.LsPu*ids+this.LmPu*idr,psiSq=this.LsPu*iqs+this.LmPu*iqr;
      const psiRd=this.LrPu*idr+this.LmPu*ids,psiRq=this.LrPu*iqr+this.LmPu*iqs;
      const TrefPu=torque*this.genRad/this.baseWatts;
      const psiD=Math.max(psiSd,.2);
      const iqrRef=TrefPu*this.LsPu/(psiD*this.LmPu);
      const eD=-idr,eQ=iqrRef-iqr;
      const slip=this.ksync-wg;
      const vMax=p.modIndex*x[this.iVdc]/(2*this.vPhasePeak);
      let vrd=this.RrPu*idr-slip*psiRq+this.kpR*eD+intD;
      let vrq=this.RrPu*iqr+slip*psiRd+this.kpR*eQ+intQ;
      const mag=Math.hypot(vrd,vrq);if(mag>vMax&&mag>0){const sc=vMax/mag;vrd*=sc;vrq*=sc;}
      const vds=0,vqs=1;
      const rhsSd=this.weBase*(vds-this.RsPu*ids+this.ksync*psiSq);
      const rhsRd=this.weBase*(vrd-this.RrPu*idr+slip*psiRq);
      const rhsSq=this.weBase*(vqs-this.RsPu*iqs-this.ksync*psiSd);
      const rhsRq=this.weBase*(vrq-this.RrPu*iqr-slip*psiRd);
      const dids=(rhsSd*this.LrPu-this.LmPu*rhsRd)/this.det;
      const didr=(this.LsPu*rhsRd-this.LmPu*rhsSd)/this.det;
      const diqs=(rhsSq*this.LrPu-this.LmPu*rhsRq)/this.det;
      const diqr=(this.LsPu*rhsRq-this.LmPu*rhsSq)/this.det;
      const teMotor=psiSd*iqs-psiSq*ids;
      const copper=this.RsPu*(ids*ids+iqs*iqs)+this.RrPu*(idr*idr+iqr*iqr);
      return {torquePu:-teMotor,copperPu:copper,pStatorPu:-(vds*ids+vqs*iqs),
        pRotorPu:-(vrd*idr+vrq*iqr),ids,iqs,idr,iqr,
        derivs:[[this.iSd,dids],[this.iSq,diqs],[this.iRd,didr],[this.iRq,diqr],
          [this.iIntD,this.kiR*eD],[this.iIntQ,this.kiR*eQ]]};
    }

    dcDerivative(x,wg,dqState){
      const p=this.p,vdc=x[this.iVdc];
      let pIn;
      if(this.dq){
        pIn=this.dfigDq?dqState.pRotorPu:dqState.pOutPu;
      }else{
        const e=this.electrical(wg,x[6]);
        pIn=e.branch/this.baseWatts;
      }
      const kv=this.vdcDroop;
      let pGrid=pIn+kv*(vdc-p.Vdc0);
      let pMax=this.pMaxPu;
      // Converter voltage capability: grid current can only be pushed while Vdc exceeds grid peak requirement.
      const vNeed=2*this.vPhasePeak/p.modIndex;
      if(vdc<vNeed)pMax*=Math.max(0,vdc/vNeed);
      pGrid=clamp(pGrid,-pMax,pMax);
      const pChop=vdc>p.Vchopper?vdc*vdc/(p.Rchopper*this.baseWatts):0;
      const dv=this.baseWatts*(pIn-pGrid-pChop)/(p.Cdc*vdc);
      return {dv,pIn,pGrid,pChop};
    }

    getInput(time) {
      const w = this.config.wind;
      if (w.mode === 'live') {
        return this.frame
          ? {wind:this.frame.wind_ms, pitch:this.frame.pitch_deg, torque:this.frame.torque_nm, seq:this.frame.seq}
          : {wind:w.lo, pitch:[0,0,0], torque:0};
      }
      let input;
      if (w.mode === 'original' || w.mode === 'csv') {
        const row = inputAt(w.mode === 'original' ? this.config.originalWind : w.rows, time);
        input = row.length === 6
          ? {wind:row[1], pitch:row.slice(2, 5), torque:row[5]}
          : {wind:row[1]};
      } else {
        input = {wind:this.makeWind(w, time, this.z)};
      }
      if (!this.commandFrame) return input;
      // Modbus and PLC bench control replace only actuator commands. Wind remains owned by the platform profile.
      return {...input, pitch:[...this.commandFrame.pitch], torque:this.commandFrame.torque, seq:this.commandFrame.seq};
    }

    setCommandFrame(frame) {
      if (!frame || !Array.isArray(frame.pitchDeg) || frame.pitchDeg.length !== 3 ||
          !frame.pitchDeg.every(value => Number.isFinite(value)) ||
          !Number.isFinite(frame.torqueNm) || !Number.isSafeInteger(frame.sequence) || frame.sequence < 0) {
        throw Error('外部指令帧无效');
      }
      this.commandFrame = {seq:frame.sequence, pitch:[...frame.pitchDeg], torque:frame.torqueNm};
      this.input = this.getInput(this.k * this.frameDt);
    }

    exportState(resetTime=false) {
      return {
        x:[...this.x],
        k:resetTime ? 0 : this.k,
        z:this.z,
        seed:this.seed,
        control:structuredClone(this.control),
      };
    }

    restoreState(state) {
      if (!state || !Array.isArray(state.x) || state.x.length !== this.nStates ||
          !state.x.every(Number.isFinite) || !Number.isInteger(state.k) || state.k < 0 ||
          !Number.isFinite(state.z) || !Number.isInteger(state.seed) ||
          !state.control || typeof state.control !== 'object') {
        throw Error('预稳定状态无效');
      }
      this.x = [...state.x];
      this.k = state.k;
      this.z = state.z;
      this.seed = state.seed;
      this.control = structuredClone(state.control);
      this.frame = null;
      this.commandFrame = null;
      this.ode45H = null;
      this.input = this.getInput(this.k * this.frameDt);
      return this;
    }

    commands(input) {
      if (input.pitch) return {...input, torque:Math.min(input.torque, this.p.torqueMax)};
      if (this.controller.kernel==='speed-pi') return this.speedPi(input);
      const p = this.p, c = this.control, t = this.k * this.frameDt, dt = this.frameDt;
      const g = this.x[1] * p.genRpm, meanPitch = (this.x[3] + this.x[4] + this.x[5]) / 3;
      const reference = clamp(1130 + 60 * t, 1100, 1830);
      const error = g - reference;
      const d = .3 * (p.kd * error - c.dPitch);
      const pitchGain=this.controller.data.pitchGain;
      const gain = clamp(inputAt(pitchGain,Math.max(pitchGain[0][0],meanPitch))[1],.075,1);
      const i = gain * p.ki * error;
      const pitchRaw = clamp(.09 * (g - 1860), 0, 12) + gain * p.kp * error + c.iPitch + gain * d;
      const pitch = clamp(pitchRaw, 0, 90);
      c.dPitch += dt * .8 * d;
      if (!(pitchRaw !== pitch && Math.sign(i) === Math.sign(pitchRaw))) c.iPitch += dt * i;
      c.pitch += clamp(pitch - c.pitch, -p.rate * dt, p.rate * dt);

      if (g >= 1550) c.high = 1;
      if (g <= 1350) c.high = 0;
      if (g >= 1830) c.full = true;
      if (g <= 1750) c.full = false;
      const speed = this.x[1] * this.genRad;
      const optimum = p.kopt * speed ** 2;
      const powerTorque = p.rated * 9550000 / Math.max(g, 1);
      const highCeiling = g > 1650 ? powerTorque : 8450;
      const errHi = g - p.highRpm, errLo = g - p.lowRpm;
      const rawHi = 50 * errHi + c.iHigh, rawLo = 150 * errLo + c.iLow;
      const satHi = clamp(rawHi, Math.min(5755, optimum, highCeiling), highCeiling);
      const satLo = clamp(rawLo, 0, Math.min(4500, optimum));
      const target = c.high ? (c.full && meanPitch > p.minPitch ? powerTorque : satHi) : satLo;
      c.iHigh += dt * (10 * errHi + (satHi - rawHi) / 150 + target - satHi);
      c.iLow += dt * (3 * errLo + (satLo - rawLo) + target - satLo);
      c.torque += clamp(clamp(target, 0, p.torqueMax) - c.torque, -p.torqueRate * dt, p.torqueRate * dt);
      return {...input, pitch:[c.pitch,c.pitch,c.pitch], torque:c.torque};
    }

    electrical(wg,torque) {
      const p=this.p, grpm=wg*p.genRpm, slip=this.isDf?1-grpm/p.syncRpm:null;
      const etaG=p.etaG??1;
      const mechanical=torque*wg*this.genRad,electric=mechanical*etaG;
      const stator=this.isDf?electric/(1-slip):0,branch=electric-stator;
      const gridBranch=branch>=0?branch*p.etaC:branch/p.etaC;
      return {mechanical,electric,stator,branch,gridBranch,total:stator+gridBranch,slip};
    }

    torqueTarget(wr,wg) {
      const p=this.p,e=this.electrical(Math.max(wg,.05),1);
      const rotor=this.rotorRad*wr,ratio=p.genRpm/p.rotorRpm;
      const optimum=this.windFactor*p.optimalCp*(p.R/p.optimalTsr)**3*rotor**2*p.etaB/ratio;
      const rated=this.baseWatts/Math.max(.00001,e.total);
      const capacity=p.limit?1e6*p.limit/Math.max(.00001,Math.abs(e.branch),Math.abs(e.gridBranch)):Infinity;
      const blend=clamp((wr-.93)/.07,0,1);
      return Math.min((1-blend)*optimum+blend*rated,rated,capacity,p.torqueMax);
    }

    speedPi(input) {
      const p=this.p,c=this.control,wr=this.x[0],wg=this.x[1],err=wr-1,dt=this.frameDt;
      const pitch=clamp(c.iPitch+p.kp*err,0,90);
      if(!((pitch>=90&&err>0)||(pitch<=0&&err<0)))c.iPitch=clamp(c.iPitch+dt*p.ki*err,0,90);
      c.pitch+=clamp(pitch-c.pitch,-p.rate*dt,p.rate*dt);
      c.torque+=clamp(this.torqueTarget(wr,wg)-c.torque,-p.torqueRate*dt,p.torqueRate*dt);
      return {...input,pitch:[c.pitch,c.pitch,c.pitch],torque:c.torque};
    }

    initializeEquilibrium(wind) {
      const p=this.p;
      const mismatch=(w,b)=>this.physics([w,w,0,b,b,b,0],wind).aeroWatts/w-
        this.torqueTarget(w,w)*this.genRad/p.etaB;
      // Search within the generating region. Use the documented initial speed if no root exists.
      let speed=p.Winit,beta=0;
      if(mismatch(1,0)>0&&mismatch(1,Math.min(90,this.table.bladeDeg.at(-1)))<0){
        let l=0,h=Math.min(90,this.table.bladeDeg.at(-1));speed=1;
        for(let i=0;i<48;i++){const m=(l+h)/2;if(mismatch(1,m)>0)l=m;else h=m}
        beta=(l+h)/2;
      }else if(mismatch(.35,0)>0&&mismatch(1,0)<=0){
        let l=.35,h=1;
        for(let i=0;i<48;i++){const m=(l+h)/2;if(mismatch(m,0)>0)l=m;else h=m}
        speed=(l+h)/2;
      }
      const torque=this.torqueTarget(speed,speed);
      const twist=this.oneMass?0:torque*this.genRad/(this.baseWatts*p.etaB*(p.Ksh??1));
      const init=[speed,speed,twist,beta,beta,beta,torque,0];
      if(this.threeMass)init.push(speed,0);
      if(this.dcLink)init.push(p.Vdc0);
      if(this.dq)init.push(...Array(this.dfigDq?6:4).fill(0));
      this.x=init;
      if(this.dq)this.initElectrical(torque,speed);
      this.control.iPitch=beta;this.control.pitch=beta;this.control.torque=torque;
      if(!this.input.pitch)this.input={wind,pitch:[beta,beta,beta],torque};
    }

    physics(x, wind) {
      const [wr, wg, twist, b1, b2, b3, torque] = x;
      const tsr = (wr * this.rotorRad) * this.p.R / wind;
      // Three independent actuators share one collective aerodynamic Cp table.
      const beta = (b1 + b2 + b3) / 3;
      const cp = lookupCp(tsr, beta,this.table);
      const aeroWatts = this.windFactor * wind ** 3 * cp;
      const electricWatts = torque * wg * this.genRad;
      let shaftPu;
      if(this.oneMass)shaftPu=0;
      else if(this.threeMass){const wm=x[this.iWm];shaftPu=this.p.Ksh*twist+this.p.Dsh*(wr-wm);}
      else shaftPu = this.p.Ksh * twist + this.p.Dsh * (wr - wg);
      return {tsr, beta, cp, aeroWatts, electricWatts, shaftPu};
    }

    derivative(x, u) {
      const p = this.p, [wr, wg, twist, b1, b2, b3, torque] = x;
      const a = this.physics(x, u.wind);
      // The lower bound keeps the simplified model out of singular stopped-rotor dynamics.
      const rotorTorque = a.aeroWatts / this.baseWatts / Math.max(wr, .05);
      let generatorTorque, dqState = null;
      if (this.dq) {
        dqState = this.dqDerivative(x, wr, wg, torque);
        generatorTorque = dqState.torquePu;
      } else {
        generatorTorque = torque * this.genRad / this.baseWatts / p.etaB;
      }
      if (this.oneMass) {
        const J = p.Jtot + (this.gearK === 'inertia' ? p.Jtgear : 0);
        const wDot = (rotorTorque - generatorTorque - p.Dtot * wr) / J;
        const d = [wDot, wDot, 0, (u.pitch[0] - b1) / p.tauB, (u.pitch[1] - b2) / p.tauB,
          (u.pitch[2] - b3) / p.tauB, (u.torque - torque) / p.tauT, wr * this.rotorRad];
        if (this.nStates === 8) return d;
        d.length = this.nStates;
        for (let i = 8; i < this.nStates; i++) d[i] = 0;
        if (this.dcLink) d[this.iVdc] = this.dcDerivative(x, wg, dqState).dv;
        if (this.dq) for (const [i, v] of dqState.derivs) d[i] = v;
        return d;
      }
      if (this.threeMass) {
        const wm = x[this.iWm], tw2 = x[this.iTw2];
        const t1 = p.Ksh * twist + p.Dsh * (wr - wm);
        const t2 = this.gearK === 'planetary'
          ? p.stageRatio * (p.Kmesh * tw2 + p.Dmesh * (wm - wg))
          : p.Ksh2 * tw2 + p.Dsh2 * (wm - wg);
        const Jgen = p.Jtgen + (this.gearK === 'inertia' ? p.Jtgear : 0);
        const d = [(rotorTorque - t1) / p.Jtwtg, (t2 - generatorTorque) / Jgen, wr - wm,
          (u.pitch[0] - b1) / p.tauB, (u.pitch[1] - b2) / p.tauB,
          (u.pitch[2] - b3) / p.tauB, (u.torque - torque) / p.tauT, wr * this.rotorRad];
        d.length = this.nStates;
        for (let i = 8; i < this.nStates; i++) d[i] = 0;
        d[this.iWm] = (t1 - t2) / p.Jtmid;
        d[this.iTw2] = wm - wg;
        if (this.dcLink) d[this.iVdc] = this.dcDerivative(x, wg, dqState).dv;
        if (this.dq) for (const [i, v] of dqState.derivs) d[i] = v;
        return d;
      }
      const shaftPu = p.Ksh * twist + p.Dsh * (wr - wg);
      const Jgen = p.Jtgen + (this.gearK === 'inertia' ? p.Jtgear : 0);
      const d = [
        (rotorTorque - shaftPu) / p.Jtwtg, (shaftPu - generatorTorque) / Jgen,
        wr - wg, (u.pitch[0] - b1) / p.tauB, (u.pitch[1] - b2) / p.tauB,
        (u.pitch[2] - b3) / p.tauB, (u.torque - torque) / p.tauT, wr * this.rotorRad,
      ];
      if (this.nStates === 8) return d;
      d.length = this.nStates;
      for (let i = 8; i < this.nStates; i++) d[i] = 0;
      if (this.dcLink) d[this.iVdc] = this.dcDerivative(x, wg, dqState).dv;
      if (this.dq) for (const [i, v] of dqState.derivs) d[i] = v;
      return d;
    }

    integrateFixed(x, h) {
      if (this.solver === 'ode3') {
        // Simulink ode3 tableau; default settings keep the original bit-identical path.
        const a = this.derivative(x, this.input);
        const b = this.derivative(x.map((y, i) => y + h * a[i] / 2), this.input);
        const c = this.derivative(x.map((y, i) => y + h * b[i] * .75), this.input);
        for (let i = 0; i < x.length; i++) x[i] += h * (2 * a[i] + 3 * b[i] + 4 * c[i]) / 9;
      } else if (this.solver === 'ode1') {
        const a = this.derivative(x, this.input);
        for (let i = 0; i < x.length; i++) x[i] += h * a[i];
      } else if (this.solver === 'ode2') {
        const a = this.derivative(x, this.input);
        const b = this.derivative(x.map((y, i) => y + h * a[i]), this.input);
        for (let i = 0; i < x.length; i++) x[i] += h * (a[i] + b[i]) / 2;
      } else {
        const a = this.derivative(x, this.input);
        const b = this.derivative(x.map((y, i) => y + h * a[i] / 2), this.input);
        const c = this.derivative(x.map((y, i) => y + h * b[i] / 2), this.input);
        const d = this.derivative(x.map((y, i) => y + h * c[i]), this.input);
        for (let i = 0; i < x.length; i++) x[i] += h * (a[i] + 2 * b[i] + 2 * c[i] + d[i]) / 6;
      }
    }

    integrateAdaptive(x) {
      // Dormand-Prince 5(4)7M (FSAL) inside one 10 ms control/output frame.
      const n = x.length, total = this.frameDt, hmin = 1e-6, maxAttempts = 10000;
      const rel = this.config.numerics.rel_tol, abs = this.config.numerics.abs_tol;
      let elapsed = 0, attempts = 0;
      let h = Math.min(this.ode45H ?? total / 10, total);
      if (!(h > 0) || !Number.isFinite(h)) h = total / 10;
      let k1 = this.derivative(x, this.input);
      while (elapsed < total) {
        if (++attempts > maxAttempts) throw Error('自适应步长无法在当前帧内满足容差');
        const remaining = total - elapsed;
        const hh = Math.min(h, remaining);
        const last = hh >= remaining;
        const k2 = this.derivative(x.map((y, i) => y + hh * (1 / 5) * k1[i]), this.input);
        const k3 = this.derivative(x.map((y, i) => y + hh * (3 / 40 * k1[i] + 9 / 40 * k2[i])), this.input);
        const k4 = this.derivative(x.map((y, i) =>
          y + hh * (44 / 45 * k1[i] - 56 / 15 * k2[i] + 32 / 9 * k3[i])), this.input);
        const k5 = this.derivative(x.map((y, i) =>
          y + hh * (19372 / 6561 * k1[i] - 25360 / 2187 * k2[i] + 64448 / 6561 * k3[i] - 212 / 729 * k4[i])), this.input);
        const k6 = this.derivative(x.map((y, i) => y + hh * (9017 / 3168 * k1[i] - 355 / 33 * k2[i] +
          46732 / 5247 * k3[i] + 49 / 176 * k4[i] - 5103 / 18656 * k5[i])), this.input);
        const y5 = x.map((y, i) => y + hh * (35 / 384 * k1[i] + 500 / 1113 * k3[i] + 125 / 192 * k4[i] -
          2187 / 6784 * k5[i] + 11 / 84 * k6[i]));
        const k7 = this.derivative(y5, this.input);
        const y4 = x.map((y, i) => y + hh * (5179 / 57600 * k1[i] + 7571 / 16695 * k3[i] + 393 / 640 * k4[i] -
          92097 / 339200 * k5[i] + 187 / 2100 * k6[i] + 1 / 40 * k7[i]));
        let sq = 0;
        for (let i = 0; i < n; i++) {
          const scale = abs + rel * Math.max(Math.abs(x[i]), Math.abs(y5[i]));
          const e = (y5[i] - y4[i]) / scale;
          sq += e * e;
        }
        const err = Math.sqrt(sq / n);
        if (err <= 1) {
          for (let i = 0; i < n; i++) x[i] = y5[i];
          elapsed += hh;
          if (last) {
            this.ode45H = Math.min(total, h);
            break;
          }
          const factor = err === 0 ? 5 : 0.9 * Math.pow(err, -0.2);
          h = Math.min(total, hh * Math.max(0.2, Math.min(5, factor)));
          this.ode45H = h;
          k1 = k7;
        } else {
          const factor = Math.max(0.1, Math.min(0.5, 0.9 * Math.pow(err, -0.2)));
          h = hh * factor;
          if (h < hmin) throw Error('自适应步长无法在当前帧内满足容差');
        }
      }
    }

    step() {
      const x = [...this.x];
      this.input = this.commands(this.getInput(this.k * this.frameDt));
      if (this.adaptive) this.integrateAdaptive(x);
      else this.integrateFixed(x, this.frameDt);
      if (!x.every(Number.isFinite) || Math.min(x[0], x[1]) <= .05) {
        throw Error('模型状态超出并网发电区间，请核查时序、风速和指令');
      }
      if(this.dq){
        const lim=1.6;
        if(this.dfigDq){x[this.iIntD]=clamp(x[this.iIntD],-lim,lim);x[this.iIntQ]=clamp(x[this.iIntQ],-lim,lim);}
        else{x[this.iIntD]=clamp(x[this.iIntD],-lim,lim);x[this.iIntQ]=clamp(x[this.iIntQ],-lim,lim);}
      }
      if(this.dcLink){
        const lo=x[this.iVdc]<.25*this.p.Vdc0,hi=x[this.iVdc]>1.6*this.p.VdcMax;
        if(lo||hi)x[this.iVdc]=lo?.25*this.p.Vdc0:1.6*this.p.VdcMax;
      }
      x[7] %= 2 * Math.PI;
      this.x = x;
      this.k++;
      if (this.config.wind.mode === 'noise') {
        this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
        const f = Math.exp(-this.frameDt / 1.8);
        this.z = f * this.z + Math.sqrt(12 * (1 - f * f)) * (this.seed / 4294967296 - .5);
      }
    }

    read() {
      const p=this.p, [wr, wg, twist, b1, b2, b3, torque, az] = this.x;
      const u = this.input.pitch ? this.input : {...this.input,pitch:[0,0,0],torque:0};
      const v = u.wind, a = this.physics(this.x, v);
      const rpm = wr * p.rotorRpm, grpm = wg * p.genRpm;
      let e,dqObs=null,dcObs=null;
      if(this.dq){
        const o=this.dqDerivative(this.x,wr,wg,torque);
        dqObs=o;
        const mech=o.torquePu*wg*this.baseWatts;
        let stator=0,branch;
        if(this.dfigDq){stator=o.pStatorPu*this.baseWatts;branch=o.pRotorPu*this.baseWatts;}
        else branch=o.pOutPu*this.baseWatts;
        let gridBranch=branch*(branch>=0?p.etaC:1/p.etaC);
        if(this.dcLink){dcObs=this.dcDerivative(this.x,wg,o);gridBranch=dcObs.pGrid*this.baseWatts;}
        e={mechanical:mech,electric:(o.torquePu*wg-o.copperPu)*this.baseWatts,stator,branch,gridBranch,
          total:stator+gridBranch,slip:this.dfigDq?(this.ksync-wg)/this.ksync:null};
      }else{
        e=this.electrical(wg,torque);
        if(this.dcLink){
          dcObs=this.dcDerivative(this.x,wg,null);
          const gb=dcObs.pGrid*this.baseWatts;
          e={...e,gridBranch:gb,total:e.stator+gb};
        }
      }
      const load=p.limit?100*Math.max(Math.abs(e.branch),Math.abs(e.gridBranch))/(p.limit*1e6):null;
      const gearLoss=e.mechanical*(1/p.etaB-1)/1000, genLoss=(e.mechanical-e.electric)/1000,
        convLoss=(e.branch-e.gridBranch)/1000;
      const rate = (u.pitch[0] + u.pitch[1] + u.pitch[2] - 3 * a.beta) / (3 * p.tauB);
      let damping, kinetic, elastic, tl, tl2=null;
      if(this.oneMass){
        const J=p.Jtot+(this.gearK==='inertia'?p.Jtgear:0);
        damping=this.baseWatts*p.Dtot*wr**2/1e6;
        kinetic=.5*this.baseWatts*J*wr**2/1e6;
        elastic=0; tl=0;
      }else if(this.threeMass){
        const wm=this.x[this.iWm], tw2=this.x[this.iTw2];
        const K2=this.gearK==='planetary'?p.stageRatio*p.Kmesh:p.Ksh2;
        const D2=this.gearK==='planetary'?p.stageRatio*p.Dmesh:p.Dsh2;
        const t1=p.Ksh*twist+p.Dsh*(wr-wm), t2=K2*tw2+D2*(wm-wg);
        const Jgen=p.Jtgen+(this.gearK==='inertia'?p.Jtgear:0);
        damping=this.baseWatts*(p.Dsh*(wr-wm)**2+D2*(wm-wg)**2)/1e6;
        kinetic=.5*this.baseWatts*(p.Jtwtg*wr**2+p.Jtmid*wm**2+Jgen*wg**2)/1e6;
        elastic=.5*this.baseWatts*(p.Ksh*twist**2+K2*tw2**2)/1e6;
        tl=t1*this.baseWatts/this.rotorRad/1e6;
        tl2=t2*this.baseWatts/this.genRad/1e6;
      }else{
        const Jgen=this.gearK==='inertia'?p.Jtgen+p.Jtgear:p.Jtgen;
        damping = this.baseWatts * p.Dsh * (wr - wg) ** 2 / 1e6;
        kinetic = .5 * this.baseWatts * (p.Jtwtg * wr ** 2 + Jgen * wg ** 2) / 1e6;
        elastic = .5 * this.baseWatts * p.Ksh * twist ** 2 / 1e6;
        tl=a.shaftPu * this.baseWatts / this.rotorRad / 1e6;
      }
      const flags = [];
      if (a.tsr < this.table.tsr[0] || a.tsr > this.table.tsr.at(-1) || a.beta < this.table.bladeDeg[0] || a.beta > this.table.bladeDeg.at(-1)) {
        flags.push('Cp 查表达到边界');
      }
      if (grpm > (p.highRpm??p.genRpm) * 1.12) flags.push('超出示例发电转速范围');
      if (load!==null&&load>100.01)flags.push('变流支路瞬时超限');
      if(this.dcLink&&this.x[this.iVdc]>p.VdcMax)flags.push('直流母线过压');
      const te=this.dq?dqObs.torquePu*this.baseWatts/this.genRad/1000:torque/1000;
      const out={
        t:this.k * this.frameDt, v, az, rpm, grpm, w:wr * this.rotorRad, tsr:a.tsr, cp:a.cp,
        beta:a.beta, beta1:b1, beta2:b2, beta3:b3,
        bref:(u.pitch[0] + u.pitch[1] + u.pitch[2]) / 3,
        bref1:u.pitch[0], bref2:u.pitch[1], bref3:u.pitch[2], rate,
        ta:a.aeroWatts / (wr * this.rotorRad) / 1e6, tl,
        te, tref:u.torque / 1000, pa:a.aeroWatts / 1e6, pm:e.mechanical/1e6, p:e.total/1e6,
        ps:e.stator/1e6, pr:e.branch/1e6, pc:e.gridBranch/1e6, slip:e.slip,
        gearLoss:p.etaB===1?null:gearLoss,genLoss:p.etaG===1?null:genLoss,convLoss:p.etaC===1?null:convLoss,
        ekin:kinetic, eshaft:elastic, shaftDamping:damping * 1000,
        de:(a.aeroWatts-e.mechanical/p.etaB)/1e6-damping, load, seq:u.seq ?? null, flags,
      };
      if(this.threeMass){out.twist2=this.x[this.iTw2];out.tl2=tl2;out.midPu=this.x[this.iWm];out.midRpm=this.x[this.iWm]*p.rotorRpm;}
      if(this.dcLink){out.vdc=this.x[this.iVdc];out.dcIn=dcObs?dcObs.pIn*this.baseWatts/1e6:null;
        out.dcPower=dcObs?dcObs.pGrid*this.baseWatts/1e6:null;
        out.chopper=dcObs&&this.x[this.iVdc]>p.Vchopper?1:0;}
      if(this.dq){
        if(this.pmsgDq){out.id=dqObs.id*this.Ibase;out.iq=dqObs.iq*this.Ibase;out.ids=null;out.iqs=null;out.idr=null;out.iqr=null;}
        else{out.ids=dqObs.ids*this.Ibase;out.iqs=dqObs.iqs*this.Ibase;out.idr=dqObs.idr*this.Ibase;out.iqr=dqObs.iqr*this.Ibase;out.id=null;out.iq=null;}
      }
      return out;
    }
  }
  return {key, dt, data, Model, lookupCp, inputFrame:F.inputFrame};
})(typeof module !== 'undefined' ? require('./ccwe87df-data.cjs') : CCWE87DF_DATA,
    typeof module !== 'undefined' ? require('./model-format.cjs') : WindTwinFormat);
if (typeof module !== 'undefined') module.exports = CCWE87DF;
