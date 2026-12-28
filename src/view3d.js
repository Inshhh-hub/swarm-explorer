// The 3D view. The floor is the same map as the flat view, and every wall
// the robots know about stands up as a block. three.js does the drawing.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { W, H, N, WALL } from './world.js';
import { valueOf } from './mapping.js';
import { COLOURS } from './render.js';

const HIGH = 2.6;

export class View3D {
  constructor(box, picture) {
    this.box = box;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    box.replaceChildren(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(COLOURS.night);
    this.scene.fog = new THREE.Fog(COLOURS.night, 90, 190);
    this.camera = new THREE.PerspectiveCamera(45, 1.6, 0.5, 400);
    this.camera.position.set(-10, 58, 66);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.maxPolarAngle = 1.45;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 130;
    this.controls.target.set(0, 0, 4);
    this.scene.add(new THREE.HemisphereLight(0xdfe8f5, 0x2a3350, 2.0));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-30, 60, 20);
    this.scene.add(sun);

    this.picture = new THREE.CanvasTexture(picture);
    this.picture.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: this.picture }));
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);

    const block = new THREE.BoxGeometry(1, HIGH, 1);
    block.translate(0, HIGH / 2, 0);
    this.walls = new THREE.InstancedMesh(block, new THREE.MeshStandardMaterial({ color: 0x5a7a9c, emissive: 0x1c2a42, roughness: 0.8 }), N);
    const lid = new THREE.PlaneGeometry(1, 1);
    lid.rotateX(-Math.PI / 2); lid.translate(0, HIGH + 0.02, 0);
    this.lids = new THREE.InstancedMesh(lid, new THREE.MeshBasicMaterial({ color: 0x9adbd8 }), N);
    this.walls.frustumCulled = this.lids.frustumCulled = false;
    this.scene.add(this.walls, this.lids);
    this.robots = [];
    this.beacons = new Map();
    this.stamp = null;
  }

  draw({ map, robots, findings, stamp }) {
    const { clientWidth: w, clientHeight: h } = this.box;
    if (w !== this.w || h !== this.h) {
      this.w = w; this.h = h;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    this.picture.needsUpdate = true;
    if (stamp !== this.stamp) this.build(map, findings);
    this.stamp = stamp;
    while (this.robots.length < robots.length) this.robots.push(this.makeRobot());
    this.robots.forEach((mesh, i) => {
      const r = robots[i];
      mesh.visible = !!r;
      if (!r) return;
      mesh.position.set(r.x - W / 2, 0, r.y - H / 2);
      mesh.rotation.y = -r.heading;
      mesh.children[0].material.color.set(!r.alive ? COLOURS.broken : r.role === 'inspector' ? COLOURS.inspector : COLOURS.robot);
      mesh.children[1].visible = !!r.alive;
    });
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  build(map, findings) {
    const place = new THREE.Matrix4();
    let count = 0;
    for (let c = 0; c < N; c++) if (valueOf(map[c]) === WALL) {
      place.setPosition(c % W + 0.5 - W / 2, 0, ((c / W) | 0) + 0.5 - H / 2);
      this.walls.setMatrixAt(count, place);
      this.lids.setMatrixAt(count++, place);
    }
    this.walls.count = this.lids.count = count;
    this.walls.instanceMatrix.needsUpdate = this.lids.instanceMatrix.needsUpdate = true;

    // A soft coral beam of light over every problem.
    const wanted = new Set(findings.map((f) => f.key));
    for (const [key, beam] of this.beacons) if (!wanted.has(key)) { this.scene.remove(beam); this.beacons.delete(key); }
    for (const f of findings) if (!this.beacons.has(f.key)) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 9, 12), new THREE.MeshBasicMaterial({ color: COLOURS.front, transparent: true, opacity: 0.75 }));
      beam.position.set(f.x + 0.5 - W / 2, 4.5, f.y + 0.5 - H / 2);
      this.scene.add(beam);
      this.beacons.set(f.key, beam);
    }
  }

  makeRobot() {
    const group = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1, 1.5), new THREE.MeshStandardMaterial({ color: COLOURS.robot, emissive: 0x4a3f1c }));
    body.position.y = 0.85;
    const eyes = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.34, 1), new THREE.MeshBasicMaterial({ color: COLOURS.edge }));
    eyes.position.set(0.86, 0.95, 0);
    const wheels = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.7, 1.9), new THREE.MeshStandardMaterial({ color: 0x6e7fb0 }));
    wheels.position.y = 0.4;
    group.add(body, eyes, wheels);
    this.scene.add(group);
    return group;
  }
}
