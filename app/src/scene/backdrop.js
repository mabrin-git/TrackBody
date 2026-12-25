// The camera picture behind the character. It can also paint the person out: the
// room is remembered wherever they are not standing at the moment, and what has
// never been seen is filled in softly from the surroundings. And it can put the
// room out of focus, the way a camera with a large lens does.
import {
  DataTexture, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, NoBlending, OrthographicCamera, PlaneGeometry,
  RawShaderMaterial, RedFormat, Scene, Texture, UnsignedByteType, Vector2, WebGLRenderTarget, GLSL3,
} from 'three';

const vertex = `in vec3 position; in vec2 uv; out vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const FURTHEST = 0.05; // radius of the blur at its strongest, in picture heights
const TAPS = 64;
const head = `precision highp float; precision highp int; in vec2 at; out vec4 color;
uniform sampler2D frame, mask, room; uniform vec2 texel;
// Pictures arrive with the first row on top.
vec2 down(vec2 p) { return vec2(p.x, 1.0 - p.y); }
// How likely a person is within \`reach\` of here.
float person(vec2 p, float reach) {
  float m = texture(mask, down(p)).r;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 0.5235988;
    vec2 d = vec2(cos(a), sin(a)) * texel * reach;
    m = max(m, texture(mask, down(p + d)).r);
    m = max(m, texture(mask, down(p + d * 0.5)).r);
  }
  return m;
}
// The room as it is remembered, or else its surroundings.
vec3 behind(vec2 p) {
  vec3 sum = vec3(0.0); float seen = 0.0;
  for (int lod = 0; lod < 9; lod++) {
    vec4 s = textureLod(room, p, float(lod));
    sum += s.rgb * (1.0 - seen); seen += s.a * (1.0 - seen);
    if (seen > 0.995) break;
  }
  return sum / max(seen, 0.001);
}`;

export class Backdrop {
  constructor(renderer) {
    this.renderer = renderer;
    this.frame = new Texture();
    this.frame.minFilter = this.frame.magFilter = LinearFilter;
    this.frame.generateMipmaps = false;
    this.mask = new DataTexture(new Uint8Array(1), 1, 1, RedFormat, UnsignedByteType);
    this.mask.minFilter = this.mask.magFilter = LinearFilter;
    this.mask.needsUpdate = true;
    this.width = this.height = 0;
    this.erase = 0; // eases towards `erasing`
    this.erasing = false;
    this.covered = false; // whether the character stands where the person does
    this.rooms = null;
    this.blurring = 0; // how much the room should be out of focus, 0 to 1
    this.blur = 0; // eases towards it
    this.soft = null;
    this.scene = new Scene();
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new Mesh(new PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    const material = (fragment, uniforms) => new RawShaderMaterial({
      glslVersion: GLSL3, vertexShader: vertex, fragmentShader: head + fragment, depthTest: false, depthWrite: false, blending: NoBlending,
      uniforms: { frame: { value: this.frame }, mask: { value: this.mask }, room: { value: null }, texel: { value: new Vector2() }, ...uniforms },
    });
    this.learn = material(`
      uniform float first;
      void main() {
        vec4 known = texture(room, at);
        if (first > 0.5) known = vec4(0.0);
        vec3 now = texture(frame, down(at)).rgb;
        float free = 1.0 - smoothstep(0.06, 0.25, person(at, 26.0));
        // New places are taken over at once, known ones follow slow changes of light.
        float rate = known.a < 0.5 ? step(0.98, free) : free * 0.06;
        color = vec4(mix(known.rgb, now, rate), max(known.a, step(0.98, free)));
        color.rgb *= color.a;
      }`, { first: { value: 1 } });
    this.show = material(`
      uniform float erase, mirror, blur; uniform vec2 part; uniform sampler2D soft;
      void main() {
        vec2 p = (at - 0.5) * part + 0.5;
        if (mirror > 0.5) p.x = 1.0 - p.x;
        vec3 now = texture(frame, down(p)).rgb, c = now;
        if (erase > 0.001) {
          float who = smoothstep(0.12, 0.5, person(p, 14.0)) * erase;
          if (who > 0.001) c = mix(c, behind(p), who);
        }
        if (blur > 0.0) {
          vec4 s = texture(soft, p);
          c = mix(c, sqrt(s.rgb / max(s.a, 0.0001)), smoothstep(0.0, 0.12, blur));
          // Someone who is not painted out stays in focus.
          c = mix(c, now, smoothstep(0.3, 0.75, texture(mask, down(p)).r) * (1.0 - erase));
        }
        color = vec4(c, 1.0);
      }`, { erase: { value: 0 }, mirror: { value: 0 }, blur: { value: 0 }, part: { value: new Vector2(1, 1) }, soft: { value: null } });
    this.copy = material(`uniform sampler2D done; void main() { color = texture(done, at); }`, { done: { value: null } });
    this.done = null; // the finished backdrop, kept until the next camera picture
    // The room without the person, with the brightness of light rather than of
    // pictures. Alpha tells how much of a place belongs to the room.
    this.clean = material(`
      uniform float erase;
      void main() {
        vec3 c = texture(frame, down(at)).rgb;
        float who = smoothstep(0.12, 0.5, person(at, 14.0));
        if (erase * who > 0.001) c = mix(c, behind(at), who * erase);
        color = vec4(c * c, 1.0) * max(1.0 - who * (1.0 - erase), 0.0002);
      }`, { erase: { value: 0 } });
    // Every point of light becomes a small disc.
    this.disc = material(`
      uniform sampler2D clean; uniform vec2 reach; uniform float lod;
      void main() {
        vec4 sum = vec4(0.0);
        for (int i = 0; i < ${TAPS}; i++) {
          float a = float(i) * 2.3999632, r = sqrt((float(i) + 0.5) / ${TAPS}.0);
          vec4 s = textureLod(clean, clamp(at + vec2(cos(a), sin(a)) * r * reach, 0.002, 0.998), lod);
          float light = dot(s.rgb, vec3(0.3, 0.6, 0.1)) / s.a;
          sum += s * (1.0 + 2.0 * light * light);
        }
        color = sum / ${TAPS}.0;
      }`, { clean: { value: null }, reach: { value: new Vector2() }, lod: { value: 0 } });
  }

  // `frame`: ImageBitmap, taken over by the backdrop.
  setFrame(frame, mask) {
    const { width, height } = frame;
    if (width !== this.width || height !== this.height) {
      this.width = width; this.height = height;
      this.frame.dispose();
      this.forget();
    }
    this.frame.image?.close?.();
    this.frame.image = frame;
    this.frame.needsUpdate = true;
    if (mask) {
      if (this.mask.image.width !== mask.width || this.mask.image.height !== mask.height) this.mask.dispose();
      this.mask.image = { data: mask.data, width: mask.width, height: mask.height };
      this.mask.needsUpdate = true;
      this.fresh = true;
    }
    this.stale = true;
  }

  get aspect() { return this.height ? this.width / this.height : 16 / 9; }

  // Starts learning the room again, for example after the camera has moved.
  forget() { this.learnt = false; }

  #learn() {
    const w = Math.round(Math.min(this.width, 960)), h = Math.round(w / this.aspect);
    if (!this.rooms || this.rooms[0].width !== w || this.rooms[0].height !== h) {
      this.rooms?.forEach((r) => r.dispose());
      const make = () => new WebGLRenderTarget(w, h, { type: HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
      this.rooms = [make(), make()];
      this.learnt = false;
    }
    const [from, to] = this.rooms;
    const u = this.learn.uniforms;
    u.room.value = from.texture;
    u.first.value = this.learnt ? 0 : 1;
    u.texel.value.set(1 / this.width, 1 / this.height);
    this.quad.material = this.learn;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.rooms = [to, from];
    this.learnt = true;
    this.fresh = false;
  }

  #pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
  }

  // Puts the room out of focus, at half the size of the picture.
  #soften(erase) {
    const h = Math.min(Math.round(this.height / 2), 540), w = Math.round(h * this.aspect);
    if (!this.soft || this.soft[0].width !== w || this.soft[0].height !== h) {
      this.soft?.forEach((r) => r.dispose());
      this.soft = [true, false].map((generateMipmaps) => new WebGLRenderTarget(w, h, {
        type: HalfFloatType, depthBuffer: false, generateMipmaps, minFilter: generateMipmaps ? LinearMipmapLinearFilter : LinearFilter, magFilter: LinearFilter }));
    }
    const [clean, soft] = this.soft;
    const c = this.clean.uniforms, d = this.disc.uniforms;
    c.room.value = this.rooms?.[0].texture ?? null;
    c.erase.value = erase;
    c.texel.value.set(1 / this.width, 1 / this.height);
    this.#pass(this.clean, clean);
    const radius = FURTHEST * this.blur;
    d.clean.value = clean.texture;
    d.reach.value.set(radius / this.aspect, radius);
    d.lod.value = Math.max(Math.log2(radius * h * Math.sqrt(Math.PI / TAPS)), 0); // no gaps between the samples
    this.#pass(this.disc, soft);
  }

  // `part`: the share of the picture that fits the window, across and down. `size`: of the
  // canvas. It is drawn more often than the camera takes pictures, so the backdrop is kept.
  draw(part, mirror, dt, size) {
    if (!this.width) return;
    const goal = this.erasing && this.covered && this.learnt ? 1 : 0;
    const before = this.erase + this.blur;
    this.erase += (goal - this.erase) * (1 - Math.exp(-dt / 0.15));
    this.blur += (this.blurring - this.blur) * (1 - Math.exp(-dt / 0.1));
    if (this.blurring === 0 && this.blur < 0.004) this.blur = 0;
    if (this.erasing && this.fresh) this.#learn();
    const easing = Math.abs(this.erase + this.blur - before) > 0.0005;
    if (this.blur && (this.stale || easing)) this.#soften(this.rooms ? this.erase : 0);
    const u = this.show.uniforms;
    const same = this.done && this.done.width === size.x && this.done.height === size.y && u.part.value.equals(part) && u.mirror.value === (mirror ? 1 : 0);
    if (same && !this.stale && !easing) { this.#finish(); return; }
    this.stale = false;
    u.blur.value = this.blur;
    u.soft.value = this.soft?.[1].texture ?? null;
    u.room.value = this.rooms?.[0].texture ?? null;
    u.erase.value = this.rooms ? this.erase : 0;
    u.mirror.value = mirror ? 1 : 0;
    u.part.value.copy(part);
    u.texel.value.set(1 / this.width, 1 / this.height);
    if (!same) {
      this.done?.dispose();
      this.done = new WebGLRenderTarget(size.x, size.y, { depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
    }
    this.#pass(this.show, this.done);
    this.#finish();
  }

  #finish() {
    this.copy.uniforms.done.value = this.done.texture;
    this.#pass(this.copy, null);
  }
}
