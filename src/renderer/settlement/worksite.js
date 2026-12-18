// @ts-check
// The job site is shared between builds. Only one deck is open at a time.
// Sealed decks are always the selected plot's own model, including during a seek.
'use strict';
(function(L,B) {
  const H=L.habitat, W=L.workshop;
  const {liftPose,bayZ}=L.sequence;
  const {smooth}=window.AUR.worlds.math;

  L.worksite=function(scene,parent,m) {
    const root=new B.TransformNode('construction site',scene);
    root.parent=parent;
    const crane=L.crane(scene,root,m);
    const part=(name,draw)=>L.assembly(scene,root,name,g=>draw(g,m));
    part('stores and floodlights',W.supplies);
    const sides=[4,6,2,0];
    const pads=sides.map(i=>part('jack feet '+i,g=>H.footings(g,m,i)));
    const base=sides.map(i=>part('base truss '+i,g=>H.trestles(g,m,i)));
    const frame=sides.map(i=>part('steel bay '+i,g=>W.steel(g,m,i)));
    const floor=part('floor joists',W.joists);
    const walls=[true,false].map(lower=>Array.from({length:5},(_,i)=>
      part('wall panel '+i,g=>W.facade(g,m,lower,i))));
    const hatch=part('airlock',H.hatch);
    const stairs=part('access steps',H.stairs);
    const lid=sides.map(i=>part('roof curb '+i,g=>H.lid(g,m,i)));
    const albedo=m.gallery.albedoColor.clone(),lit=m.gallery.emissiveColor.clone();
    let jib,roof,kind,plot;
    function power(amount) {
      albedo.scaleToRef(.038+.962*amount,m.gallery.albedoColor);
      lit.scaleToRef(amount,m.gallery.emissiveColor);
    }
    function start(target) {
      plot=target;
      root.position.copyFrom(plot.node.position);
      root.setEnabled(true);
      jib=plot.cap.y+2.73;
      crane.setHeight(jib);
      if(kind!==plot.kind) {
        kind=plot.kind;
        roof?.forEach(item=>item.dispose());
        const draw=L.equipment.build[kind] || H.plant;
        roof=[1,2,3].map(n=>part('equipment '+n,g=>draw(g,m,false,n)));
      }
      for(const mesh of root.getChildMeshes()) {
        mesh.receiveShadows=true;
        mesh.isPickable=false;
      }
    }
    function place(node,visible,y=0) {
      node.setEnabled(visible);
      node.position.y=y;
    }
    function paint({op,deck,t}) {
      const {stages,cap}=plot;
      const framing=op==='frame', lifting=op==='lift', sealing=op==='seal';
      const open=framing || lifting || sealing;
      const upper=deck>1;
      const next=deck || 1;
      const y=stages[plot.stageCount(next-1)+1].y;
      const pose=liftPose(op,t,y,!upper,jib);
      const footing=op==='foot', bracing=op==='base';
      const shell=op==='lid' || op==='plant' || op==='power';
      const fitting=op==='hatch';
      const finished=shell ? plot.decks : fitting ? 1 : next-1;
      pads.forEach((item,i)=>place(item,bracing || (footing && t>=i*.224)));
      base.forEach((item,i)=>place(item,bracing && t>=i*.202));
      stages[0].item.setEnabled(!footing && !bracing);
      stages[1].item.setEnabled(finished>=1);
      stages[2].item.setEnabled(finished>=1 && !fitting);
      hatch.setEnabled(fitting && t>=.08);
      stairs.setEnabled(fitting && t>=.48);
      if(fitting) stairs.position.z=-.58*(1-smooth(.48,.92,t));
      for(let d=2;d<=plot.decks;d++) {
        const k=plot.stageCount(d-1);
        stages[k].item.setEnabled(d<=finished || (deck===d && (op!=='utility'||t>.38)));
        stages[k+1].item.setEnabled(d<=finished);
      }
      place(floor,open,y);
      frame.forEach((item,i)=>place(item,open && (!framing || t>.08+i*.175),y));

      // Lift only the two-window section. The remaining panels are fitted in
      // time-lapse order around the perimeter, with the camera-side wall last.
      for(const [row,panels] of walls.entries()) {
        const active=row===Number(upper);
        for(let i=0;i<4;i++) place(panels[i],active && sealing && t>=.16+i*.21,y);
        const panel=panels[4];
        const waiting=footing || bracing || op==='utility' || framing;
        panel.setEnabled(active && (waiting || lifting || sealing));
        panel.position.set(pose.load.x-pose.targetX,pose.load.y,pose.load.z-bayZ);
      }
      crane.move(pose.hook,lifting);
      lid.forEach((item,i)=>place(item,op==='plant'||(op==='lid' && t>=.07+i*.225),cap.y));
      roof.forEach((item,i)=>place(item,op==='plant' && t>=.035+i*.344,cap.y));
      cap.item.setEnabled(op==='power');
      power(op==='power'?smooth(.08,.72,t):0);
    }
    function stop() {
      root.setEnabled(false);
      plot.set(plot.decks);
      power(1);
    }
    return {root,start,paint,stop};
  };
})(window.AUR.living,BABYLON);
