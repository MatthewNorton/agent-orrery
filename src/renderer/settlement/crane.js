// @ts-check
// Tower axis is +Y. The jib slews about the kingpin and the trolley runs on its
// two lower chords along local +Z. The swivel below the block keeps the load square.
'use strict';
(function(L,B) {
  const {v}=window.AUR.useShipModule('breakwater/fabrication');
  const {mast,rack,sling}=L.sequence;
  const reach=Math.hypot(rack.x-mast.x,rack.z-mast.z)+.38;
  const sides=[-1,1];

  function tower(g,m,h) {
    const gold=m.saffron;
    g.box(m.structural,0,.083,0,1.28,.193,1.28);
    g.box(m.dark,0,.207,0,1.03,.085,1.03);
    const n=Math.ceil(h/.55);
    for(const s of sides) {
      for(const t of sides) {
        g.box(gold,.214*s,(h+.22)/2,.214*t,.058,h-.22,.058);
        g.box(m.dark,.483*s,.203,.483*t,.192,.157,.192);
        g.tube(m.pipe,v(.483*s,.268,.483*t),v(.483*s,.35,.483*t),.042);
        g.bar(m.structural,v(.482*s,.266,.482*t),v(.208*s,.993,.208*t),.079,.076);
      }
      for(let j=0;j<n;j++) {
        const bottom=.25+(h-.25)*j/n,top=.25+(h-.25)*(j+1)/n;
        const a=j%2?.212:-.212;
        g.bar(gold,v(a,bottom,s*.212),v(-a,top,s*.212),.035,.034);
        g.bar(gold,v(s*.212,bottom,a),v(s*.212,top,-a),.035,.034);
        g.box(gold,0,bottom,s*.214,.476,.033,.041);
        g.box(gold,s*.214,bottom,0,.041,.033,.476);
      }
      g.tube(m.pipe,v(.305*s,.182,.025),v(.305*s,h-.11,.025),.015);
      g.box(m.structural,.11*s,h*.5,.294,.025,h-.3,.028);
      g.box(m.plating,.44*s,.492,-.39,.264,.508,.202);
      g.box(m.dark,.44*s,.515,-.502,.192,.226,.026);
      for(let j=0;j<6;j++) g.box(m.pipe,.44*s,.44+j*.03,-.522,.147,.011,.018);
    }
    for(let y=.35;y<h-.16;y+=.141) g.box(m.pipe,0,y,.297,.261,.018,.034);
    g.tube(m.dark,v(0,h-.31,0),v(0,h-.18,0),.525,.525,24);
    g.tube(gold,v(0,h-.181,0),v(0,h-.127,0),.533,.533,24);
    for(let j=0;j<12;j++) {
      const rail=(i,y)=>v(.506*Math.cos(i*Math.PI/6),y,.506*Math.sin(i*Math.PI/6));
      g.tube(gold,rail(j,h-.18),rail(j,h+.075),.012);
      for(const y of [h-.031,h+.075]) g.tube(gold,rail(j,y),rail(j+1,y),.011);
    }
  }

  function boom(g,m) {
    const gold=m.saffron;
    const chord=(s,z)=>v(.146*s,.05,z);
    const peak=z=>v(0,.344,z);
    g.tube(m.structural,v(0,-.127,0),v(0,.185,0),.282,.282,20);
    for(const s of sides) {
      g.box(gold,s*.146,.047,(reach-1.77)/2,.063,.082,reach+1.77);
      g.box(m.structural,s*.146,-.005,reach/2,.068,.023,reach);
      for(let i=0;i<24;i++) {
        const a=i*reach/24,b=(i+1)*reach/24;
        g.bar(gold,chord(s,a),peak((a+b)*.5),.032,.035);
        g.bar(gold,peak((a+b)*.5),chord(s,b),.032,.035);
        if(s===1) g.bar(gold,chord(s,a),chord(-s,a),.027,.032);
      }
      g.box(gold,s*.165,.583,0,.052,1.17,.052);
      g.bar(gold,v(s*.165,.239,-.246),v(s*.165,1.137,0),.057,.051);
      for(const z of [-1.56,reach*.49,reach*.9]) {
        g.tube(m.pipe,v(s*.165,1.151,0),v(s*.071,z<0?.231:.318,z),.012,.012,6);
      }
      for(const z of [-1.08,-.67,-.28])g.box(gold,s*.17,.191,z,.011,.28,.019);
      g.box(gold,s*.17,.326,-.718,.016,.018,1.046);
    }
    g.tube(m.dark,v(-.178,.097,reach-.041),v(.178,.097,reach-.041),.098);
    g.box(gold,0,.34,reach*.5,.059,.048,reach);
    g.box(m.structural,0,.056,-1.027,.496,.116,1.568);
    for(let i=0;i<5;i++) {
      g.box(m.plating,0,-.171+.107*i,-1.49,.692,.095,.585);
      for(const s of sides) g.box(m.dark,.17*s,-.171+.107*i,-1.787,.039,.092,.018);
    }
    g.box(m.dark,0,.207,-.817,.402,.243,.395);
    g.tube(m.pipe,v(-.249,.207,-.82),v(.249,.207,-.82),.131);
    g.box(gold,.367,-.127,.415,.382,.511,.467);
    g.box(m.optics,.377,-.089,.438,.395,.313,.491);
    for(const z of [.211,.466,.675]) g.box(gold,.584,-.089,z,.032,.377,.026);
    g.box(m.lamp,.371,-.369,.669,.223,.046,.041);
    g.box(m.lamp,0,.383,reach-.03,.061,.068,.062);
    g.tube(gold,v(-.227,1.15,0),v(.227,1.15,0),.067);
    g.box(m.lamp,0,1.233,0,.062,.082,.056);
  }

  L.crane=function(scene,parent,m) {
    const part=(name,node,draw)=>L.assembly(scene,node,name,g=>draw(g,m));
    const root=new B.TransformNode('tower crane',scene);
    root.parent=parent;
    root.position.set(mast.x,0,mast.z);
    const jib=part('slewing jib',root,boom);
    const trolley=part('trolley',jib,g=>{
      g.box(m.saffron,0,-.052,0,.506,.126,.296);
      for(const s of sides) {
        g.box(m.dark,.228*s,-.016,0,.079,.13,.325);
        for(const t of sides) g.tube(m.structural,v(.219*s,.016,.081*t),v(.273*s,.016,.081*t),.056);
      }
    });
    const line=part('reeved hoist lines',trolley,g=>{
      for(const s of sides)g.tube(m.structural,v(s*.044,0,0),v(s*.044,-1,0),.011,.011,6);
    });
    const block=part('hook block',root,g=>{
      g.box(m.saffron,0,.129,0,.177,.159,.159);
      g.tube(m.dark,v(0,.146,-.095),v(0,.146,.095),.056);
      g.tube(m.structural,v(0,.087,0),v(0,0,0),.024);
      for(const s of sides)g.tube(m.saffron,v(0,.061,0),v(s*.036,.017,0),.014);
    });
    const tackle=part('two leg sling',block,g=>{
      for(const s of sides) {
        g.tube(m.structural,v(0,0,0),v(s*.766,-sling+.034,0),.011);
        g.tube(m.saffron,v(s*.766,-sling+.042,0),v(s*.766,-sling-.006,0),.03);
        g.box(m.saffron,s*.766,-sling-.012,0,.094,.066,.162);
      }
    });
    let column;
    function setHeight(h) {
      if(jib.position.y===h) return;
      column?.dispose();
      column=part('tower truss',root,g=>tower(g,m,h));
      jib.position.y=h;
    }
    function move(hook,suspended) {
      const x=hook.x-mast.x,z=hook.z-mast.z;
      jib.rotation.y=Math.atan2(x,z);
      trolley.position.z=Math.hypot(x,z);
      block.position.set(x,hook.y,z);
      line.scaling.y=jib.position.y-hook.y-.145;
      tackle.setEnabled(suspended);
    }
    return {setHeight,move};
  };
})(window.AUR.living,BABYLON);
