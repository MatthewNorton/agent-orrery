// A construction film positions the same rigid parts used in the finished building.
// Time is normalized, so pausing, reverse scrubbing and replay all use the same pose.
'use strict';
(function (L,B) {
  const {v}=window.AUR.useShipModule('breakwater/fabrication');
  const {clamp,smooth}=window.AUR.worlds.math;

  L.constructionRig=function(scene,parent,m) {
    const root=new B.TransformNode('installation frame',scene);
    root.parent=parent;
    const mast=L.assembly(scene,root,'guide rails',g=>{
      for(const s of [-1,1]) for(const z of [-1.29,1.29]) {
        for(const dx of [-.093,.093]) {
          g.bar(m.structural,v(4.12*s+dx,0,z),v(4.12*s+dx,1,z),.095,.062);
        }
        for(let j=0;j<10;j++) {
          const x=4.12*s, shift=j%2?.105:-.105;
          g.bar(m.saffron,v(x+shift,j/10,z),v(x-shift,(j+1)/10,z),.045,.022);
        }
      }
    });
    L.assembly(scene,root,'jack pads',g=>{
      for(const s of [-1,1]) {
        g.box(m.dark,s*4.12,.077,0,.546,.154,3.55);
        for(const z of [-1.29,1.29]) {
          g.box(m.saffron,s*4.12,.219,z,.493,.286,.432);
          g.box(m.dark,s*4.12,.366,z,.354,.028,.406);
        }
      }
    });
    const jaws=L.assembly(scene,root,'traveling clamps',g=>{
      for(const s of [-1,1]) {
        g.girder(m.saffron,v(s*3.72,0,-1.51),v(s*3.72,0,1.51),.182,.169);
        for(const z of [-1.29,1.29]) {
          g.box(m.structural,s*4.12,0,z,.384,.394,.313);
          g.box(m.saffron,s*3.66,0,z,.706,.173,.224);
          g.box(m.dark,s*3.268,-.024,z,.173,.111,.195);
          g.box(m.lamp,s*4.12,.161,z-.161,.226,.053,.038);
        }
      }
    });
    root.setEnabled(false);
    return {
      place(plot,stage,height) {
        root.setEnabled(true);
        root.position.copyFrom(plot.node.position);
        mast.scaling.y=plot.height+1.44;
        jaws.setEnabled(!stage.door);
        jaws.position.y=height+.173;
      },
      hide(){root.setEnabled(false);},
    };
  };

  function position(parts,amount,rig,plot,still) {
    const progress=clamp(amount)*parts.length;
    const index=Math.min(parts.length-1,Math.floor(progress));
    for(const [i,stage] of parts.entries()) {
      const local=clamp(progress-i);
      const lift=still ? 0 : 1-smooth(0,.88,local);
      stage.item.setEnabled(i<=index);
      stage.item.position.y=stage.y+(stage.door ? 0 : lift*(rig?1.82:2.54));
      stage.item.position.z=stage.door?-1.88*lift:0;
    }
    const current=parts[index];
    if(rig) {
      if(amount>=1) rig.hide();
      else rig.place(plot,current,current.item.position.y);
    }
    return index;
  }

  L.construction=function(rig,redraw,reduced) {
    const el=id=>document.getElementById(id);
    const panel=el('assembly'), range=el('build-progress'), play=el('build-play');
    let program=null,time=0,playing=false;
    function paint() {
      if(!program) return;
      const {groups,plot}=program;
      if(plot) {
        const parts=groups[0];
        const i=position(parts,time,rig,plot,reduced.matches);
        const caption=time===1 ? 'Construction complete' : parts[i].label;
        const label=(i+1)+' / '+parts.length+' · '+caption;
        if(el('phase').textContent!==label) el('phase').textContent=label;
        range.value=Math.round(time*1000);
        range.setAttribute('aria-valuetext',label);
        const action=playing?'Pause':time===1?'Replay':'Play';
        if(play.textContent!==action) play.textContent=action;
        // A stepped preview only needs new shadows when the visible parts change.
        if(reduced.matches && program.lastPose===label) return;
        program.lastPose=reduced.matches ? label : null;
      } else {
        groups.forEach((parts,i)=>{
          const delay=groups.length===1?0:.36*i/(groups.length-1);
          const progress=(time-delay)/(groups.length===1?1:.64);
          position(parts,progress);
          if(progress<0) parts[0].item.setEnabled(false);
        });
      }
      redraw();
    }
    function stop() {
      if(!program) return;
      playing=false;
      time=1;
      paint();
      program=null;
      panel.hidden=true;
    }
    function watch(plot,from=0) {
      stop();
      const parts=plot.assembly(plot.decks,from);
      program={groups:[parts],plot,duration:1.52*parts.length};
      time=0;playing=true;
      panel.hidden=false;
      paint();
    }
    function grow(groups) {
      if(!groups.length || reduced.matches) return;
      program={groups,duration:1.34};
      time=0;playing=true;
      paint();
    }
    function tick(dt) {
      if(!playing) return;
      time=Math.min(1,time+dt/program.duration);
      if(time===1) playing=false;
      paint();
      if(!playing && !program.plot) program=null;
    }
    function pause() { playing=false;if(program?.plot) paint(); }
    play.onclick=()=>{
      if(time===1) time=0;
      playing=!playing;paint();
    };
    range.oninput=()=>{playing=false;time=Number(range.value)/1000;paint();};
    return {watch,grow,tick,pause,stop,active:()=>playing};
  };
})(window.AUR.living,BABYLON);
