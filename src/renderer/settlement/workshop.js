// @ts-check
// Temporary worksite geometry. The shell seals over a recessed structural frame.
// Reference front controls the window stations, +Y is up and the airlock faces -Z.
'use strict';
(function(L) {
  const {v}=window.AUR.useShipModule('breakwater/fabrication');
  const {section,storey,windows}=L.habitat;
  const {rack}=L.sequence;

  function steel(g,m,run) {
    const edge=section(.215);
    for(const i of [run,run+1]) {
      const {at,axis:normal}=L.habitat.sectionEdge(edge,i);
      const axis=normal.clone().normalize();
      const bays=i%2?1:i%4?3:5;
      const girder=(a,b,width=.064)=>g.girder(m.pipe,a,b,width,.081,normal);
      girder(at(0,.048),at(1,.048));
      girder(at(0,storey-.055),at(1,storey-.055));
      for(let j=0;j<bays;j++) {
        const t=j/bays;
        const p=at(t,0);
        girder(p,at(t,storey),.083);
        for(const y of [.072,storey-.082]) {
          g.box(m.plating,p.x,y,p.z,.112,.155,.117);
          for(const h of [-.044,.044]) {
            const stud=at(t,y+h);
            g.tube(m.saffron,stud.add(axis.scale(.057)),stud.add(axis.scale(.073)),.015,.015,5);
          }
        }
        if(bays===1 || (i!==0 && j===1)) {
          const b=(j+1)/bays;
          for(const q of [t,b])girder(at(q,.081),at(q===t?b:t,storey-.082),.032);
        }
      }
    }
  }

  function joists(g,m) {
    for(let n=-2;n<=2;n++) {
      const x=n*1.045;
      g.girder(m.pipe,v(x,.055,-1.87),v(x,.055,1.87),.09,.086);
      for(const z of [-1.686,-.612,.612,1.686]) {
        g.box(m.pipe,x,.106,z,.14,.021,.192);
        for(const s of [-1,1])g.tube(m.brass,v(x,.114,z+s*.057),v(x,.138,z+s*.057),.018,.018,6);
      }
    }
    for(const z of [-1.01,0,1.01])g.girder(m.dark,v(-3.057,.061,z),v(3.057,.061,z),.103,.072);
    for(const s of [-1,1]) {
      for(const j of [0,1,2]) {
        const x=s*(2.371+j*.125);
        g.tube(j===1?m.brass:m.pipe,v(x,.087,-1.561),v(x,.087,1.561),.041);
      }
      for(const z of [-1.431,0,1.431])g.box(m.dark,s*2.496,.116,z,.424,.042,.085);
    }
  }

  // The fifth segment is the crane payload. Each temporary wall uses the actual
  // laboratory's glazing and gaskets at the same stations as the finished shell.
  function facade(g,m,lower,part) {
    const bounds=section();
    const bay=L.sequence.windowBay(lower);
    const side=part===1?-Math.PI/2:Math.PI/2;
    if(part===0) {
      g.box(m.plating,0,.515,2.012,5.44,storey,.136);
      windows(g,m,lower,a=>a===0);
    } else if(part===1 || part===2) {
      const run=part===1?[5,6,7]:[1,2,3];
      const inside=section(.134);
      for(const i of run) {
        const j=(i+1)%8;
        g.slab(m.plating,[bounds[i],bounds[j],inside[j],inside[i]],0,storey);
      }
      windows(g,m,lower,a=>a===side);
    } else {
      const left=part===3?-bay.right:bay.left, right=part===3?bay.left:bay.right;
      const mid=(left+right)/2, width=right-left;
      g.box(m.plating,mid,.515,-2.015,width,storey,.13);
      windows(g,m,lower,(a,i)=>a===Math.PI && (part===3?i>=2:i<2));
      for(const x of [left+.032,right-.032]) {
        g.box(m.structural,x,.515,-2.086,.027,.994,.026);
        for(let j=0;j<6;j++)g.tube(m.pipe,v(x,.086+j*.172,-2.098),v(x,.086+j*.172,-2.115),.014,.014,6);
      }
      for(const y of [.075,.967]) g.box(m.enamel,mid,y,-2.086,width-.068,.032,.023);
    }
  }

  function floodlight(g,m,x,z) {
    const point=(r,h,a)=>v(x+r*Math.cos(a),h,z+r*Math.sin(a));
    for(const a of [0,2.094,4.189]) {
      g.bar(m.saffron,v(x,.51,z),point(.285,.01,a),.027,.027);
      g.tube(m.dark,point(.285,-.043,a),point(.285,.045,a),.041);
    }
    g.tube(m.saffron,v(x,.112,z),v(x,1.369,z),.021);
    g.tube(m.dark,v(x,.534,z),v(x,.857,z),.032);
    g.bar(m.pipe,v(x-.216,1.294,z),v(x+.216,1.294,z),.042,.045);
    for(const s of [-.141,.141]) {
      g.box(m.saffron,x+s,1.393,z,.251,.197,.113);
      g.box(m.dark,x+s,1.39,z-.06,.216,.176,.032);
      g.box(m.lamp,x+s,1.39,z-.082,.188,.145,.025);
    }
  }

  function supplies(g,m) {
    floodlight(g,m,-4.36,-1.984);
    floodlight(g,m,4.534,.529);
    for(const s of [-1,1]) {
      const x=s*2.26,z=-3.254;
      for(const dx of [-.583,.583]) {
        g.box(m.olive,x+dx,.044,z,.119,.134,.709);
        g.box(m.saffron,x+dx,.278,z,.048,.028,.596);
        for(const side of [-1,1])g.box(m.saffron,x+dx,.181,z+side*.294,.048,.212,.025);
      }
      for(let i=0;i<4;i++) {
        const q=z+(i-1.5)*.147;
        if(s===1)g.girder(m.structural,v(x-.885,.193,q),v(x+.885,.193,q),.128,.142);
        else {
          g.tube(m.pipe,v(x-.956,.18,q),v(x+.956,.18,q),.071);
          g.tube(m.dark,v(x+.955,.18,q),v(x+.961,.18,q),.052);
        }
      }
    }
    for(const dx of [-.825,.825]) {
      g.box(m.dark,rack.x+dx,.046,rack.z,.15,.136,.85);
      g.box(m.saffron,rack.x+dx,.134,rack.z,.127,.068,.487);
      g.bar(m.structural,v(rack.x+dx,.131,rack.z+.115),v(rack.x+dx,.751,rack.z+.115),.042,.051);
    }
    for(const [x,z] of [[-4.21,-3.04],[4.71,-.52],[-5.126,-.69]]) {
      g.box(m.olive,x,.245,z,.715,.506,.495);
      g.box(m.structural,x,.502,z,.752,.046,.524);
      for(const s of [-1,1]) {
        g.box(m.pipe,x+s*.225,.258,z,.044,.532,.521);
        g.box(m.brass,x+s*.225,.375,z-.271,.058,.092,.031);
        g.box(m.dark,x,.246+s*.121,z-.249,.25,.024,.024);
      }
    }
  }

  L.workshop={steel,joists,facade,supplies};
})(window.AUR.living);
