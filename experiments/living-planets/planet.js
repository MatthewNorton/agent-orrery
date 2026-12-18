// The globe and the ocean world on the horizon both use the desktop app's world materials.
'use strict';
(function (L, B) {
  function starfield(scene) {
    const w = 1920, h = 1280;
    const sky = new B.Layer('deep sky', null, scene, true);
    const tex = new B.DynamicTexture('stars', { width: w, height: h }, scene, false);
    const ctx = tex.getContext();
    const { math, noiseField } = window.AUR.worlds;
    const random = math.lcg(170);
    const { fbm } = noiseField(77);
    const tile = document.createElement('canvas');
    tile.width = 480; tile.height = 320;
    const c = tile.getContext('2d');
    const field = c.createImageData(480, 320);
    for (let i = 0; i < 480 * 320; i++) {
      const x = (i % 480) / 480, y = Math.floor(i / 480) / 320;
      const dust = fbm(8*x, 6*y, 2.12, 6);
      const fold = y + .68*x - .78 + dust*.22;
      const cloud = Math.exp(-15*fold*fold) * Math.max(0, dust + .34);
      const weight = cloud * (1.1 + fbm(19*x, 14*y, 3, 4));
      field.data.set([3+weight*(x*19+4), 7+weight*23, 15+weight*39, 255], 4*i);
    }
    c.putImageData(field, 0, 0);
    ctx.drawImage(tile, 0, 0, w, h);
    for (let i = 0; i < 1940; i++) {
      const x = random()*w, y = random()*h, size = .33 + Math.pow(random(), 7)*.86;
      const rgb = random() < .17 ? '255,220,178' : '195,223,255';
      ctx.fillStyle = 'rgba('+rgb+','+(.23+random()*.54)+')';
      ctx.beginPath(); ctx.arc(x,y,size,0,Math.PI*2); ctx.fill();
    }
    tex.update(false);
    sky.texture = tex;
    return sky;
  }

  function planet(scene) {
    const sky=starfield(scene);
    const { worlds, maps }=window.AUR;
    window.AUR.color3=hex=>B.Color3.FromHexString(hex);
    const upload=worlds.textures.create().upload;
    function decode(source) {
      if (!source) return null;
      const raw=atob(source), bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
      return bytes;
    }
    function body(cls,radius) {
      const water=cls==='oceanic';
      const data=maps[cls], {width,height}=data;
      const layers={key:cls,width,height,surface:decode(data.surface),
        clouds:decode(data.clouds),emission:decode(data.emission)};
      const spec={ cls, sunHex:'#ffefd9', air:water?'#67bfff':'#000000', haze:water?.42:0,
        shell:1.022, clouds:water, flattening:1, relief:water?.11:.45, glowDay:0 };
      // A fixed-width cache, baked by build.mjs. The app still handles GPU upload and shading.
      const cache={upload, widthFor:()=>width, best:()=>({maps:layers,source:'cache'})};
      const world=worlds.createWorld(scene,spec,{name:cls,radius,segments:96,clouds:water,maps:cache});
      world.show(width,1,width);
      world.setSun(new B.Vector3(-76000,45000,-47000));
      world.globe.isPickable=!water;
      return world;
    }
    const moon=body('rocky',10), neighbor=body('oceanic',188);
    neighbor.globe.position.set(703,176,1620);
    neighbor.globe.rotation.z=-.36;
    window.AUR.maps=null;
    return {setSurface(active,isolate) {
      sky.isEnabled=!isolate;
      moon.globe.setEnabled(!active);
      neighbor.globe.setEnabled(active && !isolate);
    },update(dt){neighbor.update(dt);}};
  }
  L.planet=planet;
})(window.AUR.living,BABYLON);
