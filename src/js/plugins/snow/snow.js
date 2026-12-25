import { $imageLoaded } from '../../utils';

// Distances in CSS pixels, input intervals in milliseconds.
const SNOWBANK = {
  maxHeight: 42, heightRatio: 0.06,
  depositRadius: 30, radiusMultiplier: 2, accumulationRate: 0.09,
  smoothingRadius: 12, settlingRate: 0.35,
  baseHeight: 0.63,
  hills: { amplitude: 0.21, scale: 103 },
  slopes: { amplitude: 0.11, scale: 41 },
  ripples: { amplitude: 0.05, scale: 17 }
};

const BRUSH = { radius: 36, strokeTimeout: 120, strokeStep: 5, minElapsed: 8 };

// Launch velocities in px/s, gravity in px/s2.
const POWDER = {
  maxParticles: 160, areaPerParticle: 64,
  baseVelocityX: 65, velocityRangeX: 105, scatter: 115,
  baseVelocityY: 65, velocityRangeY: 85, speedBoost: 110,
  minSize: 2, sizeRange: 5, gravity: 900
};

// Match snow_2d.js one motion update per rendered frame.
const FALL = {
  windStep: 0.0075, rotationFrames: 180,
  fallSpeed: 0.2, windSpeed: 0.5, sideMargin: 5, respawnY: -10
};

const RESIZE_DELAY = 100;

const VERTEX = `#version 300 es
layout(location = 0) in vec3 flake;
layout(location = 1) in float depth;
uniform bool snowbank;
uniform vec2 viewport;
uniform vec2 rotation;
uniform int flakeCount;
flat out int powder;
out vec2 uv;

void main() {
  powder = gl_InstanceID >= flakeCount ? 1 : 0;
  if (snowbank) {
    float x = float(gl_VertexID >> 1);
    float y = float(gl_VertexID & 1) * (depth + 0.5);
    uv = vec2(depth, y);
    gl_Position = vec4(vec2(x, y) / viewport * 2.0 - 1.0, 0, 1);
    return;
  }
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  mat2 turn = mat2(rotation, -rotation.y, rotation.x);
  vec2 pixel = flake.xy + (0.5 + turn * (uv - 0.5)) * flake.z;
  gl_Position = vec4(pixel / viewport * vec2(2, -2) + vec2(-1, 1), 0, 1);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform bool snowbank;
uniform sampler2D sprite;
flat in int powder;
in vec2 uv;
out vec4 color;

void main() {
  if (snowbank) {
    float below = uv.x - uv.y;
    float alpha = smoothstep(-0.5, 0.5, below) * min(uv.x, 1.0);
    vec3 shade = mix(vec3(0.78, 0.87, 0.96), vec3(1.0), exp(-below * 0.13));
    color = vec4(shade * alpha, alpha);
  } else if (powder == 1) {
    float alpha = 0.9 * (1.0 - smoothstep(0.13, 0.5, length(uv - 0.5)));
    color = vec4(vec3(0.94, 0.98, 1.0) * alpha, alpha);
  } else {
    color = texture(sprite, uv);
  }
}`;

function createProgram(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const errors = [gl.getProgramInfoLog(program)];
    for (const shader of gl.getAttachedShaders(program) || []) {
      const log = gl.getShaderInfoLog(shader);
      const vertex = gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER;
      if (log) {
        errors.push((vertex ? 'Vertex' : 'Fragment') + ' shader: ' + log);
      }
    }
    gl.deleteProgram(program);
    throw new Error(errors.join('\n'));
  }
  gl.useProgram(program);
  return program;
}

export default class Snow3 {
  constructor(options) {
    const canvas = this.canvas = document.createElement('canvas');
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, depth: false });

    if (!gl) {
      throw new Error('Failed to create WebGL2 context');
    }

    const { total = 20, capacity = total, ...settings } = options || {};
    this.options = { minSize: 7, maxSize: 24, image: 'snowflake.png', ...settings };
    this.angle = this.rotate = this.total = 0;
    canvas.style.cssText = 'position:fixed;inset:0;z-index:99999;pointer-events:none';
    this.bankPhase = Math.random() * Math.PI * 2;
    this.capacity = Math.max(total, capacity);
    this.flakes = new Float32Array((this.capacity + POWDER.maxParticles) * 3);
    this.powder = [];
    this.dimensions();
    this.phase = new Float32Array(this.capacity * 2);
    this.setTotal(total);

    this.events = new AbortController();
    const { signal } = this.events;
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      cancelAnimationFrame(this.raf);
    }, { signal });
    canvas.addEventListener('webglcontextrestored', () => this.start(), { signal });
    window.addEventListener('mousemove', this.sweep, { capture: true, signal });
    window.addEventListener('resize', () => {
      clearTimeout(this.timeout);
      this.timeout = setTimeout(() => this.dimensions(), RESIZE_DELAY);
    }, { signal });
    document.body.append(canvas);

    $imageLoaded(this.options.image).then(img => {
      this.image = img;
      this.start();
    }).catch(error => this.fail(error));
  }

  fail(error) {
    if (this.destroyed) {
      return;
    }
    this.destroy();
    const { onError = err => console.warn('Snow initialization failed', err) } = this.options;
    onError(error);
  }

  setTotal(total) {
    if (!Number.isInteger(total) || total < 0 || total > this.capacity) {
      throw new RangeError('Invalid snowflake count');
    }

    const previous = this.total;
    const { minSize, maxSize } = this.options;

    for (let i = previous; i < total; i++) {
      this.flakes[i * 3] = Math.floor(Math.random() * this.width);
      const size = Math.floor(minSize + Math.random() * (maxSize + 1 - minSize));
      // Spread each speed group over a full fall cycle before the first flakes return.
      const offset = i === previous ? 0 : (i - previous + Math.random()) / (total - previous);
      this.flakes[i * 3 + 1] = -size - offset * this.height;
      this.flakes[i * 3 + 2] = size;
      const d = Math.floor(Math.random() * total);
      this.phase[i * 2] = Math.cos(d);
      this.phase[i * 2 + 1] = Math.sin(d);
    }

    this.total = total;
  }

  dimensions() {
    this.width = this.canvas.width = window.innerWidth;
    this.height = this.canvas.height = window.innerHeight;
    this.gl.viewport(0, 0, this.width, this.height);

    // Each column supplies the bottom and top vertices of a triangle strip.
    const previous = this.bank;
    this.bank = new Float32Array((this.width + 1) * 2);
    this.limits = new Float32Array(this.width + 1);
    const { maxHeight, heightRatio, baseHeight, hills, slopes, ripples } = SNOWBANK;
    this.peak = Math.min(maxHeight, this.height * heightRatio);
    const phase = this.bankPhase;

    for (let x = 0; x <= this.width; x++) {
      const limit = this.peak * (baseHeight
        + hills.amplitude * Math.sin(x / hills.scale + phase)
        + slopes.amplitude * Math.sin(x / slopes.scale - phase)
        + ripples.amplitude * Math.cos(x / ripples.scale));
      this.limits[x] = limit;
      const depth = Math.min(previous?.[2 * x] || 0, limit);
      this.bank[2 * x] = this.bank[2 * x + 1] = depth;
    }

    this.lastPoint = null;
    this.powder.length = 0;
    this.removedArea = 0;
    this.bankDirty = true;
  }

  deposit(center, size) {
    const radius = SNOWBANK.depositRadius + size * SNOWBANK.radiusMultiplier;
    const start = Math.max(0, center - radius);
    const end = Math.min(this.width, center + radius);
    const { bank, limits } = this;
    let changed = false;

    for (let x = start; x <= end; x++) {
      const current = bank[2 * x];
      if (current < limits[x] && Math.abs(x - center) < radius) {
        const weight = (1 - ((x - center) / radius) ** 2) ** 2;
        bank[2 * x] = Math.min(limits[x], current + size * SNOWBANK.accumulationRate * weight);
        changed = true;
      }
    }

    if (!changed) {
      return;
    }

    this.bankDirty = true;
    const { smoothingRadius, settlingRate } = SNOWBANK;
    // Average the unfilled depth so the natural contour survives settling.
    // Read the first vertex of each column and stage results in the second.
    let left = Math.max(0, start - smoothingRadius);
    let right = left;
    let sum = 0;

    for (let x = start; x <= end; x++) {
      while (right <= this.width && right <= x + smoothingRadius) {
        sum += limits[right] - bank[2 * right];
        right++;
      }
      if (left < x - smoothingRadius) {
        sum -= limits[left] - bank[2 * left];
        left++;
      }
      const current = bank[2 * x];
      const target = limits[x] - sum / (right - left);
      const weight = 1 - ((x - center) / radius) ** 2;
      bank[2 * x + 1] = Math.max(0, current + (target - current) * settlingRate * weight ** 2);
    }
    for (let x = start; x <= end; x++) {
      bank[2 * x] = bank[2 * x + 1];
    }
  }

  sweep = ({ clientX, clientY, timeStamp }) => {
    const { radius, strokeTimeout, strokeStep, minElapsed } = BRUSH;
    const y = this.height - clientY;
    if (y > radius + this.peak) {
      this.lastPoint = null;
      return;
    }
    const last = this.lastPoint;
    this.lastPoint = { x: clientX, y, timeStamp };
    // sweep between mouse events so fast strokes leave no gaps.
    const from = last && timeStamp - last.timeStamp < strokeTimeout ? last : this.lastPoint;
    const dx = clientX - from.x, dy = y - from.y;
    const distance = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(distance / strokeStep));
    const elapsed = Math.max(minElapsed, timeStamp - from.timeStamp);
    const push = Math.max(-1, Math.min(1, dx / elapsed));
    const speed = Math.min(1, distance / elapsed);
    const now = performance.now();

    for (let i = 1; i <= steps; i++) {
      const cx = from.x + dx * i / steps;
      const cy = from.y + dy * i / steps;
      const end = Math.min(this.width, cx + radius);

      for (let x = Math.max(0, Math.ceil(cx - radius)); x <= end; x++) {
        const surface = this.bank[2 * x];
        const remaining = Math.max(0, cy - Math.sqrt(radius ** 2 - (x - cx) ** 2));

        if (remaining < surface) {
          this.bank[2 * x] = this.bank[2 * x + 1] = remaining;
          this.bankDirty = true;
          this.removedArea += surface - remaining;

          if (this.removedArea >= POWDER.areaPerParticle) {
            this.scatter(x, surface, now, push, speed);
          }
        }
      }
    }
  };

  scatter(x, y, born, push, speed) {
    this.removedArea -= POWDER.areaPerParticle;

    if (this.powder.length < POWDER.maxParticles) {
      const { baseVelocityX, velocityRangeX, scatter, baseVelocityY, velocityRangeY, speedBoost } = POWDER;
      this.powder.push({
        x, y, born,
        vx: push * (baseVelocityX + Math.random() * velocityRangeX) + (Math.random() - 0.5) * scatter,
        vy: baseVelocityY + Math.random() * (velocityRangeY + speed * speedBoost),
        size: POWDER.minSize + Math.random() ** 2 * POWDER.sizeRange
      });
    }
  }

  start() {
    const gl = this.gl;
    if (this.destroyed || !this.image || gl.isContextLost()) {
      return;
    }
    try {
      this.program = createProgram(gl);

      for (const name of ['viewport', 'rotation', 'flakeCount', 'snowbank']) {
        this[name] = gl.getUniformLocation(this.program, name);
      }

      this.buffer = this.attribute(0, 3);
      gl.bufferData(gl.ARRAY_BUFFER, this.flakes.byteLength, gl.DYNAMIC_DRAW);
      gl.vertexAttribDivisor(0, 1);
      this.bankBuffer = this.attribute(1, 1);
      this.bankBytes = 0;
      this.bankDirty = true;

      this.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.image);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.raf = requestAnimationFrame(this.draw);
    } catch (error) {
      if (!gl.isContextLost()) {
        this.fail(error);
      }
    }
  }

  attribute(index, size) {
    const gl = this.gl;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 0, 0);
    return buffer;
  }

  // append airborne grains to the existing instanced snowflake draw.
  updatePowder(now) {
    let count = 0;
    for (const grain of this.powder) {
      const t = (now - grain.born) / 1000;
      const x = grain.x + grain.vx * t / (1 + t);
      const y = grain.y + grain.vy * t - 0.5 * POWDER.gravity * t * t;
      if (t >= 1 || x < 0 || x > this.width || y <= this.bank[2 * Math.round(x)]) {
        continue;
      }
      const size = grain.size * (1 - t);
      const offset = (this.total + count) * 3;
      this.flakes[offset] = x - size / 2;
      this.flakes[offset + 1] = this.height - y - size / 2;
      this.flakes[offset + 2] = size;
      this.powder[count++] = grain;
    }
    this.powder.length = count;
  }

  draw = () => {
    const { gl, bank, flakes } = this;
    const radians = this.rotate * 2 * Math.PI / FALL.rotationFrames;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.viewport, this.width, this.height);
    gl.uniform2f(this.rotation, Math.cos(radians), Math.sin(radians));

    if (this.bankDirty) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bankBuffer);
      if (this.bankBytes !== bank.byteLength) {
        gl.bufferData(gl.ARRAY_BUFFER, bank, gl.DYNAMIC_DRAW);
        this.bankBytes = bank.byteLength;
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, bank);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      this.bankDirty = false;
    }

    if (this.powder.length) {
      this.updatePowder(performance.now());
    }

    const instances = this.total + this.powder.length;
    gl.uniform1i(this.flakeCount, this.total);
    gl.uniform1i(this.snowbank, 0);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, flakes, 0, instances * 3);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instances);
    gl.uniform1i(this.snowbank, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, bank.length);
    this.update();
    this.raf = requestAnimationFrame(this.draw);
  };

  update() {
    this.angle += FALL.windStep;
    this.rotate = (this.rotate + 1) % FALL.rotationFrames;
    const sin = Math.sin(this.angle), cos = Math.cos(this.angle);
    const { flakes, phase, width, height } = this;

    for (let i = 0, j = 0; i < this.total * 3; i += 3, j += 2) {
      // cos(angle + d) using the cached phase of each flake.
      const drift = cos * phase[j] - sin * phase[j + 1];
      const size = flakes[i + 2];
      flakes[i + 1] += (drift + 1 + size / 2) * FALL.fallSpeed;
      flakes[i] += sin * FALL.windSpeed;
      const center = Math.round(flakes[i] + size / 2);
      const landed = center >= 0 &&
        center <= width &&
        flakes[i + 1] + size / 2 >= height - this.bank[center * 2];

      if (landed) {
        this.deposit(center, size);
      }

      if (landed || flakes[i] > width + FALL.sideMargin || flakes[i] < -FALL.sideMargin || flakes[i + 1] > height) {
        flakes[i] = Math.floor(Math.random() * width);
        // sideways exit above the viewport must not bring a waiting flake forward.
        if (flakes[i + 1] > -size) {
          flakes[i + 1] = FALL.respawnY;
        }
      }
    }
  }

  destroy() {
    if (this.destroyed) {
      return;
    }

    clearTimeout(this.timeout);
    cancelAnimationFrame(this.raf);

    this.destroyed = true;
    this.events.abort();
    this.canvas.remove();
    this.gl.deleteBuffer(this.bankBuffer);
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteTexture(this.texture);
    this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
