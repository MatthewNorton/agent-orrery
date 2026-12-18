// Both the colony time-lapse and the detailed worksite use the real plot.
// A seek resolves all visible geometry from the clock, including in reverse.
'use strict';
(function (L) {
  const {assemblyPlan,phaseAt}=L.sequence;
  const {clamp}=window.AUR.worlds.math;

  L.construction=function(createSite,redraw,reduced) {
    const el=id=>document.getElementById(id);
    const panel=el('assembly'),range=el('build-progress'),play=el('build-play');
    const segments=el('segments'), speed=el('speed');
    let program=null,time=0,playing=false,rate=1;
    function paint() {
      if(!program) return;
      const {plan,site,groups}=program;
      if(site) {
        const phase=phaseAt(plan,time);
        const caption=time===1?'Construction complete':phase.label;
        const label=(phase.index+1)+' / '+plan.steps.length+' · '+caption;
        if(range.getAttribute('aria-valuetext')!==label) {
          range.setAttribute('aria-valuetext',label);
          el('phase').textContent=caption;
          el('build-step').textContent='Stage '+(phase.index+1)+' / '+plan.steps.length;
          for(const [i,bar] of Array.from(segments.children).entries()) {
            bar.className=i<phase.index || time===1?'past':i===phase.index?'current':'';
          }
        }
        range.value=Math.round(time*1000);
        const action=playing?'Pause':time===1?'Replay':'Play';
        if(play.textContent!==action) play.textContent=action;
        if(reduced.matches && program.lastPose===label) return;
        program.lastPose=reduced.matches?label:null;
        if(reduced.matches) phase.t=1;
        site.paint(phase);
      } else if(!L.growPlots(groups,time)) return;
      redraw();
    }
    function stop() {
      if(!program) return;
      playing=false;
      if(program.site) program.site.stop();
      else {time=1;paint();}
      program=null;
      panel.hidden=true;
      document.querySelector('.skip').href='#play';
    }
    function watch(plot,from=0) {
      stop();
      const site=createSite();
      site.start(plot);
      const plan=assemblyPlan(plot.decks,plot.kind,from);
      program={site,plan,duration:plan.duration};
      segments.replaceChildren(...plan.steps.map(step=>{
        const bar=document.createElement('i');
        bar.style.flexGrow=step.seconds;
        return bar;
      }));
      range.removeAttribute('aria-valuetext');
      time=0;playing=true;
      panel.hidden=false;
      document.querySelector('.skip').href='#build-play';
      paint();
      return site.root;
    }
    function grow(groups) {
      if(!groups.length) return;
      program={groups,duration:L.growthSeconds};
      time=0;playing=true;
      paint();
    }
    function tick(dt) {
      if(!playing) return;
      time=Math.min(1,time+dt*(program.site?rate:1)/program.duration);
      if(time===1) playing=false;
      paint();
      if(!playing && !program.site) program=null;
    }
    function pause() { playing=false;if(program?.site) paint(); }
    speed.onclick=()=>{
      rate=rate===1?2:1;
      speed.textContent=rate+'×';
      speed.setAttribute('aria-label','Playback speed '+rate+'×');
    };
    play.onclick=()=>{
      if(!program?.site) return;
      if(time===1) time=0;
      playing=!playing;paint();
    };
    range.oninput=()=>{playing=false;time=Number(range.value)/1000;paint();};
    return {watch,grow,tick,pause,stop,inWorksite:()=>Boolean(program?.site)};
  };
})(window.AUR.living);
