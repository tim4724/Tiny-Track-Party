// Run the road material's GLSL in WebGL2. Compare the four candidate arms
// with all the arms at the same pixels, including gaps and outer margins.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test, expect } = require('./helpers');

test('boost pad ink matches a search over every chevron', async ({ page }) => {
  const mat = readFileSync(join(__dirname, '../../native/renderer/materials/vroad.mat'), 'utf8');
  const segment = mat.match(/float segDist2\([^]*?\n {4}}/)[0];
  const stamp = mat.match(/vec3 paintStamp\([^]*?\n {4}}/)[0];
  // Share the layout, stroke and edge fade. Only the search differs.
  const brute = stamp.replace('paintStamp', 'allArms').replace(/float row =[^]*?(?=float edge =)/, `
    float best = 100.0;
    for (int i = 0; i < rows; ++i) {
      for (int j = 0; j < cols; ++j) {
        vec2 p = vec2(X0 + float(i) * PX, Y0 + float(j) * PY);
        vec2 tip = p + vec2(SX, 0.0);
        best = min(best, sqrt(segDist2(wq, tip, p - vec2(0.0, HY))));
        best = min(best, sqrt(segDist2(wq, tip, p + vec2(0.0, HY))));
      }
    }
  `);
  expect(brute).toContain('i < rows');
  const frag = `#version 300 es
    precision mediump float;
    uniform vec4 pad;
    out vec4 pixel;
    ${segment}
    ${stamp}
    ${brute}
    void main() {
      vec2 p = (gl_FragCoord.xy / 128.0 - 1.0) * pad.xy;
      vec4 rect = vec4(0.0, 0.0, pad.xy), shape = vec4(0.97, pad.z, 1.0, pad.w);
      vec4 fill = vec4(0.0, 0.0, 0.0, 1.0);
      float ink = paintStamp(vec3(0.0), rect, fill, shape, p.x, p.y).r;
      float ref = allArms(vec3(0.0), rect, fill, shape, p.x, p.y).r;
      pixel = vec4(ink, ref, 0.0, 1.0);
    }`;
  const results = await page.evaluate((source) => {
    const gl = new OffscreenCanvas(256, 256).getContext('webgl2');
    const program = gl.createProgram();
    function attach(type, code) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    attach(gl.VERTEX_SHADER, `#version 300 es
      void main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.); }`);
    attach(gl.FRAGMENT_SHADER, source);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.disable(gl.DITHER);
    return [[0.9, 0.9, 1, 13], [1.1, 2.5, 0, 52], [1.1, 1.8, 0, 52]].map((pad) => {
      gl.uniform4fv(gl.getUniformLocation(program, 'pad'), pad);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const pixels = new Uint8Array(256 * 256 * 4);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let max = 0, inked = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        max = Math.max(max, Math.abs(pixels[i] - pixels[i + 1]));
        if (pixels[i] > 128) inked++;
      }
      return { pad, inked, max };
    });
  }, frag);
  for (const { pad, inked, max } of results) {
    expect(inked, String(pad)).toBeGreaterThan(1000);
    expect(max, String(pad)).toBeLessThanOrEqual(1);
  }
});
