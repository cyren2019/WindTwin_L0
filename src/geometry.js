'use strict';
const turbineGeometry = (() => {
  const defaultHubM = 70;
  const fmt = x => (+x.toFixed(2)).toString();

  function dimensions(radius, hubHeight) {
    if (!Number.isFinite(radius) || radius <= 0 ||
        !Number.isFinite(hubHeight) || hubHeight <= radius + 1) {
      throw Error('轮毂高度需高于扫掠半径至少 1 m');
    }
    return {radius, hubHeight, diameter:2*radius, top:hubHeight+radius, bottom:hubHeight-radius};
  }

  function draw(radius, hubHeight, verifiedReference=hubHeight===defaultHubM) {
    const d = dimensions(radius, hubHeight);
    // Both dimension lines and the turbine share a single orthographic projection.
    const px = Math.min(333/d.top, 317/d.diameter), cx = 319, ground = 380;
    const cy = ground-px*d.hubHeight, r = px*d.radius, lower = cy+r, upper = cy-r;
    const fit = x => +x.toFixed(4);
    const blade = 'M-2 -3 C-5 -20 -6 -37 -5 -55 C-4 -80 -2.7 -110 0 -116 C2 -113 2.8 -66 5 -46 C6.4 -31 5.3 -16 3 -4 Q1 -1 -2 -3Z';
    const dimension = (x,y1,y2,value) => `<path class="g-measure" d="M${x} ${y1}V${y2}" marker-start="url(#markDim)" marker-end="url(#markDim)"/>
      <rect x="${x-27}" y="${(y1+y2)/2-11}" width="54" height="22" rx="4" fill="#172f40"/><text class="g-dimension" x="${x}" y="${(y1+y2)/2+4}" text-anchor="middle">${value}</text>`;
    const metric = (y,label,value) => `<text class="g-key" x="577" y="${y}">${label}</text><text class="g-number" x="755" y="${y}" text-anchor="end">${value}</text>`;
    return `
      <defs>
        <linearGradient id="shapeTower"><stop stop-color="#557c91"/><stop offset=".48" stop-color="#c5dce7"/><stop offset="1" stop-color="#7498aa"/></linearGradient>
        <linearGradient id="shapeBlade" x1="0%" y1="0%" x2="100%" y2="0%"><stop stop-color="#b8d5e0"/><stop offset="1" stop-color="#f2faff"/></linearGradient>
        <marker id="markDim" markerWidth="7" markerHeight="7" refX="3.5" refY="3.5" viewBox="0 0 7 7" orient="auto-start-reverse"><path fill="#82c5d5" d="M1 1L6 3.5 1 6Z"/></marker>
      </defs>
      <rect width="810" height="425" fill="#102535"/>
      <rect x="14" y="12" width="526" height="401" rx="10" fill="#142d3e" stroke="#28485b"/>
      <text class="g-eyebrow" x="34" y="37">风轮正视 · 米制比例</text>
      <path d="M32 ${ground}H520" stroke="#6995a9" stroke-width="1.25"/>
      <circle id="cc-sweep" cx="${cx}" cy="${fit(cy)}" r="${fit(r)}" fill="#1b3646" fill-opacity=".72" stroke="#638da0" stroke-dasharray="4 5"/>
      <path d="M${cx-r-8} ${cy}H${cx+r+8} M${cx} ${upper-6}V${ground}" stroke="#41697e" stroke-dasharray="3 5"/>
      <path d="M${cx-1.10*px} ${cy+px}H${cx+1.10*px}L${cx+2.10*px} ${ground}H${cx-2.10*px}Z" fill="url(#shapeTower)" stroke="#acc5d4" stroke-width=".55"/>
      <g transform="translate(${cx} ${cy})">
        <rect x="${-1.75*px}" y="${-1.06*px}" width="${3.5*px}" height="${2.12*px}" rx="2" fill="#7293a4" stroke="#aac9d4"/>
        <g id="wheel" data-geometry="true">
          ${[0,120,240].map(a=>`<path d="${blade}" transform="rotate(${a}) scale(${r/116})" fill="url(#shapeBlade)" stroke="#cee5ec" stroke-width=".35"/>`).join('')}
        </g>
        <circle r="${1.13*px}" fill="#b9d5e1" stroke="#e4f1f5" stroke-width=".8"/>
      </g>
      <path class="g-extension" d="M${cx} ${upper}H487 M${cx} ${lower}H487 M${cx} ${cy}H95 M${cx} ${ground}H95"/>
      <g id="cc-diameter" data-m="${d.diameter}">${dimension(477,upper,lower,'⌀'+fmt(d.diameter)+' m')}</g>
      <g id="cc-hub-height" data-m="${d.hubHeight}">${dimension(105,cy,ground,fmt(d.hubHeight)+' m')}</g>
      <path d="M35 401v-6 m0 3h${20*px} m0 3v-6" fill="none" stroke="#a9c8d6"/><text class="g-key" x="${43+20*px}" y="402">20 m</text>
      <rect x="552" y="12" width="244" height="401" rx="10" fill="#142d3e" stroke="#28485b"/>
      <text class="g-eyebrow" x="577" y="43">尺寸参数</text>
      <path d="M577 57h177 M577 253h177" stroke="#35586c"/>
      ${metric(88,'叶轮直径',fmt(d.diameter)+' m')}
      ${metric(130,'轮毂中心标高',fmt(d.hubHeight)+' m')}
      ${metric(172,'理论扫掠上缘',fmt(d.top)+' m')}
      ${metric(214,'理论扫掠下缘',fmt(d.bottom)+' m')}
      <text class="g-key" x="577" y="287">${verifiedReference?'轮毂高度采用曹洼同型号案例':'轮毂高度按模型或用户输入'}</text>
      <text class="g-key" x="577" y="311">塔径、机舱与叶片外形为示意</text>
      <text class="g-key" x="577" y="335">扫掠范围按正视平面计算</text>`;
  }
  return {defaultHubM,dimensions,draw};
})();
if(typeof module!=='undefined')module.exports=turbineGeometry;
