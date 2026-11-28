/** Temporary WebGL2 box renderer (see ADR 0001). Knows nothing about gameplay rules. */
import type { Vec3 } from '../../../packages/shared/src/world.ts';
import { lookAt, multiply, perspective } from './math.ts';

export interface DrawBox {
  /** Centre of the bottom face. */
  position: Vec3;
  size: Vec3;
  color: Vec3;
  yaw?: number;
}

const VERTEX = `#version 300 es
in vec3 aPosition; in vec3 aNormal;
uniform mat4 uViewProjection; uniform vec3 uOffset; uniform vec3 uSize; uniform float uYaw;
out vec3 vNormal; out vec3 vWorld;
void main() {
  float c = cos(uYaw), s = sin(uYaw);
  mat3 spin = mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
  vWorld = spin * (aPosition * uSize) + uOffset;
  vNormal = spin * aNormal;
  gl_Position = uViewProjection * vec4(vWorld, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec3 vNormal; in vec3 vWorld;
uniform vec3 uColor; uniform vec3 uEye; uniform vec3 uSky; uniform float uFog;
out vec4 outColor;
void main() {
  float light = 0.55 + 0.45 * max(dot(normalize(vNormal), normalize(vec3(0.4, 1.0, 0.3))), 0.0);
  float fog = smoothstep(35.0, 90.0, distance(vWorld, uEye)) * uFog;
  outColor = vec4(mix(uColor * light, uSky, fog), 1.0);
}`;

const SKY: Vec3 = [0.66, 0.8, 0.9];

function cube(): Float32Array {
  const data: number[] = [];
  // Unit cube: x,z in [-0.5, 0.5], y in [0, 1].
  const faces: [Vec3, Vec3[]][] = [
    [[1, 0, 0], [[0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5]]],
    [[-1, 0, 0], [[-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0.5], [-0.5, 1, -0.5]]],
    [[0, 1, 0], [[-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5]]],
    [[0, -1, 0], [[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]]],
    [[0, 0, 1], [[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5]]],
    [[0, 0, -1], [[0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5]]],
  ];
  for (const [normal, quad] of faces)
    for (const i of [0, 1, 2, 0, 2, 3]) data.push(...quad[i]!, ...normal);
  return new Float32Array(data);
}

export function createRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { antialias: true });
  if (!gl) throw new Error('This browser does not support WebGL2.');

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader error');
    return shader;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link error');
  gl.useProgram(program);

  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, cube(), gl.STATIC_DRAW);
  for (const [name, offset] of [['aPosition', 0], ['aNormal', 12]] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 24, offset);
  }
  const u = (name: string) => gl.getUniformLocation(program, name);
  const uniforms = {
    viewProjection: u('uViewProjection'), offset: u('uOffset'), size: u('uSize'), yaw: u('uYaw'),
    color: u('uColor'), eye: u('uEye'), sky: u('uSky'), fog: u('uFog'),
  };
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);

  return {
    render(eye: Vec3, target: Vec3, boxes: readonly DrawBox[], renderScale: number, fog: boolean) {
      const ratio = Math.min(window.devicePixelRatio || 1, 2) * renderScale;
      const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.clearColor(...SKY, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      // Widen the vertical field of view in portrait so phones can still see sideways.
      const aspect = width / height;
      const fov = aspect < 1 ? 1.35 : 1.05;
      gl.uniformMatrix4fv(uniforms.viewProjection, false, multiply(perspective(fov, aspect, 0.05, 200), lookAt(eye, target)));
      gl.uniform3fv(uniforms.eye, eye);
      gl.uniform3fv(uniforms.sky, SKY);
      gl.uniform1f(uniforms.fog, fog ? 1 : 0);
      for (const box of boxes) {
        gl.uniform3fv(uniforms.offset, box.position);
        gl.uniform3fv(uniforms.size, box.size);
        gl.uniform3fv(uniforms.color, box.color);
        gl.uniform1f(uniforms.yaw, box.yaw ?? 0);
        gl.drawArrays(gl.TRIANGLES, 0, 36);
      }
    },
  };
}
