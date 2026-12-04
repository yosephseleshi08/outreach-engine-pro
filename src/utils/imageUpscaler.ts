/**
 * Local WebGL2 4K Image Upscaling Engine
 * Runs 100% client-side in the browser using:
 *   Pass 1: 16-tap Catmull-Rom bicubic interpolation
 *   Pass 2: Contrast-Adaptive Sharpening (CAS)
 * Outputs a high-resolution PNG Blob/File, with graceful fallback when WebGL2 is unavailable.
 */

export interface UpscaleOptions {
  /** Target longest dimension in pixels (defaults to 3840 for 4K UHD) */
  targetMaxDim?: number;
  /** Sharpening intensity in [0, 1] (defaults to 0.65) */
  sharpness?: number;
}

export interface UpscaleResult {
  file: File;
  blob: Blob;
  usedWebGL2: boolean;
  warning?: string;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
}

const DEFAULT_4K_MAX_DIM = 3840;
const DEFAULT_SHARPNESS = 0.65;

const QUAD_VERTEX_SHADER = `#version 300 es
in vec2 a_position;
out vec2 v_texCoord;

void main() {
  v_texCoord = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

// Pass 1: Exact 16-tap Catmull-Rom (Cardinal spline a = -0.5) bicubic interpolation
const CATMULL_ROM_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D u_image;
uniform vec2 u_srcSize;

in vec2 v_texCoord;
out vec4 outColor;

vec4 catmullRomWeights(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return vec4(
    -0.5 * t + t2 - 0.5 * t3,
    1.0 - 2.5 * t2 + 1.5 * t3,
    0.5 * t + 2.0 * t2 - 1.5 * t3,
    -0.5 * t2 + 0.5 * t3
  );
}

void main() {
  vec2 pixel = v_texCoord * u_srcSize - 0.5;
  vec2 base = floor(pixel);
  vec2 f = pixel - base;

  vec4 wx = catmullRomWeights(f.x);
  vec4 wy = catmullRomWeights(f.y);

  vec2 minUv = vec2(0.5) / u_srcSize;
  vec2 maxUv = vec2(1.0) - minUv;

  vec4 accum = vec4(0.0);
  for (int j = -1; j <= 2; j++) {
    float wRow = (j == -1) ? wy.x : (j == 0) ? wy.y : (j == 1) ? wy.z : wy.w;
    vec4 rowColor = vec4(0.0);
    for (int i = -1; i <= 2; i++) {
      float wCol = (i == -1) ? wx.x : (i == 0) ? wx.y : (i == 1) ? wx.z : wx.w;
      vec2 sampleUv = clamp((base + vec2(float(i), float(j)) + 0.5) / u_srcSize, minUv, maxUv);
      rowColor += texture(u_image, sampleUv) * wCol;
    }
    accum += rowColor * wRow;
  }

  outColor = clamp(accum, 0.0, 1.0);
}
`;

// Pass 2: Contrast-Adaptive Sharpening (AMD FidelityFX CAS-inspired 3x3 adaptive sharpening)
const CAS_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D u_upscaled;
uniform vec2 u_texelSize;
uniform float u_sharpness;

in vec2 v_texCoord;
out vec4 outColor;

void main() {
  vec4 centerSample = texture(u_upscaled, v_texCoord);
  vec3 e = centerSample.rgb;

  vec3 a = texture(u_upscaled, v_texCoord + vec2(-u_texelSize.x, -u_texelSize.y)).rgb;
  vec3 b = texture(u_upscaled, v_texCoord + vec2(0.0,           -u_texelSize.y)).rgb;
  vec3 c = texture(u_upscaled, v_texCoord + vec2(u_texelSize.x,  -u_texelSize.y)).rgb;
  vec3 d = texture(u_upscaled, v_texCoord + vec2(-u_texelSize.x,  0.0)).rgb;
  vec3 f = texture(u_upscaled, v_texCoord + vec2(u_texelSize.x,   0.0)).rgb;
  vec3 g = texture(u_upscaled, v_texCoord + vec2(-u_texelSize.x,  u_texelSize.y)).rgb;
  vec3 h = texture(u_upscaled, v_texCoord + vec2(0.0,            u_texelSize.y)).rgb;
  vec3 i = texture(u_upscaled, v_texCoord + vec2(u_texelSize.x,   u_texelSize.y)).rgb;

  // Soft min & max bounds across 5-tap cross and 9-tap box (range [0, 2])
  vec3 minCross = min(min(d, f), min(b, h));
  vec3 minRGB = min(minCross, e);
  vec3 minDiag = min(min(a, c), min(g, i));
  minRGB += min(minRGB, minDiag);

  vec3 maxCross = max(max(d, f), max(b, h));
  vec3 maxRGB = max(maxCross, e);
  vec3 maxDiag = max(max(a, c), max(g, i));
  maxRGB += max(maxRGB, maxDiag);

  // Adaptive local contrast amplification (prevents ringing at high-contrast edges)
  vec3 amp = clamp(min(minRGB, 2.0 - maxRGB) / max(maxRGB, vec3(1e-5)), 0.0, 1.0);
  amp = sqrt(amp);

  float peak = -1.0 / mix(8.0, 5.0, clamp(u_sharpness, 0.0, 1.0));
  vec3 w = amp * peak;

  vec3 rcpWeight = 1.0 / (1.0 + 4.0 * w);
  vec3 sharpened = (w * (b + d + f + h) + e) * rcpWeight;

  outColor = vec4(clamp(sharpened, 0.0, 1.0), centerSample.a);
}
`;

export function isWebGL2Supported(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const testCanvas = document.createElement('canvas');
    const gl = testCanvas.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Failed to decode image "${file.name}".`));
    };
    img.src = objectUrl;
  });
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL2 shader.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vertexSrc: string,
  fragmentSrc: string
): WebGLProgram {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertexSrc);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSrc);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    throw new Error('Failed to create WebGL2 program.');
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || 'Unknown shader link error';
    gl.deleteProgram(program);
    throw new Error(log);
  }
  return program;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('Failed to encode upscaled canvas to PNG blob.'));
      }
    }, 'image/png');
  });
}

function buildUpscaledFileName(originalName: string): string {
  const stem = originalName.replace(/\.[^.]+$/, '').trim() || 'evidence';
  return stem.toLowerCase().endsWith('_4k') ? `${stem}.png` : `${stem}_4k.png`;
}

function computeTargetDimensions(
  srcW: number,
  srcH: number,
  desiredMaxDim: number,
  maxTextureSize: number
): { width: number; height: number } {
  const safeMax = Math.max(256, Math.min(desiredMaxDim, maxTextureSize));
  const longest = Math.max(srcW, srcH);
  const targetLongest = longest >= safeMax ? Math.min(longest, maxTextureSize) : safeMax;

  if (srcW >= srcH) {
    const width = Math.max(1, Math.round(targetLongest));
    const height = Math.max(1, Math.round((srcH * width) / srcW));
    return { width, height };
  }
  const height = Math.max(1, Math.round(targetLongest));
  const width = Math.max(1, Math.round((srcW * height) / srcH));
  return { width, height };
}

/**
 * Upscales an image File to 4K resolution locally via WebGL2
 * (16-tap Catmull-Rom bicubic interpolation + Contrast-Adaptive Sharpening).
 * Falls back to returning the original file with a warning if WebGL2 is unavailable.
 */
export async function upscaleImageTo4K(
  file: File,
  options: UpscaleOptions = {}
): Promise<UpscaleResult> {
  const img = await loadImageElement(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;

  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new Error(`Invalid image dimensions for "${file.name}".`);
  }

  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
    antialias: false,
  });

  if (!gl) {
    return {
      file,
      blob: file,
      usedWebGL2: false,
      warning: 'WebGL2 is not supported in this browser. Uploaded the original image instead.',
      originalWidth: srcWidth,
      originalHeight: srcHeight,
      outputWidth: srcWidth,
      outputHeight: srcHeight,
    };
  }

  const maxTexSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
  const desiredMaxDim = options.targetMaxDim ?? DEFAULT_4K_MAX_DIM;
  const sharpness = options.sharpness ?? DEFAULT_SHARPNESS;
  const { width: targetWidth, height: targetHeight } = computeTargetDimensions(
    srcWidth,
    srcHeight,
    desiredMaxDim,
    maxTexSize
  );

  let pass1Program: WebGLProgram | null = null;
  let pass2Program: WebGLProgram | null = null;
  let quadBuffer: WebGLBuffer | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let srcTexture: WebGLTexture | null = null;
  let fboTexture: WebGLTexture | null = null;
  let fbo: WebGLFramebuffer | null = null;

  try {
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    pass1Program = createProgram(gl, QUAD_VERTEX_SHADER, CATMULL_ROM_FRAGMENT_SHADER);
    pass2Program = createProgram(gl, QUAD_VERTEX_SHADER, CAS_FRAGMENT_SHADER);

    vao = gl.createVertexArray();
    quadBuffer = gl.createBuffer();
    if (!vao || !quadBuffer) {
      throw new Error('Failed to allocate WebGL2 vertex buffer.');
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );

    const posLoc1 = gl.getAttribLocation(pass1Program, 'a_position');
    if (posLoc1 >= 0) {
      gl.enableVertexAttribArray(posLoc1);
      gl.vertexAttribPointer(posLoc1, 2, gl.FLOAT, false, 0, 0);
    }

    // Upload source image texture (NEAREST so 16-tap Catmull-Rom taps exact source texels)
    srcTexture = gl.createTexture();
    if (!srcTexture) throw new Error('Failed to allocate source WebGL2 texture.');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);

    // Intermediate 4K texture & framebuffer for Pass 1 -> Pass 2
    fboTexture = gl.createTexture();
    fbo = gl.createFramebuffer();
    if (!fboTexture || !fbo) {
      throw new Error('Failed to allocate WebGL2 intermediate framebuffer.');
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fboTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      targetWidth,
      targetHeight,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      fboTexture,
      0
    );

    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('WebGL2 intermediate framebuffer is incomplete.');
    }

    // Pass 1: Render 16-tap Catmull-Rom 4K upscaled texture into FBO
    gl.viewport(0, 0, targetWidth, targetHeight);
    gl.disable(gl.BLEND);
    gl.useProgram(pass1Program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTexture);
    gl.uniform1i(gl.getUniformLocation(pass1Program, 'u_image'), 0);
    gl.uniform2f(gl.getUniformLocation(pass1Program, 'u_srcSize'), srcWidth, srcHeight);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 2: Contrast-Adaptive Sharpening onto final canvas framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, targetWidth, targetHeight);
    gl.useProgram(pass2Program);
    const posLoc2 = gl.getAttribLocation(pass2Program, 'a_position');
    if (posLoc2 >= 0) {
      gl.enableVertexAttribArray(posLoc2);
      gl.vertexAttribPointer(posLoc2, 2, gl.FLOAT, false, 0, 0);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fboTexture);
    gl.uniform1i(gl.getUniformLocation(pass2Program, 'u_upscaled'), 1);
    gl.uniform2f(
      gl.getUniformLocation(pass2Program, 'u_texelSize'),
      1.0 / targetWidth,
      1.0 / targetHeight
    );
    gl.uniform1f(gl.getUniformLocation(pass2Program, 'u_sharpness'), sharpness);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.finish();

    const pngBlob = await canvasToPngBlob(canvas);
    const upscaledFile = new File([pngBlob], buildUpscaledFileName(file.name), {
      type: 'image/png',
      lastModified: Date.now(),
    });

    return {
      file: upscaledFile,
      blob: pngBlob,
      usedWebGL2: true,
      originalWidth: srcWidth,
      originalHeight: srcHeight,
      outputWidth: targetWidth,
      outputHeight: targetHeight,
    };
  } catch (err) {
    console.warn('WebGL2 4K upscaling failed, falling back to original image:', err);
    return {
      file,
      blob: file,
      usedWebGL2: false,
      warning:
        'WebGL2 upscaling could not initialize in this browser. Uploaded the original image instead.',
      originalWidth: srcWidth,
      originalHeight: srcHeight,
      outputWidth: srcWidth,
      outputHeight: srcHeight,
    };
  } finally {
    if (fbo) gl.deleteFramebuffer(fbo);
    if (fboTexture) gl.deleteTexture(fboTexture);
    if (srcTexture) gl.deleteTexture(srcTexture);
    if (quadBuffer) gl.deleteBuffer(quadBuffer);
    if (vao) gl.deleteVertexArray(vao);
    if (pass1Program) gl.deleteProgram(pass1Program);
    if (pass2Program) gl.deleteProgram(pass2Program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
