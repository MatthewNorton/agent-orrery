// @ts-check
// One clock for playback and seeking. Positions are in the building's local frame,
// in Breakwater units, measured from the center of the pad with the hatch facing -Z.
'use strict';
(function(root) {
  const rack={x:4.42,y:.168,z:-2.91};
  const mast={x:-4.72,z:.82};
  const bayZ=-2.017, height=1.03, sling=.76;
  const lerp=(a,b,t)=>a+(b-a)*t;
  function ramp(t,a,b) {
    const u=Math.max(0,Math.min(1,(t-a)/(b-a)));
    return u*u*(3-2*u);
  }
  function assemblyPlan(decks,kind,from=0) {
    const steps=[];
    let duration=0;
    function add(op,label,seconds,deck=0) {
      steps.push({op,label,deck,start:duration,seconds});
      duration+=seconds;
    }
    if(decks>0 && decks>=from) {
      if(!from) {
        add('foot','Setting the footings',1.05);
        add('base','Bracing the foundation',1.25);
      }
      for(let d=from+1;d<=decks;d++) {
        if(d>1) add('utility','Routing power and air',.95,d);
        add('frame','Framing deck '+d,1.95,d);
        add('lift','Hoisting a window panel',3.85,d);
        add('seal','Closing the walls',1.46,d);
        if(d===1) add('hatch','Fitting the airlock',1.05,d);
      }
      add('lid',decks===from?'Refitting the roof':'Sealing the roof',1.12);
      add('plant',['Installing the cooling plant','Assembling the observatory',
        'Glazing the greenhouse','Connecting the tanks'][kind],2.16);
      add('power','Switching on power',1.38);
    }
    return {steps,duration};
  }
  function phaseAt(plan,amount) {
    const elapsed=Math.max(0,Math.min(1,amount))*plan.duration;
    const index=plan.steps.findLastIndex(s=>s.start<=elapsed);
    if(index<0) return null;
    const step=plan.steps[index];
    return {...step,index,elapsed,t:Math.min(1,(elapsed-step.start)/step.seconds)};
  }

  // Approach the rack with the block high. Lift straight up, traverse above the
  // parapet, then lower vertically into the front frame and withdraw the tackle.
  function windowBay(lower) {
    const left=lower ? .86 : .524, right=2.72;
    return {left,right,center:(left+right)/2};
  }
  function liftPose(op,t,y,lower,jib) {
    const targetX=windowBay(lower).center;
    const travel=y+height+.31;
    const parked={x:-3.05,z:1.98,y:jib-.92};
    const atRack={...rack,y:rack.y+height+sling};
    const atWall={x:targetX,y:y+height+sling,z:bayZ};
    const mix=(a,b,h,v)=>({x:lerp(a.x,b.x,h),y:lerp(a.y,b.y,v),z:lerp(a.z,b.z,h)});
    let hook=parked;
    if(op==='frame') hook=mix(parked,atRack,ramp(t,0,.48),ramp(t,.47,1));
    if(op==='lift') {
      const h=ramp(t,.29,.74);
      hook=mix(atRack,atWall,h,0);
      hook.y=lerp(atRack.y,travel+height+sling,ramp(t,.025,.29))
        -(travel-y)*ramp(t,.74,.98);
    }
    if(op==='seal') hook=mix(atWall,parked,ramp(t,.31,1),ramp(t,0,.3));
    if(op==='lid' || op==='plant' || op==='power') {
      const turn=op==='lid'?ramp(t,0,1):1;
      const dx=parked.x-mast.x,dz=parked.z-mast.z;
      const a=Math.atan2(dx,dz)-turn*1.61;
      const r=Math.hypot(dx,dz);
      hook={x:mast.x+r*Math.sin(a),z:mast.z+r*Math.cos(a),y:parked.y};
    }
    const load=op==='lift'?{x:hook.x,y:hook.y-height-sling,z:hook.z}:
      op==='seal'?{x:targetX,y,z:bayZ}:rack;
    return {hook,load,targetX};
  }
  const api={assemblyPlan,phaseAt,liftPose,windowBay,mast,rack,bayZ,height,sling};
  if(typeof module==='object' && module.exports) module.exports=api;
  else root.AUR.living.sequence=api;
})(globalThis);
