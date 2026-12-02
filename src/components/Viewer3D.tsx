import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Part } from "@/lib/geometry";
import type { RGB } from "@/lib/colors";

interface Props { parts: Part[]; colors: RGB[]; size: { w: number; h: number }; flip?: boolean; thickness?: number }

function readToken(name: string) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return new THREE.Color(`hsl(${v.split(" ").join(", ")})`);
}

export default function Viewer3D({ parts, colors, size, flip = false, thickness = 0 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; group: THREE.Group; grid: THREE.GridHelper } | null>(null);
  const framedFor = useRef("");

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(-80, -120, 200); scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 0.6); rim.position.set(120, 160, 80); scene.add(rim);
    const grid = new THREE.GridHelper(400, 40);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = -0.02;
    const gc = readToken("--foreground");
    (grid.material as THREE.LineBasicMaterial).color = gc;
    (grid.material as THREE.LineBasicMaterial).transparent = true;
    (grid.material as THREE.LineBasicMaterial).opacity = 0.12;
    scene.add(grid);
    const group = new THREE.Group();
    scene.add(group);
    ctx.current = { renderer, scene, camera, controls, group, grid };
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = w + "px";
      renderer.domElement.style.height = h + "px";
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    let raf = 0;
    const loop = () => { controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
    loop();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); renderer.dispose(); el.removeChild(renderer.domElement); ctx.current = null; };
  }, []);

  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    for (const child of [...c.group.children]) {
      const m = child as THREE.Mesh;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      c.group.remove(m);
    }
    for (const p of parts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(p.mesh.positions, 3));
      g.setIndex(new THREE.BufferAttribute(p.mesh.indices, 1));
      g.computeVertexNormals();
      const col = colors[p.colorIndex] || [200, 200, 200];
      const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(`rgb(${col[0]},${col[1]},${col[2]})`), roughness: 0.62, metalness: 0, flatShading: true });
      c.group.add(new THREE.Mesh(g, mat));
    }
    // Face-down prints are flipped for display so the image side faces the viewer.
    c.group.rotation.set(0, flip ? Math.PI : 0, 0);
    c.group.position.set(0, 0, flip ? thickness : 0);
    const key = `${size.w}x${size.h}`;
    if (framedFor.current !== key) {
      framedFor.current = key;
      const d = Math.max(size.w, size.h);
      c.camera.position.set(d * 0.55, -d * 1.15, d * 1.25);
      c.controls.target.set(0, 0, 0);
      c.controls.update();
    }
  }, [parts, colors, size.w, size.h, flip, thickness]);

  return <div ref={host} className="absolute inset-0 cursor-grab active:cursor-grabbing" aria-label="3D preview, drag to rotate, scroll to zoom" />;
}
