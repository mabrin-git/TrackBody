// Draws the picture: either the camera with the character over the person, or
// the character alone in the studio.
import {
  AmbientLight, CanvasTexture, CircleGeometry, Color, DirectionalLight, Group, Mesh, MeshBasicMaterial, NeutralToneMapping,
  PCFShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, ShadowMaterial, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { verticalFov } from '../tracking/geometry.js';
import { Backdrop } from './backdrop.js';

export const STAGE_COLOURS = { blue: '#2340e8', green: '#00b140', white: '#f1f2f5', dark: '#20232b', room: '#20232b' };
const FRAMING = { full: [0.85, 2.06], waist: [1.24, 1.12], face: [1.46, 0.62] }; // height of the middle, height of the view

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    const renderer = this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.toneMapping = NeutralToneMapping;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.autoClear = false;
    this.backdrop = new Backdrop(renderer);
    this.mode = 'stage';
    this.mirror = true;
    this.live = false; // whether the camera is on
    this.inset = 0; // pixels on the left covered by the panel
    this.insetNow = 0;

    const scene = this.scene = new Scene();
    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.ambient = new AmbientLight('#ffffff', 1.25);
    const sun = this.sun = new DirectionalLight('#ffffff', 2.1);
    sun.position.set(1.4, 3.2, 2.6);
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -1.6, right: 1.6, top: 2.2, bottom: -1.2, near: 0.5, far: 8 });
    sun.shadow.radius = 5;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    scene.add(this.ambient, sun, sun.target);

    this.over = new PerspectiveCamera(40, 1, 0.05, 60);
    this.eye = new PerspectiveCamera(26, 1, 0.1, 60);
    this.controls = new OrbitControls(this.eye, canvas);
    Object.assign(this.controls, { enableDamping: true, enablePan: false, minDistance: 0.7, maxDistance: 9, minPolarAngle: 0.5, maxPolarAngle: Math.PI / 2 - 0.02 });
    this.controls.addEventListener('start', () => { this.framed = false; });
    this.#studio();
    this.setColour('blue');
    this.setMode('stage');
    this.frameUp('full', true);
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
  }

  // A seamless studio: one flat colour, a pool of light, and the actor's mark.
  #studio() {
    const stage = this.stage = new Group();
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    const pool = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    pool.addColorStop(0, 'rgba(255,255,255,0.30)'); pool.addColorStop(0.45, 'rgba(255,255,255,0.13)'); pool.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = pool; g.fillRect(0, 0, 256, 256);
    const light = new CanvasTexture(c);
    light.colorSpace = SRGBColorSpace;
    const flat = (geometry, material, y, order) => {
      const m = new Mesh(geometry, material);
      m.rotation.x = -Math.PI / 2; m.position.y = y; m.renderOrder = order;
      stage.add(m);
      return m;
    };
    this.pool = flat(new CircleGeometry(2.1, 64), new MeshBasicMaterial({ map: light, transparent: true, depthWrite: false, toneMapped: false }), 0.0005, -3);
    const tape = new MeshBasicMaterial({ color: '#ff6b2c', toneMapped: false });
    this.mark = new Group();
    for (const [w, d, x, z, turn] of [[0.56, 0.07, 0, 0.27, 0.02], [0.07, 0.5, 0.004, 0.06, -0.015]]) {
      const strip = new Mesh(new PlaneGeometry(w, d), tape);
      strip.rotation.set(-Math.PI / 2, 0, turn);
      strip.position.set(x, 0.001, z);
      strip.renderOrder = -2;
      this.mark.add(strip);
    }
    stage.add(this.mark);
    this.shade = flat(new CircleGeometry(3, 48), new ShadowMaterial({ opacity: 0.3, depthWrite: false }), 0.002, -1);
    this.shade.receiveShadow = true;
    this.scene.add(stage);
  }

  setColour(name) {
    this.colour = name;
    this.paint = new Color(STAGE_COLOURS[name]);
    // Pure green is for keying in OBS: nothing else may lie on it.
    const keying = name === 'green';
    this.pool.visible = !keying && name !== 'white' && name !== 'room';
    this.mark.visible = !keying && name !== 'room';
    this.shade.visible = !keying;
    this.shade.material.opacity = name === 'dark' ? 0.5 : name === 'white' ? 0.18 : 0.3;
    if (this.mode === 'stage') this.light(null);
  }

  // Whether the camera picture is part of what is shown: behind the character on
  // the person's place, or as a backdrop of the stage while the camera is on.
  get wantsPicture() { return this.mode === 'over' || (this.colour === 'room' && this.live); }

  setMode(mode) {
    this.mode = mode;
    const stage = mode === 'stage';
    this.stage.visible = stage;
    this.controls.enabled = stage;
    this.renderer.shadowMap.enabled = stage;
    this.sun.castShadow = stage;
    if (stage) this.light(null);
    this.resize();
  }

  frameUp(name, at_once = false) {
    this.framing = name;
    this.framed = true;
    if (at_once) this.#glide(1);
  }

  // Eases the studio camera towards the chosen framing until someone takes over.
  #glide(amount) {
    const [middle, height] = FRAMING[this.framing];
    const free = Math.max(this.width - this.insetNow, 1) / this.height;
    const distance = height * Math.max(1, 0.62 / free) / 2 / Math.tan(this.eye.fov * Math.PI / 360);
    const goal = new Vector3(0, middle, 0);
    this.controls.target.lerp(goal, amount);
    this.eye.position.lerp(new Vector3(0, middle + distance * 0.045, distance), amount);
  }

  resize() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(box.width, 1); this.height = Math.max(box.height, 1);
    this.renderer.setSize(this.width, this.height, false);
    this.dirty = true;
  }

  // Share of the camera picture that fills the window without black bars.
  #part() {
    const window = this.width / this.height, picture = this.backdrop.aspect;
    return window > picture ? new Vector2(1, picture / window) : new Vector2(window / picture, 1);
  }

  setFrame(frame, mask) {
    this.backdrop.setFrame(frame, mask);
    this.dirty = true;
  }

  // Tints the character with the light of the room, or null for studio light.
  light(rgb) {
    const c = rgb ? new Color().setRGB(rgb[0], rgb[1], rgb[2], SRGBColorSpace) : new Color(0.21, 0.21, 0.21);
    const level = Math.max(0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b, 1e-3);
    const strength = Math.min(Math.max(Math.pow(level / 0.21, 0.4), 0.5), 1.15);
    c.multiplyScalar(1 / level).lerp(new Color(1, 1, 1), 0.55);
    this.sun.color.copy(c); this.ambient.color.copy(c);
    this.sun.intensity = 2.1 * strength; this.ambient.intensity = 1.25 * strength;
    this.scene.environmentIntensity = 0.55 * strength;
  }

  render(dt) {
    const { renderer } = this;
    const size = renderer.getDrawingBufferSize(this.pixels ??= new Vector2());
    if (this.mode === 'over') {
      const part = this.#part();
      renderer.clear();
      this.backdrop.draw(part, this.mirror, dt, size);
      const { width, height } = this.backdrop;
      if (width) {
        this.over.fov = 2 * Math.atan(Math.tan(verticalFov(width, height) * Math.PI / 360) * part.y) * 180 / Math.PI;
        this.over.aspect = this.width / this.height;
        this.over.updateProjectionMatrix();
        renderer.clearDepth();
        renderer.render(this.scene, this.over);
      }
      this.dirty = false;
      return;
    }
    this.insetNow += (this.inset - this.insetNow) * (1 - Math.exp(-dt / 0.12));
    if (this.framed) this.#glide(1 - Math.exp(-dt / 0.18));
    this.controls.update();
    this.eye.aspect = this.width / this.height;
    // The character stands in the middle of what the panel leaves free.
    this.eye.setViewOffset(this.width, this.height, -this.insetNow / 2, 0, this.width, this.height);
    renderer.setClearColor(this.paint);
    renderer.clear();
    if (this.wantsPicture) {
      this.backdrop.draw(this.#part(), this.mirror, dt, size);
      renderer.clearDepth();
    }
    renderer.render(this.scene, this.eye);
    this.dirty = false;
  }
}
