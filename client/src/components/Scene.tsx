import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

export interface BrainNode {
  symbol: string;
  color: string;
  price: number;
  changePct: number;
}

export interface BrainSignal {
  symbol: string;
  side: 'up' | 'down' | null;
  traded: boolean;
}

export interface BrainSim {
  id: string;
  symbol: string;
  fan: number[];
  verdict: 'pass' | 'reject';
}

export interface BrainPulse {
  id: number;
  dir: 'in' | 'out';
  kind: string;
  symbol: string;
  amount: number | null;
  pnl: number | null;
}

export interface BrainQuantum {
  id: number;
  marginal: number[];
  chosen: boolean[];
  links: { a: number; b: number; value: number }[];
}

export interface BrainDrive {
  nodes: BrainNode[];
  signals: BrainSignal[];
  fillId: string;
  fillSymbol: string;
  sim: BrainSim | null;
  pulses: BrainPulse[];
  quantum: BrainQuantum | null;
}

const UP = new THREE.Color('#3dff9a');
const DOWN = new THREE.Color('#ff3dcb');
const LOSS = new THREE.Color('#ff3355');
const CYAN = new THREE.Color('#39f3ff');
const AMBER = new THREE.Color('#ffc14a');

function glowTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  if (!ctx) return texture;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  texture.needsUpdate = true;
  return texture;
}

function fibonacci(index: number, count: number, radius: number): THREE.Vector3 {
  const y = 1 - ((index + 0.5) / Math.max(count, 1)) * 2;
  const ring = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = Math.PI * (1 + Math.sqrt(5)) * index;
  return new THREE.Vector3(Math.cos(theta) * ring, y, Math.sin(theta) * ring).multiplyScalar(radius);
}

function distort(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const lobe = 0.16 * Math.cos(v.x * 1.35) * Math.exp(-v.z * v.z * 0.35);
    const fold = 0.05 * Math.sin(v.y * 3.1 + v.x) + 0.04 * Math.cos(v.z * 2.4);
    v.multiplyScalar(1 + fold).add(new THREE.Vector3(lobe, 0, 0));
    pos.setXYZ(i, v.x, v.y * 0.92, v.z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

export function BrainScene({ drive }: { drive: BrainDrive }) {
  const host = useRef<HTMLDivElement>(null);
  const data = useRef(drive);
  data.current = drive;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const mobile = window.matchMedia('(max-width: 800px)').matches || navigator.maxTouchPoints > 1;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const particleCount = mobile ? 96 : 240;
    const chordCount = mobile ? 70 : 180;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !mobile,
        alpha: false,
        powerPreference: 'high-performance',
        failIfMajorPerformanceCaveat: false,
      });
    } catch {
      setFailed(true);
      return;
    }
    renderer.setClearColor(0x05070c, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.15 : 1.5));
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x05070c, 0.055);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 40);
    camera.position.set(0, 0.4, 6.4);

    const shell = new THREE.Group();
    const inner = new THREE.Group();
    scene.add(shell, inner);

    const shellGeo = new THREE.IcosahedronGeometry(2.15, mobile ? 2 : 3);
    distort(shellGeo);
    const shellMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {},
      vertexShader: `
        varying vec3 vN;
        varying vec3 vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying vec3 vN;
        varying vec3 vV;
        void main() {
          float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);
          gl_FragColor = vec4(0.25, 0.9, 1.0, fres * 0.35);
        }
      `,
    });
    const shellMesh = new THREE.Mesh(shellGeo, shellMat);
    const wire = new THREE.Mesh(
      shellGeo,
      new THREE.MeshBasicMaterial({ color: 0x39f3ff, wireframe: true, transparent: true, opacity: mobile ? 0.07 : 0.1 }),
    );
    shell.add(shellMesh, wire);

    const innerGeo = new THREE.IcosahedronGeometry(1.25, 1);
    const innerWire = new THREE.Mesh(
      innerGeo,
      new THREE.MeshBasicMaterial({ color: 0xff3dcb, wireframe: true, transparent: true, opacity: 0.22 }),
    );
    inner.add(innerWire);

    const shellPos = shellGeo.attributes.position as THREE.BufferAttribute;
    const chordPositions: number[] = [];
    const used = new Set<string>();
    for (let n = 0; n < chordCount; n++) {
      const i = (n * 5) % shellPos.count;
      const j = (n * 11 + 3) % shellPos.count;
      const key = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (i === j || used.has(key)) continue;
      used.add(key);
      chordPositions.push(
        shellPos.getX(i), shellPos.getY(i), shellPos.getZ(i),
        shellPos.getX(j), shellPos.getY(j), shellPos.getZ(j),
      );
    }
    const chordGeo = new THREE.BufferGeometry();
    chordGeo.setAttribute('position', new THREE.Float32BufferAttribute(chordPositions, 3));
    const chords = new THREE.LineSegments(
      chordGeo,
      new THREE.LineBasicMaterial({ color: 0x7af6ff, transparent: true, opacity: 0.22 }),
    );
    shell.add(chords);

    const nodeCount = 6;
    const nodePos = Array.from({ length: nodeCount }, (_, i) => fibonacci(i, nodeCount, 1.15));
    const edges: { a: THREE.Vector3; b: THREE.Vector3; symbol: number }[] = [];
    const center = new THREE.Vector3(0, 0, 0);
    for (let i = 0; i < nodeCount; i++) {
      edges.push({ a: nodePos[i]!, b: center, symbol: i });
      edges.push({ a: nodePos[i]!, b: nodePos[(i + 1) % nodeCount]!, symbol: i });
      edges.push({ a: nodePos[i]!, b: nodePos[(i + 2) % nodeCount]!, symbol: i });
    }
    const linkPos = new Float32Array(edges.length * 2 * 3);
    const linkGeo = new THREE.BufferGeometry();
    linkGeo.setAttribute('position', new THREE.BufferAttribute(linkPos, 3));
    const links = new THREE.LineSegments(
      linkGeo,
      new THREE.LineBasicMaterial({ color: 0xc084fc, transparent: true, opacity: 0.55 }),
    );
    inner.add(links);

    const glow = glowTexture();
    const orbs: THREE.Sprite[] = [];
    const cores: THREE.Mesh[] = [];
    for (let i = 0; i < nodeCount; i++) {
      const color = new THREE.Color('#7aa2ff');
      const core = new THREE.Mesh(
        new THREE.SphereGeometry(0.07, 12, 12),
        new THREE.MeshBasicMaterial({ color }),
      );
      core.position.copy(nodePos[i]!);
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glow,
          color,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          opacity: 0.95,
        }),
      );
      sprite.position.copy(nodePos[i]!);
      sprite.scale.set(0.55, 0.55, 1);
      inner.add(core, sprite);
      cores.push(core);
      orbs.push(sprite);
    }
    const nucleus = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glow,
        color: CYAN,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    nucleus.scale.set(0.7, 0.7, 1);
    inner.add(nucleus);

    const flowPos = new Float32Array(particleCount * 3);
    const flowCol = new Float32Array(particleCount * 3);
    const flowEdge = new Uint16Array(particleCount);
    const flowT = new Float32Array(particleCount);
    const flowSpeed = new Float32Array(particleCount);
    for (let i = 0; i < particleCount; i++) {
      flowEdge[i] = i % edges.length;
      flowT[i] = Math.random();
      flowSpeed[i] = 0.12 + (i % 7) * 0.04;
    }
    const flowGeo = new THREE.BufferGeometry();
    flowGeo.setAttribute('position', new THREE.BufferAttribute(flowPos, 3));
    flowGeo.setAttribute('color', new THREE.BufferAttribute(flowCol, 3));
    const flow = new THREE.Points(
      flowGeo,
      new THREE.PointsMaterial({
        size: mobile ? 2.4 : 3.1,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: false,
      }),
    );
    inner.add(flow);

    const neuronCount = mobile ? 80 : 160;
    const neuronPos = new Float32Array(neuronCount * 3);
    for (let i = 0; i < neuronCount; i++) {
      const index = (i * 3) % shellPos.count;
      neuronPos[i * 3] = shellPos.getX(index) * 0.98;
      neuronPos[i * 3 + 1] = shellPos.getY(index) * 0.98;
      neuronPos[i * 3 + 2] = shellPos.getZ(index) * 0.98;
    }
    const neuronGeo = new THREE.BufferGeometry();
    neuronGeo.setAttribute('position', new THREE.BufferAttribute(neuronPos, 3));
    const neurons = new THREE.Points(
      neuronGeo,
      new THREE.PointsMaterial({
        color: 0x9af6ff,
        size: mobile ? 1.4 : 1.8,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: false,
      }),
    );
    shell.add(neurons);

    // Partikelkugel (Optik nach Video 2) und Augen-Torus aus Fasern (Optik nach Video 1).
    const dustCount = mobile ? 1100 : 2600;
    const dustPos = new Float32Array(dustCount * 3);
    const dustCol = new Float32Array(dustCount * 3);
    const dc = new THREE.Color();
    for (let i = 0; i < dustCount; i++) {
      const p = fibonacci(i, dustCount, 2.05 + ((i * 7919) % 13) * 0.006);
      dustPos[i * 3] = p.x; dustPos[i * 3 + 1] = p.y; dustPos[i * 3 + 2] = p.z;
      const lat = (p.y / 2.1 + 1) / 2;
      dc.copy(AMBER).lerp(new THREE.Color('#ff7a3d'), 0.35).lerp(new THREE.Color('#dff6ff'), Math.min(1, lat * 1.25));
      if (i % 17 === 0) dc.copy(CYAN);
      dustCol[i * 3] = dc.r; dustCol[i * 3 + 1] = dc.g; dustCol[i * 3 + 2] = dc.b;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute('color', new THREE.BufferAttribute(dustCol, 3));
    const dust = new THREE.Points(
      dustGeo,
      new THREE.PointsMaterial({
        size: mobile ? 1.5 : 1.7,
        vertexColors: true,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: false,
      }),
    );
    shell.add(dust);

    const fiberStrands = mobile ? 28 : 56;
    const fiberSeg = 120;
    const fiberPos: number[] = [];
    const fiberCol: number[] = [];
    const fc = new THREE.Color();
    for (let s = 0; s < fiberStrands; s++) {
      const off = (s / fiberStrands) * Math.PI * 2;
      const winds = 5 + (s % 3);
      for (let k = 0; k < fiberSeg; k++) {
        for (const kk of [k, k + 1]) {
          const u = (kk / fiberSeg) * Math.PI * 2;
          const v = winds * u + off;
          const rr = 1.32 + 0.5 * Math.cos(v);
          fiberPos.push(rr * Math.cos(u), rr * Math.sin(u), 0.5 * Math.sin(v));
          fc.copy(new THREE.Color('#c9d6ff')).lerp(DOWN, (Math.sin(v) + 1) * 0.18).lerp(CYAN, (s % 5 === 0) ? 0.5 : 0);
          fiberCol.push(fc.r, fc.g, fc.b);
        }
      }
    }
    const fiberGeo = new THREE.BufferGeometry();
    fiberGeo.setAttribute('position', new THREE.Float32BufferAttribute(fiberPos, 3));
    fiberGeo.setAttribute('color', new THREE.Float32BufferAttribute(fiberCol, 3));
    const fiberMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: mobile ? 0.2 : 0.16, depthWrite: false, blending: THREE.AdditiveBlending });
    const fibers = new THREE.LineSegments(fiberGeo, fiberMat);
    fibers.rotation.x = -0.35;
    scene.add(fibers);

    const pulseCount = mobile ? 8 : 14;
    const pulses = Array.from({ length: pulseCount }, () => {
      const mat = new THREE.SpriteMaterial({
        map: glow,
        color: CYAN,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.scale.set(0.28, 0.28, 1);
      inner.add(sprite);
      return { sprite, mat, life: 0, from: new THREE.Vector3(), to: new THREE.Vector3() };
    });

    const trailCount = mobile ? 16 : 32;
    const trails = Array.from({ length: trailCount }, () => {
      const mat = new THREE.SpriteMaterial({
        map: glow,
        color: CYAN,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.scale.set(0.16, 0.16, 1);
      inner.add(sprite);
      return { sprite, mat, from: new THREE.Vector3(), ctrl: new THREE.Vector3(), to: new THREE.Vector3(), pnl: 0 };
    });
    const verdictMat = new THREE.SpriteMaterial({
      map: glow,
      color: CYAN,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0,
    });
    const verdict = new THREE.Sprite(verdictMat);
    verdict.visible = false;
    verdict.scale.set(0.4, 0.4, 1);
    inner.add(verdict);

    const flowCount = mobile ? 14 : 32;
    const movers = Array.from({ length: flowCount }, () => {
      const mat = new THREE.SpriteMaterial({
        map: glow,
        color: CYAN,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.scale.set(0.18, 0.18, 1);
      inner.add(sprite);
      return { sprite, mat, from: new THREE.Vector3(), to: new THREE.Vector3(), life: 0, span: 0.9, scale: 0.18 };
    });

    const qubitPos = Array.from({ length: 6 }, (_, i) => {
      const angle = (i / 6) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(angle) * 0.72, Math.sin(angle) * 0.46, Math.sin(angle * 2) * 0.18);
    });
    const qubits = qubitPos.map((pos) => {
      const mat = new THREE.SpriteMaterial({
        map: glow,
        color: CYAN,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.copy(pos);
      sprite.visible = false;
      sprite.scale.set(0.16, 0.16, 1);
      inner.add(sprite);
      return { sprite, mat };
    });
    const coreMat = new THREE.SpriteMaterial({
      map: glow,
      color: CYAN,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.2,
    });
    const core = new THREE.Sprite(coreMat);
    core.scale.set(0.36, 0.36, 1);
    inner.add(core);
    const entCap = mobile ? 4 : 6;
    const entPos = new Float32Array(entCap * 2 * 3);
    const entCol = new Float32Array(entCap * 2 * 3);
    const entGeo = new THREE.BufferGeometry();
    entGeo.setAttribute('position', new THREE.BufferAttribute(entPos, 3));
    entGeo.setAttribute('color', new THREE.BufferAttribute(entCol, 3));
    entGeo.setDrawRange(0, 0);
    const entMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75 });
    const ent = new THREE.LineSegments(entGeo, entMat);
    inner.add(ent);
    const feeds = qubitPos.map(() => {
      const mat = new THREE.SpriteMaterial({
        map: glow,
        color: CYAN,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.scale.set(0.14, 0.14, 1);
      inner.add(sprite);
      return { sprite, mat, life: 0, from: new THREE.Vector3(), to: new THREE.Vector3() };
    });

    const burstCount = mobile ? 8 : 12;
    const bursts = Array.from({ length: burstCount }, () => {
      const mat = new THREE.SpriteMaterial({
        map: glow,
        color: CYAN,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.scale.set(0.35, 0.35, 1);
      inner.add(sprite);
      return { sprite, mat, vel: new THREE.Vector3(), life: 0, pos: new THREE.Vector3() };
    });

    const starCount = mobile ? 120 : 220;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      starPos[i * 3] = (Math.random() - 0.5) * 16;
      starPos[i * 3 + 1] = (Math.random() - 0.5) * 10;
      starPos[i * 3 + 2] = (Math.random() - 0.5) * 10;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0x9ecbff, size: 0.018, transparent: true, opacity: 0.55 }),
    );
    scene.add(stars);

    const seenPrice = new Map<string, number>();
    let seenFill = '';
    let primed = false;
    let simToken = '';
    let simClock = 0;
    let simDuration = 1.7;
    let simVerdict: 'pass' | 'reject' | '' = '';
    let verdictLife = 0;
    const simOrigin = new THREE.Vector3();
    let seenPulse = 0;
    let quantumId = 0;
    let quantumLife = 0;
    const pending: BrainPulse[] = [];
    const tmp = new THREE.Color();
    const scratch = new THREE.Vector3();

    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      camera.aspect = w / h;
      camera.position.z = w / h < 1.25 ? 6.4 / Math.max(0.62, w / h / 1.25) : 6.4;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);

    let raf = 0;
    let alive = true;
    const clock = new THREE.Clock();
    const tick = () => {
      if (!alive) return;
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, clock.getDelta());
      const speed = reduce ? 0.25 : 1;
      const t = clock.elapsedTime;
      const driveNow = data.current;
      const nodes = driveNow.nodes;

      shell.rotation.y = t * 0.11 * speed;
      shell.rotation.x = 0.18 + Math.sin(t * 0.17 * speed) * 0.04;
      inner.rotation.y = -t * 0.16 * speed;
      fibers.rotation.z = t * 0.05 * speed;
      inner.rotation.z = Math.sin(t * 0.13 * speed) * 0.08;
      nucleus.scale.setScalar(0.62 + Math.sin(t * 2.2 * speed) * 0.08);

      for (let i = 0; i < nodeCount; i++) {
        const node = nodes[i];
        const signal = node ? driveNow.signals.find((item) => item.symbol === node.symbol) : undefined;
        const color = tmp.set(node?.color || '#7aa2ff');
        if (signal?.side === 'up') color.lerp(UP, signal.traded ? 0.85 : 0.45);
        if (signal?.side === 'down') color.lerp(DOWN, signal.traded ? 0.85 : 0.45);
        const amp = node ? Math.min(Math.abs(node.changePct), 8) : 1;
        const pulse = 0.42 + amp * 0.06 + Math.sin(t * 2.4 * speed + i) * 0.06;
        orbs[i]!.scale.set(pulse, pulse, 1);
        (orbs[i]!.material as THREE.SpriteMaterial).color.copy(color);
        (cores[i]!.material as THREE.MeshBasicMaterial).color.copy(color);
        if (node && primed) {
          const before = seenPrice.get(node.symbol);
          if (before != null && before !== node.price) {
            const slot = pulses.find((item) => item.life <= 0);
            if (slot) {
              slot.life = 1;
              slot.from.copy(nodePos[i]!);
              slot.to.copy(center);
              slot.mat.color.copy(node.price > before ? UP : DOWN);
              slot.sprite.visible = true;
            }
          }
        }
        if (node) seenPrice.set(node.symbol, node.price);
      }

      if (primed && driveNow.fillId && driveNow.fillId !== seenFill) {
        const index = Math.max(0, nodes.findIndex((node) => node.symbol === driveNow.fillSymbol));
        for (const slot of bursts) {
          if (slot.life > 0) continue;
          slot.life = 1.1;
          slot.pos.copy(nodePos[index] ?? center);
          slot.vel.set((Math.random() - 0.5) * 2.2, (Math.random() - 0.5) * 2.2, (Math.random() - 0.5) * 2.2);
          slot.mat.color.copy(CYAN);
          slot.sprite.visible = true;
          break;
        }
      }
      if (driveNow.fillId) seenFill = driveNow.fillId;
      primed = true;

      const sim = driveNow.sim;
      if (sim && sim.id && sim.id !== simToken) {
        simToken = sim.id;
        simDuration = reduce ? 0.45 : 1.7;
        simClock = simDuration;
        simVerdict = sim.verdict;
        verdictLife = 0;
        const index = Math.max(0, nodes.findIndex((node) => node.symbol === sim.symbol));
        simOrigin.copy(nodePos[index] ?? center);
        const samples = sim.fan.length ? sim.fan : [];
        for (let i = 0; i < trails.length; i++) {
          const slot = trails[i]!;
          if (!samples.length) {
            slot.sprite.visible = false;
            slot.pnl = 0;
            continue;
          }
          const pnl = samples[i % samples.length] ?? 0;
          slot.pnl = pnl;
          slot.from.copy(simOrigin);
          const angle = (i / trails.length) * Math.PI * 2;
          const reach = 0.55 + (i % 5) * 0.12;
          slot.ctrl.set(
            simOrigin.x + Math.cos(angle) * reach,
            simOrigin.y + Math.sin(angle) * reach * 0.7,
            simOrigin.z + Math.sin(angle * 2) * 0.3,
          );
          slot.to.copy(center);
          slot.mat.color.copy(pnl > 0 ? UP : pnl < 0 ? LOSS : CYAN);
          slot.sprite.visible = true;
          slot.mat.opacity = 0.9;
        }
      }

      for (const pulse of driveNow.pulses ?? []) {
        if (pulse.id > seenPulse) pending.push(pulse);
        if (pulse.id > seenPulse) seenPulse = pulse.id;
      }
      while (pending.length > 24) pending.shift();
      while (pending.length) {
        const slot = movers.find((item) => item.life <= 0);
        if (!slot) break;
        const pulse = pending.shift()!;
        const index = nodes.findIndex((node) => node.symbol === pulse.symbol);
        const node = index >= 0 ? nodePos[index]! : center;
        scratch.copy(node);
        if (scratch.lengthSq() < 1e-6) scratch.set(0, 1, 0);
        else scratch.normalize();
        const side = ((pulse.id % 7) - 3) * 0.16;
        if (pulse.dir === 'in') {
          slot.from.copy(scratch).multiplyScalar(3.35);
          slot.from.x += side;
          slot.to.copy(node);
        } else {
          slot.from.copy(node);
          slot.to.copy(scratch).multiplyScalar(3.25);
          slot.to.y += side;
        }
        const amount = pulse.amount != null && pulse.amount > 0 ? pulse.amount : 0;
        slot.scale = amount > 0 ? Math.min(0.46, 0.14 + Math.log10(amount + 1) * 0.12) : 0.16;
        slot.life = reduce ? 0.4 : 0.95;
        slot.span = slot.life;
        if (pulse.pnl != null && pulse.pnl > 0) slot.mat.color.copy(UP);
        else if (pulse.pnl != null && pulse.pnl < 0) slot.mat.color.copy(LOSS);
        else if (pulse.kind === 'polymarket') slot.mat.color.copy(AMBER);
        else if (pulse.kind === 'order') slot.mat.color.copy(AMBER);
        else if (pulse.dir === 'in' && index >= 0) slot.mat.color.set(nodes[index]?.color || '#39f3ff');
        else slot.mat.color.copy(CYAN);
        slot.sprite.visible = true;
      }

      for (let i = 0; i < edges.length; i++) {
        const edge = edges[i]!;
        linkPos[i * 6] = edge.a.x;
        linkPos[i * 6 + 1] = edge.a.y;
        linkPos[i * 6 + 2] = edge.a.z;
        linkPos[i * 6 + 3] = edge.b.x;
        linkPos[i * 6 + 4] = edge.b.y;
        linkPos[i * 6 + 5] = edge.b.z;
      }
      (linkGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      for (let i = 0; i < particleCount; i++) {
        flowT[i] = (flowT[i]! + flowSpeed[i]! * dt * speed) % 1;
        const edge = edges[flowEdge[i]!]!;
        const u = flowT[i]!;
        flowPos[i * 3] = edge.a.x + (edge.b.x - edge.a.x) * u;
        flowPos[i * 3 + 1] = edge.a.y + (edge.b.y - edge.a.y) * u;
        flowPos[i * 3 + 2] = edge.a.z + (edge.b.z - edge.a.z) * u;
        const node = nodes[edge.symbol];
        const signal = node ? driveNow.signals.find((item) => item.symbol === node.symbol) : undefined;
        const color = tmp.set(node?.color || '#8fdfff');
        if (signal?.side === 'up') color.lerp(UP, 0.7);
        if (signal?.side === 'down') color.lerp(DOWN, 0.7);
        flowCol[i * 3] = color.r;
        flowCol[i * 3 + 1] = color.g;
        flowCol[i * 3 + 2] = color.b;
      }
      (flowGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (flowGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;

      for (const slot of pulses) {
        if (slot.life <= 0) {
          slot.sprite.visible = false;
          continue;
        }
        slot.life -= dt * (reduce ? 0.7 : 1.5);
        const along = 1 - Math.max(0, slot.life);
        slot.sprite.position.lerpVectors(slot.from, slot.to, along);
        slot.mat.opacity = Math.max(0, slot.life);
        slot.sprite.visible = slot.life > 0;
      }

      for (const slot of bursts) {
        if (slot.life <= 0) {
          slot.sprite.visible = false;
          continue;
        }
        slot.life -= dt;
        slot.pos.addScaledVector(slot.vel, dt);
        slot.sprite.position.copy(slot.pos);
        slot.mat.opacity = Math.max(0, slot.life);
        slot.sprite.visible = slot.life > 0;
      }

      if (simClock > 0) {
        simClock = Math.max(0, simClock - dt);
        const along = 1 - simClock / simDuration;
        for (const slot of trails) {
          if (!slot.sprite.visible) continue;
          const inv = 1 - along;
          slot.sprite.position.set(
            inv * inv * slot.from.x + 2 * inv * along * slot.ctrl.x + along * along * slot.to.x,
            inv * inv * slot.from.y + 2 * inv * along * slot.ctrl.y + along * along * slot.to.y,
            inv * inv * slot.from.z + 2 * inv * along * slot.ctrl.z + along * along * slot.to.z,
          );
          slot.mat.opacity = along < 0.82 ? 0.9 : (1 - along) * 5;
          const swell = 0.12 + Math.sin(along * Math.PI) * 0.1;
          slot.sprite.scale.set(swell, swell, 1);
        }
        if (simClock === 0) {
          for (const slot of trails) slot.sprite.visible = false;
          verdictLife = reduce ? 0.35 : 0.85;
          verdict.position.copy(simVerdict === 'reject' ? simOrigin : center);
          verdictMat.color.copy(simVerdict === 'pass' ? UP : LOSS);
          verdict.visible = true;
        }
      }
      if (verdictLife > 0) {
        verdictLife -= dt;
        const fade = Math.max(0, verdictLife);
        verdictMat.opacity = fade;
        const grow = simVerdict === 'pass' ? 1.5 - fade : 0.7 + (1 - fade) * 0.2;
        verdict.scale.set(grow, grow, 1);
        verdict.visible = fade > 0;
      }

      for (const slot of movers) {
        if (slot.life <= 0) {
          slot.sprite.visible = false;
          continue;
        }
        slot.life -= dt;
        const along = 1 - Math.max(0, slot.life) / slot.span;
        slot.sprite.position.lerpVectors(slot.from, slot.to, along);
        slot.mat.opacity = Math.sin(Math.min(1, along) * Math.PI) * 0.95;
        slot.sprite.scale.set(slot.scale, slot.scale, 1);
        slot.sprite.visible = slot.life > 0;
      }

      const quantum = driveNow.quantum;
      if (quantum && quantum.id !== quantumId) {
        quantumId = quantum.id;
        quantumLife = reduce ? 0.45 : 1.25;
        const count = Math.min(entCap, quantum.links.length);
        for (let i = 0; i < entCap; i++) {
          const link = quantum.links[i];
          const base = i * 6;
          if (!link || i >= count) continue;
          const a = qubitPos[link.a]!;
          const b = qubitPos[link.b]!;
          entPos[base] = a.x;
          entPos[base + 1] = a.y;
          entPos[base + 2] = a.z;
          entPos[base + 3] = b.x;
          entPos[base + 4] = b.y;
          entPos[base + 5] = b.z;
          const rgb = link.value < 0 ? [1, 0.42, 0.72] : [0.7, 0.96, 1];
          for (let k = 0; k < 6; k++) entCol[base + k] = rgb[k % 3]!;
        }
        entGeo.setDrawRange(0, count * 2);
        entGeo.attributes.position.needsUpdate = true;
        entGeo.attributes.color.needsUpdate = true;
      }
      const collapseAt = reduce ? 0.2 : 0.4;
      const before = quantumLife;
      if (quantumLife > 0) quantumLife = Math.max(0, quantumLife - dt);
      const collapsing = quantumLife > 0 && quantumLife < collapseAt;
      const shimmer = quantumLife >= collapseAt;
      if (before >= collapseAt && quantumLife < collapseAt && quantum) {
        quantum.chosen.forEach((selected, index) => {
          if (!selected) return;
          const slot = feeds[index];
          if (!slot) return;
          slot.from.copy(qubitPos[index]!);
          slot.to.copy(nodePos[index] ?? center);
          slot.life = reduce ? 0.25 : 0.55;
          slot.mat.color.set(nodes[index]?.color || '#39f3ff');
          slot.sprite.visible = true;
        });
      }
      ent.visible = Boolean(quantum) && !shimmer;
      core.visible = Boolean(quantum);
      coreMat.opacity = shimmer ? 0.35 + Math.sin(t * 10) * 0.2 : collapsing ? 0.9 : 0.22;
      const coreScale = collapsing ? 0.72 : 0.36;
      core.scale.set(coreScale, coreScale, 1);
      qubits.forEach((slot, index) => {
        const marginal = quantum?.marginal[index];
        if (marginal == null || !quantum) {
          slot.sprite.visible = false;
          return;
        }
        slot.sprite.visible = true;
        const chosen = Boolean(quantum.chosen[index]);
        if (shimmer) {
          const wave = 0.18 + Math.sin(t * 9 + index) * 0.07;
          slot.sprite.scale.set(wave, wave, 1);
          slot.mat.opacity = 0.45 + Math.sin(t * 7 + index * 0.8) * 0.25;
          slot.mat.color.copy(CYAN);
        } else {
          const scale = 0.16 + Math.max(0, Math.min(1, marginal)) * 0.46;
          slot.sprite.scale.set(scale, scale, 1);
          slot.mat.opacity = collapsing && chosen ? 1 : 0.25 + marginal * 0.7;
          slot.mat.color.set(nodes[index]?.color || '#39f3ff');
        }
      });
      for (const slot of feeds) {
        if (slot.life <= 0) {
          slot.sprite.visible = false;
          continue;
        }
        slot.life -= dt;
        const span = reduce ? 0.25 : 0.55;
        const along = 1 - Math.max(0, slot.life) / span;
        slot.sprite.position.lerpVectors(slot.from, slot.to, along);
        slot.mat.opacity = Math.sin(Math.min(1, along) * Math.PI);
        slot.sprite.visible = slot.life > 0;
      }

      const orbit = t * 0.08 * speed;
      camera.position.x = Math.sin(orbit) * 0.7;
      camera.position.y = 0.35 + Math.sin(t * 0.2 * speed) * 0.18;
      camera.lookAt(0, 0, 0);
      stars.rotation.y = t * 0.01 * speed;
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      observer.disconnect();
      shellGeo.dispose();
      dustGeo.dispose();
      (dust.material as THREE.Material).dispose();
      fiberGeo.dispose();
      fiberMat.dispose();
      shellMat.dispose();
      (wire.material as THREE.Material).dispose();
      innerGeo.dispose();
      (innerWire.material as THREE.Material).dispose();
      chordGeo.dispose();
      (chords.material as THREE.Material).dispose();
      linkGeo.dispose();
      (links.material as THREE.Material).dispose();
      flowGeo.dispose();
      (flow.material as THREE.Material).dispose();
      neuronGeo.dispose();
      (neurons.material as THREE.Material).dispose();
      orbs.forEach((sprite) => (sprite.material as THREE.Material).dispose());
      cores.forEach((mesh) => {
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      });
      (nucleus.material as THREE.Material).dispose();
      pulses.forEach((slot) => slot.mat.dispose());
      bursts.forEach((slot) => slot.mat.dispose());
      trails.forEach((slot) => slot.mat.dispose());
      movers.forEach((slot) => slot.mat.dispose());
      verdictMat.dispose();
      qubits.forEach((slot) => slot.mat.dispose());
      feeds.forEach((slot) => slot.mat.dispose());
      coreMat.dispose();
      entGeo.dispose();
      entMat.dispose();
      starGeo.dispose();
      (stars.material as THREE.Material).dispose();
      glow.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  if (failed) {
    return (
      <div className="viz-fallback" data-testid="brain" role="img" aria-label="Nervenkern ohne WebGL">
        <div className="fallback-core" aria-hidden="true" />
        <p>WebGL ist hier nicht verfügbar. Kurse und der Bot laufen weiter.</p>
        {drive.sim && (
          <p>
            Simulation {drive.sim.symbol}: {drive.sim.fan.length} gezeichnete Pfade · {drive.sim.verdict === 'pass' ? 'freigegeben' : 'verworfen'}
          </p>
        )}
        <p>Zufluss und Abfluss stehen im Fluss-Panel.</p>
        {drive.quantum ? (
          <p>
            Quanten-Kern simuliert. Helle Bahnen sind die Messwahrscheinlichkeiten. Kein Quantenrechner.
          </p>
        ) : (
          <p>Quanten-Kern: noch kein Lauf.</p>
        )}
      </div>
    );
  }

  return <div className="scene-host" ref={host} data-testid="brain" role="img" aria-label="Nervenkern. Daten fließen hinein, Entscheide hinaus. Simulationen fächern sich am Knoten auf." />;
}
