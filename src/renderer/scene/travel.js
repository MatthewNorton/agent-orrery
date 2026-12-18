// @ts-check
// What a camera travel (app/travel.js) adds to a scene for its length: a camera standing in for the
// view's own, and on it a radial streak that rises with speed.
'use strict';

(function () {
  const AUR = window.AUR;
  const M = window.AUR_TRAVEL;
  const SHADER = 'travelStreak';
  const STORED = SHADER + 'FragmentShader';
  const TAPS = Object.freeze({ low: 6, balanced: 9, high: 12 }); // samples along a streak, by graphics tier
  const REACH = 0.14; // at full strength a streak spans this share of the way to the vanishing point

  // `reach` below zero trails streaks toward the vanishing point (flying in), above it away from
  // it; within `clear` of it the object flown at stays sharp, and `veil` darkens what lies farther
  // out to the views' clear color.
  const FRAGMENT = `
    precision highp float;
    varying vec2 vUV;
    uniform sampler2D textureSampler;
    uniform float strength;
    uniform float reach;
    uniform vec2 center;
    uniform float clear;
    uniform float aspect;
    uniform float veil;
    uniform vec2 halo;
    #ifdef LANDING
      uniform sampler2D departing;
      uniform vec2 crossing;
    #endif
    void main(void) {
      vec4 base = texture2D(textureSampler, vUV);
      vec2 ray = center - vUV;
      float dist = length(vec2(ray.x * aspect, ray.y));
      float span = reach * smoothstep(clear * 1.05, clear * 1.45 + 0.04, dist);
      vec3 sum = vec3(0.0);
      float total = 0.0;
      for (int i = 1; i <= TAPS; i++) {
        float k = float(i) / float(TAPS);
        float w = 1.0 - 0.75 * k;
        sum += texture2D(textureSampler, vUV + ray * span * k).rgb * w;
        total += w;
      }
      vec3 color = mix(base.rgb, max(base.rgb, sum / total * 1.25), min(1.0, abs(span) * 6.0));
      color *= 1.0 - strength * 0.25 * smoothstep(0.3, 0.95, dist);
      color = mix(color, vec3(0.016, 0.02, 0.04), veil * smoothstep(clear * halo.x + 0.01, clear * halo.y + 0.06, dist));
      #ifdef LANDING
        if (crossing.x > 0.0) {
          vec2 uv = (vUV - 0.5) * crossing.y + 0.5;
          color = mix(color, texture2D(departing, uv).rgb, crossing.x);
        }
      #endif
      gl_FragColor = vec4(color, base.a);
    }`;

  /** The streak at graphics tier `tier`, the engine's until a camera takes it. @param {BABYLON.AbstractEngine} engine @param {string} tier */
  function streakPass(engine, tier, landing = false) {
    if (!BABYLON.Effect.ShadersStore[STORED]) BABYLON.Effect.ShadersStore[STORED] = FRAGMENT;
    const uniforms = ['strength', 'reach', 'center', 'clear', 'aspect', 'veil', 'halo'];
    if (landing) uniforms.push('crossing');
    const defines = '#define TAPS ' + (TAPS[tier] || TAPS.high) + (landing ? '\n#define LANDING' : '');
    return new BABYLON.PostProcess('travel-streak', SHADER, uniforms, landing ? ['departing'] : null, 1,
      null, BABYLON.Texture.BILINEAR_SAMPLINGMODE, engine, false, defines);
  }
  /**
   * A streak never drawn: while it lives, the streak's shader at `tier` stays compiled, which Babylon
   * would otherwise free with the last travel's. @param {BABYLON.AbstractEngine} engine @param {string} tier
   */
  AUR.keepTravelStreak = (engine, tier) => streakPass(engine, tier);

  // One step of releasing a rig; a throw in it is logged, as app/travel.js logs one of its own,
  // and the next step still runs.
  /** @param {() => void} step */
  function release(step) {
    try { step(); } catch (error) { AUR.log('camera travel undo failed:', AUR.errorText(error)); }
  }

  /**
   * A camera in `scene` that sees as `from` does, with its streak at graphics tier `tier`. Its veil
   * starts and is full at `halo`'s first and second multiple of the object's size (HALO in travel-math.js).
   * @param {BABYLON.Scene} scene @param {BABYLON.Camera} from @param {string} tier @param {readonly number[]} halo
   */
  AUR.travelRig = function travelRig(scene, from, tier, halo, departing = null) {
    let previous = 0, scale = 1;
    const fx = { strength: 0, reach: 0, x: 0.5, y: 0.5, clear: 0, veil: 0 };
    const camera = new BABYLON.TargetCamera('travel-camera', from.position.clone(), scene);
    const engine = scene.getEngine();
    /** @type {BABYLON.PostProcess} */
    let pass;
    try {
      // Marked, so the views tell it from their own (AUR.travelDraws).
      Object.assign(camera, { fov: from.fov, minZ: from.minZ, maxZ: from.maxZ, layerMask: from.layerMask, metadata: { travel: true } });
      pass = streakPass(engine, tier, Boolean(departing));
      pass.samples = Math.min(4, engine.getCaps().maxMSAASamples || 1); // edges as smooth as the canvas's
    } catch (error) {
      // What was made goes, so a rig that fails leaves the scene as it found it; the error passed on
      // is the one the rig failed with.
      release(() => { if (pass) pass.dispose(camera); });
      release(() => camera.dispose());
      throw error;
    }
    let attached = false;
    // Until attached the pass is the engine's, so it goes with the scene however the travel ends.
    const gone = scene.onDisposeObservable.addOnce(() => pass.dispose(camera));
    pass.onApply = (effect) => {
      effect.setFloat('strength', fx.strength);
      effect.setFloat('reach', fx.reach);
      effect.setFloat2('center', fx.x, fx.y);
      effect.setFloat('clear', fx.clear);
      effect.setFloat('aspect', pass.width / Math.max(1, pass.height));
      effect.setFloat('veil', fx.veil);
      effect.setFloat2('halo', halo[0], halo[1]);
      if (departing) {
        // The old scene stays alive through arrival. Its last color buffer is already on the GPU.
        effect.setTextureFromPostProcess('departing', previous ? departing : pass);
        effect.setFloat2('crossing', previous, scale);
      }
    };
    const offset = new BABYLON.Vector3();
    const screen = new BABYLON.Vector3();
    const unit = new BABYLON.Viewport(0, 0, 1, 1);

    return {
      camera, pass,
      blend(amount, zoom) { previous = amount; scale = zoom; },
      /** Puts the streak on the camera once it has compiled (a pass not ready draws a black frame); true once it is on. */
      prepare() {
        if (!attached && pass.isReady()) attached = camera.attachPostProcess(pass) >= 0;
        return attached;
      },
      /** In an ArcRotateCamera's terms. */
      place(alpha, beta, radius, target) {
        M.heading(alpha, beta, offset).scaleInPlace(radius);
        camera.position.copyFrom(target).addInPlace(offset);
        camera.setTarget(target);
      },
      /**
       * `strength` 0 to 1, flying toward `point` if `inward`; the disc of apparent size `z`
       * (travel-math.js) there stays sharp, and `veil` (0 to 1) darkens what is around it.
       */
      streak(strength, inward, point, z, veil) {
        fx.strength = strength;
        fx.veil = veil;
        fx.reach = strength * REACH * (inward ? -1 : 1);
        camera.getViewMatrix(); // this frame's, which the scene computes only after this
        BABYLON.Vector3.ProjectToRef(point, BABYLON.Matrix.IdentityReadOnly, camera.getTransformationMatrix(), unit, screen);
        fx.x = screen.x;
        fx.y = 1 - screen.y;
        fx.clear = 0.5 * Math.exp(z) / Math.tan(camera.fov / 2);
      },
      dispose() {
        scene.onDisposeObservable.remove(gone);
        release(() => pass.dispose(camera));
        release(() => camera.dispose());
      },
    };
  };
})();
