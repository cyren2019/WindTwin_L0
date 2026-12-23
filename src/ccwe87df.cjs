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
    constructor(config, substeps, makeWind) {
      this.config = structuredClone(config);
      this.p = F.flatten(this.config);
      this.table=this.config.components.aero.data;
      this.isDf=this.config.type==='DF';
      this.controller=this.config.components.ctrl;
      this.sub = substeps;
      this.makeWind = makeWind;
      const {Winit, rated, rotorRpm, genRpm, rho, R} = this.p;
      this.baseWatts = rated * 1e6;
      this.rotorRad = rotorRpm * radPerRpm;
      this.genRad = genRpm*this.p.genRadPerRpm;
      this.windFactor = .5 * rho * Math.PI * R * R;
      this.x = [Winit, Winit, 0, 0, 0, 0, 0, 0];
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
      this.input = this.getInput(this.k * dt);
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
      if (!state || !Array.isArray(state.x) || state.x.length !== 8 ||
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
      this.input = this.getInput(this.k * dt);
      return this;
    }

    commands(input) {
      if (input.pitch) return {...input, torque:Math.min(input.torque, this.p.torqueMax)};
      if (this.controller.kernel==='speed-pi') return this.speedPi(input);
      const p = this.p, c = this.control, t = this.k * dt;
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
      const mechanical=torque*wg*this.genRad,electric=mechanical*p.etaG;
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
      const p=this.p,c=this.control,wr=this.x[0],wg=this.x[1],err=wr-1;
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
      const twist=torque*this.genRad/(this.baseWatts*p.etaB*p.Ksh);
      this.x=[speed,speed,twist,beta,beta,beta,torque,0];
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
      const shaftPu = this.p.Ksh * twist + this.p.Dsh * (wr - wg);
      return {tsr, beta, cp, aeroWatts, electricWatts, shaftPu};
    }

    derivative(x, u) {
      const p = this.p, [wr, wg, , b1, b2, b3, torque] = x;
      const a = this.physics(x, u.wind);
      // The lower bound keeps the simplified model out of singular stopped-rotor dynamics.
      const rotorTorque = a.aeroWatts / this.baseWatts / Math.max(wr, .05);
      const generatorTorque = torque * this.genRad / this.baseWatts / p.etaB;
      return [
        (rotorTorque - a.shaftPu) / p.Jtwtg, (a.shaftPu - generatorTorque) / p.Jtgen,
        wr - wg, (u.pitch[0] - b1) / p.tauB, (u.pitch[1] - b2) / p.tauB,
        (u.pitch[2] - b3) / p.tauB, (u.torque - torque) / p.tauT, wr * this.rotorRad,
      ];
    }

    step() {
      const x = [...this.x], h = dt / this.sub;
      this.input = this.commands(this.getInput(this.k * dt));
      for (let j = 0; j < this.sub; j++) {
        // Simulink ode3 tableau, with the original 10 ms control sample held across substeps.
        const a = this.derivative(x, this.input);
        const b = this.derivative(x.map((y, i) => y + h * a[i] / 2), this.input);
        const c = this.derivative(x.map((y, i) => y + h * b[i] * .75), this.input);
        for (let i = 0; i < x.length; i++) x[i] += h * (2 * a[i] + 3 * b[i] + 4 * c[i]) / 9;
      }
      if (!x.every(Number.isFinite) || Math.min(x[0], x[1]) <= .05) {
        throw Error('模型状态超出并网发电区间，请核查时序、风速和指令');
      }
      x[7] %= 2 * Math.PI;
      this.x = x;
      this.k++;
      if (this.config.wind.mode === 'noise') {
        this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
        const f = Math.exp(-dt / 1.8);
        this.z = f * this.z + Math.sqrt(12 * (1 - f * f)) * (this.seed / 4294967296 - .5);
      }
    }

    read() {
      const p = this.p, [wr, wg, twist, b1, b2, b3, torque, az] = this.x;
      const u = this.input.pitch ? this.input : {...this.input,pitch:[0,0,0],torque:0};
      const v = u.wind, a = this.physics(this.x, v);
      const rpm = wr * p.rotorRpm, grpm = wg * p.genRpm;
      const e=this.electrical(wg,torque);
      const load=p.limit?100*Math.max(Math.abs(e.branch),Math.abs(e.gridBranch))/(p.limit*1e6):null;
      const gearLoss=e.mechanical*(1/p.etaB-1)/1000, genLoss=(e.mechanical-e.electric)/1000,
        convLoss=(e.branch-e.gridBranch)/1000;
      const rate = (u.pitch[0] + u.pitch[1] + u.pitch[2] - 3 * a.beta) / (3 * p.tauB);
      const damping = this.baseWatts * p.Dsh * (wr - wg) ** 2 / 1e6;
      const kinetic = .5 * this.baseWatts * (p.Jtwtg * wr ** 2 + p.Jtgen * wg ** 2) / 1e6;
      const elastic = .5 * this.baseWatts * p.Ksh * twist ** 2 / 1e6;
      const flags = [];
      if (a.tsr < this.table.tsr[0] || a.tsr > this.table.tsr.at(-1) || a.beta < this.table.bladeDeg[0] || a.beta > this.table.bladeDeg.at(-1)) {
        flags.push('Cp 查表达到边界');
      }
      if (grpm > (p.highRpm??p.genRpm) * 1.12) flags.push('超出示例发电转速范围');
      if (load!==null&&load>100.01)flags.push('变流支路瞬时超限');
      return {
        t:this.k * dt, v, az, rpm, grpm, w:wr * this.rotorRad, tsr:a.tsr, cp:a.cp,
        beta:a.beta, beta1:b1, beta2:b2, beta3:b3,
        bref:(u.pitch[0] + u.pitch[1] + u.pitch[2]) / 3,
        bref1:u.pitch[0], bref2:u.pitch[1], bref3:u.pitch[2], rate,
        ta:a.aeroWatts / (wr * this.rotorRad) / 1e6, tl:a.shaftPu * this.baseWatts / this.rotorRad / 1e6,
        te:torque / 1000, tref:u.torque / 1000, pa:a.aeroWatts / 1e6, pm:e.mechanical/1e6, p:e.total/1e6,
        ps:e.stator/1e6, pr:e.branch/1e6, pc:e.gridBranch/1e6, slip:e.slip,
        gearLoss:p.etaB===1?null:gearLoss,genLoss:p.etaG===1?null:genLoss,convLoss:p.etaC===1?null:convLoss,
        ekin:kinetic, eshaft:elastic, shaftDamping:damping * 1000,
        de:(a.aeroWatts-e.mechanical/p.etaB)/1e6-damping, load, seq:u.seq ?? null, flags,
      };
    }
  }
  return {key, dt, data, Model, lookupCp, inputFrame:F.inputFrame};
})(typeof module !== 'undefined' ? require('./ccwe87df-data.cjs') : CCWE87DF_DATA,
    typeof module !== 'undefined' ? require('./model-format.cjs') : WindTwinFormat);
if (typeof module !== 'undefined') module.exports = CCWE87DF;
